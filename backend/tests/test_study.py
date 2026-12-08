"""Topics, materials, private comments, To-do, calendar, focus sessions and data export."""
from datetime import timedelta

import pytest

from app.core import clock
from conftest import register


def auth(t):
    return {"Authorization": f"Bearer {t}"}


@pytest.fixture(scope="module")
def w(client):
    t = register({"name": "Prof. Study", "email": "study.t@college.edu", "password": "teach-pass-1", "role": "teacher"}).json()
    s1 = register({"name": "Asha Study", "email": "asha.s@college.edu", "password": "stud-pass-1"}).json()
    s2 = register({"name": "Bilal Study", "email": "bilal.s@college.edu", "password": "stud-pass-2"}).json()
    c = client.post("/api/classes", headers=auth(t["token"]), json={"name": "Operating Systems"}).json()
    for s in (s1, s2):
        client.post("/api/classes/join", headers=auth(s["token"]), json={"code": c["join_code"]})
    now = clock.now()
    mk = lambda title, days, topic: client.post(f"/api/classes/{c['id']}/assignments", headers=auth(t["token"]), json={  # noqa: E731
        "title": title, "max_marks": 10, "deadline": (now + timedelta(days=days)).isoformat(), "topic": topic}).json()
    a1, a2, a3 = mk("Scheduling worksheet", 3, "Unit 2: CPU scheduling"), mk("Deadlock quiz", -2, "Unit 3"), mk("Paging notes", 10, None)
    return {"t": t, "s1": s1, "s2": s2, "c": c, "a1": a1, "a2": a2, "a3": a3}


def test_topics_and_materials(client, w):
    t, s1, c = w["t"], w["s1"], w["c"]
    assert w["a1"]["topic"] == "Unit 2: CPU scheduling"
    r = client.post(f"/api/classes/{c['id']}/materials", headers=auth(t["token"]),
                    data={"title": "Unit 2 slides", "topic": "Unit 2: CPU scheduling", "body": "Read before Monday.",
                          "links": "https://example.com/os/unit2"},
                    files=[("files", ("unit2.pdf", b"%PDF-1.4 slides", "application/pdf"))])
    assert r.status_code == 200, r.text
    m = r.json()
    assert m["files"][0]["name"] == "unit2.pdf" and "path" not in m["files"][0]
    assert client.get(f"/api/classes/{c['id']}/topics", headers=auth(s1["token"])).json() == ["Unit 2: CPU scheduling", "Unit 3"]
    got = client.get(f"/api/materials/{m['id']}/files/{m['files'][0]['id']}", headers=auth(s1["token"]))
    assert got.status_code == 200 and got.content == b"%PDF-1.4 slides"
    # students can't post, bad files and links are refused, outsiders can't read
    assert client.post(f"/api/classes/{c['id']}/materials", headers=auth(s1["token"]), data={"title": "Mine"}).status_code == 403
    assert client.post(f"/api/classes/{c['id']}/materials", headers=auth(t["token"]), data={"title": "Bad", "links": "javascript:alert(1)"}).status_code == 422
    assert client.post(f"/api/classes/{c['id']}/materials", headers=auth(t["token"]), data={"title": "Exe"},
                       files=[("files", ("run.exe", b"MZ", "application/octet-stream"))]).status_code == 422
    other = register({"name": "Outsider", "email": "out.s@college.edu", "password": "out-pass-1"}).json()
    assert client.get(f"/api/classes/{c['id']}/materials", headers=auth(other["token"])).status_code == 404
    assert client.delete(f"/api/materials/{m['id']}", headers=auth(t["token"])).json() == {"ok": True}


def test_private_comments_stay_private(client, w):
    t, s1, s2, a = w["t"], w["s1"], w["s2"], w["a1"]
    client.post(f"/api/assignments/{a['id']}/private", headers=auth(s1["token"]), json={"body": "I was ill on Monday, can I submit Friday?"})
    client.post(f"/api/assignments/{a['id']}/comments", headers=auth(s2["token"]), json={"body": "Is question 3 optional?"})
    # the other student sees neither the thread nor the message in the public discussion
    assert client.get(f"/api/assignments/{a['id']}/private", headers=auth(s2["token"])).json() == []
    assert [c["body"] for c in client.get(f"/api/assignments/{a['id']}/comments", headers=auth(s2["token"])).json()] == ["Is question 3 optional?"]
    s1_id = s1["user"]["id"]
    thread = client.get(f"/api/assignments/{a['id']}/private?student_id={s1_id}", headers=auth(t["token"])).json()
    assert thread[0]["body"].startswith("I was ill") and thread[0]["is_staff"] is False
    client.post(f"/api/assignments/{a['id']}/private?student_id={s1_id}", headers=auth(t["token"]), json={"body": "Yes, Friday is fine."})
    mine = client.get(f"/api/assignments/{a['id']}/private", headers=auth(s1["token"])).json()
    assert [c["is_staff"] for c in mine] == [False, True]
    # a student can't read someone else's thread by passing their id
    assert client.get(f"/api/assignments/{a['id']}/private?student_id={s1_id}", headers=auth(s2["token"])).json() == []
    assert client.get(f"/api/assignments/{a['id']}/private", headers=auth(t["token"])).status_code == 422


