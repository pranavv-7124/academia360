from datetime import datetime, timedelta
from decimal import Decimal
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, field_validator, model_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core import clock
from app.core.db import get_db
from app.core.security import current_user, require_class_member, require_class_staff
from app.models import Assignment, ClassMember, ClassRoom, Comment, RubricCriterion, User
from app.serializers import assessment_out, assignment_out
from app.services import audit
from app.services.analytics import class_students
from app.services.assess import assess, policy_for
from app.services.fairdeadline import LatePolicy, evaluate, final_marks
from app.services.files import DEFAULT_TYPES
from app.services.notify import notify

router = APIRouter(prefix="/api", tags=["assignments"])
POLICY_FIELDS = ["deadline", "timezone", "grace_minutes", "penalty_rate", "penalty_mode", "penalty_unit", "day_counting",
                 "rounding", "max_penalty", "min_marks", "hard_cutoff", "max_marks"]


class CriterionIn(BaseModel):
    id: str | None = None
    title: str = Field(min_length=1, max_length=200)
    description: str = Field(default="", max_length=2000)
    max_marks: Decimal = Field(gt=0, le=10000)
    model_answer: str | None = Field(default=None, max_length=10000)


class AssignmentIn(BaseModel):
    title: str = Field(min_length=2, max_length=200)
    description: str = Field(default="", max_length=20000)
    kind: Literal["document", "code", "project", "lab"] = "document"
    max_marks: Decimal = Field(gt=0, le=10000)
    opens_at: datetime | None = None
    deadline: datetime
    timezone: str = "Asia/Kolkata"
    grace_minutes: int = Field(default=0, ge=0, le=10080)
    penalty_rate: Decimal = Field(default=Decimal(0), ge=0)
    penalty_mode: Literal["absolute", "percent"] = "absolute"
    penalty_unit: Literal["day", "hour"] = "day"
    day_counting: Literal["calendar", "working"] = "calendar"
    rounding: Literal["ceil", "exact"] = "ceil"
    max_penalty: Decimal | None = Field(default=None, ge=0)
    min_marks: Decimal = Field(default=Decimal(0), ge=0)
    hard_cutoff: datetime | None = None
    allowed_types: list[str] = Field(default_factory=lambda: list(DEFAULT_TYPES))
    max_file_mb: int = Field(default=25, ge=1, le=500)
    max_versions: int = Field(default=10, ge=1, le=50)
    graded_version: Literal["latest", "latest_on_time"] = "latest"
    status: Literal["draft", "published"] = "published"
    topic: str | None = Field(default=None, max_length=80)
    marking_style: Literal["lenient", "moderate", "strict"] = "moderate"
    criteria: list[CriterionIn] = Field(default_factory=list)

    @field_validator("deadline", "opens_at", "hard_cutoff")
    @classmethod
    def _aware(cls, v):
        if v is not None and v.tzinfo is None:
            raise ValueError("datetime must include a timezone offset")
        return v

    @model_validator(mode="after")
    def _check(self):
        if self.criteria and sum(c.max_marks for c in self.criteria) != self.max_marks:
            raise ValueError(f"Rubric criteria add up to {sum(c.max_marks for c in self.criteria)}, but maximum marks is {self.max_marks}")
        policy = LatePolicy(max_marks=self.max_marks, deadline=self.deadline, timezone=self.timezone,
                            grace_minutes=self.grace_minutes, penalty_rate=self.penalty_rate, penalty_mode=self.penalty_mode,
                            unit=self.penalty_unit, day_counting=self.day_counting, rounding=self.rounding,
                            max_penalty=self.max_penalty, min_marks=self.min_marks, hard_cutoff=self.hard_cutoff)
        try:
            policy.validate()
        except Exception as exc:
            raise ValueError(f"Invalid policy: {exc}")
        if self.opens_at and self.opens_at >= self.deadline:
            raise ValueError("The opening time must be before the deadline")
        return self


class AssignmentPatch(AssignmentIn):
    change_reason: str | None = Field(default=None, max_length=500)


