"""Notes exchange moderation and class notices."""
from datetime import timedelta

import pytest

from app.core import clock
from app.services import gradesense, moderation
from conftest import register


def auth(t):
    return {"Authorization": f"Bearer {t}"}


@pytest.fixture(scope="module")
def w(client):
    t = register({"name": "Prof. Notes", "email": "notes.t@college.edu", "password": "teach-pass-1", "role": "teacher"}).json()
    ss = [register({"name": f"Student {k}", "email": f"notes.s{k}@college.edu", "password": f"stud-pass-{k}"}).json() for k in range(5)]
    c = client.post("/api/classes", headers=auth(t["token"]), json={"name": "Computer Networks"}).json()
    for s in ss:
        client.post("/api/classes/join", headers=auth(s["token"]), json={"code": c["join_code"]})
    return {"t": t, "s": ss, "c": c}


def share(client, tok, cid, title="Unit 2 notes", text=b"TCP three-way handshake: SYN, SYN-ACK, ACK. Sliding window and congestion control.",
          name="unit2.txt", **extra):
    return client.post(f"/api/classes/{cid}/notes", headers=auth(tok), data={"title": title, **extra},
                       files=[("files", (name, text, "text/plain"))])


def test_keyword_screen():
    s = moderation.Screen()
    moderation.keyword_screen(s, "Subnetting notes. Call me on 9876543210")
    assert s.result == "flagged" and "personal_data" in s.categories
    s = moderation.Screen()
    moderation.keyword_screen(s, "free porn links inside")
    assert s.result == "blocked"
    s = moderation.Screen()
    moderation.keyword_screen(s, "Sussex University notes on sextant navigation")  # no false hit inside words
    assert s.result == "clean"


def test_student_notes_wait_for_approval(client, w):
    t, (s0, s1, *_), c = w["t"], w["s"], w["c"]
    n = share(client, s0["token"], c["id"]).json()
    assert n["status"] == "pending" and n["mine"]
    # classmates can't see or download it yet; the uploader can
    assert client.get(f"/api/classes/{c['id']}/notes", headers=auth(s1["token"])).json() == []
    assert client.get(f"/api/notes/{n['id']}/files/{n['files'][0]['id']}", headers=auth(s1["token"])).status_code == 404
    assert len(client.get(f"/api/classes/{c['id']}/notes", headers=auth(s0["token"])).json()) == 1
    q = client.get("/api/notes/review", headers=auth(t["token"])).json()
    assert [x["title"] for x in q] == ["Unit 2 notes"] and q[0]["screen"]["result"] == "clean"
    # students can't approve; rejecting needs a reason
    assert client.post(f"/api/notes/{n['id']}/decision", headers=auth(s1["token"]), json={"approve": True}).status_code == 404
    assert client.post(f"/api/notes/{n['id']}/decision", headers=auth(s0["token"]), json={"approve": True}).status_code == 403
    assert client.post(f"/api/notes/{n['id']}/decision", headers=auth(t["token"]), json={"approve": False}).status_code == 422
    d = client.post(f"/api/notes/{n['id']}/decision", headers=auth(t["token"]), json={"approve": True}).json()
    assert d["status"] == "published"
    listed = client.get(f"/api/classes/{c['id']}/notes", headers=auth(s1["token"])).json()
    assert listed[0]["uploader"]["name"] == "Student 0" and "screen" not in listed[0]
    f = client.get(f"/api/notes/{n['id']}/files/{n['files'][0]['id']}", headers=auth(s1["token"]))
    assert f.status_code == 200 and b"handshake" in f.content
    h = client.post(f"/api/notes/{n['id']}/helpful", headers=auth(s1["token"])).json()
    assert h["helpful"] == 1 and h["i_found_helpful"] and h["downloads"] == 1
    assert client.post(f"/api/notes/{n['id']}/helpful", headers=auth(s1["token"])).json()["helpful"] == 0


def test_blocked_and_flagged_uploads(client, w):
    t, (s0, s1, *_), c = w["t"], w["s"], w["c"]
    b = share(client, s1["token"], c["id"], title="party pics", text=b"nsfw stuff, not notes").json()
    assert b["status"] == "rejected" and b["screen"]["result"] == "blocked" and "Blocked" in b["decision_reason"]
    assert client.post(f"/api/notes/{b['id']}/decision", headers=auth(t["token"]), json={"approve": True}).status_code == 409
    f = share(client, s1["token"], c["id"], title="Lab contacts", text=b"Group list, ping me at 9876543210 for the answers").json()
    assert f["status"] == "pending"
    q = {x["title"]: x for x in client.get("/api/notes/review", headers=auth(t["token"])).json()}
    assert q["Lab contacts"]["screen"]["result"] == "flagged"
    client.post(f"/api/notes/{f['id']}/decision", headers=auth(t["token"]), json={"approve": False, "reason": "Remove your phone number and repost."})
    mine = {x["title"]: x for x in client.get(f"/api/classes/{c['id']}/notes", headers=auth(s1["token"])).json()}
    assert mine["Lab contacts"]["status"] == "rejected" and "phone number" in mine["Lab contacts"]["decision_reason"]
    bad = client.post(f"/api/classes/{c['id']}/notes", headers=auth(s1["token"]), data={"title": "Virus"},
                      files=[("files", ("run.exe", b"MZ\x00\x00", "application/octet-stream"))])
    assert bad.status_code == 422