def test_todo_buckets(client, w):
    s1 = w["s1"]
    r = client.post(f"/api/assignments/{w['a3']['id']}/submit", headers=auth(s1["token"]),
                    files={"file": ("paging.txt", b"Paging notes " * 30, "text/plain")})
    assert r.status_code == 200, r.text
    td = client.get("/api/todo", headers=auth(s1["token"])).json()
    assert [i["assignment"]["title"] for i in td["assigned"]] == ["Scheduling worksheet"]
    assert [i["assignment"]["title"] for i in td["missing"]] == ["Deadlock quiz"]
    assert [i["assignment"]["title"] for i in td["done"]] == ["Paging notes"]
    assert td["assigned"][0]["assignment"]["topic"] == "Unit 2: CPU scheduling"


def test_calendar_and_feed(client, w):
    s1, t = w["s1"], w["t"]
    today = clock.now().date()
    cal = client.get(f"/api/calendar?start={today - timedelta(days=5)}&end={today + timedelta(days=30)}", headers=auth(s1["token"])).json()
    assert {e["title"] for e in cal["events"]} >= {"Scheduling worksheet", "Deadlock quiz", "Paging notes"}
    assert client.get(f"/api/calendar?start={today}&end={today + timedelta(days=300)}", headers=auth(s1["token"])).status_code == 422
    staff = client.get(f"/api/calendar?start={today}&end={today + timedelta(days=30)}", headers=auth(t["token"])).json()
    assert {e["title"] for e in staff["events"] if e["type"] == "deadline"} == {"Scheduling worksheet", "Paging notes"}
    dl = client.get("/api/calendar/download.ics", headers=auth(s1["token"]))
    assert dl.headers["content-type"].startswith("text/calendar") and "SUMMARY:Due: Scheduling worksheet" in dl.text
    feed = client.post("/api/calendar/feed", headers=auth(s1["token"])).json()["path"]
    assert client.get(feed).status_code == 200 and "BEGIN:VCALENDAR" in client.get(feed).text
    new = client.post("/api/calendar/feed", headers=auth(s1["token"])).json()["path"]
    assert client.get(feed).status_code == 404 and client.get(new).status_code == 200


def test_focus_sessions_and_streak(client, w):
    s1 = w["s1"]
    assert client.post("/api/focus", headers=auth(s1["token"]), json={"minutes": 0}).status_code == 422
    sm = client.post("/api/focus", headers=auth(s1["token"]), json={"minutes": 25, "assignment_id": w["a1"]["id"]}).json()
    sm = client.post("/api/focus", headers=auth(s1["token"]), json={"minutes": 25, "assignment_id": w["a1"]["id"]}).json()
    assert sm["today_minutes"] == 50 and sm["sessions_today"] == 2 and sm["streak_days"] == 1
    assert sm["by_assignment"][0] == {"assignment_id": w["a1"]["id"], "title": "Scheduling worksheet", "minutes": 50}
    assert len(sm["days"]) == 7 and sm["days"][-1]["minutes"] == 50
    other = register({"name": "Other Focus", "email": "of@college.edu", "password": "of-pass-12"}).json()
    assert client.post("/api/focus", headers=auth(other["token"]), json={"minutes": 25, "assignment_id": w["a1"]["id"]}).status_code == 404


def test_export_my_data(client, w):
    r = client.get("/api/auth/export", headers=auth(w["s1"]["token"]))
    assert r.status_code == 200 and "attachment" in r.headers["content-disposition"]
    d = r.json()
    assert d["profile"]["email"] == "asha.s@college.edu" and len(d["focus_sessions"]) == 2 and d["submissions"]
    blob = r.text
    assert "password_hash" not in blob and "stored_path" not in blob and "calendar_token" not in blob