class DuplicateIn(BaseModel):
    class_id: str | None = None
    shift_days: int = Field(default=7, ge=0, le=365)
    title: str | None = None


class PreviewIn(BaseModel):
    max_marks: Decimal = Field(gt=0)
    deadline: datetime
    timezone: str = "Asia/Kolkata"
    grace_minutes: int = 0
    penalty_rate: Decimal = Decimal(0)
    penalty_mode: Literal["absolute", "percent"] = "absolute"
    penalty_unit: Literal["day", "hour"] = "day"
    day_counting: Literal["calendar", "working"] = "calendar"
    rounding: Literal["ceil", "exact"] = "ceil"
    max_penalty: Decimal | None = None
    min_marks: Decimal = Decimal(0)
    hard_cutoff: datetime | None = None
    awarded: Decimal | None = None
    offsets_minutes: list[int] = Field(default_factory=lambda: [0, 10, 60 * 3, 60 * 24 + 1, 60 * 48 + 1, 60 * 24 * 5, 60 * 24 * 14])
    submitted_at: datetime | None = None


class CommentIn(BaseModel):
    body: str = Field(min_length=1, max_length=5000)


def _apply(a: Assignment, body: AssignmentIn):
    data = body.model_dump(exclude={"criteria", "change_reason"})
    data["topic"] = (data.get("topic") or "").strip() or None
    for k, v in data.items():
        setattr(a, k, v)
    if not a.allowed_types:
        a.allowed_types = list(DEFAULT_TYPES)


def _sync_criteria(db: Session, a: Assignment, criteria: list[CriterionIn]):
    existing = {c.id: c for c in a.criteria}
    keep = []
    for i, c in enumerate(criteria):
        row = existing.get(c.id) if c.id else None
        if row is None:
            row = RubricCriterion(assignment_id=a.id)
            db.add(row)
        row.title, row.description, row.max_marks, row.position = c.title, c.description, c.max_marks, i
        row.model_answer = (c.model_answer or "").strip() or None
        keep.append(row)
    for cid, row in existing.items():
        if row not in keep:
            db.delete(row)
    db.flush()
    db.refresh(a)


def _get(db: Session, assignment_id: str, user: User) -> tuple[Assignment, str]:
    a = db.get(Assignment, assignment_id)
    if not a:
        raise HTTPException(404, "Assignment not found")
    role = require_class_member(db, a.class_id, user)
    if role == "student" and a.status == "draft":
        raise HTTPException(404, "Assignment not found")
    return a, role


def _student_ids(db: Session, class_id: str) -> list[str]:
    return [m.user_id for m in db.execute(select(ClassMember).where(ClassMember.class_id == class_id, ClassMember.role == "student")).scalars()]


