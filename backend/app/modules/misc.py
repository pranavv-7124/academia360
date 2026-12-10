from datetime import date

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core import clock
from app.core.db import get_db
from app.core.security import current_user, require_admin, require_teacher
from app.models import (Appeal, Assignment, AuditEntry, ClassMember, ClassRoom, Extension, Holiday, Notification,
                        Submission, User, Workspace)
from app.serializers import assignment_out
from app.services import audit, copilot
from app.services.assess import assess, policy_for

router = APIRouter(prefix="/api", tags=["misc"])


class AskIn(BaseModel):
    question: str = Field(min_length=2, max_length=500)


class HolidayIn(BaseModel):
    day: date
    name: str = Field(min_length=2, max_length=120)


class WorkspaceIn(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=200)
    timezone: str | None = None
    weekend_days: list[int] | None = None


@router.get("/notifications")
def notifications(user: User = Depends(current_user), db: Session = Depends(get_db)):
    rows = db.execute(select(Notification).where(Notification.user_id == user.id).order_by(Notification.created_at.desc()).limit(60)).scalars().all()
    return {"unread": sum(1 for n in rows if not n.read),
            "items": [{"id": n.id, "kind": n.kind, "title": n.title, "body": n.body, "link": n.link, "read": n.read,
                       "created_at": n.created_at} for n in rows]}


@router.post("/notifications/read-all")
def read_all(user: User = Depends(current_user), db: Session = Depends(get_db)):
    for n in db.execute(select(Notification).where(Notification.user_id == user.id, Notification.read.is_(False))).scalars():
        n.read = True
    db.commit()
    return {"ok": True}


