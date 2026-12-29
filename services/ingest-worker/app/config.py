import os


class Settings:
    database_url: str = os.getenv(
        "DATABASE_URL",
        "postgresql://app_user:app_password@localhost:5432/knowledge_saas",
    )
    redis_url: str = os.getenv("REDIS_URL", "redis://localhost:6379")
    stream_key: str = os.getenv("INGEST_STREAM_KEY", "ingest:documents")
    consumer_group: str = os.getenv("INGEST_CONSUMER_GROUP", "ingest-workers")
    consumer_name: str = os.getenv("INGEST_CONSUMER_NAME", f"worker-{os.getpid()}")
    dlq_key: str = os.getenv("INGEST_DLQ_KEY", "ingest:dlq")
    max_attempts: int = int(os.getenv("INGEST_MAX_ATTEMPTS", "3"))
    block_ms: int = int(os.getenv("INGEST_BLOCK_MS", "2000"))
    reclaim_interval_s: float = float(os.getenv("INGEST_RECLAIM_INTERVAL_S", "30"))

    s3_endpoint: str | None = os.getenv("S3_ENDPOINT") or None
    s3_region: str = os.getenv("S3_REGION", "us-east-1")
    s3_bucket: str = os.getenv("S3_BUCKET", "knowledge-docs")
    s3_access_key: str = os.getenv("S3_ACCESS_KEY_ID", "minioadmin")
    s3_secret_key: str = os.getenv("S3_SECRET_ACCESS_KEY", "minioadmin")
    s3_force_path_style: bool = os.getenv("S3_FORCE_PATH_STYLE", "true").lower() in ("true", "1", "yes")

    llm_provider: str = os.getenv("LLM_PROVIDER", "mock").lower()
    openai_api_key: str = os.getenv("OPENAI_API_KEY", "")
    openai_base_url: str = os.getenv(
        "OPENAI_BASE_URL", "https://api.openai.com/v1"
    ).rstrip("/")
    embedding_model: str = os.getenv("EMBEDDING_MODEL", "text-embedding-3-small")
    embedding_dim: int = int(os.getenv("EMBEDDING_DIM", "1536"))


settings = Settings()
