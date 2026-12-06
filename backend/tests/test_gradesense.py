"""GradeSense tests with the AI provider mocked at the HTTP layer (no network, no key needed)."""
import base64
import json

import httpx
import pytest

from app.core.config import get_settings
from app.services import gradesense

CRIT = [{"id": "c1", "title": "Concepts", "description": "", "max_marks": 10},
        {"id": "c2", "title": "Accuracy", "description": "", "max_marks": 10}]
TEXT = "A weak entity Fine depends on Loan. Cardinality is one member to many loans."
REPLY = {"criteria": [{"id": "c1", "score": 8.3, "evidence": ["weak entity Fine depends on Loan"], "reasoning": "Good", "missing": []},
                      {"id": "c2", "score": 14, "evidence": ["a sentence that is not in the text"], "reasoning": "Over max", "missing": ["keys"]}],
         "strengths": ["clear"], "improvements": ["keys"], "feedback": "Well done.", "legibility": "typed", "confidence": "high"}


class Captured:
    def __init__(self, payload):
        self.payload, self.calls = payload, []

    def __call__(self, url, json=None, timeout=None, headers=None):
        self.calls.append({"url": url, "json": json, "headers": headers})
        return httpx.Response(200, json=self.payload, request=httpx.Request("POST", url))


@pytest.fixture
def settings(monkeypatch):
    s = get_settings()
    for k in ("ai_provider", "gemini_api_key", "anthropic_api_key"):
        monkeypatch.setattr(s, k, getattr(s, k))
    return s


def test_not_configured(settings):
    settings.gemini_api_key = settings.anthropic_api_key = None
    with pytest.raises(gradesense.AIUnavailable):
        gradesense.suggest("t", "", CRIT, TEXT)


def test_gemini_sends_pdf_and_normalises(settings, monkeypatch):
    settings.ai_provider, settings.gemini_api_key = "gemini", "k"
    cap = Captured({"candidates": [{"content": {"parts": [{"text": json.dumps(REPLY)}]}}]})
    monkeypatch.setattr(gradesense.httpx, "post", cap)
    pdf = b"%PDF-1.4 scanned handwriting"
    out = gradesense.suggest("ER", "Design", CRIT, TEXT, pdf, "application/pdf")
    parts = cap.calls[0]["json"]["contents"][0]["parts"]
    assert parts[0]["inline_data"] == {"mime_type": "application/pdf", "data": base64.b64encode(pdf).decode()}
    assert cap.calls[0]["headers"]["x-goog-api-key"] == "k"
    c1, c2 = out["criteria"]
    assert c1["score"] == 8.5 and c1["verified"]          # rounded to 0.5, quote found in text
    assert c2["score"] == 10 and not c2["verified"]        # clamped to max, quote not found
    assert out["total"] == 18.5 and out["feedback"] == "Well done."


def test_anthropic_document_and_image_blocks(settings, monkeypatch):
    settings.ai_provider, settings.anthropic_api_key = "anthropic", "ak"
    cap = Captured({"content": [{"type": "text", "text": "Here you go:\n```json\n" + json.dumps(REPLY) + "\n```"}]})
    monkeypatch.setattr(gradesense.httpx, "post", cap)
    gradesense.suggest("ER", "", CRIT, "", b"%PDF-1.4", "application/pdf")
    gradesense.suggest("ER", "", CRIT, "", b"\x89PNG....", "image/png")
    assert cap.calls[0]["json"]["messages"][0]["content"][0]["type"] == "document"
    assert cap.calls[1]["json"]["messages"][0]["content"][0]["type"] == "image"
    assert cap.calls[0]["headers"]["anthropic-version"] == "2023-06-01"


