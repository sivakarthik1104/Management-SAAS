import os


def _clean(name: str, default: str = "") -> str:
    val = os.getenv(name, default)
    return val.strip().strip('"').strip("'").strip()


class Settings:
    database_url: str = _clean(
        "DATABASE_URL",
        "postgresql://app_user:app_password@localhost:5432/knowledge_saas",
    )
    redis_url: str = _clean("REDIS_URL", "redis://localhost:6379")
    stream_key: str = _clean("INGEST_STREAM_KEY", "ingest:documents")
    consumer_group: str = _clean("INGEST_CONSUMER_GROUP", "ingest-workers")
    consumer_name: str = _clean("INGEST_CONSUMER_NAME", f"worker-{os.getpid()}")
    dlq_key: str = _clean("INGEST_DLQ_KEY", "ingest:dlq")
    max_attempts: int = int(_clean("INGEST_MAX_ATTEMPTS", "3") or "3")
    block_ms: int = int(_clean("INGEST_BLOCK_MS", "2000") or "2000")
    reclaim_interval_s: float = float(_clean("INGEST_RECLAIM_INTERVAL_S", "30") or "30")

    storage_provider: str = _clean("STORAGE_PROVIDER", "postgres").lower()
    s3_endpoint: str | None = _clean("S3_ENDPOINT") or None
    s3_region: str = _clean("S3_REGION", "us-east-1")
    s3_bucket: str = _clean("S3_BUCKET", "knowledge-docs")
    s3_access_key: str = _clean("S3_ACCESS_KEY_ID", "minioadmin")
    s3_secret_key: str = _clean("S3_SECRET_ACCESS_KEY", "minioadmin")
    s3_force_path_style: bool = _clean("S3_FORCE_PATH_STYLE", "true").lower() in (
        "true",
        "1",
        "yes",
    )

    llm_provider: str = _clean("LLM_PROVIDER", "mock").lower()
    openai_api_key: str = _clean("OPENAI_API_KEY")
    openai_base_url: str = _clean(
        "OPENAI_BASE_URL", "https://api.openai.com/v1"
    ).rstrip("/")
    embedding_model: str = _clean("EMBEDDING_MODEL", "text-embedding-3-small")
    embedding_dim: int = int(_clean("EMBEDDING_DIM", "1536") or "1536")


settings = Settings()
