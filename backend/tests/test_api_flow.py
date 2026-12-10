"""End-to-end API tests covering the core workflow and its edge cases."""
import io
import zipfile
from datetime import datetime, timedelta, timezone

import pytest
from openpyxl import load_workbook
from reportlab.pdfgen import canvas

from app.core import clock
from conftest import make_admin, register

T0 = datetime(2026, 12, 1, 6, 0, tzinfo=timezone.utc)  # 11:30 AM IST


def make_pdf(text: str) -> bytes:
    buf = io.BytesIO()
    c = canvas.Canvas(buf)
    y = 800
    for line in [text[i:i + 90] for i in range(0, len(text), 90)]:
        c.drawString(40, y, line)
        y -= 14
    c.save()
    return buf.getvalue()


def make_docx_like_corrupt() -> bytes:
    return b"PK\x03\x04garbage-not-a-zip"


def auth(token):
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture(scope="module")
def world(client):
    clock.freeze(T0)
    t = register(json={"name": "Meera Iyer", "email": "meera@college.edu", "password": "teach-pass-1",
                                                 "role": "teacher", "institution": "RV College"}).json()
    s1 = register(json={"name": "Arjun Rao", "email": "arjun@college.edu", "password": "stud-pass-1",
                                                  "role": "student", "roll_number": "1RV22CS001"}).json()
    s2 = register(json={"name": "Diya Shah", "email": "diya@college.edu", "password": "stud-pass-2",
                                                  "role": "student"}).json()
    cls = client.post("/api/classes", headers=auth(t["token"]), json={"name": "DBMS", "subject_code": "CS501", "section": "A"}).json()
    # roster import: Diya exists (added now), Kabir doesn't (invite, auto-join later)
    csv_bytes = b"name,email,roll_number\nDiya Shah,diya@college.edu,1RV22CS002\nKabir Jain,kabir@college.edu,1RV22CS003\n,bad-email,\n"
    imp = client.post(f"/api/classes/{cls['id']}/roster/import", headers=auth(t["token"]),
                      files={"file": ("roster.csv", csv_bytes, "text/csv")}).json()
    assert imp["added"] == 1 and imp["invited"] == 1 and len(imp["errors"]) == 1
    j = client.post("/api/classes/join", headers=auth(s1["token"]), json={"code": cls["join_code"]})
    assert j.status_code == 200
    deadline = T0 + timedelta(days=2)  # 3 Dec 11:30 AM IST
    a = client.post(f"/api/classes/{cls['id']}/assignments", headers=auth(t["token"]), json={
        "title": "ER Diagram Design", "description": "Design an ER diagram for a library.", "max_marks": 20,
        "deadline": deadline.isoformat(), "timezone": "Asia/Kolkata", "grace_minutes": 15, "penalty_rate": 1,
        "max_penalty": 10, "min_marks": 0, "allowed_types": ["pdf", "docx", "txt"], "max_file_mb": 5,
        "criteria": [{"title": "Concepts", "max_marks": 10}, {"title": "Accuracy", "max_marks": 10}],
    })
    assert a.status_code == 200, a.text
    yield {"t": t, "s1": s1, "s2": s2, "cls": cls, "a": a.json(), "deadline": deadline}
    clock.freeze(None)


def test_invite_auto_join(client, world):
    k = register(json={"name": "Kabir Jain", "email": "kabir@college.edu", "password": "stud-pass-3", "role": "student"}).json()
    classes = client.get("/api/classes", headers=auth(k["token"])).json()
    assert [c["id"] for c in classes] == [world["cls"]["id"]]
    assert classes[0]["join_code"] is None  # students never see the join code


def test_rubric_must_sum(client, world):
    r = client.post(f"/api/classes/{world['cls']['id']}/assignments", headers=auth(world["t"]["token"]), json={
        "title": "Bad", "max_marks": 20, "deadline": world["deadline"].isoformat(), "criteria": [{"title": "x", "max_marks": 5}]})
    assert r.status_code == 422


def test_naive_deadline_rejected(client, world):
    r = client.post(f"/api/classes/{world['cls']['id']}/assignments", headers=auth(world["t"]["token"]),
                    json={"title": "Naive", "max_marks": 10, "deadline": "2026-12-10T23:59:00"})
    assert r.status_code == 422


def test_file_validation(client, world):
    aid = world["a"]["id"]
    h = auth(world["s1"]["token"])
    cases = [("empty.pdf", b""), ("fake.pdf", b"hello"), ("x.exe", b"MZ..."), ("broken.docx", make_docx_like_corrupt()),
             ("blank.txt", b"   \n  ")]
    for name, data in cases:
        r = client.post(f"/api/assignments/{aid}/submit", headers=h, files={"file": (name, data)})
        assert r.status_code == 422, (name, r.text)


