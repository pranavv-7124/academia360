"""Smart Deadline Negotiator: extension requests, teacher grants and exemptions."""
from datetime import datetime
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core import clock
from app.core.db import get_db
from app.core.security import class_role, current_user, require_class_member, require_class_staff
from app.models import Assignment, ClassMember, Extension, User
from app.serializers import user_out
from app.services import audit
from app.services.assess import assess, policy_for
from app.services.notify import notify

router = APIRouter(prefix="/api", tags=["extensions"])


def _aware(v):
    if v is not None and v.tzinfo is None:
        raise ValueError("datetime must include a timezone offset")
    return v


class RequestIn(BaseModel):
    kind: Literal["extension", "exemption"] = "extension"
    reason: str = Field(min_length=10, max_length=3000)
    requested_deadline: datetime | None = None
    _v = field_validator("requested_deadline")(classmethod(lambda cls, v: _aware(v)))


class GrantIn(BaseModel):
    student_id: str
    kind: Literal["extension", "exemption"] = "extension"
    reason: str = Field(min_length=3, max_length=3000)
    deadline: datetime | None = None
    _v = field_validator("deadline")(classmethod(lambda cls, v: _aware(v)))


class DecideIn(BaseModel):
    approve: bool
    granted_deadline: datetime | None = None
    note: str | None = Field(default=None, max_length=3000)
    _v = field_validator("granted_deadline")(classmethod(lambda cls, v: _aware(v)))


def ext_out(db: Session, e: Extension, a: Assignment | None = None) -> dict:
    a = a or db.get(Assignment, e.assignment_id)
    return {"id": e.id, "assignment_id": e.assignment_id, "assignment": a.title, "class_id": a.class_id,
            "deadline": a.deadline, "timezone": a.timezone, "student": user_out(e.student), "kind": e.kind,
            "reason": e.reason, "requested_deadline": e.requested_deadline, "status": e.status,
            "granted_deadline": e.granted_deadline, "teacher_note": e.teacher_note, "created_at": e.created_at,
            "decided_at": e.decided_at, "initiated_by_teacher": e.initiated_by_teacher}


@router.post("/assignments/{assignment_id}/extensions")
def request_extension(assignment_id: str, body: RequestIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    a = db.get(Assignment, assignment_id)
    if not a or require_class_member(db, a.class_id, user) != "student":
        raise HTTPException(404, "Assignment not found")
    if body.kind == "extension":
        if not body.requested_deadline:
            raise HTTPException(422, "Choose the new deadline you are requesting")
        if body.requested_deadline <= a.deadline:
            raise HTTPException(422, "The requested deadline must be after the current deadline")
    if db.execute(select(Extension).where(Extension.assignment_id == a.id, Extension.student_id == user.id,
                                          Extension.status == "pending")).scalar_one_or_none():
        raise HTTPException(409, "You already have a pending request for this assignment")
    e = Extension(assignment_id=a.id, student_id=user.id, kind=body.kind, reason=body.reason,
                  requested_deadline=body.requested_deadline)
    db.add(e)
    db.flush()
    staff = [m.user_id for m in db.execute(select(ClassMember).where(ClassMember.class_id == a.class_id,
                                                                      ClassMember.role.in_(["teacher", "ta"]))).scalars()]
    notify(db, staff, "extension.requested", f"{user.name} requested {'an extension' if body.kind == 'extension' else 'an exemption'}",
           f"{a.title}: {body.reason[:120]}", link="/requests")
    audit.record(db, action="extension.requested", entity="extension", entity_id=e.id, actor_id=user.id,
                 data={"assignment_id": a.id, "kind": body.kind, "requested_deadline": body.requested_deadline})
    db.commit()
    return ext_out(db, e, a)


@router.post("/assignments/{assignment_id}/extensions/grant")
def grant(assignment_id: str, body: GrantIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    a = db.get(Assignment, assignment_id)
    if not a:
        raise HTTPException(404, "Assignment not found")
    require_class_staff(db, a.class_id, user)
    if class_role(db, a.class_id, db.get(User, body.student_id)) != "student":
        raise HTTPException(404, "Student not found in this class")
    if body.kind == "extension" and (not body.deadline or body.deadline <= a.deadline):
        raise HTTPException(422, "An extension needs a new deadline after the current one")
    before = assess(db, a, db.get(User, body.student_id))
    e = Extension(assignment_id=a.id, student_id=body.student_id, kind=body.kind, reason=body.reason, status="approved",
                  requested_deadline=body.deadline, granted_deadline=body.deadline, decided_by=user.id, decided_at=clock.now(),
                  initiated_by_teacher=True)
    db.add(e)
    db.flush()
    after = assess(db, a, db.get(User, body.student_id))
    audit.record(db, action="extension.granted", entity="extension", entity_id=e.id, actor_id=user.id,
                 data={"assignment_id": a.id, "student_id": body.student_id, "kind": body.kind, "deadline": body.deadline,
                       "penalty_before": str(before.penalty), "penalty_after": str(after.penalty)})
    notify(db, [body.student_id], "extension.decided",
           f"{'Extension' if body.kind == 'extension' else 'Exemption'} granted: {a.title}", body.reason[:140], link=f"/assignments/{a.id}")
    db.commit()
    return ext_out(db, e, a)


@router.get("/extensions")
def list_extensions(status: str | None = None, user: User = Depends(current_user), db: Session = Depends(get_db)):
    staff_classes = [m.class_id for m in db.execute(select(ClassMember).where(ClassMember.user_id == user.id,
                                                                               ClassMember.role.in_(["teacher", "ta"]))).scalars()]
    q = select(Extension, Assignment).join(Assignment, Assignment.id == Extension.assignment_id)
    q = q.where(Assignment.class_id.in_(staff_classes)) if staff_classes else q.where(Extension.student_id == user.id)
    if status:
        q = q.where(Extension.status == status)
    return [ext_out(db, e, a) for e, a in db.execute(q.order_by(Extension.created_at.desc())).all()]


@router.post("/extensions/{extension_id}/decide")
def decide(extension_id: str, body: DecideIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    e = db.get(Extension, extension_id)
    if not e:
        raise HTTPException(404, "Request not found")
    a = db.get(Assignment, e.assignment_id)
    if class_role(db, a.class_id, user) not in ("teacher", "ta"):
        raise HTTPException(404, "Request not found")
    if e.status != "pending":
        raise HTTPException(409, f"This request was already {e.status}")
    student = db.get(User, e.student_id)
    before = assess(db, a, student)
    if body.approve:
        if e.kind == "extension":
            granted = body.granted_deadline or e.requested_deadline
            if not granted or granted <= a.deadline:
                raise HTTPException(422, "The granted deadline must be after the original deadline")
            e.granted_deadline = granted
        e.status = "approved"
    else:
        if not body.note:
            raise HTTPException(422, "Give the student a short reason when declining")
        e.status = "rejected"
    e.teacher_note, e.decided_by, e.decided_at = body.note, user.id, clock.now()
    db.flush()
    after = assess(db, a, student)
    audit.record(db, action=f"extension.{e.status}", entity="extension", entity_id=e.id, actor_id=user.id,
                 data={"assignment_id": a.id, "student_id": e.student_id, "granted_deadline": e.granted_deadline, "note": body.note,
                       "penalty_before": str(before.penalty), "penalty_after": str(after.penalty)})
    msg = (f"New deadline applies; penalty is now {after.penalty}." if e.status == "approved" else (body.note or ""))
    notify(db, [e.student_id], "extension.decided", f"Request {e.status}: {a.title}", msg, link=f"/assignments/{a.id}")
    db.commit()
    return ext_out(db, e, a)
