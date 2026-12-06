"""Upload validation, hashing and text extraction.

Files are checked by their actual content (magic bytes / parsing), not just by
extension: empty, corrupted, mismatched or unsupported files are rejected with
a clear reason before a receipt is issued.
"""
import hashlib
import io
import re
import zipfile
from dataclasses import dataclass
from pathlib import Path

DEFAULT_TYPES = ["pdf", "docx", "pptx", "xlsx", "zip", "txt", "md", "py", "java", "c", "cpp", "js", "ts", "sql",
                 "ipynb", "png", "jpg", "jpeg", "mp4"]
TEXT_TYPES = {"txt", "md", "py", "java", "c", "cpp", "h", "js", "ts", "sql", "csv", "html", "css", "ipynb", "json", "r", "go", "rs"}
OOXML = {"docx", "pptx", "xlsx"}
MIME = {"pdf": "application/pdf", "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "zip": "application/zip",
        "png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "mp4": "video/mp4"}
OOXML_MARKER = {"docx": "word/document.xml", "pptx": "ppt/presentation.xml", "xlsx": "xl/workbook.xml"}


class FileRejected(Exception):
    pass


@dataclass
class Inspected:
    ext: str
    content_type: str
    sha256: str
    size: int
    page_count: int | None
    text: str | None
    word_count: int | None


def safe_name(name: str) -> str:
    name = Path(name or "file").name
    name = re.sub(r"[^A-Za-z0-9._ -]+", "_", name).strip(" .") or "file"
    return name[:150]


def extension_of(name: str) -> str:
    return Path(name).suffix.lower().lstrip(".")


def inspect(data: bytes, filename: str, allowed: list[str], max_mb: int) -> Inspected:
    ext = extension_of(filename)
    allowed = [x.lower().lstrip(".") for x in (allowed or DEFAULT_TYPES)]
    if not ext:
        raise FileRejected("The file has no extension, so its type cannot be checked.")
    if ext not in allowed:
        raise FileRejected(f".{ext} files are not accepted for this assignment. Allowed: {', '.join('.' + a for a in allowed)}.")
    size = len(data)
    if size == 0:
        raise FileRejected("The file is empty (0 bytes).")
    if size > max_mb * 1024 * 1024:
        raise FileRejected(f"The file is {size / 1048576:.1f} MB; the limit is {max_mb} MB.")

    page_count = None
    text = None

    if ext == "pdf":
        if not data.startswith(b"%PDF"):
            raise FileRejected("This file is named .pdf but is not a PDF.")
        try:
            from pypdf import PdfReader
            reader = PdfReader(io.BytesIO(data))
            if reader.is_encrypted:
                raise FileRejected("The PDF is password-protected. Remove the password and upload again.")
            page_count = len(reader.pages)
            text = "\n".join((p.extract_text() or "") for p in reader.pages[:200])
        except FileRejected:
            raise
        except Exception:
            raise FileRejected("The PDF appears to be corrupted and cannot be opened.")
        if page_count == 0:
            raise FileRejected("The PDF has no pages.")
    elif ext in OOXML or ext == "zip":
        if not data.startswith(b"PK\x03\x04"):
            raise FileRejected(f"This file is named .{ext} but its contents do not match.")
        try:
            with zipfile.ZipFile(io.BytesIO(data)) as zf:
                bad = zf.testzip()
                if bad:
                    raise FileRejected(f"The archive is corrupted (damaged entry: {bad}).")
                names = zf.namelist()
                if ext in OOXML and OOXML_MARKER[ext] not in names:
                    raise FileRejected(f"This is not a valid .{ext} file.")
                if ext == "zip":
                    if not names:
                        raise FileRejected("The ZIP archive is empty.")
                    total = sum(i.file_size for i in zf.infolist())
                    if total > 1024 * 1024 * 1024:
                        raise FileRejected("The ZIP expands to more than 1 GB, which is not allowed.")
        except FileRejected:
            raise
        except zipfile.BadZipFile:
            raise FileRejected(f"The .{ext} file is corrupted and cannot be opened.")
        if ext == "docx":
            text = _docx_text(data)
        elif ext == "pptx":
            text, page_count = _pptx_text(data)
    elif ext in ("png",):
        if not data.startswith(b"\x89PNG\r\n\x1a\n"):
            raise FileRejected("This file is named .png but is not a PNG image.")
    elif ext in ("jpg", "jpeg"):
        if not data.startswith(b"\xff\xd8\xff"):
            raise FileRejected("This file is named .jpg but is not a JPEG image.")
    elif ext == "mp4":
        if data[4:8] != b"ftyp":
            raise FileRejected("This file is named .mp4 but is not an MP4 video.")
    elif ext in TEXT_TYPES:
        try:
            text = data.decode("utf-8")
        except UnicodeDecodeError:
            raise FileRejected("The file is not valid UTF-8 text.")
        if not text.strip():
            raise FileRejected("The file contains only whitespace.")
    else:
        if b"\x00" in data[:1024] and ext not in allowed:
            raise FileRejected("Unsupported binary file.")

    words = len(re.findall(r"\w+", text)) if text else None
    if ext in ("pdf", "docx") and (not text or not text.strip()):
        words = 0  # scanned / image-only document; still accepted
    return Inspected(ext, MIME.get(ext, "text/plain" if ext in TEXT_TYPES else "application/octet-stream"),
                     hashlib.sha256(data).hexdigest(), size, page_count, (text or None) and text[:500_000], words)


def _docx_text(data: bytes) -> str:
    try:
        import docx
        d = docx.Document(io.BytesIO(data))
        return "\n".join(p.text for p in d.paragraphs)
    except Exception:
        raise FileRejected("The .docx file is corrupted and cannot be opened.")


def _pptx_text(data: bytes) -> tuple[str, int]:
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        slides = sorted(n for n in zf.namelist() if re.match(r"ppt/slides/slide\d+\.xml$", n))
        texts = [" ".join(re.findall(r"<a:t>([^<]*)</a:t>", zf.read(s).decode("utf-8", "ignore"))) for s in slides]
    return "\n".join(texts), len(slides)
