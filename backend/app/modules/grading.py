from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core import clock
from app.core.db import get_db
from app.core.security import class_role, current_user, require_class_member, require_class_staff
from app.models import Appeal, Assignment, ClassMember, Grade, Submission, User
from app.serializers import assessment_out, assignment_out, submission_out, user_out
from app.services import audit, gradesense
from app.services.analytics import class_students
from app.services.assess import assess, evaluate_submission, policy_for
from app.services.notify import notify

router = APIRouter(prefix="/api", tags=["grading"])


class ScoreIn(BaseModel):
    score: Decimal = Field(ge=0)
    comment: str = Field(default="", max_length=2000)


class GradeIn(BaseModel):
    criteria_scores: dict[str, ScoreIn] = Field(default_factory=dict)
    awarded: Decimal | None = Field(default=None, ge=0)
    feedback: str = Field(default="", max_length=10000)
    penalty_override: Decimal | None = Field(default=None, ge=0)
    override_reason: str | None = Field(default=None, max_length=1000)
    release: bool = False
    accepted_ai: bool = False


class ReleaseIn(BaseModel):
    student_ids: list[str] | None = None


class AppealIn(BaseModel):
    message: str = Field(min_length=10, max_length=5000)


class ResolveIn(BaseModel):
    status: str = Field(pattern="^(resolved|rejected)$")
    response: str = Field(min_length=2, max_length=5000)


def _staff_assignment(db: Session, assignment_id: str, user: User) -> Assignment:
    a = db.get(Assignment, assignment_id)
    if not a:
        raise HTTPException(404, "Assignment not found")
    require_class_staff(db, a.class_id, user)
    return a


def _student_in_class(db: Session, class_id: str, student_id: str) -> User:
    m = db.execute(select(ClassMember).where(ClassMember.class_id == class_id, ClassMember.user_id == student_id,
                                             ClassMember.role == "student")).scalar_one_or_none()
    if not m:
        raise HTTPException(404, "Student not found in this class")
    return db.get(User, student_id)


