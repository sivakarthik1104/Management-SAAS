"""Standalone RAG retrieval evaluation harness (Recall@k & citation provenance)."""

import math
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.chunking import chunk_segments
from app.embeddings import mock_embedding
from app.parsers import ParsedSegment

SAMPLE_SEGMENTS = [
    ParsedSegment(
        text="Q3 total revenue reached 48.2 million dollars, growing 24% year over year driven by enterprise renewals.",
        page_number=12,
        section_title="Revenue",
    ),
    ParsedSegment(
        text="Employees may work remotely up to 3 days per week with manager approval and core hours 10am to 4pm.",
        page_number=4,
        section_title="Remote Work",
    ),
    ParsedSegment(
        text="All tenant data is isolated via PostgreSQL Row-Level Security using SET LOCAL app.org_id inside each transaction.",
        page_number=7,
        section_title="Security",
    ),
    ParsedSegment(
        text="Document ingestion retries failed jobs up to 3 times with exponential backoff before routing to ingest:dlq.",
        page_number=19,
        section_title="Pipeline Reliability",
    ),
]

EVAL_CASES = [
    {"question": "What was Q3 revenue growth?", "expected_page": 12},
    {"question": "How many days per week can employees work remotely?", "expected_page": 4},
    {"question": "How is tenant data isolated in PostgreSQL?", "expected_page": 7},
    {"question": "How many times does ingestion retry failed jobs?", "expected_page": 19},
]


def _cosine(a: list[float], b: list[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b))
    na = math.sqrt(sum(x * x for x in a)) or 1.0
    nb = math.sqrt(sum(y * y for y in b)) or 1.0
    return dot / (na * nb)


def _keyword_score(query: str, text: str) -> int:
    q_terms = set(re.findall(r"[a-z0-9]+", query.lower()))
    d_terms = set(re.findall(r"[a-z0-9]+", text.lower()))
    return len(q_terms & d_terms)


def run_eval(top_k: int = 2) -> int:
    chunks = chunk_segments(SAMPLE_SEGMENTS)
    chunk_vecs = [mock_embedding(c.content, dim=512) for c in chunks]

    hits = 0
    for case in EVAL_CASES:
        qv = mock_embedding(case["question"], dim=512)
        vec_order = sorted(
            range(len(chunks)), key=lambda i: _cosine(qv, chunk_vecs[i]), reverse=True
        )
        kw_order = sorted(
            range(len(chunks)),
            key=lambda i: _keyword_score(case["question"], chunks[i].content),
            reverse=True,
        )

        # Reciprocal Rank Fusion (k = 60) matching apps/api/src/modules/rag/rag.service.ts
        rrf: dict[int, float] = {}
        for rnk, idx in enumerate(vec_order, start=1):
            rrf[idx] = rrf.get(idx, 0.0) + 1.0 / (60 + rnk)
        for rnk, idx in enumerate(kw_order, start=1):
            rrf[idx] = rrf.get(idx, 0.0) + 1.0 / (60 + rnk)

        top = sorted(rrf.keys(), key=lambda i: rrf[i], reverse=True)[:top_k]
        pages = [chunks[i].page_number for i in top]
        ok = case["expected_page"] in pages
        hits += int(ok)
        print(
            f"[{'PASS' if ok else 'MISS'}] expected p.{case['expected_page']} | retrieved={pages} | {case['question']}"
        )

    recall = hits / len(EVAL_CASES)
    print(f"\nRecall@{top_k}: {hits}/{len(EVAL_CASES)} ({recall * 100:.1f}%)")
    return 0 if hits == len(EVAL_CASES) else 1


if __name__ == "__main__":
    raise SystemExit(run_eval())
