"""Create a realistic demo dataset by driving the real API.

Usage (from backend/):  python seed_demo.py
Logins (password for all: demo1234):
  college admin  admin@demo.edu
  teacher        meera@demo.edu
  student        arjun@demo.edu   (plus 11 more students)
Accounts are created as already verified (as if they had passed the ID card and face check),
plus a few people waiting in the admin's verification queue.
"""
import io
import os
import random
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from fastapi.testclient import TestClient  # noqa: E402
from reportlab.pdfgen import canvas  # noqa: E402

from app.core import clock  # noqa: E402
from app.core.config import get_settings  # noqa: E402
from app.core.db import SessionLocal  # noqa: E402
from app.core.security import create_token  # noqa: E402
from app.main import app  # noqa: E402
from app.models import StaffInvite, VerificationAttempt, VerificationRequest  # noqa: E402
from app.services import accounts, audit  # noqa: E402
from demo_identity import id_card_png, camera_png  # noqa: E402

# The college the demo data belongs to. DEMO_COLLEGE=mitadt (the default) or fictional.
PROFILES = {
    "mitadt": dict(name="MIT Art, Design and Technology University", short="MIT ADT",
                   aliases=["MIT ADT University", "MIT-ADT University", "MIT Art Design and Technology University",
                            "MIT Art, Design & Technology University", "MIT Art Design & Technology University, Pune"],
                   roll="ADT23SOCB{:04d}", staff="ADT-F-{}", admin_id="ADT-A-001",
                   programme="B.Tech Computer Science and Engineering", short_programme="B.Tech CSE",
                   department="MIT School of Computing", other_department="MIT School of Engineering"),
    "fictional": dict(name="Deccan Institute of Technology", short="DIT", aliases=["DIT Pune", "Deccan Inst. of Technology"],
                      roll="DIT23CE{:03d}", staff="DIT-F-{}", admin_id="DIT-A-001",
                      programme="B.Tech Computer Engineering", short_programme="B.Tech Computer Engg.",
                      department="Computer Engineering", other_department="Information Technology"),
}
P = PROFILES[os.environ.get("DEMO_COLLEGE", "mitadt")]
COLLEGE = P["name"]
ROLL = P["roll"].format
STAFF = P["staff"].format

random.seed(7)
PW = os.environ.get("DEMO_PASSWORD") or "demo1234"  # set DEMO_PASSWORD on any server other people can reach
NOW = datetime.now(timezone.utc).replace(second=0, microsecond=0)

STUDENTS = [("Arjun Rao", "arjun"), ("Diya Shah", "diya"), ("Kabir Jain", "kabir"), ("Ananya Iyer", "ananya"),
            ("Rohan Mehta", "rohan"), ("Sara Khan", "sara"), ("Vikram Nair", "vikram"), ("Ishita Gupta", "ishita"),
            ("Aditya Kulkarni", "aditya"), ("Neha Reddy", "neha"), ("Farhan Ali", "farhan"), ("Meghna Das", "meghna")]

ER_TEXT = ("The library system has entities Book, Member, Loan and Author. A Member can borrow many Books through Loan, "
           "which stores issue date, due date and return date. Book has ISBN as primary key, title, edition and copies. "
           "Author to Book is many to many resolved by BookAuthor. Cardinality constraints ensure a loan references exactly one "
           "member and one book copy. Weak entity Fine depends on Loan and records amount and paid status. ")
NORMAL_TEXT = ("Normalisation removes redundancy. The given relation violates 2NF because course name depends only on course id, "
               "a part of the composite key. Decomposing into Enrolment(student_id, course_id, grade) and Course(course_id, "
               "course_name, credits) achieves 3NF. Functional dependencies were preserved and the decomposition is lossless "
               "because the common attribute course_id is a key of Course. BCNF also holds since every determinant is a key. ")
SQL_TEXT = ("SELECT d.name, COUNT(e.id) AS staff FROM department d LEFT JOIN employee e ON e.dept_id = d.id GROUP BY d.name "
            "HAVING COUNT(e.id) > 5 ORDER BY staff DESC; -- departments with more than five employees\n"
            "SELECT name FROM employee WHERE salary > (SELECT AVG(salary) FROM employee);\n")
OS_TEXT = ("Round robin scheduling with quantum 4 gives average waiting time 5.75 ms for the given processes, compared with "
           "8.25 ms under FCFS. Shortest job first minimises waiting time but risks starvation. Context switch overhead grows as "
           "the quantum shrinks, so the quantum should be larger than most CPU bursts. Gantt charts are attached for each policy. ")


SQL_VARIANTS = [
    "SELECT dept.name, COUNT(*) total FROM employee JOIN dept ON dept.id = employee.dept_id GROUP BY dept.name HAVING COUNT(*) > 5;",
    "SELECT d.dname AS department, COUNT(e.eid) AS headcount FROM departments d INNER JOIN employees e USING (dept_id) GROUP BY d.dname HAVING headcount > 5 ORDER BY headcount DESC;",
    "WITH avg_sal AS (SELECT AVG(salary) a FROM employee) SELECT name FROM employee, avg_sal WHERE salary > a;",
    "SELECT e.name FROM employee e WHERE e.salary > ALL (SELECT AVG(salary) FROM employee GROUP BY dept_id);",
    "SELECT name, salary, RANK() OVER (PARTITION BY dept_id ORDER BY salary DESC) r FROM employee;",
    "SELECT p.title, COUNT(w.emp_id) FROM project p LEFT JOIN works_on w ON w.proj_id = p.id GROUP BY p.title;",
    "SELECT name FROM employee WHERE manager_id IS NULL; SELECT COUNT(DISTINCT dept_id) FROM employee;",
]