def test_ai_screen_is_used_when_available(client, w, monkeypatch):
    monkeypatch.setattr(gradesense, "provider", lambda: "gemini")
    monkeypatch.setattr(gradesense, "_call_gemini", lambda prompt, file: ('{"verdict":"block","categories":["sexual"],"reason":"Explicit image."}', "m"))
    n = share(client, w["s"][2]["token"], w["c"]["id"], title="Revision sheet").json()
    assert n["status"] == "rejected" and "Explicit image." in n["decision_reason"]
    monkeypatch.setattr(gradesense, "_call_gemini", lambda prompt, file: (_ for _ in ()).throw(ValueError("bad")))
    n = share(client, w["s"][2]["token"], w["c"]["id"], title="Revision sheet two").json()
    assert n["status"] == "pending"
    q = {x["title"]: x for x in client.get("/api/notes/review", headers=auth(w["t"]["token"])).json()}
    assert q["Revision sheet two"]["screen"]["result"] == "flagged"


def test_teacher_notes_publish_at_once_and_reports_hide(client, w):
    t, ss, c = w["t"], w["s"], w["c"]
    n = share(client, t["token"], c["id"], title="Exam pointers: Unit 1 to 4", topic="Exam prep").json()
    assert n["status"] == "published" and n["uploader"]["is_staff"]
    assert client.post(f"/api/notes/{n['id']}/report", headers=auth(t["token"]), json={"reason": "own"}).status_code == 422
    for k, s in enumerate(ss[:3]):
        r = client.post(f"/api/notes/{n['id']}/report", headers=auth(s["token"]), json={"reason": "Wrong syllabus"}).json()
        assert r["hidden"] is (k == 2)
        if k == 0:
            assert client.post(f"/api/notes/{n['id']}/report", headers=auth(s["token"]), json={"reason": "again"}).status_code == 409
    assert all(x["id"] != n["id"] for x in client.get(f"/api/classes/{c['id']}/notes", headers=auth(ss[4]["token"])).json())
    staff_view = next(x for x in client.get("/api/notes/review", headers=auth(t["token"])).json() if x["id"] == n["id"])
    assert staff_view["status"] == "hidden" and len(staff_view["reports"]) == 3
    client.post(f"/api/notes/{n['id']}/decision", headers=auth(t["token"]), json={"approve": True})
    assert any(x["id"] == n["id"] for x in client.get(f"/api/classes/{c['id']}/notes", headers=auth(ss[4]["token"])).json())
    # only the uploader or staff can delete
    assert client.delete(f"/api/notes/{n['id']}", headers=auth(ss[1]["token"])).status_code == 403


def test_notices_with_read_receipts(client, w):
    t, ss, c = w["t"], w["s"], w["c"]
    assert client.post(f"/api/classes/{c['id']}/alerts", headers=auth(ss[0]["token"]), json={"title": "Hello class"}).status_code == 403
    assert client.post(f"/api/classes/{c['id']}/alerts", headers=auth(t["token"]), json={"title": "Bad kind", "kind": "party"}).status_code == 422
    a = client.post(f"/api/classes/{c['id']}/alerts", headers=auth(t["token"]), json={
        "kind": "practical", "priority": "urgent", "title": "Practical today in Lab 3", "body": "Bring your laptops, charged.",
        "expires_at": (clock.now() + timedelta(hours=8)).isoformat()}).json()
    assert a["seen"] == 0 and a["students"] == 5
    old = client.post(f"/api/classes/{c['id']}/alerts", headers=auth(t["token"]), json={"title": "Quiz on Friday", "priority": "important"}).json()
    act = client.get("/api/alerts/active", headers=auth(ss[0]["token"])).json()
    assert [x["title"] for x in act] == ["Practical today in Lab 3", "Quiz on Friday"] and act[0]["class_name"] == "Computer Networks"
    client.post(f"/api/alerts/{a['id']}/seen", headers=auth(ss[0]["token"]))
    client.post(f"/api/alerts/{a['id']}/seen", headers=auth(ss[0]["token"]))  # idempotent
    act = client.get("/api/alerts/active", headers=auth(ss[0]["token"])).json()
    assert [x["title"] for x in act] == ["Quiz on Friday", "Practical today in Lab 3"] and act[1]["seen_by_me"]
    listed = client.get(f"/api/classes/{c['id']}/alerts", headers=auth(t["token"])).json()
    assert next(x for x in listed if x["id"] == a["id"])["seen"] == 1
    who = client.get(f"/api/alerts/{a['id']}/seen", headers=auth(t["token"])).json()
    assert sum(1 for p in who if p["seen_at"]) == 1
    assert client.get(f"/api/alerts/{a['id']}/seen", headers=auth(ss[1]["token"])).status_code == 403
    # expired notices drop off the home screen but stay in the class history
    clock.freeze(clock.now() + timedelta(hours=9))
    try:
        assert [x["title"] for x in client.get("/api/alerts/active", headers=auth(ss[1]["token"])).json()] == ["Quiz on Friday"]
    finally:
        clock.freeze(None)
    assert len(client.get(f"/api/classes/{c['id']}/alerts", headers=auth(ss[1]["token"])).json()) == 2
    assert client.post(f"/api/classes/{c['id']}/alerts", headers=auth(t["token"]), json={
        "title": "Past", "expires_at": (clock.now() - timedelta(hours=1)).isoformat()}).status_code == 422
    assert old["id"]
