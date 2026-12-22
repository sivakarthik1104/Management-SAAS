"""Token-aware, page-preserving recursive chunker."""

from dataclasses import dataclass
import math
from app.parsers import ParsedSegment


@dataclass(frozen=True)
class Chunk:
    chunk_index: int
    page_number: int | None
    page_end: int | None
    section_title: str | None
    char_start: int
    char_end: int
    content: str
    token_count: int


def estimate_tokens(text: str) -> int:
    """Fast heuristic (~4 chars/token) matching OpenAI English tokenization closely."""
    if not text:
        return 0
    return max(1, math.ceil(len(text) / 4))


def chunk_segments(
    segments: list[ParsedSegment],
    target_tokens: int = 550,
    overlap_tokens: int = 80,
) -> list[Chunk]:
    """
    Splits segments into overlapping chunks WITHOUT crossing page or section boundaries,
    keeping citation provenance (page_number / section_title) strictly accurate.
    """
    max_chars = max(200, target_tokens * 4)
    overlap_chars = max(0, min(overlap_tokens * 4, max_chars // 3))

    chunks: list[Chunk] = []
    chunk_idx = 0

    for seg in segments:
        raw = seg.text.strip()
        if not raw:
            continue

        start = 0
        length = len(raw)
        while start < length:
            end = min(start + max_chars, length)
            if end < length:
                # Prefer paragraph boundary, then sentence/newline, then space.
                split_at = raw.rfind("\n\n", start + max_chars // 2, end)
                if split_at == -1:
                    split_at = raw.rfind(". ", start + max_chars // 2, end)
                    if split_at != -1:
                        split_at += 1
                if split_at == -1:
                    split_at = raw.rfind(" ", start + max_chars // 2, end)
                if split_at != -1 and split_at > start:
                    end = split_at

            piece = raw[start:end].strip()
            if piece:
                chunks.append(
                    Chunk(
                        chunk_index=chunk_idx,
                        page_number=seg.page_number,
                        page_end=seg.page_number,
                        section_title=seg.section_title,
                        char_start=start,
                        char_end=end,
                        content=piece,
                        token_count=estimate_tokens(piece),
                    )
                )
                chunk_idx += 1

            if end >= length:
                break
            next_start = max(start + 1, end - overlap_chars)
            start = next_start

    return chunks
