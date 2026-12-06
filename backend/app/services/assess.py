"""Bridges stored records to the FairDeadline engine.

Lateness and penalties are always recomputed from the server receipt time and
the *current* policy, so changing a deadline, granting an extension or adding
a holiday recalculates every affected student automatically.
"""
from dataclasses import dataclass, replace
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core import clock
from app.models import Assignment, ClassRoom, Extension, Grade, Submission, User, Workspace
from app.services.fairdeadline import Evaluation, LatePolicy, evaluate, final_marks


def policy_for(db: Session, a: Assignment) -> LatePolicy:
    cls = db.get(ClassRoom, a.class_id)
    ws = db.get(Workspace, cls.workspace_id)
    return LatePolicy(
        max_marks=Decimal(a.max_marks), deadline=a.deadline, timezone=a.timezone,
        grace_minutes=a.grace_minutes, penalty_rate=Decimal(a.penalty_rate), penalty_mode=a.penalty_mode,
        unit=a.penalty_unit, day_counting=a.day_counting, rounding=a.rounding,
        max_penalty=None if a.max_penalty is None else Decimal(a.max_penalty),
        min_marks=Decimal(a.min_marks), hard_cutoff=a.hard_cutoff,
        holidays=frozenset(h.day for h in ws.holidays), weekend_days=frozenset(ws.weekend_days or []),
    )


def approved_adjustments(db: Session, assignment_id: str, student_id: str):
    rows = db.execute(select(Extension).where(Extension.assignment_id == assignment_id,
                                              Extension.student_id == student_id,
                                              Extension.status == "approved")).scalars().all()
    deadlines = [r.granted_deadline for r in rows if r.kind == "extension" and r.granted_deadline]
    exemption = next((r for r in rows if r.kind == "exemption"), None)
    return (max(deadlines) if deadlines else None), exemption


def evaluate_submission(db: Session, a: Assignment, sub: Submission, policy: LatePolicy | None = None) -> Evaluation:
    policy = policy or policy_for(db, a)
    ext, exemption = approved_adjustments(db, a.id, sub.student_id)
    return evaluate(policy, sub.received_at, extended_deadline=ext, exempt=exemption is not None,
                    exempt_reason=exemption.reason if exemption else None)


def submissions_for(db: Session, a: Assignment, student_id: str) -> list[Submission]:
    return list(db.execute(select(Submission).where(Submission.assignment_id == a.id, Submission.student_id == student_id)
                           .order_by(Submission.version)).scalars())


def graded_submission(db: Session, a: Assignment, subs: list[Submission], policy: LatePolicy) -> tuple[Submission | None, Evaluation | None]:
    accepted = [(s, evaluate_submission(db, a, s, policy)) for s in subs]
    accepted = [(s, e) for s, e in accepted if e.accepted]
    if not accepted:
        return None, None
    if a.graded_version == "latest_on_time":
        on_time = [(s, e) for s, e in accepted if e.status in ("on_time", "within_grace")]
        if on_time:
            return on_time[-1]
    return accepted[-1]


@dataclass
class StudentAssessment:
    student: User
    state: str  # not_open | pending | missing | submitted | late | graded | released | rejected
    submission: Submission | None
    versions: int
    evaluation: Evaluation | None
    grade: Grade | None
    penalty: Decimal
    final: Decimal | None
    explanation: list[str]
    effective_deadline: object


def assess(db: Session, a: Assignment, student: User, policy: LatePolicy | None = None) -> StudentAssessment:
    policy = policy or policy_for(db, a)
    subs = submissions_for(db, a, student.id)
    sub, ev = graded_submission(db, a, subs, policy)
    grade = db.execute(select(Grade).where(Grade.assignment_id == a.id, Grade.student_id == student.id)).scalar_one_or_none()
    ext, _ = approved_adjustments(db, a.id, student.id)
    eff_deadline = max(a.deadline, ext) if ext else a.deadline
    explanation: list[str] = list(ev.explanation) if ev else []
    penalty = ev.penalty if ev else Decimal(0)
    final = None

    if grade is not None and ev is not None:
        ev_used = ev
        if grade.penalty_override is not None:
            ev_used = replace(ev, penalty=Decimal(grade.penalty_override))
            explanation.append(f"Teacher set the penalty to {Decimal(grade.penalty_override):f}: {grade.override_reason}.")
        penalty = ev_used.penalty
        final, notes = final_marks(policy, Decimal(grade.awarded), ev_used)
        explanation.extend(notes)
    elif grade is not None and ev is None:
        final = Decimal(grade.awarded)  # graded without an online submission (e.g. paper)
        explanation.append("Graded by your teacher without an online submission.")

    now = clock.now()
    if sub is None:
        if subs:
            state = "rejected"
        elif a.opens_at and now < a.opens_at:
            state = "not_open"
        else:
            state = "missing" if now > eff_deadline else "pending"
        if grade is not None:
            state = "released" if grade.status == "released" else "graded"
    elif grade is not None:
        state = "released" if grade.status == "released" else "graded"
    else:
        state = "late" if ev.status == "late" else "submitted"

    return StudentAssessment(student, state, sub, len(subs), ev, grade, penalty, final, explanation, eff_deadline)
