from app.chunking import chunk_segments
from app.embeddings import mock_embedding
from app.parsers import ParsedSegment, is_low_density_page, parse_document


def test_chunk_segments_preserves_page_boundaries():
    segments = [
        ParsedSegment(text=("Alpha sentence. " * 120).strip(), page_number=1, section_title=None),
        ParsedSegment(text="Beta short page two.", page_number=2, section_title=None),
    ]
    chunks = chunk_segments(segments, target_tokens=150, overlap_tokens=30)

    assert len(chunks) >= 3
    page_1_chunks = [c for c in chunks if c.page_number == 1]
    page_2_chunks = [c for c in chunks if c.page_number == 2]
    assert len(page_1_chunks) >= 2
    assert len(page_2_chunks) == 1
    assert "Beta" in page_2_chunks[0].content
    assert all("Beta" not in c.content for c in page_1_chunks)


def test_parse_markdown_extracts_sections():
    md = b"# Intro\nWelcome to the guide.\n\n# Security\nUse Argon2id and RLS."
    segments, page_count = parse_document(md, "text/markdown", "guide.md")

    assert page_count is None
    assert len(segments) == 2
    assert segments[0].section_title == "Intro"
    assert segments[1].section_title == "Security"
    assert "Argon2id" in segments[1].text


def test_mock_embedding_is_deterministic_and_normalized():
    v1 = mock_embedding("quarterly revenue report", dim=128)
    v2 = mock_embedding("quarterly revenue report", dim=128)
    assert v1 == v2
    assert len(v1) == 128
    norm = sum(x * x for x in v1) ** 0.5
    assert abs(norm - 1.0) < 1e-4


def test_low_density_page_detection():
    assert is_low_density_page("   \n  ") is True
    assert is_low_density_page("Page 1") is True
    assert is_low_density_page("This page contains plenty of real extracted text for indexing.") is False
