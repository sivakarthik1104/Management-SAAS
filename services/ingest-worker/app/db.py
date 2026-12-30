"""Transactional PostgreSQL persistence with Row-Level Security scoping."""

import psycopg
from app.chunking import Chunk
from app.config import settings


def load_document_bytes(
    conn: psycopg.Connection,
    org_id: str,
    document_id: str,
) -> bytes:
    """Loads binary file content stored directly in Neon PostgreSQL."""
    with conn.transaction():
        with conn.cursor() as cur:
            cur.execute("SELECT set_config('app.org_id', %s, true)", (org_id,))
            cur.execute(
                "SELECT content FROM document_files WHERE document_id = %s AND org_id = %s",
                (document_id, org_id),
            )
            row = cur.fetchone()
            if not row or row[0] is None:
                raise FileNotFoundError(
                    f"No binary content found in document_files for document {document_id}."
                )
            return bytes(row[0])


def set_document_status(
    conn: psycopg.Connection,
    org_id: str,
    document_id: str,
    status: str,
    error_message: str | None = None,
) -> None:
    with conn.transaction():
        with conn.cursor() as cur:
            cur.execute("SELECT set_config('app.org_id', %s, true)", (org_id,))
            cur.execute(
                """
                UPDATE documents
                SET status = %s, error_message = %s, updated_at = now()
                WHERE id = %s AND org_id = %s
                """,
                (status, error_message, document_id, org_id),
            )


def replace_chunks_and_mark_ready(
    conn: psycopg.Connection,
    *,
    org_id: str,
    workspace_id: str,
    user_id: str,
    document_id: str,
    content_sha256: str,
    page_count: int | None,
    chunks: list[Chunk],
    embeddings: list[list[float]],
    embed_model: str,
    embed_tokens: int,
) -> None:
    """Atomically swaps document chunks, records token usage, and marks doc ready."""
    with conn.transaction():
        with conn.cursor() as cur:
            cur.execute("SELECT set_config('app.org_id', %s, true)", (org_id,))
            cur.execute(
                "DELETE FROM document_chunks WHERE document_id = %s AND org_id = %s",
                (document_id, org_id),
            )

            for chunk, vec in zip(chunks, embeddings, strict=True):
                vec_literal = "[" + ",".join(str(x) for x in vec) + "]"
                cur.execute(
                    """
                    INSERT INTO document_chunks (
                      org_id, workspace_id, document_id, chunk_index,
                      page_number, page_end, section_title,
                      char_start, char_end, content, token_count, embedding
                    ) VALUES (
                      %s, %s, %s, %s,
                      %s, %s, %s,
                      %s, %s, %s, %s, %s::vector
                    )
                    """,
                    (
                        org_id,
                        workspace_id,
                        document_id,
                        chunk.chunk_index,
                        chunk.page_number,
                        chunk.page_end,
                        chunk.section_title,
                        chunk.char_start,
                        chunk.char_end,
                        chunk.content,
                        chunk.token_count,
                        vec_literal,
                    ),
                )

            cur.execute(
                """
                UPDATE documents
                SET status = 'ready',
                    content_sha256 = %s,
                    page_count = %s,
                    chunk_count = %s,
                    error_message = NULL,
                    updated_at = now()
                WHERE id = %s AND org_id = %s
                """,
                (content_sha256, page_count, len(chunks), document_id, org_id),
            )

            if embed_tokens > 0:
                price_per_m = 0.02 if embed_model == "text-embedding-3-small" else 0.0
                est_cost = round((embed_tokens / 1_000_000) * price_per_m, 6)
                cur.execute(
                    """
                    INSERT INTO usage_events (
                      org_id, workspace_id, user_id, event_type,
                      provider, model, input_tokens, output_tokens, estimated_cost_usd
                    ) VALUES (%s, %s, %s, 'embedding', %s, %s, %s, 0, %s)
                    """,
                    (
                        org_id,
                        workspace_id,
                        user_id,
                        settings.llm_provider,
                        embed_model,
                        embed_tokens,
                        est_cost,
                    ),
                )
