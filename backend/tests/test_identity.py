"""Verified sign-up, teacher access and admin review.

The AI card reader and the face models are replaced with deterministic fakes here; the matching
logic, decisions, duplicate detection and permissions are the real code.
"""
from datetime import date
from types import SimpleNamespace

import numpy as np
import pytest

from app.services import faces, identity
from conftest import register

REAL_CHECK_FACES = identity.check_faces  # kept before the fakes below replace it


def vec(seed: str) -> np.ndarray:
    v = np.random.default_rng(abs(hash(seed)) % 2**32).normal(size=128).astype(np.float32)
    return v / np.linalg.norm(v)


CARDS: dict[str, dict] = {}


@pytest.fixture(autouse=True)
def fakes(monkeypatch):
    def read(data, ctype):
        return CARDS[data.decode(errors="ignore").split("|")[1]]

    def check_faces(report, *, card_image, frames, challenge=True):
        person = frames[0].decode(errors="ignore").split("|")[1]
        card_person = card_image.decode(errors="ignore").split("|")[2] if card_image.count(b"|") >= 2 else person
        report.face_score = 0.82 if person == card_person else 0.05
        if person == card_person:
            report.add("face", "Face match", identity.PASS, "match")
        else:
            report.add("face", "Face match", identity.FAIL, "Your face doesn't match the photo on the ID card.")
        report.add("liveness", "Liveness", identity.PASS, "turned")
        return SimpleNamespace(feature=vec(person)), None

    monkeypatch.setattr(identity, "read_id_card", read)
    monkeypatch.setattr(identity, "check_faces", check_faces)
    monkeypatch.setattr(faces, "crop_jpeg", lambda img, face: b"\xff\xd8fakejpeg")


def card(key, **over):
    CARDS[key] = {"is_id_card": True, "card_type": "student", "institution": "RV College of Engineering",
                  "name": "Neha Kulkarni", "id_number": "1RV22CS050", "valid_until": "2028-06-30",
                  "legibility": "clear", "looks_edited": False, **over}


def signup(client, *, key, person, card_person=None, path="student", **fields):
    inst = client.get("/api/institutions").json()[0]["id"]
    data = {"institution_id": fields.pop("institution_id", inst), "name": "Neha Kulkarni", "email": f"{person}@college.edu", "password": "secret-pass-1",
            "roll_number": "1RV22CS050", "programme": "B.E. Computer Science", "year_of_study": "3",
            "consent": "true", "live": "true", **fields}
    data = {k: v for k, v in data.items() if v is not None}
    files = [("id_card", ("card.png", f"card|{key}|{card_person or person}".encode(), "image/png")),
             ("frames", ("f0.jpg", f"face|{person}".encode(), "image/jpeg")),
             ("frames", ("f1.jpg", f"face|{person}".encode(), "image/jpeg"))]
    return client.post(f"/api/auth/signup/{path}", data=data, files=files, headers={"X-Forwarded-For": person})


def auth(token):
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture(scope="module")
def admin(client):
    return register({"name": "Registrar", "email": "registrar@college.edu", "password": "admin-pass-1", "role": "admin"}).json()


# ---------- pure matching ----------

@pytest.mark.parametrize("entered,printed,ok", [
    ("Arjun Rao", "RAO ARJUN", True),
    ("Arjun Rao", "ARJUN R. RAO", True),
    ("Arjun Rajesh Rao", "ARJUN R RAO", True),
    ("Mr. Arjun Rao", "Arjun  Rao", True),
    ("Arjun Rao", "Priya Sharma", False),
    ("Arjun Rao", None, False),
])
def test_name_similarity(entered, printed, ok):
    assert (identity.name_similarity(entered, printed) >= 0.85) is ok