def vary_sql(i: int) -> str:
    r = random.Random(i)
    return "\n".join(r.sample(SQL_VARIANTS, 4)) + f"\n-- query {i}: answers for questions 1-8, see comments\n"


PROPOSALS = [
 ("Hostel Room Allocation System", "Problem: Room allocation in our hostels is done on paper, which causes double bookings and long queues at the start of each semester. Goal: a web system where students apply for rooms, wardens approve them, and occupancy is visible in real time. Scope: student application, warden approval, room transfer requests and a mess fee ledger. Out of scope: online payments. Entities: Student, Room, Block, Warden, Application and Transfer. A Room belongs to one Block, and a Student holds at most one Room at a time. Stack: PostgreSQL, Django and React. Timeline: week 1-2 requirements and ER model, week 3-5 schema and APIs, week 6-8 frontend, week 9 testing with 30 students from Block C, week 10 report."),
 ("Library Seat Booking", "Problem: During exams the central library fills by 8 am and students waste time searching for free seats. Goal: let students reserve a seat for two-hour slots and release it automatically if they do not check in within 15 minutes. Scope: seat map, booking, QR check-in and no-show penalties. Entities: Student, Seat, Zone, Slot and Booking, with a unique constraint on seat and slot. Stack: MySQL, Node.js and a mobile-friendly web app. Risk: library Wi-Fi in the basement is weak, so check-in must work with a cached QR code. Timeline: ten weeks with a pilot on the second floor reading room."),
 ("Canteen Pre-order App", "Problem: The lunch rush at the main canteen means 25 minute waits and food running out. Goal: students pre-order before 11 am and collect at a pickup counter. Scope: menu management, ordering, token generation and a daily sales report for the canteen manager. Entities: Student, MenuItem, Order, OrderLine and Counter. Stack: PostgreSQL, Flask and React. Success measure: average wait under 10 minutes during the pilot week. Timeline: weeks 1-3 design, weeks 4-7 build, week 8 pilot, weeks 9-10 evaluation and report."),
 ("Lab Equipment Tracker", "Problem: Lab equipment such as oscilloscopes and Arduino kits goes missing because issue records are kept in a notebook. Goal: track who has each item, when it is due back and its condition. Scope: issue and return with barcode scanning, overdue reminders and a damage log. Entities: Item, Category, Student, Issue and DamageReport. One Item can have many Issues over time but only one open Issue. Stack: SQLite for the pilot, then PostgreSQL, with a FastAPI backend. Timeline: ten weeks, piloted in the electronics lab with the lab assistant."),
]


def pdf(text: str, title: str) -> bytes:
    buf = io.BytesIO()
    c = canvas.Canvas(buf)
    c.setFont("Helvetica-Bold", 14)
    c.drawString(50, 800, title)
    c.setFont("Helvetica", 10)
    y = 776
    words = text.split()
    line = ""
    for w in words:
        if len(line) + len(w) > 95:
            c.drawString(50, y, line)
            y -= 14
            line = ""
            if y < 60:
                c.showPage()
                c.setFont("Helvetica", 10)
                y = 800
        line += w + " "
    c.drawString(50, y, line)
    c.save()
    return buf.getvalue()


def vary(text: str, i: int) -> str:
    sentences = [s for s in text.split(". ") if s]
    random.Random(i).shuffle(sentences)
    extra = ["In my design I also considered reservations.", "I added an index on due date for overdue queries.",
             "Edge cases include lost books and renewals.", "A trigger updates available copies.",
             "Members are limited to five active loans.", "Archived loans move to a history table."]
    return ". ".join(sentences[: max(3, len(sentences) - i % 3)]) + ". " + " ".join(random.Random(i).sample(extra, 3))


