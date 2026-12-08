"""Reading every kind of submission before it is marked.

- Typed PDFs: text layer, page by page.
- Word files: paragraphs and tables in order.
- Scanned PDFs and photos: each page is cleaned up first (grey scale, contrast,
  deskew, denoise, adaptive threshold), then read with Tesseract OCR.
- Handwriting: when Tesseract is unsure (low word confidence), the page is cut
  into text lines and read with TrOCR, a transformer trained on handwritten
  lines (microsoft/trocr-base-handwritten, or a fine-tuned copy from htr.py).

Every page reports how it was read and how confident the reader was, so the
marking step can lean towards the student where a page was hard to read and the
teacher sees which pages to check by eye.
"""
from __future__ import annotations

import io
import re
from dataclasses import asdict, dataclass, field
from functools import lru_cache
from pathlib import Path

import numpy as np

MIN_TEXT_WORDS = 15          # fewer words than this on a PDF page means it is a scan
HANDWRITING_CONFIDENCE = 62  # mean Tesseract word confidence below this: try the handwriting reader


@dataclass
class Page:
    number: int
    method: str          # text | docx | ocr | handwriting
    text: str
    confidence: float    # 0..1
    words: int = 0


@dataclass
class Document:
    pages: list[Page] = field(default_factory=list)

    @property
    def text(self) -> str:
        return "\n\n".join(p.text for p in self.pages if p.text.strip())

    @property
    def confidence(self) -> float:
        w = [max(p.words, 1) for p in self.pages]
        return float(np.average([p.confidence for p in self.pages], weights=w)) if self.pages else 0.0

    @property
    def legibility(self) -> str:
        methods = {p.method for p in self.pages}
        if methods <= {"text", "docx"}:
            return "typed"
        c = self.confidence
        if c < 0.55:
            return "unreadable"
        if c < 0.8:
            return "hard to read"
        return "clear handwriting" if "handwriting" in methods else "clear scan"

    def summary(self) -> dict:
        return {"legibility": self.legibility, "confidence": round(self.confidence, 3),
                "pages": [{k: v for k, v in asdict(p).items() if k != "text"} for p in self.pages]}


# ---------------------------------------------------------------- image clean-up

def preprocess(img: np.ndarray) -> np.ndarray:
    """Grey scale, remove noise and uneven lighting, straighten, and binarise a photographed or scanned page."""
    import cv2

    g = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY) if img.ndim == 3 else img
    h, w = g.shape
    if max(h, w) < 1600:  # small phone photos read better when upscaled
        s = 1600 / max(h, w)
        g = cv2.resize(g, None, fx=s, fy=s, interpolation=cv2.INTER_CUBIC)
    g = cv2.fastNlMeansDenoising(g, h=15, templateWindowSize=7, searchWindowSize=21)
    # divide out the background (shadows, a phone's uneven lighting)
    bg = cv2.medianBlur(cv2.dilate(g, np.ones((7, 7), np.uint8)), 31)
    g = cv2.normalize(255 - cv2.absdiff(g, bg), None, 0, 255, cv2.NORM_MINMAX)
    g = deskew(g)
    binary = cv2.threshold(g, 0, 255, cv2.THRESH_BINARY | cv2.THRESH_OTSU)[1]
    # drop specks: dark blobs of a few pixels are noise, not ink
    n, labels, stats, _ = cv2.connectedComponentsWithStats(255 - binary, connectivity=8)
    small = np.where(stats[1:, cv2.CC_STAT_AREA] < 12)[0] + 1
    if len(small):
        binary[np.isin(labels, small)] = 255
    return binary


def deskew(g: np.ndarray) -> np.ndarray:
    import cv2

    inv = cv2.threshold(g, 0, 255, cv2.THRESH_BINARY_INV | cv2.THRESH_OTSU)[1]
    pts = cv2.findNonZero(inv)
    if pts is None or len(pts) < 50:
        return g
    angle = cv2.minAreaRect(pts)[-1]
    angle = angle - 90 if angle > 45 else angle
    if abs(angle) < 0.3 or abs(angle) > 15:
        return g
    h, w = g.shape
    m = cv2.getRotationMatrix2D((w / 2, h / 2), angle, 1.0)
    return cv2.warpAffine(g, m, (w, h), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)


def text_lines(binary: np.ndarray, min_height: int = 12) -> list[tuple[int, int]]:
    """Rows of a binarised page that contain ink, as (top, bottom) pairs: one per handwritten line."""
    ink = (binary < 128).sum(axis=1)
    on = ink > max(3, 0.01 * binary.shape[1])
    lines, start = [], None
    for y, v in enumerate(on):
        if v and start is None:
            start = y
        elif not v and start is not None:
            if y - start >= min_height:
                lines.append((max(0, start - 4), min(len(on), y + 4)))
            start = None
    if start is not None and len(on) - start >= min_height:
        lines.append((start, len(on)))
    return lines


# ---------------------------------------------------------------- readers

