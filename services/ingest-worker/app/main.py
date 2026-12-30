"""Redis Streams consumer loop for document ingestion."""

from datetime import datetime, timezone
import hashlib
import json
import logging
import signal
import sys
import time
import boto3
from botocore.config import Config
import psycopg
import redis

from app.chunking import chunk_segments
from app.config import settings
from app.db import (
    load_document_bytes,
    replace_chunks_and_mark_ready,
    set_document_status,
)
from app.embeddings import embed_texts
from app.parsers import parse_document

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
log = logging.getLogger("ingest-worker")

_running = True


def _handle_signal(_sig: int, _frame: object) -> None:
    global _running
    log.info("Shutdown signal received; draining current job...")
    _running = False


def make_s3_client():
    boto_cfg = (
        Config(s3={"addressing_style": "path"}, signature_version="s3v4")
        if settings.s3_force_path_style
        else Config(signature_version="s3v4")
    )
    return boto3.client(
        "s3",
        endpoint_url=settings.s3_endpoint,
        region_name=settings.s3_region,
        aws_access_key_id=settings.s3_access_key,
        aws_secret_access_key=settings.s3_secret_key,
        config=boto_cfg,
    )


def publish_status(
    r: redis.Redis,
    *,
    org_id: str,
    workspace_id: str,
    document_id: str,
    status: str,
    page_count: int | None = None,
    chunk_count: int | None = None,
    error_message: str | None = None,
) -> None:
    payload = {
        "documentId": document_id,
        "orgId": org_id,
        "workspaceId": workspace_id,
        "status": status,
        "pageCount": page_count,
        "chunkCount": chunk_count,
        "errorMessage": error_message,
        "updatedAt": datetime.now(timezone.utc).isoformat(),
    }
    r.publish(f"doc:events:{org_id}", json.dumps(payload))


def process_job(
    job: dict,
    r: redis.Redis,
    s3,
    conn: psycopg.Connection,
) -> None:
    org_id = job["orgId"]
    workspace_id = job["workspaceId"]
    document_id = job["documentId"]
    user_id = job["uploadedBy"]
    storage_key = job["storageKey"]
    mime_type = job["mimeType"]
    original_name = job["originalName"]

    log.info("Processing document %s (%s)", document_id, original_name)
    set_document_status(conn, org_id, document_id, "processing")
    publish_status(
        r, org_id=org_id, workspace_id=workspace_id, document_id=document_id, status="processing"
    )

    if storage_key.startswith("pg://"):
        raw_bytes: bytes = load_document_bytes(conn, org_id, document_id)
    else:
        if s3 is None:
            s3 = make_s3_client()
        obj = s3.get_object(Bucket=settings.s3_bucket, Key=storage_key)
        raw_bytes = obj["Body"].read()
    digest = hashlib.sha256(raw_bytes).hexdigest()

    segments, page_count = parse_document(raw_bytes, mime_type, original_name)
    chunks = chunk_segments(segments)
    if not chunks:
        raise ValueError("No extractable text found in document (file may be empty or scanned).")

    vectors, embed_model, embed_tokens = embed_texts([c.content for c in chunks])

    replace_chunks_and_mark_ready(
        conn,
        org_id=org_id,
        workspace_id=workspace_id,
        user_id=user_id,
        document_id=document_id,
        content_sha256=digest,
        page_count=page_count,
        chunks=chunks,
        embeddings=vectors,
        embed_model=embed_model,
        embed_tokens=embed_tokens,
    )

    publish_status(
        r,
        org_id=org_id,
        workspace_id=workspace_id,
        document_id=document_id,
        status="ready",
        page_count=page_count,
        chunk_count=len(chunks),
    )
    log.info(
        "Document %s ready: %d chunks, %s pages, %d embed tokens",
        document_id,
        len(chunks),
        page_count,
        embed_tokens,
    )