def test_scanned_quotes_marked_read_from_image(settings, monkeypatch):
    settings.ai_provider, settings.gemini_api_key = "gemini", "k"
    cap = Captured({"candidates": [{"content": {"parts": [{"text": json.dumps(REPLY)}]}}]})
    monkeypatch.setattr(gradesense.httpx, "post", cap)
    out = gradesense.suggest("ER", "", CRIT, "", b"%PDF-1.4", "application/pdf")  # no extracted text at all
    assert all(c["read_from_image"] for c in out["criteria"])


def test_missing_criterion_rejected(settings, monkeypatch):
    settings.ai_provider, settings.gemini_api_key = "gemini", "k"
    bad = {**REPLY, "criteria": REPLY["criteria"][:1]}
    monkeypatch.setattr(gradesense.httpx, "post", Captured({"candidates": [{"content": {"parts": [{"text": json.dumps(bad)}]}}]}))
    with pytest.raises(gradesense.AIUnavailable):
        gradesense.suggest("ER", "", CRIT, TEXT)


def test_http_error_is_friendly(settings, monkeypatch):
    settings.ai_provider, settings.gemini_api_key = "gemini", "k"
    def fail(url, **kw):
        return httpx.Response(401, json={}, request=httpx.Request("POST", url))
    monkeypatch.setattr(gradesense.httpx, "post", fail)
    with pytest.raises(gradesense.AIUnavailable, match="API key"):
        gradesense.suggest("ER", "", CRIT, TEXT)


def test_ai_suggest_endpoint_and_ai_assisted_flag(client, settings, monkeypatch):
    settings.ai_provider, settings.gemini_api_key = "gemini", "k"
    h = lambda t: {"Authorization": f"Bearer {t}"}
    t = client.post("/api/auth/register", json={"name": "AI Teacher", "email": "ait@x.edu", "password": "teach-pass-9", "role": "teacher"}).json()
    s = client.post("/api/auth/register", json={"name": "AI Student", "email": "ais@x.edu", "password": "stud-pass-9", "role": "student"}).json()
    c = client.post("/api/classes", headers=h(t["token"]), json={"name": "AI class"}).json()
    client.post("/api/classes/join", headers=h(s["token"]), json={"code": c["join_code"]})
    from datetime import datetime, timedelta, timezone
    from app.core import clock
    clock.freeze(None)
    a = client.post(f"/api/classes/{c['id']}/assignments", headers=h(t["token"]), json={
        "title": "Essay", "max_marks": 10, "deadline": (datetime.now(timezone.utc) + timedelta(days=2)).isoformat(),
        "allowed_types": ["txt"]}).json()  # no rubric: AI uses one overall criterion
    client.post(f"/api/assignments/{a['id']}/submit", headers=h(s["token"]), files={"file": ("e.txt", TEXT.encode())})
    reply = {"criteria": [{"id": "overall", "score": 7, "evidence": ["weak entity Fine depends on Loan"], "reasoning": "ok", "missing": []}],
             "strengths": [], "improvements": [], "feedback": "Solid.", "legibility": "typed", "confidence": "medium"}
    monkeypatch.setattr(gradesense.httpx, "post", Captured({"candidates": [{"content": {"parts": [{"text": json.dumps(reply)}]}}]}))
    sug = client.post(f"/api/assignments/{a['id']}/grade/{s['user']['id']}/ai-suggest", headers=h(t["token"]))
    assert sug.status_code == 200, sug.text
    assert sug.json()["total"] == 7
    ws = client.get(f"/api/assignments/{a['id']}/grade/{s['user']['id']}", headers=h(t["token"])).json()
    assert ws["ai_suggestion"]["criteria"][0]["id"] == "overall" and ws["ai_configured"]
    g = client.put(f"/api/assignments/{a['id']}/grade/{s['user']['id']}", headers=h(t["token"]),
                   json={"criteria_scores": {"overall": {"score": 7}}, "feedback": "Solid.", "accepted_ai": True})
    assert g.status_code == 200, g.text
    assert g.json()["grade"]["ai_assisted"] and g.json()["final"] == 7 and g.json()["grade"]["status"] == "draft"