def main():
    from sqlalchemy.engine import make_url
    print("Database:", make_url(get_settings().database_url).render_as_string(hide_password=True))
    with TestClient(app) as c:
        def post(url, token=None, **kw):
            r = c.post(url, headers={"Authorization": f"Bearer {token}"} if token else {}, **kw)
            if r.status_code >= 400:
                raise SystemExit(f"{url} -> {r.status_code} {r.text}")
            return r.json()

        def put(url, token, **kw):
            r = c.put(url, headers={"Authorization": f"Bearer {token}"}, **kw)
            if r.status_code >= 400:
                raise SystemExit(f"{url} -> {r.status_code} {r.text}")
            return r.json()

        if c.post("/api/auth/login", json={"email": "meera@demo.edu", "password": PW}).status_code == 200:
            print("Demo data already present. To re-seed, start from an empty database and storage folder.")
            return

        clock.freeze(NOW - timedelta(days=40))
        with SessionLocal() as db:
            ws = accounts.ensure_institution(db, COLLEGE, short_name=P["short"], email_domains=["demo.edu"],
                                             name_aliases=P["aliases"])
            def person(name, email, role, **f):
                u = accounts.create_user(db, name=name, email=email, password=PW, role=role, workspace_id=ws.id, **f)
                audit.record(db, action="user.verified", entity="user", entity_id=u.id, actor_id=u.id, workspace_id=ws.id,
                             data={"role": role, "kind": "seed", "outcome": "pass"})
                return {"token": create_token(u.id), "user": {"id": u.id, "name": u.name, "roll_number": u.roll_number}}
            admin = person("Shalini Desai", "admin@demo.edu", "admin", designation="Registrar", roll_number=P["admin_id"])
            t = person("Dr. Meera Iyer", "meera@demo.edu", "teacher", roll_number=STAFF(1042),
                       department=P["department"], designation="Associate Professor")
            studs = []
            cg = random.Random(3)
            for i, (name, handle) in enumerate(STUDENTS):
                studs.append(person(name, f"{handle}@demo.edu", "student", roll_number=ROLL(i + 1),
                                    programme=P["programme"], department=P["department"],
                                    year_of_study=3, semester=5, division="A" if i % 2 == 0 else "B",
                                    cgpa=8.42 if i == 0 else round(cg.uniform(6.6, 9.5), 2), cgpa_updated_at=clock.now()))
            person("Prof. Ravi Kumar", "ravi@demo.edu", "teacher", roll_number=STAFF(1187),
                   department=P["department"], designation="Assistant Professor")
            db.commit()
            ADMIN = admin["token"]
        T = t["token"]

        dbms = post("/api/classes", T, json={"name": "Database Management Systems", "subject_code": "CS501", "section": "A",
                                             "term": "Odd Sem 2026", "color": "indigo",
                                             "description": "Relational model, SQL, normalisation, transactions."})
        os_ = post("/api/classes", T, json={"name": "Operating Systems", "subject_code": "CS502", "section": "B",
                                            "term": "Odd Sem 2026", "color": "emerald"})
        for s in studs:
            post("/api/classes/join", s["token"], json={"code": dbms["join_code"]})
        for s in studs[:8]:
            post("/api/classes/join", s["token"], json={"code": os_["join_code"]})
        post("/api/workspace/holidays", ADMIN, json={"day": (NOW - timedelta(days=12)).date().isoformat(), "name": "Diwali"})
        post("/api/workspace/holidays", ADMIN, json={"day": "2026-12-25", "name": "Christmas"})

        rubric = lambda *parts: [{"title": p[0], "description": p[1], "max_marks": p[2], **({"model_answer": p[3]} if len(p) > 3 else {})}
                                 for p in parts]

        TOPICS = {"ER Diagram: Library System": "Unit 1: Data modelling", "Normalisation Worksheet": "Unit 2: Normalisation",
                  "SQL Lab 3: Joins and Aggregates": "Unit 3: SQL", "Mini Project Proposal": "Mini project",
                  "Transactions Case Study": "Unit 4: Transactions", "CPU Scheduling Analysis": "Unit 2: Process scheduling",
                  "Deadlock Detection Program": "Unit 3: Deadlocks"}

        def make(cls, title, days_from_now, desc, crit, max_marks=20, **policy):
            body = {"title": title, "description": desc, "max_marks": max_marks, "topic": TOPICS.get(title),
                    "deadline": (NOW + timedelta(days=days_from_now)).replace(hour=18, minute=29).isoformat(),
                    "timezone": "Asia/Kolkata", "grace_minutes": 15, "penalty_rate": 1, "max_penalty": 10, "min_marks": 0,
                    "allowed_types": ["pdf", "docx", "txt", "sql", "zip", "py"], "criteria": crit}
            body.update(policy)
            return post(f"/api/classes/{cls['id']}/assignments", T, json=body)

        a1 = make(dbms, "ER Diagram: Library System", -30, "Design a complete ER diagram for a college library. Include "
                  "entities, attributes, keys, relationships with cardinality, and at least one weak entity. Submit a PDF.",
                  rubric(("Concept understanding", "Correct entities, keys and relationships", 5,
                          "Entities Book, Member, Loan and Author with primary keys marked; relationships Member borrows Book through Loan, "
                          "Book written by Author."),
                         ("Technical accuracy", "Cardinalities and participation are right", 5,
                          "One member has many loans; each loan is for one book copy; book and author is many-to-many; total participation "
                          "of Loan in borrows."),
                         ("Completeness", "Weak entity, many-to-many resolved", 5,
                          "Fine is a weak entity identified by Loan through an identifying relationship; the Book and Author many-to-many "
                          "is resolved with an associative entity Writes."),
                         ("Presentation", "Readable diagram and explanation", 5,
                          "Clear notation with a legend, keys underlined, and a short explanation of each design choice.")))
        a2 = make(dbms, "Normalisation Worksheet", -14, "Normalise the given relations to 3NF and BCNF. Show functional "
                  "dependencies and prove the decomposition is lossless.",
                  rubric(("Functional dependencies", "Lists every functional dependency in the relation and finds the candidate keys", 6), ("Decomposition", "Decomposes step by step into 2NF, 3NF and BCNF with lossless joins and preserved dependencies", 8), ("Justification", "Explains why each step removes a partial or transitive dependency, with an example anomaly", 6)),
                  day_counting="working")
        a3 = make(dbms, "SQL Lab 3: Joins and Aggregates", -3, "Write SQL queries for the 8 questions in the lab sheet. "
                  "Upload a single .sql file.", rubric(("Correctness", "Each query returns the right rows: correct joins, group by and aggregate functions such as count and avg", 12), ("Query quality", "Readable queries with table aliases, explicit join conditions, and having used only for filtering groups", 5), ("Comments", "A short comment above each query saying what it returns", 3)),
                  allowed_types=["sql", "txt"], penalty_unit="hour", penalty_rate=0.5, max_penalty=6, kind="code", marking_style="strict",
                  hard_cutoff=(NOW + timedelta(days=4)).replace(hour=18, minute=29).isoformat())
        a4 = make(dbms, "Mini Project Proposal", 5, "Submit a 2-page proposal for your DBMS mini project: problem, scope, "
                  "ER sketch and tech stack.", rubric(("Problem clarity", "States who has the problem, why it matters and what success looks like", 4), ("Scope", "Lists the features in and out of scope for the semester, with users and data", 3), ("Design", "An ER sketch of the main entities and a justified choice of tech stack", 3)), max_marks=10)
        a5 = make(dbms, "Transactions Case Study", 12, "Analyse the given schedules for conflict serializability.",
                  [], max_marks=15, status="draft")
        b1 = make(os_, "CPU Scheduling Analysis", -10, "Compare FCFS, SJF and Round Robin for the given process table. "
                  "Include Gantt charts and waiting times.", rubric(("Calculations", "Correct completion, turnaround and waiting times for FCFS, SJF and round robin", 10), ("Analysis", "Compares average waiting times and explains which algorithm suits which workload", 6), ("Charts", "A labelled Gantt chart for each algorithm with the time axis marked", 4)))
        b2 = make(os_, "Deadlock Detection Program", 9, "Implement the Banker's algorithm in Python.", [], max_marks=25,
                  allowed_types=["py", "zip"], kind="code")

        def submit(s, a, at, name, data):
            clock.freeze(at)
            r = c.post(f"/api/assignments/{a['id']}/submit", headers={"Authorization": f"Bearer {s['token']}"},
                       files={"file": (name, data)})
            if r.status_code >= 400:
                print("submit failed", s["user"]["name"], a["title"], r.text)
            return r.json() if r.status_code < 400 else None

        def dl(a):
            return datetime.fromisoformat(a["deadline"])

        # A1: everyone except one; a few late; graded and released
        for i, s in enumerate(studs):
            if i == 11:
                continue
            offset = timedelta(hours=-random.randint(2, 60))
            if i in (3, 7):
                offset = timedelta(hours=30 + i)  # late
            if i == 9:
                offset = timedelta(minutes=8)  # inside grace
            text = ER_TEXT if i not in (4, 5) else ER_TEXT  # 4 and 5 identical text -> similarity flag
            submit(s, a1, dl(a1) + offset, f"ER_{s['user']['name'].split()[0]}.pdf",
                   pdf(text if i in (4, 5) else vary(ER_TEXT, i), f"ER Diagram - {s['user']['name']}"))
            if i == 0:
                submit(s, a1, dl(a1) + offset + timedelta(hours=1), "ER_Arjun_v2.pdf", pdf(vary(ER_TEXT, 99), "ER Diagram v2 - Arjun"))

        clock.freeze(dl(a1) + timedelta(days=4))
        ws = c.get(f"/api/assignments/{a1['id']}/roster", headers={"Authorization": f"Bearer {T}"}).json()
        crit1 = a1["criteria"]
        feedback = ["Well-structured diagram; cardinalities are precise.", "Good attempt. Resolve the many-to-many with an associative entity.",
                    "Weak entity is missing its identifying relationship.", "Excellent explanation and clean notation.",
                    "Keys are not marked on two entities; otherwise solid."]
        for i, row in enumerate(ws["rows"]):
            if not row["submission"]:
                continue
            base = [random.choice([3, 3.5, 4, 4.5, 5]) for _ in crit1]
            if i in (2, 10):
                base = [2, 2.5, 2, 3]
            fb = ("The diagram is missing key pieces: mark primary keys, resolve the many-to-many with an associative "
                  "entity, and add the weak entity's identifying relationship.") if sum(base) < 12 else random.choice(feedback)
            put(f"/api/assignments/{a1['id']}/grade/{row['student']['id']}", T, json={
                "criteria_scores": {cr["id"]: {"score": sc, "comment": ""} for cr, sc in zip(crit1, base)},
                "feedback": fb})
        # the two students who query their marks below got lower marks on what they query
        for s_, sc, fb in ((studs[2], [3.5, 3, 2, 3.5], "Good entities, but the weak entity and its identifying relationship are missing."),
                           (studs[4], [4, 2.5, 4, 4], "Cardinalities are not shown for Member and Loan.")):
            if any(r["student"]["id"] == s_["user"]["id"] and r["submission"] for r in ws["rows"]):
                put(f"/api/assignments/{a1['id']}/grade/{s_['user']['id']}", T, json={
                    "criteria_scores": {cr["id"]: {"score": v, "comment": ""} for cr, v in zip(crit1, sc)}, "feedback": fb})
        post(f"/api/assignments/{a1['id']}/release", T, json={})

        # A2 (working days): mixed; graded but some not released yet
        for i, s in enumerate(studs):
            if i in (2, 11):
                continue
            offset = timedelta(hours=-random.randint(1, 40)) if i not in (6, 10) else timedelta(days=2, hours=3)
            submit(s, a2, dl(a2) + offset, f"Normalisation_{s['user']['roll_number']}.pdf", pdf(vary(NORMAL_TEXT, i), "Normalisation"))
        clock.freeze(dl(a2) + timedelta(days=3))
        ws = c.get(f"/api/assignments/{a2['id']}/roster", headers={"Authorization": f"Bearer {T}"}).json()
        crit2 = a2["criteria"]
        for i, row in enumerate(ws["rows"][:6]):
            if row["submission"]:
                scores = [random.choice([4, 5, 6]), random.choice([5, 6, 7, 8]), random.choice([3, 4, 5, 6])]
                if i == 2:
                    scores = [2, 3, 2]
                put(f"/api/assignments/{a2['id']}/grade/{row['student']['id']}", T, json={
                    "criteria_scores": {cr["id"]: {"score": sc} for cr, sc in zip(crit2, scores)},
                    "feedback": "Dependencies identified correctly; justify losslessness more formally."})
        post(f"/api/assignments/{a2['id']}/release", T, json={"student_ids": [r["student"]["id"] for r in ws["rows"][:4]]})

        # A3 (hourly penalty, cutoff open): recent, ungraded
        for i, s in enumerate(studs):
            if i in (2, 8, 11):
                continue
            off = timedelta(hours=-random.randint(1, 30)) if i not in (1, 5) else timedelta(hours=5 + i)
            sql = SQL_TEXT if i in (1, 9) else vary_sql(i)
            submit(s, a3, dl(a3) + off, f"lab3_{s['user']['roll_number']}.sql", (sql + f"-- by {s['user']['name']}\n").encode())

        # A4 upcoming: a few early submissions
        for s, (title, body) in zip(studs[:4], PROPOSALS):
            submit(s, a4, NOW - timedelta(hours=random.randint(2, 20)), "proposal.pdf", pdf(body, f"Mini Project Proposal: {title}"))

        # OS
        for i, s in enumerate(studs[:8]):
            if i == 6:
                continue
            off = timedelta(hours=-random.randint(1, 30)) if i != 2 else timedelta(days=1, hours=2)
            submit(s, b1, dl(b1) + off, "scheduling.pdf", pdf(vary(OS_TEXT, i), "CPU Scheduling"))

        # Requests
        clock.freeze(NOW - timedelta(hours=6))
        post(f"/api/assignments/{a4['id']}/extensions", studs[6]["token"], json={
            "kind": "extension", "reason": "I have a hackathon final on the deadline day (certificate attached on request).",
            "requested_deadline": (NOW + timedelta(days=7)).replace(hour=18, minute=29).isoformat()})
        post(f"/api/assignments/{a3['id']}/extensions", studs[2]["token"], json={
            "kind": "exemption", "reason": "I was admitted to hospital with dengue from 2nd to 6th. Discharge summary available."})
        crit_by = {c["title"]: c["id"] for c in a1["criteria"]}
        post(f"/api/assignments/{a1['id']}/appeals", studs[2]["token"], json={
            "message": "I think my weak entity Fine was overlooked. It is on page 1 with its identifying relationship to Loan.",
            "criteria": [crit_by["Completeness"]]})
        clock.freeze(NOW - timedelta(hours=26))
        q = post(f"/api/assignments/{a1['id']}/appeals", studs[4]["token"], json={
            "message": "The cardinality between Member and Loan is shown as 1 to many on page 2, under the diagram.",
            "criteria": [crit_by["Technical accuracy"]]})
        clock.freeze(NOW - timedelta(hours=20))
        cur = c.get(f"/api/appeals/{q['id']}", headers={"Authorization": f"Bearer {T}"}).json()
        tech = next(r for r in cur["rubric"] if r["title"] == "Technical accuracy")
        post(f"/api/appeals/{q['id']}/resolve", T, json={
            "status": "resolved", "response": "You're right, it's on page 2. I've added a mark.",
            "criteria_scores": {tech["id"]: min(5, (tech["current"] or 0) + 1)}})
        clock.freeze(NOW - timedelta(hours=5))
        post(f"/api/assignments/{a2['id']}/appeals", studs[0]["token"], json={
            "message": "For Q3 I proved the decomposition is lossless using the common attribute as a key of R2. Could you check the justification again?",
            "criteria": [next(c["id"] for c in a2["criteria"] if c["title"] == "Justification")]})
        clock.freeze(NOW - timedelta(hours=2))
        c.post(f"/api/assignments/{a4['id']}/comments", headers={"Authorization": f"Bearer {studs[1]['token']}"},
               json={"body": "Ma'am, can the proposal include a team of 3?"})
        c.post(f"/api/assignments/{a4['id']}/comments", headers={"Authorization": f"Bearer {T}"},
               json={"body": "Yes, teams of up to 3 are fine. One submission per team member please."})
        clock.freeze(NOW - timedelta(hours=3))
        seed_study(c, T, studs, dbms, os_, a3, a4, b2)
        seed_community(c, T, studs, dbms, os_)
        seed_verification_queue(studs)
        clock.freeze(None)
        print("Seeded. Admin: admin@demo.edu · Teacher: meera@demo.edu · Student: arjun@demo.edu (password: DEMO_PASSWORD if set, otherwise demo1234)")


