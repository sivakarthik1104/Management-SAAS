"""Page- and section-aware parsers for PDF, DOCX (with tables), and plain text / Markdown."""

from dataclasses import dataclass
from io import BytesIO
import logging
import re

log = logging.getLogger("ingest-worker.parsers")


@dataclass(frozen=True)
class ParsedSegment:
    text: str
    page_number: int | None
    section_title: str | None


def is_low_density_page(text: str, min_chars: int = 40) -> bool:
    """Returns True when a PDF page likely needs OCR (image/scan-only page)."""
    return len(re.sub(r"\s+", "", text or "")) < min_chars


def _try_ocr_pdf_page(page) -> str:
    """Optional OCR fallback using pytesseract + Pillow when installed."""
    try:
        import pytesseract
        from PIL import Image

        pix = page.get_pixmap(dpi=200)
        img = Image.open(BytesIO(pix.tobytes("png")))
        return (pytesseract.image_to_string(img) or "").strip()
    except Exception:
        return ""


def parse_document(
    data: bytes, mime_type: str, file_name: str
) -> tuple[list[ParsedSegment], int | None]:
    """Returns (segments, page_count)."""
    lower_name = file_name.lower()

    if mime_type == "application/pdf" or lower_name.endswith(".pdf"):
        return _parse_pdf(data)
    if (
        mime_type
        == "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        or lower_name.endswith(".docx")
    ):
        return _parse_docx(data)
    return _parse_text(data)


def _parse_pdf(data: bytes) -> tuple[list[ParsedSegment], int]:
    import fitz  # PyMuPDF

    segments: list[ParsedSegment] = []
    ocr_pages = 0
    with fitz.open(stream=data, filetype="pdf") as doc:
        page_count = len(doc)
        for idx, page in enumerate(doc, start=1):
            text = (page.get_text("text") or "").strip()
            if is_low_density_page(text):
                ocr_text = _try_ocr_pdf_page(page)
                if ocr_text:
                    text = ocr_text
                    ocr_pages += 1
            if text:
                segments.append(
                    ParsedSegment(text=text, page_number=idx, section_title=None)
                )
    if ocr_pages:
        log.info("Extracted text via OCR fallback for %d page(s).", ocr_pages)
    return segments, page_count


def _format_docx_table(table) -> str:
    rows: list[str] = []
    for row in table.rows:
        cells = [re.sub(r"\s+", " ", (c.text or "").strip()) for c in row.cells]
        if any(cells):
            rows.append(" | ".join(cells))
    return "\n".join(rows)


def _parse_docx(data: bytes) -> tuple[list[ParsedSegment], None]:
    from docx import Document

    doc = Document(BytesIO(data))
    segments: list[ParsedSegment] = []
    current_section: str | None = None
    buffer: list[str] = []

    def flush() -> None:
        if buffer:
            joined = "\n".join(buffer).strip()
            if joined:
                segments.append(
                    ParsedSegment(
                        text=joined, page_number=None, section_title=current_section
                    )
                )
            buffer.clear()

    for para in doc.paragraphs:
        text = (para.text or "").strip()
        if not text:
            continue
        style_name = (para.style.name if para.style else "") or ""
        if style_name.lower().startswith("heading"):
            flush()
            current_section = text[:160]
        else:
            buffer.append(text)
    flush()

    # Preserve table data as dedicated searchable segments.
    for t_idx, table in enumerate(doc.tables, start=1):
        formatted = _format_docx_table(table)
        if formatted:
            segments.append(
                ParsedSegment(
                    text=formatted,
                    page_number=None,
                    section_title=f"Table {t_idx}",
                )
            )

    return segments, None


def _parse_text(data: bytes) -> tuple[list[ParsedSegment], None]:
    text = data.decode("utf-8", errors="replace").replace("\r\n", "\n")
    segments: list[ParsedSegment] = []
    current_section: str | None = None
    buffer: list[str] = []

    def flush() -> None:
        if buffer:
            joined = "\n".join(buffer).strip()
            if joined:
                segments.append(
                    ParsedSegment(
                        text=joined, page_number=None, section_title=current_section
                    )
                )
            buffer.clear()

    heading_re = re.compile(r"^#{1,6}\s+(.+)$")
    for line in text.split("\n"):
        m = heading_re.match(line.strip())
        if m:
            flush()
            current_section = m.group(1).strip()[:160]
        else:
            buffer.append(line)
    flush()

    if not segments and text.strip():
        segments.append(
            ParsedSegment(text=text.strip(), page_number=None, section_title=None)
        )
    return segments, None