def test_teacher_cannot_submit_and_outsider_cannot_see(client, world):
    aid = world["a"]["id"]
    r = client.post(f"/api/assignments/{aid}/submit", headers=auth(world["t"]["token"]), files={"file": ("a.txt", b"hello world")})
    assert r.status_code == 403
    out = register(json={"name": "Out Sider", "email": "out@x.com", "password": "outsider-1", "role": "student"}).json()
    assert client.get(f"/api/assignments/{aid}", headers=auth(out["token"])).status_code == 404


def test_submission_receipt_versions_and_duplicates(client, world):
    aid = world["a"]["id"]
    h = auth(world["s1"]["token"])
    pdf = make_pdf("Entities: Book, Member, Loan. Relationships: Member borrows Book through Loan with due dates. " * 5)
    r = client.post(f"/api/assignments/{aid}/submit", headers=h, files={"file": ("er.pdf", pdf, "application/pdf")})
    assert r.status_code == 200, r.text
    body = r.json()
    sub = body["submission"]
    assert sub["version"] == 1 and sub["status_at_receipt"] == "on_time" and sub["receipt_id"].startswith("A360-")
    assert len(sub["sha256"]) == 64 and sub["page_count"] == 1
    # identical re-upload (network retry) returns the same version
    r2 = client.post(f"/api/assignments/{aid}/submit", headers=h, files={"file": ("er.pdf", pdf)}).json()
    assert r2["duplicate"] is True and r2["submission"]["version"] == 1
    # receipt is publicly verifiable, and file check works
    v = client.get(f"/api/verify/{sub['receipt_id']}").json()
    assert v["valid"] and v["student"].startswith("A") and "*" in v["student"]
    m = client.post(f"/api/verify/{sub['receipt_id']}/file", files={"file": ("er.pdf", pdf)}).json()
    assert m["match"] is True
    m2 = client.post(f"/api/verify/{sub['receipt_id']}/file", files={"file": ("er.pdf", pdf + b" ")}).json()
    assert m2["match"] is False
    pdf_receipt = client.get(f"/api/submissions/{sub['id']}/receipt.pdf", headers=h)
    assert pdf_receipt.status_code == 200 and pdf_receipt.content.startswith(b"%PDF")
    # other student cannot download it
    assert client.get(f"/api/submissions/{sub['id']}/download", headers=auth(world["s2"]["token"])).status_code == 404
    assert client.get(f"/api/submissions/{sub['id']}/download", headers=auth(world["t"]["token"])).status_code == 200


def test_late_submission_penalty_and_explanation(client, world):
    aid = world["a"]["id"]
    clock.freeze(world["deadline"] + timedelta(days=2, hours=3))  # 2d 3h late -> 3 days
    h = auth(world["s2"]["token"])
    r = client.post(f"/api/assignments/{aid}/submit", headers=h, files={"file": ("er.txt", b"Entities Book Member Loan " * 30)})
    assert r.status_code == 200
    assert r.json()["evaluation"]["status"] == "late" and r.json()["evaluation"]["penalty"] == 3
    me = client.get(f"/api/assignments/{aid}", headers=h).json()["me"]
    assert me["state"] == "late" and me["penalty"] == 3 and any("3 day" in e or "3 x" in e for e in me["explanation"])


def test_extension_request_approval_recalculates(client, world):
    aid = world["a"]["id"]
    h = auth(world["s2"]["token"])
    req = client.post(f"/api/assignments/{aid}/extensions", headers=h,
                      json={"kind": "extension", "reason": "I was in hospital for two days.",
                            "requested_deadline": (world["deadline"] + timedelta(days=4)).isoformat()})
    assert req.status_code == 200, req.text
    dup = client.post(f"/api/assignments/{aid}/extensions", headers=h,
                      json={"kind": "extension", "reason": "Second request same thing", "requested_deadline": (world["deadline"] + timedelta(days=5)).isoformat()})
    assert dup.status_code == 409
    pending = client.get("/api/extensions?status=pending", headers=auth(world["t"]["token"])).json()
    assert len(pending) == 1
    # declining needs a note
    assert client.post(f"/api/extensions/{req.json()['id']}/decide", headers=auth(world["t"]["token"]), json={"approve": False}).status_code == 422
    d = client.post(f"/api/extensions/{req.json()['id']}/decide", headers=auth(world["t"]["token"]), json={"approve": True, "note": "Get well soon"})
    assert d.status_code == 200 and d.json()["status"] == "approved"
    me = client.get(f"/api/assignments/{aid}", headers=h).json()["me"]
    assert me["penalty"] == 0 and me["state"] == "submitted"