def tesseract(binary: np.ndarray) -> tuple[str, float, int]:
    import os
    import shutil

    import pytesseract

    windows = r"C:\Program Files\Tesseract-OCR\tesseract.exe"
    if not shutil.which("tesseract") and os.path.exists(windows):
        pytesseract.pytesseract.tesseract_cmd = windows

    d = pytesseract.image_to_data(binary, lang="eng", config="--oem 1 --psm 6", output_type=pytesseract.Output.DICT)
    words = [(w, float(c)) for w, c in zip(d["text"], d["conf"]) if w.strip() and float(c) >= 0]
    if not words:
        return "", 0.0, 0
    text = pytesseract.image_to_string(binary, lang="eng", config="--oem 1 --psm 6")
    return text.strip(), sum(c for _, c in words) / len(words), len(words)


@lru_cache(maxsize=1)
def _trocr(model_dir: str | None):
    import torch
    from transformers import TrOCRProcessor, VisionEncoderDecoderModel

    name = model_dir or "microsoft/trocr-base-handwritten"
    proc = TrOCRProcessor.from_pretrained(name)
    model = VisionEncoderDecoderModel.from_pretrained(name).eval()
    dev = "cuda" if torch.cuda.is_available() else "cpu"
    return proc, model.to(dev), dev


def handwriting(gray: np.ndarray, binary: np.ndarray, model_dir: str | None = None) -> tuple[str, float, int]:
    """Read a handwritten page line by line with TrOCR. Confidence is the mean token probability."""
    import torch
    from PIL import Image

    proc, model, dev = _trocr(model_dir)
    lines, probs = [], []
    for top, bottom in text_lines(binary):
        crop = Image.fromarray(gray[top:bottom]).convert("RGB")
        px = proc(images=crop, return_tensors="pt").pixel_values.to(dev)
        with torch.no_grad():
            out = model.generate(px, max_new_tokens=96, output_scores=True, return_dict_in_generate=True)
        text = proc.batch_decode(out.sequences, skip_special_tokens=True)[0].strip()
        if out.scores:
            p = torch.stack([s.softmax(-1).max(-1).values for s in out.scores]).mean().item()
            probs.append(p)
        if text:
            lines.append(text)
    text = "\n".join(lines)
    return text, (float(np.mean(probs)) if probs else 0.0), len(text.split())


def read_image(img: np.ndarray, number: int = 1, handwriting_model: str | None = None) -> Page:
    import cv2

    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY) if img.ndim == 3 else img
    binary = preprocess(img)
    try:
        text, conf, n = tesseract(binary)
    except Exception:  # Tesseract not installed: go straight to the handwriting reader
        text, conf, n = "", 0.0, 0
    page = Page(number, "ocr", text, conf / 100, n)
    if conf < HANDWRITING_CONFIDENCE:
        try:
            g = gray if gray.shape == binary.shape else cv2.resize(gray, (binary.shape[1], binary.shape[0]))
            htext, hconf, hn = handwriting(g, binary, handwriting_model)
            if hn and hconf > page.confidence:
                page = Page(number, "handwriting", htext, hconf, hn)
        except Exception:
            pass  # no TrOCR available; keep the Tesseract reading and its low confidence
    return page


def read_pdf(data: bytes, handwriting_model: str | None = None, max_pages: int = 40) -> Document:
    import cv2
    import fitz

    doc, pages = fitz.open(stream=data, filetype="pdf"), []
    for i, page in enumerate(doc):
        if i >= max_pages:
            break
        text = page.get_text("text").strip()
        if len(text.split()) >= MIN_TEXT_WORDS:
            pages.append(Page(i + 1, "text", text, 1.0, len(text.split())))
            continue
        pix = page.get_pixmap(dpi=300)
        img = np.frombuffer(pix.samples, np.uint8).reshape(pix.height, pix.width, pix.n)
        img = cv2.cvtColor(img, cv2.COLOR_RGBA2BGR if pix.n == 4 else cv2.COLOR_RGB2BGR) if pix.n >= 3 else img
        pages.append(read_image(img, i + 1, handwriting_model))
    return Document(pages)


def read_docx(data: bytes) -> Document:
    import docx

    d = docx.Document(io.BytesIO(data))
    parts = [p.text for p in d.paragraphs if p.text.strip()]
    for t in d.tables:
        for row in t.rows:
            parts.append(" | ".join(c.text.strip() for c in row.cells))
    text = "\n".join(parts)
    return Document([Page(1, "docx", text, 1.0, len(text.split()))])


def read(data: bytes, filename: str, handwriting_model: str | None = None) -> Document:
    ext = Path(filename).suffix.lower().lstrip(".")
    if ext == "pdf":
        return read_pdf(data, handwriting_model)
    if ext == "docx":
        return read_docx(data)
    if ext in ("png", "jpg", "jpeg", "webp", "bmp", "tif", "tiff"):
        import cv2

        img = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
        if img is None:
            raise ValueError("The image could not be opened.")
        return Document([read_image(img, 1, handwriting_model)])
    text = data.decode("utf-8", errors="replace")
    return Document([Page(1, "text", text, 1.0, len(text.split()))])


def clean(text: str) -> str:
    text = re.sub(r"-\n(\w)", r"\1", text)  # words split across lines
    return re.sub(r"[ \t]+", " ", text).strip()
