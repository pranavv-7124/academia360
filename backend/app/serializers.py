from decimal import Decimal

from app.models import Assignment, ClassRoom, Submission, User
from app.services.assess import StudentAssessment


def num(v) -> float | None:
    return None if v is None else float(Decimal(v))


def user_out(u: User) -> dict:
    return {"id": u.id, "name": u.name, "email": u.email, "role": u.role, "roll_number": u.roll_number,
            "has_photo": bool(u.photo_path)}


def profile_out(u: User, private: bool = True) -> dict:
    """The college record shown on the profile panel. CGPA is only shown to the person and admins."""
    out = {**user_out(u), "status": u.status, "status_reason": u.status_reason, "verified_at": u.verified_at,
           "programme": u.programme, "department": u.department, "year_of_study": u.year_of_study,
           "semester": u.semester, "division": u.division, "designation": u.designation,
           "workspace_id": u.workspace_id, "notify_email": u.notify_email, "is_active": u.is_active}
    if private:
        out["cgpa"] = float(u.cgpa) if u.cgpa is not None else None
        out["cgpa_updated_at"] = u.cgpa_updated_at
    return out


def class_out(c: ClassRoom, role: str | None = None, **extra) -> dict:
    return {"id": c.id, "name": c.name, "subject_code": c.subject_code, "section": c.section, "term": c.term,
            "description": c.description, "join_code": c.join_code if role in ("teacher", "ta") else None,
            "color": c.color, "archived": c.archived, "role": role, **extra}


def assignment_out(a: Assignment, staff: bool = False, **extra) -> dict:
    return {
        "id": a.id, "class_id": a.class_id, "title": a.title, "description": a.description, "kind": a.kind,
        "max_marks": num(a.max_marks), "opens_at": a.opens_at, "deadline": a.deadline, "timezone": a.timezone,
        "status": a.status, "topic": a.topic, "created_at": a.created_at,
        "policy": {
            "grace_minutes": a.grace_minutes, "penalty_rate": num(a.penalty_rate), "penalty_mode": a.penalty_mode,
            "penalty_unit": a.penalty_unit, "day_counting": a.day_counting, "rounding": a.rounding,
            "max_penalty": num(a.max_penalty), "min_marks": num(a.min_marks), "hard_cutoff": a.hard_cutoff,
        },
        "allowed_types": a.allowed_types, "max_file_mb": a.max_file_mb, "max_versions": a.max_versions,
        "graded_version": a.graded_version, "marking_style": a.marking_style or "moderate",
        "criteria": [{"id": c.id, "title": c.title, "description": c.description, "max_marks": num(c.max_marks),
                      **({"model_answer": c.model_answer or ""} if staff else {})}
                     for c in a.criteria],
        **extra,
    }


def submission_out(s: Submission, evaluation=None) -> dict:
    return {
        "id": s.id, "version": s.version, "filename": s.filename, "size_bytes": s.size_bytes,
        "content_type": s.content_type, "sha256": s.sha256, "received_at": s.received_at,
        "receipt_id": s.receipt_id, "status_at_receipt": s.status_at_receipt, "note": s.note,
        "page_count": s.page_count, "word_count": s.word_count,
        "current_status": evaluation.status if evaluation else None,
    }


def assessment_out(r: StudentAssessment, include_grade_detail: bool = True) -> dict:
    g = r.grade
    ev = r.evaluation
    hide = g is not None and g.status != "released" and not include_grade_detail
    return {
        "student": user_out(r.student),
        "state": "submitted" if hide and r.submission else ("late" if hide and ev and ev.status == "late" else r.state),
        "versions": r.versions,
        "submission": submission_out(r.submission, ev) if r.submission else None,
        "evaluation": None if ev is None else {
            "status": ev.status, "late_seconds": ev.late_seconds, "elapsed_units": num(ev.elapsed_units),
            "counted_units": num(ev.counted_units), "penalty": num(ev.penalty), "exempt": ev.exempt,
        },
        "effective_deadline": r.effective_deadline,
        "penalty": num(r.penalty),
        "grade": None if g is None or hide else {
            "awarded": num(g.awarded), "feedback": g.feedback, "criteria_scores": g.criteria_scores,
            "status": g.status, "released_at": g.released_at, "penalty_override": num(g.penalty_override),
            "override_reason": g.override_reason, "ai_assisted": bool(g.ai_assisted),
        },
        "final": None if hide else num(r.final),
        "explanation": (list(ev.explanation) if ev else []) if hide else r.explanation,
    }