def test_policy_change_requires_reason_and_recalculates(client, world):
    aid = world["a"]["id"]
    a = client.get(f"/api/assignments/{aid}", headers=auth(world["t"]["token"])).json()
    payload = {k: a[k] for k in ("title", "description", "kind", "max_marks", "deadline", "timezone", "allowed_types",
                                 "max_file_mb", "max_versions", "graded_version", "status")}
    payload.update(a["policy"])
    payload["criteria"] = a["criteria"]
    payload["penalty_rate"] = 2
    r = client.put(f"/api/assignments/{aid}", headers=auth(world["t"]["token"]), json=payload)
    assert r.status_code == 422
    payload["change_reason"] = "Department policy is 2 marks per day"
    r = client.put(f"/api/assignments/{aid}", headers=auth(world["t"]["token"]), json=payload)
    assert r.status_code == 200, r.text


def test_grading_override_release_and_appeal(client, world):
    aid = world["a"]["id"]
    th = auth(world["t"]["token"])
    ws = client.get(f"/api/assignments/{aid}/grade/{world['s1']['user']['id']}", headers=th).json()
    crit = ws["assignment"]["criteria"]
    scores = {crit[0]["id"]: {"score": 9, "comment": "good"}, crit[1]["id"]: {"score": 8}}
    too_high = client.put(f"/api/assignments/{aid}/grade/{world['s1']['user']['id']}", headers=th,
                          json={"criteria_scores": {crit[0]["id"]: {"score": 11}}})
    assert too_high.status_code == 422
    g = client.put(f"/api/assignments/{aid}/grade/{world['s1']['user']['id']}", headers=th,
                   json={"criteria_scores": scores, "feedback": "Clear diagram."}).json()
    assert g["final"] == 17 and g["grade"]["status"] == "draft"
    # student cannot see draft marks
    me = client.get(f"/api/assignments/{aid}", headers=auth(world["s1"]["token"])).json()["me"]
    assert me["grade"] is None and me["final"] is None
    # override without reason is refused
    bad = client.put(f"/api/assignments/{aid}/grade/{world['s1']['user']['id']}", headers=th,
                     json={"criteria_scores": scores, "penalty_override": 1})
    assert bad.status_code == 422
    rel = client.post(f"/api/assignments/{aid}/release", headers=th, json={}).json()
    assert rel["released"] == 1
    me = client.get(f"/api/assignments/{aid}", headers=auth(world["s1"]["token"])).json()["me"]
    assert me["final"] == 17 and me["grade"]["feedback"] == "Clear diagram."
    ap = client.post(f"/api/assignments/{aid}/appeals", headers=auth(world["s1"]["token"]),
                     json={"message": "Please re-check accuracy, I included cardinalities."})
    assert ap.status_code == 200
    res = client.post(f"/api/appeals/{ap.json()['id']}/resolve", headers=th, json={"status": "resolved", "response": "Re-checked; +1 mark."})
    assert res.status_code == 200


def test_reports_similarity_analytics_copilot(client, world):
    aid = world["a"]["id"]
    th = auth(world["t"]["token"])
    x = client.get(f"/api/assignments/{aid}/report.xlsx", headers=th)
    assert x.status_code == 200
    wb = load_workbook(io.BytesIO(x.content))
    assert {"Summary", "Marks & penalties", "Missing", "Late", "Rubric breakdown"} <= set(wb.sheetnames)
    z = client.get(f"/api/assignments/{aid}/submissions.zip", headers=th)
    names = zipfile.ZipFile(io.BytesIO(z.content)).namelist()
    assert "MANIFEST.csv" in names and len(names) == 3
    sim = client.get(f"/api/assignments/{aid}/similarity?threshold=0.05", headers=th).json()
    assert sim["analysed"] == 2 and "disclaimer" in sim
    an = client.get(f"/api/classes/{world['cls']['id']}/analytics", headers=th).json()
    assert an["summary"]["students"] == 3
    assert client.get(f"/api/classes/{world['cls']['id']}/analytics", headers=auth(world["s1"]["token"])).status_code == 403
    ans = client.post("/api/copilot", headers=auth(world["s1"]["token"]), json={"question": "Did my ER diagram get submitted?"}).json()
    assert ans["answer"].startswith("Yes")
    ans = client.post("/api/copilot", headers=auth(world["s1"]["token"]), json={"question": "Why did I get 17?"}).json()
    assert "17" in ans["answer"]
    ans = client.post("/api/copilot", headers=th, json={"question": "Who hasn't submitted ER diagram?"}).json()
    assert ans["answer"].startswith("1 of 3")
    s1d = client.get("/api/dashboard", headers=auth(world["s1"]["token"])).json()
    assert s1d["student"]["stats"]["avg_pct"] == 85.0
    td = client.get("/api/dashboard", headers=th).json()
    assert td["teacher"]["stats"]["classes"] == 1