@router.post("/notifications/{notification_id}/read")
def read_one(notification_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    n = db.get(Notification, notification_id)
    if n and n.user_id == user.id:
        n.read = True
        db.commit()
    return {"ok": True}


@router.get("/dashboard")
def dashboard(user: User = Depends(current_user), db: Session = Depends(get_db)):
    now = clock.now()
    memberships = db.execute(select(ClassMember).where(ClassMember.user_id == user.id)).scalars().all()
    student_classes = [m.class_id for m in memberships if m.role == "student"]
    staff_classes = [m.class_id for m in memberships if m.role in ("teacher", "ta")]
    out: dict = {"server_time": now}

    if student_classes:
        items = []
        for a in db.execute(select(Assignment).where(Assignment.class_id.in_(student_classes), Assignment.status != "draft")).scalars():
            r = assess(db, a, user)
            cls = db.get(ClassRoom, a.class_id)
            released = r.grade is not None and r.grade.status == "released"
            items.append({"assignment": {"id": a.id, "title": a.title, "deadline": a.deadline, "max_marks": float(a.max_marks),
                                         "class_name": cls.name, "class_color": cls.color, "timezone": a.timezone,
                                         "grace_minutes": a.grace_minutes},
                          "state": r.state if released or r.state not in ("graded",) else ("late" if r.evaluation and r.evaluation.status == "late" else "submitted"),
                          "effective_deadline": r.effective_deadline, "penalty": float(r.penalty),
                          "final": float(r.final) if released and r.final is not None else None,
                          "received_at": r.submission.received_at if r.submission else None})
        due = [i for i in items if i["effective_deadline"] <= now or i["received_at"]]
        submitted = [i for i in due if i["received_at"]]
        graded = [i for i in items if i["final"] is not None]
        out["student"] = {
            "upcoming": sorted([i for i in items if i["state"] in ("pending", "not_open")], key=lambda i: i["effective_deadline"]),
            "overdue": [i for i in items if i["state"] == "missing"],
            "recent": sorted([i for i in items if i["received_at"]], key=lambda i: i["received_at"], reverse=True)[:6],
            "graded": sorted(graded, key=lambda i: i["assignment"]["deadline"]),
            "stats": {
                "completion_pct": round(len(submitted) / len(due) * 100) if due else None,
                "on_time_pct": round(sum(1 for i in submitted if i["state"] != "late") / len(submitted) * 100) if submitted else None,
                "avg_pct": round(sum(i["final"] / i["assignment"]["max_marks"] for i in graded) / len(graded) * 100, 1) if graded else None,
                "total_penalty": round(sum(i["penalty"] for i in items), 2),
                "pending": sum(1 for i in items if i["state"] == "pending"),
            },
        }

    if staff_classes:
        assignments = db.execute(select(Assignment).where(Assignment.class_id.in_(staff_classes)).order_by(Assignment.deadline)).scalars().all()
        rows = []
        to_grade = 0
        for a in assignments:
            students = db.execute(select(User).join(ClassMember, ClassMember.user_id == User.id)
                                  .where(ClassMember.class_id == a.class_id, ClassMember.role == "student")).scalars().all()
            pol = policy_for(db, a)
            st = [assess(db, a, s, pol) for s in students]
            ungraded = sum(1 for r in st if r.submission and not r.grade)
            to_grade += ungraded
            cls = db.get(ClassRoom, a.class_id)
            rows.append({**assignment_out(a), "class_name": cls.name, "class_color": cls.color,
                         "stats": {"students": len(st), "submitted": sum(1 for r in st if r.submission),
                                   "late": sum(1 for r in st if r.evaluation and r.evaluation.status == "late"),
                                   "missing": sum(1 for r in st if r.state == "missing"), "to_grade": ungraded,
                                   "released": sum(1 for r in st if r.grade and r.grade.status == "released")}})
        pending_ext = db.execute(select(Extension).join(Assignment, Assignment.id == Extension.assignment_id)
                                 .where(Assignment.class_id.in_(staff_classes), Extension.status == "pending")).scalars().all()
        open_appeals = db.execute(select(Appeal).join(Assignment, Assignment.id == Appeal.assignment_id)
                                  .where(Assignment.class_id.in_(staff_classes), Appeal.status == "open")).scalars().all()
        recent_subs = db.execute(select(Submission, Assignment).join(Assignment, Assignment.id == Submission.assignment_id)
                                 .where(Assignment.class_id.in_(staff_classes)).order_by(Submission.received_at.desc()).limit(8)).all()
        out["teacher"] = {
            "active": [r for r in rows if r["deadline"] > now and r["status"] == "published"],
            "needs_attention": [r for r in rows if r["stats"]["to_grade"] or (r["deadline"] <= now and r["stats"]["released"] < r["stats"]["submitted"])][-8:],
            "drafts": [r for r in rows if r["status"] == "draft"],
            "stats": {"classes": len(staff_classes), "assignments": len(assignments), "to_grade": to_grade,
                      "pending_requests": len(pending_ext) + len(open_appeals),
                      "students": len({m.user_id for m in db.execute(select(ClassMember).where(ClassMember.class_id.in_(staff_classes), ClassMember.role == "student")).scalars()})},
            "activity": [{"student": s.student.name, "assignment": a.title, "assignment_id": a.id, "received_at": s.received_at,
                          "version": s.version, "status": s.status_at_receipt} for s, a in recent_subs],
        }
    return out


@router.post("/copilot")
def ask(body: AskIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    return copilot.answer(db, user, body.question)


@router.get("/audit")
def audit_log(entity_id: str | None = None, limit: int = 100, user: User = Depends(current_user), db: Session = Depends(get_db)):
    if user.role == "admin":  # a college admin sees their whole college's ledger
        q = select(AuditEntry).where(AuditEntry.workspace_id == user.workspace_id)
        if entity_id:
            q = q.where(AuditEntry.entity_id == entity_id)
        rows = list(db.execute(q.order_by(AuditEntry.seq.desc()).limit(min(limit, 500))).scalars())
        actors = {u.id: u.name for u in db.execute(select(User).where(User.id.in_({e.actor_id for e in rows if e.actor_id}))).scalars()}
        return [{"seq": e.seq, "at": e.at, "action": e.action, "entity": e.entity, "entity_id": e.entity_id,
                 "actor": actors.get(e.actor_id, "system"), "data": e.data, "hash": e.hash} for e in rows]
    staff_classes = [m.class_id for m in db.execute(select(ClassMember).where(ClassMember.user_id == user.id, ClassMember.role.in_(["teacher", "ta"]))).scalars()]
    if not staff_classes:
        raise HTTPException(403, "Staff only")
    assignment_ids = [a.id for a in db.execute(select(Assignment).where(Assignment.class_id.in_(staff_classes))).scalars()]
    sub_ids = [s.id for s in db.execute(select(Submission).where(Submission.assignment_id.in_(assignment_ids))).scalars()] if assignment_ids else []
    scope = set(staff_classes) | set(assignment_ids) | set(sub_ids)
    if entity_id and entity_id not in scope:
        raise HTTPException(404, "Not found")
    q = select(AuditEntry).order_by(AuditEntry.seq.desc()).limit(5000)
    rows = []
    for e in db.execute(q).scalars():
        linked = (e.data or {}).get("assignment_id")
        if entity_id:
            if e.entity_id == entity_id or linked == entity_id:
                rows.append(e)
        elif e.entity_id in scope or linked in scope:
            rows.append(e)
        if len(rows) >= min(limit, 500):
            break
    actors = {u.id: u.name for u in db.execute(select(User).where(User.id.in_({e.actor_id for e in rows if e.actor_id}))).scalars()}
    return [{"seq": e.seq, "at": e.at, "action": e.action, "entity": e.entity, "entity_id": e.entity_id,
             "actor": actors.get(e.actor_id, "system"), "data": e.data, "hash": e.hash} for e in rows]


@router.get("/audit/verify")
def audit_verify(user: User = Depends(current_user), db: Session = Depends(get_db)):
    return audit.verify_chain(db)


@router.get("/workspace")
def get_workspace(user: User = Depends(require_teacher), db: Session = Depends(get_db)):
    ws = db.get(Workspace, user.workspace_id)
    return {"id": ws.id, "name": ws.name, "timezone": ws.timezone, "weekend_days": ws.weekend_days,
            "holidays": [{"id": h.id, "day": h.day, "name": h.name} for h in sorted(ws.holidays, key=lambda h: h.day)]}


@router.patch("/workspace")
def patch_workspace(body: WorkspaceIn, user: User = Depends(require_admin), db: Session = Depends(get_db)):
    ws = db.get(Workspace, user.workspace_id)
    if body.weekend_days is not None and any(d not in range(7) for d in body.weekend_days):
        raise HTTPException(422, "Weekend days must be 0 (Mon) to 6 (Sun)")
    for k, v in body.model_dump(exclude_none=True).items():
        setattr(ws, k, v)
    audit.record(db, action="workspace.updated", entity="workspace", entity_id=ws.id, actor_id=user.id, workspace_id=ws.id,
                 data=body.model_dump(exclude_none=True))
    db.commit()
    return get_workspace(user, db)  # admins pass require_teacher too


@router.post("/workspace/holidays")
def add_holiday(body: HolidayIn, user: User = Depends(require_admin), db: Session = Depends(get_db)):
    ws = db.get(Workspace, user.workspace_id)
    if any(h.day == body.day for h in ws.holidays):
        raise HTTPException(409, "That date is already a holiday")
    h = Holiday(workspace_id=ws.id, day=body.day, name=body.name)
    db.add(h)
    audit.record(db, action="holiday.added", entity="workspace", entity_id=ws.id, actor_id=user.id, workspace_id=ws.id,
                 data={"day": body.day, "name": body.name})
    db.commit()
    return {"id": h.id}


@router.delete("/workspace/holidays/{holiday_id}")
def delete_holiday(holiday_id: str, user: User = Depends(require_admin), db: Session = Depends(get_db)):
    h = db.get(Holiday, holiday_id)
    if not h or h.workspace_id != user.workspace_id:
        raise HTTPException(404, "Holiday not found")
    audit.record(db, action="holiday.removed", entity="workspace", entity_id=h.workspace_id, actor_id=user.id, data={"day": h.day})
    db.delete(h)
    db.commit()
    return {"ok": True}
