"""Moderate marking, the local model, and mark queries."""
import json
import sys
from datetime import timedelta
from pathlib import Path

import httpx
import pytest

from app.core import clock
from app.core.config import get_settings
from app.services import gradesense, local_marker
from conftest import register

ML = Path(__file__).resolve().parents[2] / "ml"
ANSWER = (b"A process is a running program with its own address space and resources. Threads live inside a process and share "
          b"its memory and open files, but each thread has its own stack and registers. Switching between threads is cheaper "
          b"than switching between processes, and a crash in one process does not affect another process.")


def auth(t):
    return {"Authorization": f"Bearer {t}"}


@pytest.fixture(scope="module")
def trained(tmp_path_factory):
    pytest.importorskip("sklearn")
    pytest.importorskip("rapidfuzz")
    sys.path.insert(0, str(ML))
    from gradesense_ml.train import main
    out = tmp_path_factory.mktemp("model")
    assert main(["--offline", "--cross", "off", "--out", str(out / "m"), "--reports", str(out / "r")]) == 0
    return out / "m"


@pytest.fixture
def local(monkeypatch, trained):
    s = get_settings()
    monkeypatch.setattr(s, "local_model_enabled", True)
    monkeypatch.setattr(s, "local_model_dir", trained)
    monkeypatch.setattr(s, "gemini_api_key", None)
    monkeypatch.setattr(s, "anthropic_api_key", None)
    return s


@pytest.fixture(scope="module")
def w(client):
    t = register({"name": "Prof. Marks", "email": "marks.t@college.edu", "password": "teach-pass-1", "role": "teacher"}).json()
    ss = [register({"name": f"Learner {k}", "email": f"marks.s{k}@college.edu", "password": f"stud-pass-{k}"}).json() for k in range(2)]
    c = client.post("/api/classes", headers=auth(t["token"]), json={"name": "Operating Systems"}).json()
    for s in ss:
        client.post("/api/classes/join", headers=auth(s["token"]), json={"code": c["join_code"]})
    a = client.post(f"/api/classes/{c['id']}/assignments", headers=auth(t["token"]), json={
        "title": "Processes and threads", "description": "Explain the difference between a process and a thread.", "max_marks": 10,
        "deadline": (clock.now() + timedelta(days=3)).isoformat(), "allowed_types": ["pdf", "docx", "txt"], "marking_style": "moderate",
        "criteria": [
            {"title": "Definitions", "max_marks": 5, "description": "Defines both terms",
             "model_answer": "A process is a program in execution with its own address space; a thread is a unit of execution inside a "
                             "process that shares its memory but has its own stack and registers."},
            {"title": "Comparison", "max_marks": 5, "description": "Compares cost and isolation",
             "model_answer": "Threads are cheaper to create and switch than processes; processes are isolated so a crash in one does "
                             "not affect others."}]}).json()
    for s in ss:
        r = client.post(f"/api/assignments/{a['id']}/submit", headers=auth(s["token"]), files={"file": ("answer.txt", ANSWER, "text/plain")})
        assert r.status_code == 200, r.text
    return {"t": t, "s": ss, "c": c, "a": a}


def test_style_and_model_answers_are_for_teachers_only(client, w):
    a, t, s = w["a"], w["t"], w["s"][0]
    assert a["marking_style"] == "moderate" and a["criteria"][0]["model_answer"].startswith("A process")
    seen = client.get(f"/api/assignments/{a['id']}", headers=auth(s["token"])).json()
    assert "model_answer" not in seen["criteria"][0] and seen["marking_style"] == "moderate"
    listed = client.get(f"/api/classes/{w['c']['id']}/assignments", headers=auth(s["token"])).json()
    assert all("model_answer" not in c for x in listed for c in x["criteria"])
    staff = client.get(f"/api/assignments/{a['id']}", headers=auth(t["token"])).json()
    assert staff["criteria"][1]["model_answer"].startswith("Threads are cheaper")


def test_prompt_follows_the_marking_style():
    crit = [{"id": "c1", "title": "Concepts", "max_marks": 5, "model_answer": "Two-phase locking"}]
    moderate = gradesense.build_prompt("t", "", crit, "text", False, "moderate")
    strict = gradesense.build_prompt("t", "", crit, "text", False, "strict")
    assert "partial credit" in moderate and "Model answer from the teacher: Two-phase locking" in moderate
    assert "partial credit" not in strict and "clearly and correctly" in strict
    q = gradesense.build_prompt("t", "", crit, "text", False, "moderate", {"message": "I explained 2PL", "criteria_titles": ["Concepts"]})
    assert "RE-CHECK" in q and "I explained 2PL" in q
    reply = {"criteria": [{"id": "c1", "score": 3.2}]}
    assert gradesense.normalise(reply, crit, "", "m", False, "moderate")["criteria"][0]["score"] == 3.5
    assert gradesense.normalise(reply, crit, "", "m", False, "strict")["criteria"][0]["score"] == 3.0


