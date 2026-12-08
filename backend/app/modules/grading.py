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
    criteria: list[str] = Field(default_factory=list, max_length=50)


class ResolveIn(BaseModel):
    status: str = Field(pattern="^(resolved|rejected)$")
    response: str = Field(min_length=2, max_length=5000)
    criteria_scores: dict[str, Decimal] | None = None  # new marks per criterion, when the teacher changes them
    awarded: Decimal | None = Field(default=None, ge=0)  # new total, for assignments without a rubric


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
        "assignment": assignment_out(a, staff=True),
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
    from app.services import local_marker
    return {"configured": gradesense.is_configured(), "cloud": gradesense.provider(), "local": local_marker.info()}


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
                                        data, r.submission.content_type, style=a.marking_style or "moderate",
                                        filename=r.submission.filename)
    except gradesense.AIUnavailable as exc:
        raise HTTPException(503, str(exc))
    suggestion["generated_at"] = clock.now().isoformat()
    suggestion["submission_id"] = r.submission.id
    r.submission.ai_suggestion = suggestion
    audit.record(db, action="ai.suggestion_generated", entity="assignment", entity_id=a.id, actor_id=user.id,
                 data={"student_id": student.id, "model": suggestion["model"], "total": suggestion["total"],
                       "style": a.marking_style, "second_model": suggestion.get("second_model")})
    db.commit()
    return suggestion