def test_hard_cutoff_and_audit_chain(client, world):
    th = auth(world["t"]["token"])
    dl = clock.now() + timedelta(hours=1)
    a = client.post(f"/api/classes/{world['cls']['id']}/assignments", headers=th, json={
        "title": "Quick quiz", "max_marks": 5, "deadline": dl.isoformat(), "hard_cutoff": (dl + timedelta(hours=1)).isoformat()}).json()
    clock.freeze(dl + timedelta(hours=2))
    r = client.post(f"/api/assignments/{a['id']}/submit", headers=auth(world["s1"]["token"]), files={"file": ("q.txt", b"answer text here")})
    assert r.status_code == 403
    chain = client.get("/api/audit/verify", headers=th).json()
    assert chain["valid"] and chain["checked"] > 10
    log = client.get(f"/api/audit?entity_id={world['a']['id']}", headers=th).json()
    assert any(e["action"] == "grade.saved" for e in log)
    # tamper with an audit row -> chain breaks
    from app.core.db import SessionLocal
    from app.models import AuditEntry
    db = SessionLocal()
    e = db.query(AuditEntry).filter_by(action="grade.saved").first()
    e.data = {**e.data, "final": "20"}
    db.commit()
    assert client.get("/api/audit/verify", headers=th).json()["valid"] is False
    db.close()


def test_working_days_and_holidays_endpoint(client, world):
    # the college calendar belongs to the admin; teachers can read it but not change it
    assert client.post("/api/workspace/holidays", headers=auth(world["t"]["token"]),
                       json={"day": "2026-12-25", "name": "Christmas"}).status_code == 403
    th = auth(make_admin()["token"])
    r = client.post("/api/workspace/holidays", headers=th, json={"day": "2026-12-25", "name": "Christmas"})
    assert r.status_code == 200
    assert client.post("/api/workspace/holidays", headers=th, json={"day": "2026-12-25", "name": "Dup"}).status_code == 409
    ws = client.get("/api/workspace", headers=th).json()
    assert ws["holidays"][0]["name"] == "Christmas"
    prev = client.post("/api/policy/preview", headers=th, json={"max_marks": 10, "deadline": "2026-12-24T17:00:00+05:30",
                                                                "penalty_rate": 1, "day_counting": "working",
                                                                "submitted_at": "2026-12-26T09:00:00+05:30"}).json()
    # Late periods end Fri 25 Dec 5 PM (holiday, not counted) and Sat 26 Dec 5 PM (Saturday is a working day)
    assert prev["rows"][0]["penalty"] == 1


def test_resubmission_locked_after_release(client, world):
    # s1's ER grade was released earlier in this module
    r = client.post(f"/api/assignments/{world['a']['id']}/submit", headers=auth(world["s1"]["token"]),
                    files={"file": ("late-fix.txt", b"a different file with new content")})
    assert r.status_code == 409 and "locked" in r.json()["detail"]


def test_risk_reasons_never_say_on_track():
    from app.services.analytics import risk_for
    from datetime import datetime, timezone
    class A:  # minimal stand-ins
        def __init__(self, t): self.title, self.max_marks = t, 20
    class G: status = "released"
    class R:
        def __init__(self, final): self.final, self.grade, self.state, self.submission, self.evaluation = final, G(), "released", object(), None
        effective_deadline = datetime(2026, 1, 1, tzinfo=timezone.utc)
    from decimal import Decimal
    res = risk_for([(A("x"), R(Decimal("9"))), (A("y"), R(Decimal("8")))], datetime(2026, 2, 1, tzinfo=timezone.utc))
    assert res["reasons"] and res["level"] != "low"


def test_admin_sees_their_college_ledger_and_students_do_not(client, world):
    admin = register({"name": "Ledger Admin", "email": "ledger.admin@college.edu", "password": "admin-pass-1", "role": "admin"}).json()
    r = client.get("/api/audit?limit=50", headers=auth(admin["token"]))
    assert r.status_code == 200, r.text
    log = r.json()
    assert log and any(e["action"].startswith("assignment.") or e["action"].startswith("grade.") for e in log)
    assert client.get("/api/audit", headers=auth(world["s1"]["token"])).status_code == 403