def test_local_model_marks_without_any_ai_key(client, w, local):
    a, t, s = w["a"], w["t"], w["s"][0]
    st = client.get("/api/ai/status", headers=auth(t["token"])).json()
    assert st["configured"] and st["cloud"] is None and st["local"]["version"]
    sug = client.post(f"/api/assignments/{a['id']}/grade/{s['user']['id']}/ai-suggest", headers=auth(t["token"]))
    assert sug.status_code == 200, sug.text
    out = sug.json()
    assert out["model"].startswith("academia360-local") and out["style"] == "moderate"
    assert {c["title"] for c in out["criteria"]} == {"Definitions", "Comparison"}
    assert all(0 <= c["score"] <= 5 and c["evidence"] and c["evidence"][0] in ANSWER.decode() for c in out["criteria"])
    assert out["legibility"] == "typed"


def _as_full_model(monkeypatch):
    """Make the trained test model report itself as the full model (with the transformer scorer)."""
    from app.services import local_marker
    real = local_marker.mark
    monkeypatch.setattr(local_marker, "mark", lambda *a, **k: {**real(*a, **k), "full": True})


def test_cloud_and_local_disagreeing_is_flagged_and_moderate_takes_the_higher(monkeypatch, local):
    _as_full_model(monkeypatch)
    monkeypatch.setattr(local, "gemini_api_key", "k")
    monkeypatch.setattr(local, "ai_provider", "gemini")
    harsh = {"criteria": [{"id": "c1", "score": 0.5, "evidence": [], "reasoning": "Too brief.", "missing": []}], "feedback": "",
             "legibility": "typed", "confidence": "medium"}
    body = {"candidates": [{"content": {"parts": [{"text": json.dumps(harsh)}]}}]}
    monkeypatch.setattr(httpx, "post", lambda *a, **k: httpx.Response(200, json=body, request=httpx.Request("POST", a[0])))
    crit = [{"id": "c1", "title": "Stack vs queue", "max_marks": 4,
             "model_answer": "A stack is last in first out with push and pop at the top; a queue is first in first out."}]
    text = "A stack is LIFO, we push and pop at the top. A queue is FIFO: insert at the rear and delete from the front."
    mod = gradesense.suggest("DS", "", crit, text, style="moderate")
    c = mod["criteria"][0]
    assert c["needs_check"] and c["first_opinion"] == 0.5 and c["score"] == c["second_opinion"] > 0.5
    assert mod["second_model"].startswith("academia360-local") and mod["agreement"] == 0.0
    strict = gradesense.suggest("DS", "", crit, text, style="strict")["criteria"][0]
    assert strict["needs_check"] and strict["score"] == 0.5 and "second check suggested" in strict["reasoning"]


def test_classic_only_model_is_a_quiet_second_opinion(monkeypatch, local):
    """Without PyTorch the local model can't tell when half an answer is missing, so it never raises the mark or flags."""
    monkeypatch.setattr(local, "gemini_api_key", "k")
    monkeypatch.setattr(local, "ai_provider", "gemini")
    harsh = {"criteria": [{"id": "c1", "score": 0.5, "evidence": [], "reasoning": "Too brief.", "missing": []}], "feedback": "",
             "legibility": "typed", "confidence": "medium"}
    body = {"candidates": [{"content": {"parts": [{"text": json.dumps(harsh)}]}}]}
    monkeypatch.setattr(httpx, "post", lambda *a, **k: httpx.Response(200, json=body, request=httpx.Request("POST", a[0])))
    crit = [{"id": "c1", "title": "Stack vs queue", "max_marks": 4,
             "model_answer": "A stack is last in first out with push and pop at the top; a queue is first in first out."}]
    text = "A stack is LIFO, we push and pop at the top. A queue is FIFO: insert at the rear and delete from the front."
    out = gradesense.suggest("DS", "", crit, text, style="lenient")
    c = out["criteria"][0]
    assert c["score"] == 0.5 and c["second_opinion"] > 0.5  # shown, but the cloud mark stands
    assert not c.get("needs_check") and "first_opinion" not in c and "second check" not in c["reasoning"]
    assert out["second_advisory"] and out["agreement"] == 1.0