def test_card_checks():
    base = {"is_id_card": True, "card_type": "student", "institution": "MIT ADT University, Pune", "name": "KALBHOR PRANAV",
            "id_number": "ADT23SOCB0123", "valid_until": "2027-05-31", "legibility": "clear"}
    names = ["MIT ADT University"]
    r = identity.Report()
    identity.check_card(r, base, role="student", name="Pranav Kalbhor", id_number="adt23-socb-0123",
                        institution_names=names, today=date(2026, 12, 8))
    assert r.outcome == identity.PASS, r.as_dict()

    for change, key in [({"id_number": "ADT23SOCB0999"}, "id_number"), ({"institution": "Some Other College"}, "institution"),
                        ({"valid_until": "2025-05-31"}, "validity"), ({"card_type": "staff"}, "card_type"),
                        ({"is_id_card": False}, "card")]:
        r = identity.Report()
        identity.check_card(r, {**base, **change}, role="student", name="Pranav Kalbhor", id_number="ADT23SOCB0123",
                            institution_names=names, today=date(2026, 12, 8))
        assert r.outcome == identity.FAIL and any(c.key == key and c.result == "fail" for c in r.checks), change


def test_duplicate_face_detection():
    r = identity.Report()
    a = vec("same")
    identity.check_duplicates(r, a, [("u1", vec("other").tolist()), ("u2", (a + 0.05 * vec("noise")).tolist())])
    assert r.duplicate_of == "u2" and r.outcome == identity.REVIEW


# ---------- API flows ----------

def test_open_signup_is_gone(client):
    r = client.post("/api/auth/register", json={"name": "X", "email": "x@x.com", "password": "12345678", "role": "teacher"})
    assert r.status_code in (404, 405)


def test_student_verified_automatically(client, admin):
    card("neha")
    r = signup(client, key="neha", person="neha")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["user"]["status"] == "verified" and body["verification"]["report"]["outcome"] == "pass"
    tok = body["token"]
    assert client.get("/api/classes", headers=auth(tok)).status_code == 200
    me = client.get("/api/auth/me", headers=auth(tok)).json()
    assert me["roll_number"] == "1RV22CS050" and me["programme"] == "B.E. Computer Science" and me["has_photo"]
    assert client.get(f"/api/users/{me['id']}/photo", headers=auth(tok)).status_code == 200
    # nobody else can read the photo unless they teach this student
    other = register({"name": "Some Student", "email": "some@college.edu", "password": "stud-pass-x"}).json()
    assert client.get(f"/api/users/{me['id']}/photo", headers=auth(other["token"])).status_code == 404
    # profile fields from the college record can't be edited by the student
    client.patch("/api/auth/me", headers=auth(tok), json={"name": "Hacker", "cgpa": 10})
    assert client.get("/api/auth/me", headers=auth(tok)).json()["name"] == "Neha Kulkarni"


def test_same_college_id_cannot_register_twice(client):
    r = signup(client, key="neha", person="neha2")
    assert r.status_code == 409 and "already registered" in r.json()["detail"]


def test_mismatched_card_creates_no_account(client):
    card("wrongid", id_number="1RV22CS999", name="Tara Menon")
    r = signup(client, key="wrongid", person="tara", name="Tara Menon", roll_number="1RV22CS060")
    assert r.status_code == 422
    report = r.json()["detail"]["report"]
    assert report["outcome"] == "fail" and any(c["key"] == "id_number" and c["result"] == "fail" for c in report["checks"])
    assert client.post("/api/auth/login", json={"email": "tara@college.edu", "password": "secret-pass-1"}).status_code == 401


def test_someone_elses_card_is_rejected(client):
    card("stolen", name="Ira Das", id_number="1RV22CS070")
    r = signup(client, key="stolen", person="impostor", card_person="ira", name="Ira Das", roll_number="1RV22CS070")
    assert r.status_code == 422
    assert any(c["key"] == "face" and c["result"] == "fail" for c in r.json()["detail"]["report"]["checks"])