def seed_study(c, T, studs, dbms, os_, a3, a4, b2):
    """Study materials, a private conversation and a few days of focus sessions."""
    H = lambda tok: {"Authorization": f"Bearer {tok}"}  # noqa: E731
    mats = [
        (dbms, "Unit 1 slides: ER modelling", "Unit 1: Data modelling", "Go through slides 12 to 30 before the lab.",
         "https://www.youtube.com/results?search_query=er+diagram+tutorial", ("unit1-er-modelling.pdf", "Unit 1: ER modelling. Entities, attributes, keys, relationships, cardinality, weak entities.")),
        (dbms, "Normal forms cheat sheet", "Unit 2: Normalisation", "One page summary of 1NF to BCNF with examples.", "",
         ("normal-forms-cheat-sheet.pdf", "1NF: atomic values. 2NF: no partial dependency. 3NF: no transitive dependency. BCNF: every determinant is a key.")),
        (dbms, "SQL practice database", "Unit 3: SQL", "Load this into MySQL or SQLite and try the lab questions first.", "", None),
        (os_, "Scheduling algorithms notes", "Unit 2: Process scheduling", "Worked examples for FCFS, SJF, SRTF and Round Robin.", "", None),
    ]
    for cls, title, topic, body, link, file in mats:
        files = [("files", (file[0], pdf(file[1], title), "application/pdf"))] if file else []
        c.post(f"/api/classes/{cls['id']}/materials", headers=H(T), data={"title": title, "topic": topic, "body": body, "links": link}, files=files)
    arjun = studs[0]
    c.post(f"/api/assignments/{a4['id']}/private", headers=H(arjun["token"]),
           json={"body": "Ma'am, can our mini project use MongoDB instead of MySQL, or does it have to be relational?"})
    c.post(f"/api/assignments/{a4['id']}/private?student_id={arjun['user']['id']}", headers=H(T),
           json={"body": "Keep it relational for this course, since the proposal is marked on the ER design. You can add MongoDB for logs if you want."})
    base = clock.now()
    for day, mins, a in [(6, 50, a3), (5, 25, None), (3, 75, a3), (2, 25, a4), (1, 50, a4), (0, 25, b2)]:
        for k in range(mins // 25):
            clock.freeze(base - timedelta(days=day, hours=2 + k))
            c.post("/api/focus", headers=H(arjun["token"]), json={"minutes": 25, "assignment_id": a["id"] if a else None})
    clock.freeze(base)


def seed_community(c, T, studs, dbms, os_):
    """Shared notes in every state, and a few class notices with some already seen."""
    H = lambda tok: {"Authorization": f"Bearer {tok}"}  # noqa: E731
    base = clock.now()

    def share(tok, cls, title, topic, desc, fname, text, hours_ago):
        clock.freeze(base - timedelta(hours=hours_ago))
        r = c.post(f"/api/classes/{cls['id']}/notes", headers=H(tok), data={"title": title, "topic": topic, "description": desc},
                   files=[("files", (fname, pdf(text, title), "application/pdf"))])
        if r.status_code >= 400:
            raise SystemExit(f"note {title} -> {r.status_code} {r.text}")
        return r.json()

    def approve(n, hours_ago):
        clock.freeze(base - timedelta(hours=hours_ago))
        c.post(f"/api/notes/{n['id']}/decision", headers=H(T), json={"approve": True})

    teacher_note = share(T, dbms, "Exam pointers: Units 1 to 4", "Exam prep",
                         "What will definitely come in the end-sem. Practise the starred questions twice.", "dbms-exam-pointers.pdf",
                         "Unit 1: draw an ER diagram with a weak entity. Unit 2: decompose to BCNF and show it is lossless. "
                         "Unit 3: write queries with GROUP BY and HAVING, and a correlated subquery. Unit 4: conflict serialisability "
                         "with a precedence graph, and two-phase locking.", 70)
    n1 = share(studs[1]["token"], dbms, "Normalisation in one page (handwritten)", "Unit 2: Normalisation",
               "Scanned from my notebook. Has the 2NF to 3NF example Ma'am did in class.", "normalisation-handwritten.pdf",
               "Functional dependencies, closure of attributes, candidate keys. 2NF removes partial dependencies; "
               "3NF removes transitive ones. Worked example: Student(roll, name, course, faculty).", 60)
    approve(n1, 58)
    n2 = share(studs[3]["token"], dbms, "SQL joins cheat sheet", "Unit 3: SQL", "Inner, left, right, full and self joins with tiny examples.",
               "sql-joins.pdf", "INNER JOIN keeps matching rows. LEFT JOIN keeps every row from the left table. "
               "A self join compares rows of the same table, e.g. employees and their managers.", 40)
    approve(n2, 39)
    n3 = share(studs[4]["token"], os_, "Round Robin worked examples", "Unit 2: Process scheduling",
               "Gantt charts for quantum 2 and 4, with average waiting time.", "round-robin.pdf",
               "Processes P1 to P4 with burst times 5, 3, 1, 2. Quantum 2: average waiting time 4.75 ms.", 30)
    approve(n3, 29)
    share(studs[5]["token"], dbms, "Transactions and ACID summary", "Unit 4: Transactions",
          "My summary of the ACID lecture plus the schedule examples.", "acid-summary.pdf",
          "Atomicity, consistency, isolation, durability. Serial and serialisable schedules. Conflict pairs: read-write, "
          "write-read, write-write on the same item.", 5)
    share(studs[6]["token"], dbms, "Previous year paper answers", "Exam prep",
          "Answers to the 2025 paper. WhatsApp me on 9876501234 for the full set.", "pyq-answers.pdf",
          "Q1 ER diagram for a hospital. Q2 normalise to 3NF. Q3 SQL queries on the Sailors database.", 3)
    for k, s in enumerate(studs[:9]):  # some downloads and helpful votes
        clock.freeze(base - timedelta(hours=20 - k))
        for n in (teacher_note, n1, n2):
            if (k + len(n["title"])) % 3:
                c.get(f"/api/notes/{n['id']}/files/{n['files'][0]['id']}", headers=H(s["token"]))
                if k % 2 == 0 and s is not studs[1] and s is not studs[3]:
                    c.post(f"/api/notes/{n['id']}/helpful", headers=H(s["token"]))

    def notice(cls, hours_ago, **body):
        clock.freeze(base - timedelta(hours=hours_ago))
        r = c.post(f"/api/classes/{cls['id']}/alerts", headers=H(T), json=body)
        if r.status_code >= 400:
            raise SystemExit(f"notice -> {r.status_code} {r.text}")
        return r.json()

    ist = timedelta(hours=5, minutes=30)  # the practical ends at midnight, India time
    end_of_day = (datetime.combine((NOW + ist).date(), datetime.max.time().replace(microsecond=0), tzinfo=timezone.utc) - ist).isoformat()
    lab = notice(dbms, 2, kind="practical", priority="urgent", title="Practical today in Lab 2 at 2:30 pm",
                 body="SQL lab practical. Bring your laptops fully charged with MySQL Workbench installed. Attendance will be taken.",
                 expires_at=end_of_day)
    quiz = notice(os_, 20, kind="test", priority="important", title="Unit test on Friday: Process scheduling",
                  body="20 marks, 30 minutes. FCFS, SJF, Round Robin and priority scheduling. Calculators allowed.",
                  expires_at=(NOW + timedelta(days=3)).isoformat())
    notice(dbms, 26, kind="general", title="Mini project demos in the last week of December",
           body="Demos will be held in Lab 2. Each team gets 10 minutes. A sign-up sheet will be shared next week.")
    notice(dbms, 120, kind="room", title="Thursday's lecture moved to Room 304",
           body="Lab 2 is booked for the hackathon.")
    for k, s in enumerate(studs):
        clock.freeze(base - timedelta(hours=1, minutes=k))
        if k and k % 3:
            c.post(f"/api/alerts/{lab['id']}/seen", headers=H(s["token"]))
        if k < 8 and k % 2:
            c.post(f"/api/alerts/{quiz['id']}/seen", headers=H(s["token"]))
    clock.freeze(base)


def seed_verification_queue(studs):
    """People waiting for the admin, with what the checks found."""
    def chk(key, label, result, detail):
        return {"key": key, "label": label, "result": result, "detail": detail}

    with SessionLocal() as db:
        ws = accounts.institution(db)
        admins = [u for u in db.query(app_models().User).filter_by(role="admin")]
        cases = [
            ("Tanvi Joshi", "tanvi@demo.edu", "student", ROLL(41), "student_signup",
             {"programme": P["programme"], "department": P["department"], "year_of_study": 3, "semester": 5},
             {"institution": COLLEGE, "name": "JOSHI TANVI MILIND", "id_number": ROLL(41), "programme": P["short_programme"],
              "valid_until": "2027-06-30", "card_type": "student", "legibility": "clear"},
             [chk("card", "College ID card", "pass", "A college ID card was found."),
              chk("institution", "College", "pass", f"Card is from {COLLEGE}."),
              chk("id_number", "ID number", "pass", f"{ROLL(41)} matches what you entered."),
              chk("name", "Name", "review", "The card says “JOSHI TANVI MILIND”, which only partly matches “Tanvi Joshi”."),
              chk("face", "Face match", "pass", "Your face matches the photo on the card."),
              chk("liveness", "Liveness", "pass", "You followed the head-turn prompt."),
              chk("duplicate", "One account per person", "pass", "No other account has this face.")], 0.71, None),
            ("Rahul Verma", "rahul.v@demo.edu", "student", ROLL(52), "student_signup",
             {"programme": P["programme"], "department": P["department"], "year_of_study": 3, "semester": 5},
             {"institution": COLLEGE, "name": "RAHUL VERMA", "id_number": ROLL(52), "programme": P["short_programme"],
              "valid_until": "2027-06-30", "card_type": "student", "legibility": "clear"},
             [chk("card", "College ID card", "pass", "A college ID card was found."),
              chk("institution", "College", "pass", f"Card is from {COLLEGE}."),
              chk("id_number", "ID number", "pass", f"{ROLL(52)} matches what you entered."),
              chk("name", "Name", "pass", "“RAHUL VERMA” matches."),
              chk("face", "Face match", "pass", "Your face matches the photo on the card."),
              chk("liveness", "Liveness", "pass", "You followed the head-turn prompt."),
              chk("duplicate", "One account per person", "review",
                  "This face is very similar to an existing account. An admin will check it isn't a second account.")],
             0.66, studs[4]["user"]["id"]),
            ("Prof. Anil Shetty", "anil.shetty@demo.edu", "teacher", STAFF(1230), "teacher_request",
             {"department": P["other_department"], "designation": "Assistant Professor"},
             {"institution": COLLEGE, "name": "PROF. ANIL SHETTY", "id_number": STAFF(1230), "department": P["other_department"],
              "card_type": "staff", "legibility": "clear"},
             [chk("card", "College ID card", "pass", "A college ID card was found."),
              chk("institution", "College", "pass", f"Card is from {COLLEGE}."),
              chk("id_number", "ID number", "pass", f"{STAFF(1230)} matches what you entered."),
              chk("name", "Name", "pass", "“PROF. ANIL SHETTY” matches."),
              chk("face", "Face match", "pass", "Your face matches the photo on the card."),
              chk("liveness", "Liveness", "pass", "You followed the head-turn prompt."),
              chk("duplicate", "One account per person", "pass", "No other account has this face.")], 0.78, None),
        ]
        for name, email, role, roll, kind, fields, extracted, checks, score, dup in cases:
            u = accounts.create_user(db, name=name, email=email, password=PW, role=role, workspace_id=ws.id,
                                     status="pending", roll_number=roll, **fields)
            outcome = "review" if any(c["result"] != "pass" for c in checks) else "pass"
            req = VerificationRequest(workspace_id=ws.id, user_id=u.id, kind=kind, status="pending",
                                      entered={"name": name, "email": email, "roll_number": roll, **fields, "live_camera": True},
                                      report={"outcome": outcome, "checks": checks, "extracted": extracted,
                                              "face_score": score, "liveness": 0.21, "duplicate_of": dup})
            db.add(req)
            db.flush()
            card = id_card_png(extracted["name"], roll, extracted.get("programme") or extracted.get("department"),
                               staff=role == "teacher", valid=extracted.get("valid_until"))
            accounts.save_identity_files(req, card, ".png", [camera_png(0), camera_png(1)])
            audit.record(db, action="user.verification_requested", entity="user", entity_id=u.id, actor_id=u.id,
                         workspace_id=ws.id, data={"role": role, "kind": kind, "outcome": outcome, "face_score": score})
        raw, hashed = accounts.new_token()
        db.add(StaffInvite(workspace_id=ws.id, email="pooja.nair@demo.edu", name="Dr. Pooja Nair", employee_id=STAFF(1301),
                           department="Electronics", designation="Professor", token_hash=hashed,
                           expires_at=clock.now() + timedelta(days=6), created_by=admins[0].id))
        for email, roll, summary in [("fake.student@gmail.com", ROLL(999), f"The card shows {ROLL(14)}, but you entered {ROLL(999)}."),
                                     ("x.user@demo.edu", ROLL(7), "Your face doesn't match the photo on the ID card.")]:
            db.add(VerificationAttempt(workspace_id=ws.id, email=email, roll_number=roll, outcome="failed", summary=summary))
        # A month at the gate: every verified student got in automatically, a few after retaking a blurry photo,
        # and the people now waiting for the admin each left a "sent to admin" attempt.
        from sqlalchemy import select as _select
        from app.models import User as _User
        rng = random.Random(7)
        verified = db.execute(_select(_User).where(_User.workspace_id == ws.id, _User.role == "student", _User.status == "verified")).scalars().all()
        for n, u in enumerate(verified):
            at = clock.now() - timedelta(days=rng.randint(2, 27), hours=rng.randint(0, 12))
            if n % 4 == 1:  # took a second photo first
                db.add(VerificationAttempt(workspace_id=ws.id, email=u.email, roll_number=u.roll_number, outcome="retake",
                                           summary="The ID number on the card couldn't be read.", created_at=at - timedelta(minutes=4)))
            db.add(VerificationAttempt(workspace_id=ws.id, email=u.email, roll_number=u.roll_number, outcome="verified", summary="approved", created_at=at))
        for r in db.execute(_select(VerificationRequest).where(VerificationRequest.workspace_id == ws.id, VerificationRequest.status == "pending")).scalars():
            db.add(VerificationAttempt(workspace_id=ws.id, email=r.entered.get("email", ""), roll_number=r.entered.get("roll_number"),
                                       outcome="pending", summary="review", created_at=clock.now() - timedelta(hours=3)))
        db.commit()


def app_models():
    import app.models as m
    return m


if __name__ == "__main__":
    main()