@router.post("/assignments/{assignment_id}/appeals")
def create_appeal(assignment_id: str, body: AppealIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    a = db.get(Assignment, assignment_id)
    if not a or require_class_member(db, a.class_id, user) != "student":
        raise HTTPException(404, "Assignment not found")
    g = db.execute(select(Grade).where(Grade.assignment_id == a.id, Grade.student_id == user.id, Grade.status == "released")).scalar_one_or_none()
    if not g:
        raise HTTPException(422, "You can raise a query after marks are released")
    if db.execute(select(Appeal).where(Appeal.assignment_id == a.id, Appeal.student_id == user.id, Appeal.status == "open")).scalar_one_or_none():
        raise HTTPException(409, "You already have an open query for this assignment")
    valid = {c.id for c in a.criteria}
    if set(body.criteria) - valid:
        raise HTTPException(422, "Unknown rubric criteria in the query")
    p = Appeal(assignment_id=a.id, student_id=user.id, message=body.message.strip(), criteria=list(dict.fromkeys(body.criteria)))
    db.add(p)
    db.flush()
    names = [c.title for c in a.criteria if c.id in p.criteria]
    staff = [m.user_id for m in db.execute(select(ClassMember).where(ClassMember.class_id == a.class_id, ClassMember.role.in_(["teacher", "ta"]))).scalars()]
    notify(db, staff, "appeal.new", f"Mark query: {a.title}", f"{user.name}{' on ' + ', '.join(names) if names else ''}: {body.message[:110]}",
           link=f"/requests?tab=queries&id={p.id}")
    audit.record(db, action="appeal.created", entity="appeal", entity_id=p.id, actor_id=user.id, data={"assignment_id": a.id, "criteria": p.criteria})
    db.commit()
    return {"id": p.id, "status": p.status}


def _appeal_summary(db: Session, p: Appeal, a: Assignment) -> dict:
    g = db.execute(select(Grade).where(Grade.assignment_id == a.id, Grade.student_id == p.student_id)).scalar_one_or_none()
    titles = {c.id: c.title for c in a.criteria}
    return {"id": p.id, "assignment_id": a.id, "assignment": a.title, "class_id": a.class_id, "class_name": a.classroom.name,
            "student": user_out(p.student), "message": p.message, "criteria": [{"id": c, "title": titles.get(c, "Removed criterion")} for c in p.criteria or []],
            "status": p.status, "response": p.response, "created_at": p.created_at, "resolved_at": p.resolved_at,
            "awarded": float(g.awarded) if g else None, "max_marks": float(a.max_marks), "outcome": p.outcome,
            "rechecked": p.ai_recheck is not None}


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
    out = [_appeal_summary(db, p, a) for p, a in rows]
    return sorted(out, key=lambda r: r["status"] != "open")  # open queries first, newest first within each group


def _staff_appeal(db: Session, appeal_id: str, user: User) -> tuple[Appeal, Assignment]:
    p = db.get(Appeal, appeal_id)
    if not p:
        raise HTTPException(404, "Query not found")
    a = db.get(Assignment, p.assignment_id)
    if class_role(db, a.class_id, user) not in ("teacher", "ta"):
        raise HTTPException(404, "Query not found")
    return p, a


@router.get("/appeals/{appeal_id}")
def appeal_detail(appeal_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Everything a teacher needs to answer a mark query in one place."""
    p, a = _staff_appeal(db, appeal_id, user)
    student = db.get(User, p.student_id)
    r = assess(db, a, student)
    g = r.grade
    scores = (g.criteria_scores or {}) if g else {}
    ai = (r.submission.ai_suggestion or {}) if r.submission else {}
    ai_by = {c["id"]: c for c in ai.get("criteria", [])}
    re_by = {c["id"]: c for c in (p.ai_recheck or {}).get("criteria", [])}
    rubric = gradesense.criteria_for(a)
    history = db.execute(select(Appeal).where(Appeal.assignment_id == a.id, Appeal.student_id == p.student_id, Appeal.id != p.id)
                         .order_by(Appeal.created_at.desc())).scalars().all()
    return {
        **_appeal_summary(db, p, a),
        "marking_style": a.marking_style,
        "assessment": assessment_out(r),
        "feedback": g.feedback if g else "",
        "rubric": [{"id": c["id"], "title": c["title"], "description": c.get("description"), "max": c["max_marks"],
                    "questioned": c["id"] in (p.criteria or []) or not p.criteria,
                    "current": (scores.get(c["id"]) or {}).get("score", float(g.awarded) if g and c["id"] == "overall" else None),
                    "comment": (scores.get(c["id"]) or {}).get("comment"),
                    "ai": {k: ai_by[c["id"]].get(k) for k in ("score", "reasoning", "evidence", "missing", "needs_check", "second_opinion")} if c["id"] in ai_by else None,
                    "recheck": {k: re_by[c["id"]].get(k) for k in ("score", "reasoning", "evidence", "missing", "needs_check")} if c["id"] in re_by else None}
                   for c in rubric],
        "ai_model": ai.get("model"), "recheck_model": (p.ai_recheck or {}).get("model"),
        "submission": {"id": r.submission.id, "filename": r.submission.filename, "content_type": r.submission.content_type,
                       "page_count": r.submission.page_count, "word_count": r.submission.word_count,
                       "text": (r.submission.extracted_text or "")[:20000]} if r.submission else None,
        "earlier": [{"id": h.id, "message": h.message, "status": h.status, "response": h.response, "created_at": h.created_at} for h in history],
        "ai_configured": gradesense.is_configured(),
    }


@router.post("/appeals/{appeal_id}/recheck")
def recheck_appeal(appeal_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """A fresh AI reading focused on what the student questioned. The teacher still decides."""
    p, a = _staff_appeal(db, appeal_id, user)
    student = db.get(User, p.student_id)
    r = assess(db, a, student)
    if not r.submission:
        raise HTTPException(422, "There is no submission to re-check")
    from pathlib import Path
    path = Path(r.submission.stored_path)
    titles = [c.title for c in a.criteria if c.id in (p.criteria or [])]
    try:
        out = gradesense.suggest(a.title, a.description, gradesense.criteria_for(a), r.submission.extracted_text or "",
                                 path.read_bytes() if path.exists() else None, r.submission.content_type,
                                 style=a.marking_style or "moderate", filename=r.submission.filename,
                                 query={"message": p.message, "criteria_titles": titles})
    except gradesense.AIUnavailable as exc:
        raise HTTPException(503, str(exc))
    out["generated_at"] = clock.now().isoformat()
    p.ai_recheck = out
    audit.record(db, action="appeal.rechecked", entity="appeal", entity_id=p.id, actor_id=user.id, data={"model": out["model"], "total": out["total"]})
    db.commit()
    return appeal_detail(appeal_id, user, db)


@router.post("/appeals/{appeal_id}/resolve")
def resolve_appeal(appeal_id: str, body: ResolveIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    p, a = _staff_appeal(db, appeal_id, user)
    if p.status != "open":
        raise HTTPException(409, "This query has already been answered")
    g = db.execute(select(Grade).where(Grade.assignment_id == a.id, Grade.student_id == p.student_id)).scalar_one_or_none()
    changed = None
    if g and (body.criteria_scores or body.awarded is not None):
        crit = {c.id: c for c in a.criteria}
        before = {"awarded": float(g.awarded), "criteria": {k: v.get("score") for k, v in (g.criteria_scores or {}).items()}}
        if crit and body.criteria_scores:
            if set(body.criteria_scores) - set(crit):
                raise HTTPException(422, "Unknown rubric criteria in request")
            scores = dict(g.criteria_scores or {})
            for cid, val in body.criteria_scores.items():
                if val < 0 or val > crit[cid].max_marks:
                    raise HTTPException(422, f"'{crit[cid].title}' must be between 0 and {crit[cid].max_marks}")
                scores[cid] = {**(scores.get(cid) or {}), "score": float(val)}
            g.criteria_scores = scores
            g.awarded = sum((Decimal(str((scores.get(cid) or {}).get("score", 0))) for cid in crit), Decimal(0))
        elif body.awarded is not None:
            if body.awarded > a.max_marks:
                raise HTTPException(422, f"Awarded marks cannot exceed {a.max_marks}")
            g.awarded = body.awarded
        g.updated_at, g.graded_by = clock.now(), user.id
        after = {"awarded": float(g.awarded), "criteria": {k: v.get("score") for k, v in (g.criteria_scores or {}).items()}}
        if after != before:
            changed = {"before": before, "after": after}
            p.outcome = changed
    p.status, p.response, p.resolved_by, p.resolved_at = body.status, body.response.strip(), user.id, clock.now()
    db.flush()
    final = assess(db, a, db.get(User, p.student_id)).final if g else None
    msg = body.response[:140] if not changed else f"Marks changed from {changed['before']['awarded']:g} to {changed['after']['awarded']:g}. {body.response[:100]}"
    notify(db, [p.student_id], "appeal.resolved", f"Your mark query was answered: {a.title}", msg, link=f"/assignments/{a.id}")
    audit.record(db, action="appeal.resolved", entity="appeal", entity_id=p.id, actor_id=user.id,
                 data={"assignment_id": a.id, "status": body.status, "marks_changed": changed, "final": str(final) if final is not None else None})
    db.commit()
    return appeal_detail(appeal_id, user, db)
