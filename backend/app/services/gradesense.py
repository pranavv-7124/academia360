"""GradeSense AI: rubric-grounded marking of written work (typed, PDF, Word, scanned or handwritten).

How it marks:
- Typed text (txt, code, Word, digital PDF) is sent as text.
- PDFs and images are ALSO sent as the original file, so the model can read
  scanned and handwritten pages, diagrams and tables.
- Every criterion gets a score, quoted evidence, reasoning and missing concepts.
  Quotes are checked against the extracted text; when a page was read from an
  image there is no text to check against, so the quote is marked "read from image".

Marks are suggestions. They are saved as drafts that a teacher reviews and
releases; nothing is published by the AI on its own.

Providers: Gemini (default, AI_PROVIDER=gemini, GEMINI_API_KEY) or Claude
(AI_PROVIDER=anthropic, ANTHROPIC_API_KEY). Without a key the feature reports
that it is not configured instead of producing fake marks.
"""
import base64
import json
import re
from decimal import Decimal

import httpx

from app.core.config import get_settings

GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
ANTHROPIC_URL = "https://api.anthropic.com/v1/messages"
FILE_TYPES = {"application/pdf", "image/png", "image/jpeg"}
MAX_INLINE_BYTES = 15 * 1024 * 1024


class AIUnavailable(Exception):
    pass


def provider() -> str | None:
    s = get_settings()
    if s.ai_provider == "anthropic" and s.anthropic_api_key:
        return "anthropic"
    if s.ai_provider == "gemini" and s.gemini_api_key:
        return "gemini"
    if s.gemini_api_key:
        return "gemini"
    if s.anthropic_api_key:
        return "anthropic"
    return None


def is_configured() -> bool:
    return provider() is not None


def build_prompt(title: str, description: str, criteria: list[dict], text: str, has_file: bool) -> str:
    rubric = "\n".join(f'- id={c["id"]} | "{c["title"]}" (max {c["max_marks"]}): {c.get("description") or "no extra guidance"}'
                       for c in criteria)
    source = ("The student's file is attached; read every page, including handwriting, diagrams and tables. "
              "Extracted text (may be incomplete or empty for scanned pages) follows.") if has_file else "The student's answer follows."
    return f"""You are an experienced university examiner helping a teacher mark one student's submission.
Mark ONLY against the rubric. Be fair, strict and consistent; do not reward length or confident tone.

Assignment: {title}
Instructions given to students: {description or "(none)"}

Rubric:
{rubric}

For each criterion:
- score between 0 and its max, in steps of 0.5
- evidence: 1-2 short phrases copied EXACTLY from the submission (verbatim, under 20 words each)
- reasoning: one or two sentences
- missing: concepts or steps the answer should have had (may be empty)
Then: strengths (2-3), improvements (2-3), and feedback (3-5 sentences addressed to the student, specific and kind).
Also report "legibility": "typed", "clear handwriting", "hard to read" or "unreadable", and "confidence": "high", "medium" or "low".

Reply with only JSON in this shape:
{{"criteria":[{{"id":"...","score":0,"evidence":["..."],"reasoning":"...","missing":["..."]}}],
"strengths":["..."],"improvements":["..."],"feedback":"...","legibility":"typed","confidence":"high"}}

{source}
\"\"\"
{(text or "")[:60000]}
\"\"\""""


def _norm(s: str) -> str:
    return re.sub(r"\s+", " ", s).strip().lower()


def parse_json(raw: str) -> dict:
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        m = re.search(r"```(?:json)?\s*(.*?)```", raw, re.S)
        if m:
            return json.loads(m.group(1))
        start, end = raw.find("{"), raw.rfind("}")
        if start >= 0 and end > start:
            return json.loads(raw[start:end + 1])
        raise


