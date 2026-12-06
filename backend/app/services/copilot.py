"""Assignment Copilot (records-based).

Answers common questions directly from platform records, with no language
model in the loop, so answers are exact and respect permissions: a student
only ever sees their own records; staff see their own classes.
"""
import re
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core import clock
from app.models import Assignment, ClassMember, ClassRoom, User
from app.services.assess import assess, policy_for


def _fmt(dt, tz):
    return dt.astimezone(ZoneInfo(tz)).strftime("%a %d %b, %I:%M %p")


def _match_assignment(question: str, assignments: list[Assignment]) -> Assignment | None:
    q = question.lower()
    best, best_score = None, 0
    for a in assignments:
        words = [w for w in re.findall(r"[a-z0-9]+", a.title.lower()) if len(w) > 2]
        cls_words = []
        score = sum(1 for w in words + cls_words if w in q)
        if score > best_score:
            best, best_score = a, score
    return best


def answer(db: Session, user: User, question: str) -> dict:
    q = question.lower().strip()
    memberships = db.execute(select(ClassMember).where(ClassMember.user_id == user.id)).scalars().all()
    class_ids = [m.class_id for m in memberships]
    staff_ids = [m.class_id for m in memberships if m.role in ("teacher", "ta")]
    assignments = db.execute(select(Assignment).where(Assignment.class_id.in_(class_ids), Assignment.status != "draft")
                             .order_by(Assignment.deadline)).scalars().all() if class_ids else []
    now = clock.now()
    target = _match_assignment(q, assignments)

    if staff_ids and re.search(r"(haven'?t|not|missing|who).*(submit)", q):
        pool = [a for a in assignments if a.class_id in staff_ids]
        a = target if target and target.class_id in staff_ids else next((x for x in reversed(pool) if x.deadline < now), pool[-1] if pool else None)
        if not a:
            return {"answer": "You have no assignments yet.", "items": []}
        students = db.execute(select(User).join(ClassMember, ClassMember.user_id == User.id)
                              .where(ClassMember.class_id == a.class_id, ClassMember.role == "student")).scalars().all()
        pol = policy_for(db, a)
        missing = [s for s in students if assess(db, a, s, pol).submission is None]
        return {"answer": f"{len(missing)} of {len(students)} students have not submitted \"{a.title}\".",
                "items": [f"{s.name}" + (f" ({s.roll_number})" if s.roll_number else "") for s in missing],
                "link": f"/assignments/{a.id}"}

    if staff_ids and re.search(r"(awaiting|need|pending|left).*(grad|evaluat|mark)|ungraded", q):
        items = []
        for a in [x for x in assignments if x.class_id in staff_ids]:
            pol = policy_for(db, a)
            students = db.execute(select(User).join(ClassMember, ClassMember.user_id == User.id)
                                  .where(ClassMember.class_id == a.class_id, ClassMember.role == "student")).scalars().all()
            n = sum(1 for s in students if (r := assess(db, a, s, pol)).submission is not None and r.grade is None)
            if n:
                items.append(f"{a.title}: {n} to grade")
        return {"answer": "Here is what is waiting for evaluation." if items else "Nothing is waiting for evaluation.",
                "items": items}

    if staff_ids and re.search(r"late", q) and re.search(r"report|list|who", q):
        a = target if target and target.class_id in staff_ids else None
        pool = [a] if a else [x for x in assignments if x.class_id in staff_ids]
        items = []
        for x in pool:
            pol = policy_for(db, x)
            students = db.execute(select(User).join(ClassMember, ClassMember.user_id == User.id)
                                  .where(ClassMember.class_id == x.class_id, ClassMember.role == "student")).scalars().all()
            for s in students:
                r = assess(db, x, s, pol)
                if r.evaluation and r.evaluation.status == "late":
                    items.append(f"{s.name} — {x.title}: penalty {r.penalty}")
        return {"answer": f"{len(items)} late submission(s).", "items": items}

    if re.search(r"next|upcoming|due|deadline", q):
        upcoming = []
        for a in assignments:
            if a.class_id in staff_ids:
                continue
            r = assess(db, a, user)
            if r.state in ("pending",) and r.effective_deadline > now:
                upcoming.append((r.effective_deadline, a))
        upcoming.sort(key=lambda t: t[0])
        if not upcoming:
            return {"answer": "You have no pending deadlines. Nice.", "items": []}
        d, a = upcoming[0]
        return {"answer": f"Your next deadline is \"{a.title}\" on {_fmt(d, a.timezone)}.",
                "items": [f"{x.title} — {_fmt(dd, x.timezone)}" for dd, x in upcoming[:5]], "link": f"/assignments/{a.id}"}

    student_pool = [a for a in assignments if a.class_id not in staff_ids]
    if target is None and student_pool:
        if re.search(r"why|deduct|penalt|lost|marks|grade|score|feedback|got", q):
            # marks questions default to the most recently released grade
            released = [a for a in student_pool if (g := assess(db, a, user).grade) is not None and g.status == "released"]
            if released:
                target = max(released, key=lambda a: a.deadline)
        if target is None:
            past = [a for a in student_pool if a.deadline <= now]
            target = past[-1] if past else student_pool[0]

    if target and target.class_id not in staff_ids:
        r = assess(db, target, user)
        if re.search(r"submit|upload|receiv", q):
            if r.submission:
                s = r.submission
                return {"answer": f"Yes. \"{target.title}\" was received on {_fmt(s.received_at, target.timezone)} "
                                  f"(version {s.version}, receipt {s.receipt_id}).",
                        "items": [f"File: {s.filename}", f"SHA-256: {s.sha256[:16]}…"], "link": f"/assignments/{target.id}"}
            return {"answer": f"No submission found for \"{target.title}\" yet.", "items": [], "link": f"/assignments/{target.id}"}
        if re.search(r"why|deduct|penalt|lost|marks|grade|score|feedback|got", q):
            if r.grade is None or r.grade.status != "released":
                extra = [f"Penalty if graded now: {r.penalty}"] if r.evaluation else []
                return {"answer": f"\"{target.title}\" has not been graded and released yet.", "items": extra + r.explanation[:3],
                        "link": f"/assignments/{target.id}"}
            items = list(r.explanation)
            if r.grade.feedback:
                items.append(f"Teacher feedback: {r.grade.feedback}")
            return {"answer": f"You received {r.final} / {target.max_marks} for \"{target.title}\" "
                              f"(awarded {r.grade.awarded}, penalty {r.penalty}).", "items": items, "link": f"/assignments/{target.id}"}

    return {"answer": "I can answer questions about your submissions, deadlines, penalties and marks.",
            "items": ["Did my assignment get submitted?", "What is my next deadline?", "Why did I lose marks?"]
            + (["Who hasn't submitted?", "What is awaiting grading?", "Late submission report"] if staff_ids else [])}
