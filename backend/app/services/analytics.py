"""Student Success and class analytics, including an explainable risk signal.

The risk signal is a transparent rule-based score, not a black-box model. It
exists to prompt supportive outreach by staff; it is never shown to classmates
and never used as a grade or label.
"""
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core import clock
from app.models import Assignment, ClassMember, User
from app.services.assess import assess, policy_for


def class_students(db: Session, class_id: str) -> list[User]:
    return list(db.execute(select(User).join(ClassMember, ClassMember.user_id == User.id)
                           .where(ClassMember.class_id == class_id, ClassMember.role == "student")
                           .order_by(User.name)).scalars())


def class_matrix(db: Session, class_id: str):
    assignments = list(db.execute(select(Assignment).where(Assignment.class_id == class_id, Assignment.status != "draft")
                                  .order_by(Assignment.deadline)).scalars())
    students = class_students(db, class_id)
    matrix = {}
    for a in assignments:
        pol = policy_for(db, a)
        for s in students:
            matrix[(a.id, s.id)] = assess(db, a, s, pol)
    return assignments, students, matrix


def risk_for(records: list, now) -> dict:
    """records: list of (assignment, assessment) for one student, past-deadline only."""
    due = [(a, r) for a, r in records if r.effective_deadline <= now or r.submission is not None]
    reasons = []
    score = 0
    if not due:
        return {"level": "none", "score": 0, "reasons": []}
    missing = [a for a, r in due if r.state == "missing"]
    late = [a for a, r in due if r.evaluation and r.evaluation.status == "late"]
    pcts = [float(r.final / Decimal(a.max_marks)) * 100 for a, r in due if r.final is not None and r.grade and r.grade.status == "released"]
    if missing:
        score += 25 * len(missing)
        reasons.append(f"{len(missing)} missing assignment(s): " + ", ".join(a.title for a in missing[:3]))
    recent = due[-3:]
    if len(recent) >= 2 and sum(1 for _, r in recent if r.state == "missing" or (r.evaluation and r.evaluation.status == "late")) >= 2:
        score += 15
        reasons.append("2 or more of the last 3 assignments were late or missing")
    if late and len(late) / len(due) >= 0.5:
        score += 20
        reasons.append(f"Late on {len(late)} of {len(due)} assignments")
    if pcts:
        avg = sum(pcts) / len(pcts)
        if avg < 40:
            score += 45
            reasons.append(f"Average score {avg:.0f}% is below 40%")
        elif avg < 55:
            score += 20
            reasons.append(f"Average score {avg:.0f}% is below 55%")
        if len(pcts) >= 3 and pcts[-1] < pcts[-3] - 15:
            score += 20
            reasons.append(f"Scores dropped from {pcts[-3]:.0f}% to {pcts[-1]:.0f}% over the last three")
    level = "high" if score >= 45 else "medium" if score >= 20 else "low"
    return {"level": level, "score": min(score, 100), "reasons": reasons}


def class_analytics(db: Session, class_id: str) -> dict:
    now = clock.now()
    assignments, students, m = class_matrix(db, class_id)
    per_assignment = []
    for a in assignments:
        rows = [m[(a.id, s.id)] for s in students]
        submitted = [r for r in rows if r.submission]
        on_time = [r for r in submitted if r.evaluation.status in ("on_time", "within_grace")]
        graded = [r for r in rows if r.final is not None]
        avg_pct = (sum(float(r.final) for r in graded) / len(graded) / float(a.max_marks) * 100) if graded else None
        dist = [0] * 5
        for r in graded:
            pct = float(r.final) / float(a.max_marks) * 100
            dist[min(int(pct // 20), 4)] += 1
        per_assignment.append({
            "id": a.id, "title": a.title, "deadline": a.deadline, "max_marks": float(a.max_marks),
            "students": len(rows), "submitted": len(submitted), "on_time": len(on_time),
            "late": len(submitted) - len(on_time), "missing": sum(1 for r in rows if r.state == "missing"),
            "graded": len(graded), "avg_pct": None if avg_pct is None else round(avg_pct, 1), "distribution": dist,
            "past_deadline": a.deadline <= now,
        })
    per_student = []
    for s in students:
        recs = [(a, m[(a.id, s.id)]) for a in assignments]
        due = [(a, r) for a, r in recs if a.deadline <= now or r.submission]
        sub = [r for _, r in due if r.submission]
        ontime = [r for r in sub if r.evaluation.status in ("on_time", "within_grace")]
        graded = [(a, r) for a, r in recs if r.final is not None]
        avg = (sum(float(r.final) / float(a.max_marks) for a, r in graded) / len(graded) * 100) if graded else None
        per_student.append({
            "student": {"id": s.id, "name": s.name, "roll_number": s.roll_number, "email": s.email},
            "completion_pct": round(len(sub) / len(due) * 100) if due else None,
            "on_time_pct": round(len(ontime) / len(sub) * 100) if sub else None,
            "avg_pct": None if avg is None else round(avg, 1),
            "missing": sum(1 for _, r in due if r.state == "missing"),
            "risk": risk_for(recs, now),
        })
    total_due = sum(p["students"] for p in per_assignment if p["past_deadline"])
    total_sub = sum(p["submitted"] for p in per_assignment if p["past_deadline"])
    return {
        "assignments": per_assignment, "students": per_student,
        "summary": {
            "students": len(students), "assignments": len(assignments),
            "submission_rate": round(total_sub / total_due * 100, 1) if total_due else None,
            "on_time_rate": round(sum(p["on_time"] for p in per_assignment) / max(1, sum(p["submitted"] for p in per_assignment)) * 100, 1)
            if any(p["submitted"] for p in per_assignment) else None,
            "at_risk": sum(1 for p in per_student if p["risk"]["level"] in ("high", "medium")),
            "to_grade": sum(p["submitted"] - p["graded"] for p in per_assignment if p["submitted"] > p["graded"]),
        },
    }
