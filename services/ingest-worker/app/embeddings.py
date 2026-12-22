"""Embedding client with OpenAI-compatible HTTP batching + deterministic mock mode."""

import hashlib
import math
import re
import struct
from app.config import settings

_TOKEN_RE = re.compile(r"[a-z0-9]+")


def mock_embedding(text: str, dim: int = 1536) -> list[float]:
    """
    Deterministic unit vector mirroring apps/api/src/llm/llm.service.ts so local
    mock-mode cosine similarity search works end-to-end without API keys.
    """
    vec = [0.0] * dim
    tokens = _TOKEN_RE.findall(text.lower()) or ["empty"]
    for token in tokens:
        digest = hashlib.sha256(token.encode("utf-8")).digest()
        idx = struct.unpack(">H", digest[:2])[0] % dim
        sign = 1.0 if (digest[2] & 1) == 0 else -1.0
        vec[idx] += sign * (1.0 + digest[3] / 255.0)
    norm = math.sqrt(sum(v * v for v in vec)) or 1.0
    return [round(v / norm, 6) for v in vec]


def embed_texts(texts: list[str], batch_size: int = 64) -> tuple[list[list[float]], str, int]:
    """Returns (vectors, model_name, total_tokens)."""
    if not texts:
        return [], "mock-embed", 0

    if settings.llm_provider == "mock" or not settings.openai_api_key:
        vectors = [mock_embedding(t, settings.embedding_dim) for t in texts]
        total_tokens = sum(max(1, math.ceil(len(t) / 4)) for t in texts)
        return vectors, "mock-embed", total_tokens

    import httpx

    all_vectors: list[list[float]] = []
    total_tokens = 0
    headers = {
        "Authorization": f"Bearer {settings.openai_api_key}",
        "Content-Type": "application/json",
    }

    with httpx.Client(timeout=60.0) as client:
        for i in range(0, len(texts), batch_size):
            batch = texts[i : i + batch_size]
            resp = client.post(
                f"{settings.openai_base_url}/embeddings",
                headers=headers,
                json={"model": settings.embedding_model, "input": batch},
            )
            resp.raise_for_status()
            payload = resp.json()
            ordered = sorted(payload["data"], key=lambda item: item["index"])
            all_vectors.extend(item["embedding"] for item in ordered)
            usage = payload.get("usage", {})
            total_tokens += int(usage.get("total_tokens") or usage.get("prompt_tokens") or 0)

    return all_vectors, settings.embedding_model, total_tokens