def test_second_account_with_same_face_goes_to_review(client, admin):
    card("neha-alt", name="Neha K", id_number="1RV22CS051")
    r = signup(client, key="neha-alt", person="neha", email="neha.alt@college.edu", name="Neha K", roll_number="1RV22CS051")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["user"]["status"] == "pending" and body["verification"]["report"]["duplicate_of"]
    tok = body["token"]
    blocked = client.get("/api/classes", headers=auth(tok))
    assert blocked.status_code == 403 and "waiting for verification" in blocked.json()["detail"]
    assert client.get("/api/auth/verification", headers=auth(tok)).json()["request"]["status"] == "pending"

    queue = client.get("/api/admin/verifications", headers=auth(admin["token"])).json()
    item = next(q for q in queue if q["user"]["email"] == "neha.alt@college.edu")
    detail = client.get(f"/api/admin/verifications/{item['id']}", headers=auth(admin["token"])).json()
    assert detail["duplicate_user"]["email"] == "neha@college.edu" and "id_card" in detail["files"]
    assert client.get(f"/api/admin/verifications/{item['id']}/files/id_card", headers=auth(admin["token"])).status_code == 200
    # rejecting needs a reason, then blocks the account and frees the ID number
    assert client.post(f"/api/admin/verifications/{item['id']}/decision", headers=auth(admin["token"]),
                       json={"approve": False}).status_code == 422
    d = client.post(f"/api/admin/verifications/{item['id']}/decision", headers=auth(admin["token"]),
                    json={"approve": False, "reason": "You already have an account (1RV22CS050)."}).json()
    assert d["status"] == "rejected" and d["files_deleted"]
    v = client.get("/api/auth/verification", headers=auth(tok)).json()
    assert v["status"] == "rejected" and "already have an account" in v["reason"]


def test_partial_name_match_needs_admin_then_approved(client, admin):
    card("dev", name="DEVANSH S. MEHTA", id_number="1RV22CS080")
    r = signup(client, key="dev", person="dev", name="Dev Mehta", roll_number="1RV22CS080")
    assert r.status_code == 200 and r.json()["user"]["status"] == "pending"
    tok = r.json()["token"]
    item = next(q for q in client.get("/api/admin/verifications", headers=auth(admin["token"])).json()
                if q["user"]["email"] == "dev@college.edu")
    assert "Name" in item["flags"]
    client.post(f"/api/admin/verifications/{item['id']}/decision", headers=auth(admin["token"]), json={"approve": True})
    assert client.get("/api/classes", headers=auth(tok)).status_code == 200


def test_teachers_cannot_self_register(client, admin):
    card("prof", card_type="staff", name="Dr. Kavita Joshi", id_number="EMP1042")
    # the student form can't create a teacher, and a staff card fails there
    r = signup(client, key="prof", person="kavita", name="Kavita Joshi", roll_number="EMP1042")
    assert r.status_code == 422
    # a teacher request is always held for an admin, even when every check passes
    r = signup(client, key="prof", person="kavita", path="teacher", name="Kavita Joshi", employee_id="EMP1042",
               department="Computer Science", designation="Assistant Professor", roll_number=None)
    assert r.status_code == 200, r.text
    assert r.json()["user"]["status"] == "pending" and r.json()["user"]["role"] == "teacher"
    assert client.post("/api/classes", headers=auth(r.json()["token"]), json={"name": "Sneaky class"}).status_code == 403


def test_teacher_invite_flow(client, admin):
    student = register({"name": "Plain Student", "email": "plain@college.edu", "password": "stud-pass-p"}).json()
    assert client.post("/api/admin/invites", headers=auth(student["token"]), json={"email": "a@b.com", "name": "Nope"}).status_code == 403
    inv = client.post("/api/admin/invites", headers=auth(admin["token"]),
                      json={"email": "sameer@college.edu", "name": "Sameer Patil", "employee_id": "emp2001",
                            "department": "Mechanical", "designation": "Professor"}).json()
    token = inv["token"]
    assert client.get(f"/api/auth/invite/{token}").json()["employee_id"] == "EMP2001"
    card("sameer", card_type="staff", name="Prof. Sameer Patil", id_number="EMP2001")
    common = dict(path="teacher", key="sameer", person="sameer", name="Sameer Patil", employee_id="EMP2001",
                  department="Mechanical", designation="Professor", roll_number=None, invite_token=token)
    wrong = signup(client, **{**common, "email": "other@college.edu"})
    assert wrong.status_code == 422 and "sameer@college.edu" in wrong.json()["detail"]
    ok = signup(client, **common)
    assert ok.status_code == 200, ok.text
    assert ok.json()["user"]["status"] == "verified" and ok.json()["user"]["role"] == "teacher"
    assert client.post("/api/classes", headers=auth(ok.json()["token"]), json={"name": "Thermodynamics"}).status_code == 200
    assert client.get(f"/api/auth/invite/{token}").status_code == 410
    states = {i["email"]: i["state"] for i in client.get("/api/admin/invites", headers=auth(admin["token"])).json()}
    assert states["sameer@college.edu"] == "used"