@router.get("/classes/{class_id}/assignments")
def list_assignments(class_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    role = require_class_member(db, class_id, user)
    q = select(Assignment).where(Assignment.class_id == class_id)
    if role == "student":
        q = q.where(Assignment.status != "draft")
    rows = db.execute(q.order_by(Assignment.deadline.desc())).scalars().all()
    out = []
    students = class_students(db, class_id) if role != "student" else []
    for a in rows:
        pol = policy_for(db, a)
        if role == "student":
            r = assess(db, a, user, pol)
            out.append(assignment_out(a, me=assessment_out(r, include_grade_detail=False)))
        else:
            states = [assess(db, a, s, pol) for s in students]
            out.append(assignment_out(a, staff=True, stats={
                "students": len(states), "submitted": sum(1 for r in states if r.submission),
                "late": sum(1 for r in states if r.evaluation and r.evaluation.status == "late"),
                "missing": sum(1 for r in states if r.state == "missing"),
                "graded": sum(1 for r in states if r.grade), "released": sum(1 for r in states if r.grade and r.grade.status == "released"),
            }))
    return out


@router.post("/classes/{class_id}/assignments")
def create_assignment(class_id: str, body: AssignmentIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_class_staff(db, class_id, user)
    a = Assignment(class_id=class_id, created_by=user.id)
    _apply(a, body)
    db.add(a)
    db.flush()
    _sync_criteria(db, a, body.criteria)
    cls = db.get(ClassRoom, class_id)
    audit.record(db, action="assignment.created", entity="assignment", entity_id=a.id, actor_id=user.id,
                 workspace_id=cls.workspace_id, data={k: getattr(a, k) for k in POLICY_FIELDS} | {"title": a.title})
    if a.status == "published":
        notify(db, _student_ids(db, class_id), "assignment.new", f"New assignment: {a.title}",
               f"{cls.name} · due {a.deadline.isoformat()}", link=f"/assignments/{a.id}")
    db.commit()
    return assignment_out(a, staff=True)


@router.get("/assignments/{assignment_id}")
def get_assignment(assignment_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    a, role = _get(db, assignment_id, user)
    cls = db.get(ClassRoom, a.class_id)
    extra = {"class_name": cls.name, "role": role}
    if role == "student":
        extra["me"] = assessment_out(assess(db, a, user), include_grade_detail=False)
    return assignment_out(a, staff=role != "student", **extra)


@router.put("/assignments/{assignment_id}")
def update_assignment(assignment_id: str, body: AssignmentPatch, user: User = Depends(current_user), db: Session = Depends(get_db)):
    a, role = _get(db, assignment_id, user)
    require_class_staff(db, a.class_id, user)
    before = {k: getattr(a, k) for k in POLICY_FIELDS}
    was_draft = a.status == "draft"
    _apply(a, body)
    _sync_criteria(db, a, body.criteria)
    after = {k: getattr(a, k) for k in POLICY_FIELDS}
    changed = {k: {"from": before[k], "to": after[k]} for k in POLICY_FIELDS if str(before[k]) != str(after[k])}
    if changed and not was_draft and not body.change_reason:
        raise HTTPException(422, "Changing the deadline or penalty policy of a published assignment needs a reason (students will see it).")
    audit.record(db, action="assignment.updated", entity="assignment", entity_id=a.id, actor_id=user.id,
                 data={"policy_changes": changed, "reason": body.change_reason})
    students = _student_ids(db, a.class_id)
    if was_draft and a.status == "published":
        notify(db, students, "assignment.new", f"New assignment: {a.title}", link=f"/assignments/{a.id}")
    elif changed and a.status == "published":
        notify(db, students, "assignment.policy_changed", f"Deadline or policy updated: {a.title}",
               f"Reason: {body.change_reason}. Penalties are recalculated automatically.", link=f"/assignments/{a.id}")
    db.commit()
    return assignment_out(a, staff=True)


@router.delete("/assignments/{assignment_id}")
def delete_assignment(assignment_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    a, _ = _get(db, assignment_id, user)
    if require_class_staff(db, a.class_id, user) != "teacher":
        raise HTTPException(403, "Only the class teacher can delete assignments")
    from app.models import Submission
    if db.execute(select(Submission).where(Submission.assignment_id == a.id).limit(1)).scalar_one_or_none():
        raise HTTPException(409, "This assignment has submissions and cannot be deleted. Close it instead.")
    audit.record(db, action="assignment.deleted", entity="assignment", entity_id=a.id, actor_id=user.id, data={"title": a.title})
    db.delete(a)
    db.commit()
    return {"ok": True}


@router.post("/assignments/{assignment_id}/duplicate")
def duplicate_assignment(assignment_id: str, body: DuplicateIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    a, _ = _get(db, assignment_id, user)
    require_class_staff(db, a.class_id, user)
    target = body.class_id or a.class_id
    require_class_staff(db, target, user)
    shift = timedelta(days=body.shift_days)
    b = Assignment(class_id=target, created_by=user.id)
    for col in Assignment.__table__.columns.keys():
        if col not in ("id", "class_id", "created_by", "created_at"):
            setattr(b, col, getattr(a, col))
    b.title = body.title or f"{a.title} (copy)"
    b.deadline = a.deadline + shift
    b.opens_at = a.opens_at + shift if a.opens_at else None
    b.hard_cutoff = a.hard_cutoff + shift if a.hard_cutoff else None
    b.status = "draft"
    db.add(b)
    db.flush()
    for c in a.criteria:
        db.add(RubricCriterion(assignment_id=b.id, title=c.title, description=c.description, max_marks=c.max_marks, position=c.position,
                               model_answer=c.model_answer))
    audit.record(db, action="assignment.duplicated", entity="assignment", entity_id=b.id, actor_id=user.id, data={"from": a.id})
    db.commit()
    db.refresh(b)
    return assignment_out(b, staff=True)


@router.post("/policy/preview")
def preview_policy(body: PreviewIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    from app.models import Workspace
    ws = db.get(Workspace, user.workspace_id) if user.workspace_id else None
    holidays = frozenset(h.day for h in ws.holidays) if ws else frozenset()
    weekend = frozenset(ws.weekend_days or []) if ws else frozenset({6})
    try:
        policy = LatePolicy(holidays=holidays, weekend_days=weekend, max_marks=body.max_marks, deadline=body.deadline, timezone=body.timezone,
                            grace_minutes=body.grace_minutes, penalty_rate=body.penalty_rate, penalty_mode=body.penalty_mode,
                            unit=body.penalty_unit, day_counting=body.day_counting, rounding=body.rounding,
                            max_penalty=body.max_penalty, min_marks=body.min_marks, hard_cutoff=body.hard_cutoff)
        policy.validate()
    except Exception as exc:
        raise HTTPException(422, str(exc))
    awarded = body.awarded if body.awarded is not None else body.max_marks
    times = [body.submitted_at] if body.submitted_at else [body.deadline + timedelta(minutes=m) for m in body.offsets_minutes]
    rows = []
    for t in times:
        ev = evaluate(policy, t)
        fm, notes = final_marks(policy, min(awarded, body.max_marks), ev)
        rows.append({"submitted_at": t, "status": ev.status, "late_seconds": ev.late_seconds,
                     "counted_units": float(ev.counted_units), "penalty": float(ev.penalty), "final": float(fm),
                     "explanation": list(ev.explanation) + list(notes)})
    return {"awarded": float(awarded), "rows": rows}


@router.get("/assignments/{assignment_id}/roster")
def roster(assignment_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    a, _ = _get(db, assignment_id, user)
    require_class_staff(db, a.class_id, user)
    pol = policy_for(db, a)
    rows = [assessment_out(assess(db, a, s, pol)) for s in class_students(db, a.class_id)]
    counts = {}
    for r in rows:
        counts[r["state"]] = counts.get(r["state"], 0) + 1
    return {"assignment": assignment_out(a, staff=True, class_name=db.get(ClassRoom, a.class_id).name), "rows": rows, "counts": counts,
            "server_time": clock.now()}


@router.post("/assignments/{assignment_id}/remind")
def remind_pending(assignment_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    a, _ = _get(db, assignment_id, user)
    require_class_staff(db, a.class_id, user)
    pol = policy_for(db, a)
    pending = [s.id for s in class_students(db, a.class_id) if assess(db, a, s, pol).submission is None]
    notify(db, pending, "assignment.reminder", f"Reminder: {a.title} is not submitted yet", link=f"/assignments/{a.id}")
    audit.record(db, action="assignment.reminder_sent", entity="assignment", entity_id=a.id, actor_id=user.id, data={"count": len(pending)})
    db.commit()
    return {"reminded": len(pending)}


@router.get("/assignments/{assignment_id}/comments")
def list_comments(assignment_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    a, _ = _get(db, assignment_id, user)
    rows = db.execute(select(Comment).where(Comment.assignment_id == a.id, Comment.private_student_id.is_(None))
                      .order_by(Comment.created_at)).scalars().all()
    staff_ids = {m.user_id for m in db.execute(select(ClassMember).where(ClassMember.class_id == a.class_id,
                                                                          ClassMember.role.in_(["teacher", "ta"]))).scalars()}
    return [{"id": r.id, "body": r.body, "created_at": r.created_at, "author": r.author.name,
             "author_id": r.author_id, "is_staff": r.author_id in staff_ids} for r in rows]


@router.post("/assignments/{assignment_id}/comments")
def add_comment(assignment_id: str, body: CommentIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    a, role = _get(db, assignment_id, user)
    c = Comment(class_id=a.class_id, assignment_id=a.id, author_id=user.id, body=body.body)
    db.add(c)
    if role == "student":
        staff = [m.user_id for m in db.execute(select(ClassMember).where(ClassMember.class_id == a.class_id,
                                                                          ClassMember.role.in_(["teacher", "ta"]))).scalars()]
        notify(db, staff, "comment.new", f"{user.name} asked about {a.title}", body.body[:140], link=f"/assignments/{a.id}")
    else:
        notify(db, _student_ids(db, a.class_id), "comment.new", f"Teacher replied on {a.title}", body.body[:140], link=f"/assignments/{a.id}")
    db.commit()
    return {"id": c.id}


def _private_thread(db: Session, a: Assignment, role: str, user: User, student_id: str | None) -> str:
    """Which student's private conversation this is. Students only ever see their own."""
    if role == "student":
        return user.id
    member = db.execute(select(ClassMember).where(ClassMember.class_id == a.class_id, ClassMember.user_id == student_id,
                                                  ClassMember.role == "student")).scalar_one_or_none() if student_id else None
    if not member:
        raise HTTPException(422, "Choose a student in this class.")
    return student_id


@router.get("/assignments/{assignment_id}/private")
def private_comments(assignment_id: str, student_id: str | None = None, user: User = Depends(current_user), db: Session = Depends(get_db)):
    a, role = _get(db, assignment_id, user)
    sid = _private_thread(db, a, role, user, student_id)
    rows = db.execute(select(Comment).where(Comment.assignment_id == a.id, Comment.private_student_id == sid)
                      .order_by(Comment.created_at)).scalars().all()
    return [{"id": r.id, "body": r.body, "created_at": r.created_at, "author": r.author.name, "author_id": r.author_id,
             "is_staff": r.author_id != sid} for r in rows]


@router.post("/assignments/{assignment_id}/private")
def add_private_comment(assignment_id: str, body: CommentIn, student_id: str | None = None, user: User = Depends(current_user),
                        db: Session = Depends(get_db)):
    a, role = _get(db, assignment_id, user)
    sid = _private_thread(db, a, role, user, student_id)
    c = Comment(class_id=a.class_id, assignment_id=a.id, author_id=user.id, body=body.body, private_student_id=sid)
    db.add(c)
    if role == "student":
        staff = [m.user_id for m in db.execute(select(ClassMember).where(ClassMember.class_id == a.class_id,
                                                                          ClassMember.role.in_(["teacher", "ta"]))).scalars()]
        notify(db, staff, "comment.private", f"Private comment from {user.name} on {a.title}", body.body[:140],
               link=f"/assignments/{a.id}/grade/{user.id}")
    else:
        notify(db, [sid], "comment.private", f"{user.name} replied privately on {a.title}", body.body[:140], link=f"/assignments/{a.id}")
    db.commit()
    return {"id": c.id}


@router.get("/assignments/{assignment_id}/simulate")
def simulate(assignment_id: str, at: datetime, awarded: Decimal | None = None, user: User = Depends(current_user),
             db: Session = Depends(get_db)):
    """What-If simulator: penalty if *this* student submitted at `at`, with their real policy and extensions."""
    a, role = _get(db, assignment_id, user)
    if at.tzinfo is None:
        raise HTTPException(422, "Time must include a timezone offset")
    from app.services.assess import approved_adjustments
    policy = policy_for(db, a)
    ext, exemption = approved_adjustments(db, a.id, user.id) if role == "student" else (None, None)
    ev = evaluate(policy, at, extended_deadline=ext, exempt=exemption is not None, exempt_reason=exemption.reason if exemption else None)
    aw = min(awarded if awarded is not None else policy.max_marks, policy.max_marks)
    fm, notes = final_marks(policy, aw, ev)
    return {"status": ev.status, "accepted": ev.accepted, "penalty": float(ev.penalty), "final": float(fm), "awarded": float(aw),
            "explanation": list(ev.explanation) + list(notes)}