def ensure_group(r: redis.Redis) -> None:
    try:
        r.xgroup_create(
            settings.stream_key, settings.consumer_group, id="0", mkstream=True
        )
    except redis.exceptions.ResponseError as exc:
        if "BUSYGROUP" not in str(exc):
            raise


def reclaim_stale_jobs(r: redis.Redis, min_idle_ms: int = 60_000) -> list[tuple[str, dict]]:
    """Reclaims pending stream entries abandoned by crashed workers."""
    try:
        _next_id, messages, *_ = r.xautoclaim(
            settings.stream_key,
            settings.consumer_group,
            settings.consumer_name,
            min_idle_time=min_idle_ms,
            start_id="0-0",
            count=2,
        )
        return list(messages or [])
    except Exception:
        return []


def main() -> None:
    signal.signal(signal.SIGINT, _handle_signal)
    signal.signal(signal.SIGTERM, _handle_signal)

    r = redis.Redis.from_url(
        settings.redis_url,
        decode_responses=True,
        socket_connect_timeout=15,
        socket_timeout=max(60, (settings.block_ms // 1000) + 15),
        health_check_interval=30,
    )
    ensure_group(r)
    s3 = None if settings.storage_provider == "postgres" else make_s3_client()
    conn = psycopg.connect(settings.database_url, autocommit=False)

    log.info(
        "Worker listening on stream '%s' (group='%s', provider='%s')",
        settings.stream_key,
        settings.consumer_group,
        settings.llm_provider,
    )

    last_reclaim = 0.0
    try:
        while _running:
            messages_batch: list[tuple[str, dict]] = []
            now = time.monotonic()
            if now - last_reclaim >= settings.reclaim_interval_s:
                last_reclaim = now
                messages_batch = reclaim_stale_jobs(r)

            if not messages_batch:
                try:
                    entries = r.xreadgroup(
                        settings.consumer_group,
                        settings.consumer_name,
                        {settings.stream_key: ">"},
                        count=1,
                        block=settings.block_ms,
                    )
                except redis.exceptions.TimeoutError:
                    continue
                if not entries:
                    continue
                for _stream, msgs in entries:
                    messages_batch.extend(msgs)

            for msg_id, fields in messages_batch:
                raw = fields.get("payload", "{}")
                try:
                    if conn.closed or conn.broken:
                        conn = psycopg.connect(settings.database_url, autocommit=False)
                    job = json.loads(raw)
                    process_job(job, r, s3, conn)
                    r.xack(settings.stream_key, settings.consumer_group, msg_id)
                except Exception as exc:
                    log.exception("Failed job %s: %s", msg_id, exc)
                    if conn.closed or conn.broken:
                        try:
                            conn = psycopg.connect(settings.database_url, autocommit=False)
                        except Exception:
                            pass
                    job = json.loads(raw) if raw else {}
                    attempt = int(job.get("attempt", 1))
                    org_id = job.get("orgId")
                    workspace_id = job.get("workspaceId")
                    document_id = job.get("documentId")

                    if attempt < settings.max_attempts and org_id:
                        job["attempt"] = attempt + 1
                        time.sleep(min(2**attempt, 8))
                        r.xadd(settings.stream_key, {"payload": json.dumps(job)})
                        r.xack(settings.stream_key, settings.consumer_group, msg_id)
                    else:
                        r.xadd(
                            settings.dlq_key,
                            {"payload": raw, "error": str(exc)[:500]},
                        )
                        r.xack(settings.stream_key, settings.consumer_group, msg_id)
                        if org_id and document_id:
                            set_document_status(
                                conn,
                                org_id,
                                document_id,
                                "failed",
                                str(exc)[:300],
                            )
                            publish_status(
                                r,
                                org_id=org_id,
                                workspace_id=workspace_id or "",
                                document_id=document_id,
                                status="failed",
                                error_message=str(exc)[:300],
                            )
    finally:
        conn.close()
        r.close()
        log.info("Worker stopped cleanly.")


if __name__ == "__main__":
    sys.exit(main())