def test_scanned_submission_is_read_by_ocr(local):
    pytest.importorskip("fitz")
    import shutil
    if not shutil.which("tesseract"):
        pytest.skip("Tesseract OCR is not installed")
    sys.path.insert(0, str(ML / "tests"))
    import io

    import fitz
    from PIL import Image
    from test_ml import _page_image
    buf = io.BytesIO()
    Image.fromarray(_page_image(["A stack is last in first out.", "Push and pop happen at the top.", "A queue is first in first out."])).save(buf, "PNG")
    pdf = fitz.open()
    pdf.new_page(width=850, height=450).insert_image(fitz.Rect(0, 0, 850, 450), stream=buf.getvalue())
    crit = [{"id": "c1", "title": "Stack vs queue", "max_marks": 4, "model_answer": "A stack is last in first out; a queue is first in first out."}]
    out = gradesense.suggest("DS", "", crit, "", pdf.tobytes(), "application/pdf", filename="scan.pdf")
    assert out["legibility"] != "typed" and "first out" in out["read_text"]
    assert out["criteria"][0]["score"] >= 2


def test_mark_query_inbox_and_resolution(client, w, monkeypatch, local):
    a, t, (s0, s1) = w["a"], w["t"], w["s"]
    crit = {c["title"]: c["id"] for c in a["criteria"]}
    for s in (s0, s1):
        client.put(f"/api/assignments/{a['id']}/grade/{s['user']['id']}", headers=auth(t["token"]),
                   json={"criteria_scores": {crit["Definitions"]: {"score": 3}, crit["Comparison"]: {"score": 2, "comment": "Thin"}}})
    assert client.post(f"/api/assignments/{a['id']}/appeals", headers=auth(s0["token"]), json={"message": "Please re-check my comparison."}).status_code == 422
    client.post(f"/api/assignments/{a['id']}/release", headers=auth(t["token"]), json={})
    bad = client.post(f"/api/assignments/{a['id']}/appeals", headers=auth(s0["token"]), json={"message": "Please re-check this.", "criteria": ["nope"]})
    assert bad.status_code == 422
    q = client.post(f"/api/assignments/{a['id']}/appeals", headers=auth(s0["token"]),
                    json={"message": "I explained that threads are cheaper and processes are isolated.", "criteria": [crit["Comparison"]]}).json()
    inbox = client.get("/api/appeals", headers=auth(t["token"])).json()
    mine = next(x for x in inbox if x["id"] == q["id"])
    assert mine["status"] == "open" and mine["criteria"][0]["title"] == "Comparison" and mine["awarded"] == 5 and mine["class_name"] == "Operating Systems"
    assert client.get(f"/api/appeals/{q['id']}", headers=auth(s1["token"])).status_code == 404
    d = client.get(f"/api/appeals/{q['id']}", headers=auth(t["token"])).json()
    rows = {r["title"]: r for r in d["rubric"]}
    assert rows["Comparison"]["questioned"] and not rows["Definitions"]["questioned"]
    assert rows["Comparison"]["current"] == 2 and rows["Comparison"]["comment"] == "Thin"
    assert d["submission"]["filename"] == "answer.txt" and "Threads live inside" in d["submission"]["text"]
    re = client.post(f"/api/appeals/{q['id']}/recheck", headers=auth(t["token"]))
    assert re.status_code == 200, re.text
    assert {r["title"]: r for r in re.json()["rubric"]}["Comparison"]["recheck"]["score"] is not None
    assert client.post(f"/api/appeals/{q['id']}/resolve", headers=auth(t["token"]),
                       json={"status": "resolved", "response": "x", "criteria_scores": {crit["Comparison"]: 9}}).status_code == 422
    done = client.post(f"/api/appeals/{q['id']}/resolve", headers=auth(t["token"]), json={
        "status": "resolved", "response": "You're right, you covered isolation. +2.", "criteria_scores": {crit["Comparison"]: 4}}).json()
    assert done["status"] == "resolved" and done["outcome"]["before"]["awarded"] == 5 and done["outcome"]["after"]["awarded"] == 7
    me = client.get(f"/api/assignments/{a['id']}", headers=auth(s0["token"])).json()["me"]
    assert me["final"] == 7
    notes = client.get("/api/notifications", headers=auth(s0["token"])).json()
    items = notes["items"] if isinstance(notes, dict) else notes
    assert any("from 5 to 7" in (n.get("body") or "") for n in items)
    assert client.post(f"/api/appeals/{q['id']}/resolve", headers=auth(t["token"]), json={"status": "rejected", "response": "again"}).status_code == 409
    # the other student is untouched, and can still raise their own query
    other = client.get(f"/api/assignments/{a['id']}", headers=auth(s1["token"])).json()["me"]
    assert other["final"] == 5
    r = client.post(f"/api/assignments/{a['id']}/appeals", headers=auth(s1["token"]), json={"message": "Please look at my definitions again."})
    assert r.status_code == 200
    no_change = client.post(f"/api/appeals/{r.json()['id']}/resolve", headers=auth(t["token"]),
                            json={"status": "rejected", "response": "The marks stand: the definitions miss registers."}).json()
    assert no_change["outcome"] is None and no_change["status"] == "rejected"