@router.get("/assignments/{assignment_id}/grade/{student_id}")
def grading_workspace(assignment_id: str, student_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    a = _staff_assignment(db, assignment_id, user)
    student = _student_in_class(db, a.class_id, student_id)
    pol = policy_for(db, a)
    r = assess(db, a, student, pol)
    versions = db.execute(select(Submission).where(Submission.assignment_id == a.id, Submission.student_id == student.id)
                          .order_by(Submission.version.desc())).scalars().all()
    order = [s.id for s in class_students(db, a.class_id)]
    idx = order.index(student.id)
    appeals = db.execute(select(Appeal).where(Appeal.assignment_id == a.id, Appeal.student_id == student.id)
                         .order_by(Appeal.created_at.desc())).scalars().all()
    return {
        "assignment": assignment_out(a),
        "student": user_out(student),
        "assessment": assessment_out(r),
        "versions": [submission_out(s, evaluate_submission(db, a, s, pol)) for s in versions],
        "text": (r.submission.extracted_text or "")[:200000] if r.submission else "",
        "ai_suggestion": r.submission.ai_suggestion if r.submission else None,
        "ai_configured": gradesense.is_configured(),
        "prev_student": order[idx - 1] if idx > 0 else None,
        "next_student": order[idx + 1] if idx + 1 < len(order) else None,
        "position": idx + 1, "total": len(order),
        "appeals": [{"id": p.id, "message": p.message, "status": p.status, "response": p.response, "created_at": p.created_at} for p in appeals],
    }


@router.put("/assignments/{assignment_id}/grade/{student_id}")
def save_grade(assignment_id: str, student_id: str, body: GradeIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    a = _staff_assignment(db, assignment_id, user)
    student = _student_in_class(db, a.class_id, student_id)
    criteria = {c.id: c for c in a.criteria}
    if not criteria and "overall" in body.criteria_scores and body.awarded is None:
        body.awarded = body.criteria_scores["overall"].score
        body.criteria_scores = {}
    if criteria:
        unknown = set(body.criteria_scores) - set(criteria)
        if unknown:
            raise HTTPException(422, "Unknown rubric criteria in request")
        for cid, sc in body.criteria_scores.items():
            if sc.score > criteria[cid].max_marks:
                raise HTTPException(422, f"'{criteria[cid].title}' cannot exceed {criteria[cid].max_marks}")
        awarded = sum((sc.score for sc in body.criteria_scores.values()), Decimal(0))
    else:
        if body.awarded is None:
            raise HTTPException(422, "Enter the awarded marks")
        awarded = body.awarded
    if awarded > a.max_marks:
        raise HTTPException(422, f"Awarded marks cannot exceed {a.max_marks}")
    if body.penalty_override is not None and not (body.override_reason and body.override_reason.strip()):
        raise HTTPException(422, "Overriding the calculated penalty requires a reason")

    pol = policy_for(db, a)
    r = assess(db, a, student, pol)
    g = r.grade
    created = g is None
    if g is None:
        g = Grade(assignment_id=a.id, student_id=student.id, graded_by=user.id, awarded=awarded)
        db.add(g)
    previous = None if created else {"awarded": str(g.awarded), "penalty_override": str(g.penalty_override), "status": g.status}
    g.submission_id = r.submission.id if r.submission else None
    g.criteria_scores = {k: {"score": float(v.score), "comment": v.comment} for k, v in body.criteria_scores.items()}
    g.awarded = awarded
    g.feedback = body.feedback
    g.penalty_override = body.penalty_override
    g.override_reason = body.override_reason if body.penalty_override is not None else None
    g.graded_by = user.id
    g.ai_assisted = bool(g.ai_assisted) or body.accepted_ai
    g.updated_at = clock.now()
    if body.release and g.status != "released":
        g.status = "released"
        g.released_at = clock.now()
        notify(db, [student.id], "grade.released", f"Marks released: {a.title}", link=f"/assignments/{a.id}")
    elif not body.release and not created and g.status == "released":
        pass  # editing a released grade keeps it released; change is audited and the student is told
    db.flush()
    after = assess(db, a, student, pol)
    audit.record(db, action="grade.saved", entity="grade", entity_id=g.id, actor_id=user.id,
                 data={"assignment_id": a.id, "student_id": student.id, "awarded": str(awarded), "final": str(after.final),
                       "penalty": str(after.penalty), "override": str(body.penalty_override), "override_reason": body.override_reason,
                       "previous": previous, "accepted_ai": body.accepted_ai, "released": g.status == "released"})
    if not created and g.status == "released" and previous and previous["awarded"] != str(awarded):
        notify(db, [student.id], "grade.updated", f"Marks updated: {a.title}", link=f"/assignments/{a.id}")
    db.commit()
    return assessment_out(after)


@router.post("/assignments/{assignment_id}/release")
def release_grades(assignment_id: str, body: ReleaseIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    a = _staff_assignment(db, assignment_id, user)
    q = select(Grade).where(Grade.assignment_id == a.id, Grade.status == "draft")
    if body.student_ids:
        q = q.where(Grade.student_id.in_(body.student_ids))
    grades = db.execute(q).scalars().all()
    now = clock.now()
    for g in grades:
        g.status = "released"
        g.released_at = now
    notify(db, [g.student_id for g in grades], "grade.released", f"Marks released: {a.title}", link=f"/assignments/{a.id}")
    audit.record(db, action="grades.released", entity="assignment", entity_id=a.id, actor_id=user.id, data={"count": len(grades)})
    db.commit()
    return {"released": len(grades)}


@router.get("/ai/status")
def ai_status(user: User = Depends(current_user)):
    return {"configured": gradesense.is_configured()}


@router.post("/assignments/{assignment_id}/grade/{student_id}/ai-suggest")
def ai_suggest(assignment_id: str, student_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    a = _staff_assignment(db, assignment_id, user)
    student = _student_in_class(db, a.class_id, student_id)
    r = assess(db, a, student)
    if not r.submission:
        raise HTTPException(422, "There is no submission to analyse")
    criteria = gradesense.criteria_for(a)
    from pathlib import Path
    path = Path(r.submission.stored_path)
    data = path.read_bytes() if path.exists() else None
    try:
        suggestion = gradesense.suggest(a.title, a.description, criteria, r.submission.extracted_text or "",
                                        data, r.submission.content_type)
    except gradesense.AIUnavailable as exc:
        raise HTTPException(503, str(exc))
    suggestion["generated_at"] = clock.now().isoformat()
    suggestion["submission_id"] = r.submission.id
    r.submission.ai_suggestion = suggestion
    audit.record(db, action="ai.suggestion_generated", entity="assignment", entity_id=a.id, actor_id=user.id,
                 data={"student_id": student.id, "model": suggestion["model"], "total": suggestion["total"]})
    db.commit()
    return suggestion


@router.post("/assignments/{assignment_id}/appeals")
def create_appeal(assignment_id: str, body: AppealIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    a = db.get(Assignment, assignment_id)
    if not a or require_class_member(db, a.class_id, user) != "student":
        raise HTTPException(404, "Assignment not found")
    g = db.execute(select(Grade).where(Grade.assignment_id == a.id, Grade.student_id == user.id, Grade.status == "released")).scalar_one_or_none()
    if not g:
        raise HTTPException(422, "You can request re-evaluation after marks are released")
    if db.execute(select(Appeal).where(Appeal.assignment_id == a.id, Appeal.student_id == user.id, Appeal.status == "open")).scalar_one_or_none():
        raise HTTPException(409, "You already have an open request for this assignment")
    p = Appeal(assignment_id=a.id, student_id=user.id, message=body.message)
    db.add(p)
    db.flush()
    staff = [m.user_id for m in db.execute(select(ClassMember).where(ClassMember.class_id == a.class_id, ClassMember.role.in_(["teacher", "ta"]))).scalars()]
    notify(db, staff, "appeal.new", f"Re-evaluation request: {a.title}", f"{user.name}: {body.message[:120]}", link=f"/assignments/{a.id}/grade/{user.id}")
    audit.record(db, action="appeal.created", entity="appeal", entity_id=p.id, actor_id=user.id, data={"assignment_id": a.id})
    db.commit()
    return {"id": p.id, "status": p.status}


@router.get("/appeals")
def list_appeals(status: str | None = None, user: User = Depends(current_user), db: Session = Depends(get_db)):
    staff_classes = [m.class_id for m in db.execute(select(ClassMember).where(ClassMember.user_id == user.id, ClassMember.role.in_(["teacher", "ta"]))).scalars()]
    q = select(Appeal, Assignment).join(Assignment, Assignment.id == Appeal.assignment_id)
    if staff_classes:
        q = q.where((Assignment.class_id.in_(staff_classes)) | (Appeal.student_id == user.id))
    else:
        q = q.where(Appeal.student_id == user.id)
    if status:
        q = q.where(Appeal.status == status)
    rows = db.execute(q.order_by(Appeal.created_at.desc())).all()
    return [{"id": p.id, "assignment_id": a.id, "assignment": a.title, "student": user_out(p.student), "message": p.message,
             "status": p.status, "response": p.response, "created_at": p.created_at, "resolved_at": p.resolved_at} for p, a in rows]


@router.post("/appeals/{appeal_id}/resolve")
def resolve_appeal(appeal_id: str, body: ResolveIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    p = db.get(Appeal, appeal_id)
    if not p:
        raise HTTPException(404, "Request not found")
    a = db.get(Assignment, p.assignment_id)
    if class_role(db, a.class_id, user) not in ("teacher", "ta"):
        raise HTTPException(404, "Request not found")
    p.status, p.response, p.resolved_by, p.resolved_at = body.status, body.response, user.id, clock.now()
    notify(db, [p.student_id], "appeal.resolved", f"Re-evaluation {body.status}: {a.title}", body.response[:140], link=f"/assignments/{a.id}")
    audit.record(db, action="appeal.resolved", entity="appeal", entity_id=p.id, actor_id=user.id, data={"assignment_id": a.id, "status": body.status})
    db.commit()
    return {"ok": True}