def test_admin_records_cgpa_and_suspend(client, admin):
    users = client.get("/api/admin/users?role=student&q=1RV22CS050", headers=auth(admin["token"])).json()
    neha = users[0]
    csv = b"roll_number,cgpa,semester\n1RV22CS050,8.76,5\nNOPE123,9.1,5\n1RV22CS050x,abc,1\n"
    res = client.post("/api/admin/records/import", headers=auth(admin["token"]), files={"file": ("r.csv", csv, "text/csv")}).json()
    assert res["updated"] == 1 and "NOPE123" in res["unknown"]
    login = client.post("/api/auth/login", json={"email": "neha@college.edu", "password": "secret-pass-1"}).json()
    me = client.get("/api/auth/me", headers=auth(login["token"])).json()
    assert me["cgpa"] == 8.76 and me["semester"] == 5
    client.patch(f"/api/admin/users/{neha['id']}", headers=auth(admin["token"]), json={"is_active": False})
    assert client.post("/api/auth/login", json={"email": "neha@college.edu", "password": "secret-pass-1"}).status_code == 403
    assert client.get("/api/auth/me", headers=auth(login["token"])).status_code == 401
    client.patch(f"/api/admin/users/{neha['id']}", headers=auth(admin["token"]), json={"is_active": True})


def test_college_email_rule_and_rate_limit(client, admin):
    client.patch("/api/admin/institution", headers=auth(admin["token"]),
                 json={"email_domains": ["@college.edu"], "require_college_email": True})
    card("gm", name="Gita Rao", id_number="1RV22CS090")
    r = signup(client, key="gm", person="gita", email="gita@gmail.com", name="Gita Rao", roll_number="1RV22CS090")
    assert r.status_code == 422 and "@college.edu" in r.json()["detail"]
    client.patch("/api/admin/institution", headers=auth(admin["token"]), json={"require_college_email": False})
    card("bad", id_number="000", name="Mallory")
    codes = [signup(client, key="bad", person="mallory", name="Mallory", roll_number=f"1RV22CS2{i:02d}").status_code
             for i in range(7)]
    assert codes[:5] == [422] * 5 and 429 in codes[5:]
    attempts = client.get("/api/admin/attempts", headers=auth(admin["token"])).json()
    assert any(a["email"] == "mallory@college.edu" and a["outcome"] == "failed" for a in attempts)


def test_real_face_models_reject_photos_without_faces():
    cv2 = pytest.importorskip("cv2")
    if not (faces.MODEL_DIR / faces.MODELS["recognizer"][0]).exists():
        pytest.skip("face models not downloaded")
    img = np.full((400, 640, 3), 235, np.uint8)
    cv2.putText(img, "COLLEGE ID", (40, 200), 0, 2, (20, 20, 20), 4)
    png = cv2.imencode(".png", img)[1].tobytes()
    r = identity.Report()
    assert REAL_CHECK_FACES(r, card_image=png, frames=[png]) is None
    assert r.checks[0].key == "card_photo" and r.checks[0].result == "fail"
    with pytest.raises(faces.FaceError):
        faces.one_face(b"not an image", "selfie")


def test_college_can_be_typed_instead_of_picked(client):
    card("typed", name="Om Patil", id_number="1RV22CS095")
    inst = client.get("/api/institutions").json()[0]["id"]
    r = signup(client, key="typed", person="om", name="Om Patil", roll_number="1RV22CS095", institution_id=None,
               institution_name="rv college of engineering")
    assert r.status_code == 200, r.text
    r = signup(client, key="typed", person="om2", name="Om Patil", roll_number="1RV22CS096", institution_id=None,
               institution_name="Some Unknown College")
    assert r.status_code == 404 and "isn't on Academia 360 yet" in r.json()["detail"]
    assert inst