def normalise(data: dict, criteria: list[dict], text: str, model: str, from_file: bool) -> dict:
    haystack = _norm(text or "")
    by_id = {c["id"]: c for c in criteria}
    out = []
    for item in data.get("criteria", []):
        c = by_id.get(str(item.get("id")))
        if not c:
            continue
        mx = Decimal(str(c["max_marks"]))
        try:
            score = Decimal(str(item.get("score", 0)))
        except Exception:
            score = Decimal(0)
        score = min(max((score * 2).to_integral_value() / 2, Decimal(0)), mx)
        quotes = [e for e in item.get("evidence", []) if isinstance(e, str) and e.strip()]
        found = [e for e in quotes if haystack and _norm(e) in haystack]
        out.append({"id": c["id"], "title": c["title"], "max": float(mx), "score": float(score),
                    "evidence": quotes[:3], "verified": bool(found) or (from_file and not haystack and bool(quotes)),
                    "read_from_image": from_file and not found and bool(quotes),
                    "reasoning": str(item.get("reasoning", ""))[:1000], "missing": [str(x) for x in item.get("missing", [])][:6]})
    missing_ids = [c for c in criteria if c["id"] not in {o["id"] for o in out}]
    if missing_ids:
        raise AIUnavailable("The AI answer skipped some rubric criteria. Try again.")
    return {"model": model, "criteria": out, "strengths": data.get("strengths", [])[:4], "improvements": data.get("improvements", [])[:4],
            "feedback": str(data.get("feedback", ""))[:3000], "legibility": data.get("legibility"), "confidence": data.get("confidence"),
            "total": float(sum(Decimal(str(c["score"])) for c in out))}


def _call_gemini(prompt: str, file: tuple[bytes, str] | None) -> tuple[str, str]:
    s = get_settings()
    parts: list[dict] = []
    if file:
        parts.append({"inline_data": {"mime_type": file[1], "data": base64.b64encode(file[0]).decode()}})
    parts.append({"text": prompt})
    body = {"contents": [{"role": "user", "parts": parts}],
            "generationConfig": {"responseMimeType": "application/json", "temperature": 0.1}}
    r = httpx.post(GEMINI_URL.format(model=s.gemini_model), json=body, timeout=120, headers={"x-goog-api-key": s.gemini_api_key})
    r.raise_for_status()
    return r.json()["candidates"][0]["content"]["parts"][0]["text"], s.gemini_model


def _call_anthropic(prompt: str, file: tuple[bytes, str] | None) -> tuple[str, str]:
    s = get_settings()
    content: list[dict] = []
    if file:
        data = base64.b64encode(file[0]).decode()
        if file[1] == "application/pdf":
            content.append({"type": "document", "source": {"type": "base64", "media_type": "application/pdf", "data": data}})
        else:
            content.append({"type": "image", "source": {"type": "base64", "media_type": file[1], "data": data}})
    content.append({"type": "text", "text": prompt})
    body = {"model": s.anthropic_model, "max_tokens": 4000, "temperature": 0.1, "messages": [{"role": "user", "content": content}]}
    r = httpx.post(ANTHROPIC_URL, json=body, timeout=180,
                   headers={"x-api-key": s.anthropic_api_key, "anthropic-version": "2023-06-01", "content-type": "application/json"})
    r.raise_for_status()
    blocks = r.json().get("content", [])
    return "".join(b.get("text", "") for b in blocks if b.get("type") == "text"), s.anthropic_model


def suggest(title: str, description: str, criteria: list[dict], text: str,
            file_bytes: bytes | None = None, content_type: str | None = None) -> dict:
    p = provider()
    if not p:
        raise AIUnavailable("GradeSense needs an AI key: set GEMINI_API_KEY (or AI_PROVIDER=anthropic with ANTHROPIC_API_KEY) in backend/.env.")
    file = (file_bytes, content_type) if file_bytes and content_type in FILE_TYPES and len(file_bytes) <= MAX_INLINE_BYTES else None
    if not file and (not text or len(text.split()) < 5):
        raise AIUnavailable("There is nothing readable to mark: no text could be extracted and the file type can't be sent as an image.")
    prompt = build_prompt(title, description, criteria, text, bool(file))
    try:
        raw, model = (_call_anthropic if p == "anthropic" else _call_gemini)(prompt, file)
        data = parse_json(raw)
    except httpx.HTTPStatusError as exc:
        code = exc.response.status_code
        hint = "check the API key" if code in (401, 403) else "the AI service is busy, try again shortly" if code in (429, 503) else "try again"
        raise AIUnavailable(f"The AI service returned {code}: {hint}.")
    except (httpx.HTTPError, KeyError, IndexError, ValueError) as exc:
        raise AIUnavailable(f"The AI service did not return a usable answer ({type(exc).__name__}). Try again.")
    return normalise(data, criteria, text, model, bool(file))


def criteria_for(assignment) -> list[dict]:
    """Rubric criteria, or one overall criterion when the assignment has no rubric."""
    if assignment.criteria:
        return [{"id": c.id, "title": c.title, "description": c.description, "max_marks": float(c.max_marks)} for c in assignment.criteria]
    return [{"id": "overall", "title": "Overall quality", "description": "Correctness, completeness, reasoning and presentation as asked in the instructions.",
             "max_marks": float(assignment.max_marks)}]
