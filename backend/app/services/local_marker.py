"""The marking model trained on this machine (see ml/ and the VS Code task "Train marking model").

It runs fully offline. The backend uses it:
- on its own when no Gemini or Claude key is set (or AI_PROVIDER=local), and
- as a second check next to Gemini or Claude, so a single AI's harsh reading
  doesn't cost a student marks without the teacher being told.

The ml package and its libraries (scikit-learn, and optionally PyTorch) are only
needed when a trained model exists; without them this module reports the model
as unavailable and everything else keeps working.
"""
from __future__ import annotations

import json
import sys
import threading
from pathlib import Path

from app.core.config import get_settings

_lock = threading.Lock()
_cache: dict = {"key": None, "grader": None, "error": None}


def _folder() -> Path:
    return Path(get_settings().local_model_dir)


def info() -> dict | None:
    """What the teacher sees about the local model: version, when trained, and how close it was to human marks."""
    s = get_settings()
    meta = _folder() / "meta.json"
    if not s.local_model_enabled or not meta.exists():
        return None
    m = json.loads(meta.read_text())
    mod = (m.get("test", {}).get("styles", {}) or {}).get("moderate", {})
    return {"version": m.get("version"), "trained_at": m.get("trained_at"), "answers": m.get("train_answers"),
            "transformer": bool(m.get("cross_base")), "mae": mod.get("mae"), "qwk": mod.get("qwk"),
            "harsh_rate": mod.get("harsh_rate"), "loaded": _cache["grader"] is not None, "error": _cache["error"]}


def grader():
    """The loaded model, reloaded automatically after it is retrained."""
    if not get_settings().local_model_enabled:
        return None
    folder = _folder()
    meta = folder / "meta.json"
    if not meta.exists():
        return None
    key = (str(folder), meta.stat().st_mtime)
    with _lock:
        if _cache["key"] != key:
            _cache.update(key=key, grader=None, error=None)
            try:
                ml = str(Path(__file__).resolve().parents[3] / "ml")
                if ml not in sys.path:
                    sys.path.insert(0, ml)
                from gradesense_ml.grader import LocalGrader
                _cache["grader"] = LocalGrader(folder)
            except Exception as exc:  # missing libraries or a half-written model: report it, don't crash marking
                _cache["error"] = f"{type(exc).__name__}: {exc}"
        return _cache["grader"]


def available() -> bool:
    """Whether a trained model is there to use. Cheap: it never loads the model, so pages can ask freely."""
    s = get_settings()
    return bool(s.local_model_enabled and (_folder() / "meta.json").exists() and not _cache["error"])


def warm() -> None:
    """Load the model once, at startup and on the main thread.

    Loading PyTorch and the transformer from a request's worker thread can hang on Windows,
    and would make the first teacher who opens a page wait for it; so it happens here instead.
    """
    if not (get_settings().local_model_enabled and (_folder() / "meta.json").exists()):
        return
    if threading.current_thread() is not threading.main_thread():
        # e.g. the test client, which starts the app on a worker thread: loading PyTorch there can hang on Windows
        return
    import logging
    import time
    log = logging.getLogger("academia360")
    t0 = time.perf_counter()
    log.info("Loading the local marking model...")
    g = grader()
    if g is None:
        log.warning("Local marking model not loaded: %s", _cache["error"])
    else:
        log.info("Local marking model ready in %.1fs", time.perf_counter() - t0)


def read_submission(data: bytes | None, filename: str, extracted_text: str) -> tuple[str, float, str]:
    """Text to mark, how confidently it was read (0..1) and a legibility label. Scans and photos go through OCR."""
    if extracted_text and len(extracted_text.split()) >= 30:
        return extracted_text, 1.0, "typed"
    if not data:
        return extracted_text or "", 1.0 if extracted_text else 0.0, "typed" if extracted_text else "unreadable"
    try:
        from gradesense_ml import reader
        doc = reader.read(data, filename, handwriting_model=_htr_model())
        text = reader.clean(doc.text)
        if len(text.split()) > len((extracted_text or "").split()):
            return text, doc.confidence, doc.legibility
    except Exception:
        pass
    return extracted_text or "", 0.5 if extracted_text else 0.0, "hard to read" if extracted_text else "unreadable"


def _htr_model() -> str | None:
    p = _folder() / "htr"
    return str(p) if (p / "config.json").exists() else None


def mark(title: str, description: str, criteria: list[dict], text: str, data: bytes | None, filename: str,
         style: str = "moderate") -> dict:
    g = grader()
    if g is None:
        raise RuntimeError(f"The local marking model couldn't be loaded: {_cache['error']}" if _cache["error"]
                           else "The local marking model isn't trained yet.")
    body, confidence, legibility = read_submission(data, filename, text)
    if len(body.split()) < 5:
        raise ValueError("Nothing readable could be found in this submission.")
    out = g.grade(title, description, criteria, body, reading_confidence=confidence, style=style)
    out.update(legibility=legibility, reading_confidence=round(confidence, 3), read_text=body[:20000])
    return out
