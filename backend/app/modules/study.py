"""Day-to-day study tools: class materials and topics, To-do, calendar, focus sessions, data export."""
from __future__ import annotations

import mimetypes
import re
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.services import blobs
from app.core import clock
from app.core.config import get_settings
from app.core.db import get_db
from app.core.security import current_user, require_class_member, require_class_staff
from app.models import (Appeal, Assignment, ClassMember, ClassRoom, Comment, Extension, FocusSession, Grade, Holiday,
                        Material, Notification, Submission, User, Workspace, uid)
from app.serializers import profile_out
from app.services import accounts, audit
from app.services.assess import assess
from app.services.notify import notify

router = APIRouter(prefix="/api", tags=["study"])

MATERIAL_TYPES = {".pdf", ".doc", ".docx", ".ppt", ".pptx", ".xls", ".xlsx", ".txt", ".md", ".csv", ".zip", ".png", ".jpg", ".jpeg", ".ipynb", ".py"}
MAX_MATERIAL_MB = 25


def _tz(db: Session, user: User) -> ZoneInfo:
    ws = db.get(Workspace, user.workspace_id) if user.workspace_id else None
    try:
        return ZoneInfo(ws.timezone if ws and ws.timezone else "Asia/Kolkata")
    except Exception:
        return ZoneInfo("Asia/Kolkata")


# ---------- topics and materials ----------

def _material_out(m: Material) -> dict:
    return {"id": m.id, "class_id": m.class_id, "topic": m.topic, "title": m.title, "body": m.body, "links": m.links or [],
            "files": [{k: f[k] for k in ("id", "name", "size", "content_type")} for f in (m.files or [])],
            "author": m.author.name if m.author else None, "created_at": m.created_at}


@router.get("/classes/{class_id}/topics")
def topics(class_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_class_member(db, class_id, user)
    names = {t for (t,) in db.execute(select(Assignment.topic).where(Assignment.class_id == class_id, Assignment.topic.is_not(None)))}
    names |= {t for (t,) in db.execute(select(Material.topic).where(Material.class_id == class_id, Material.topic.is_not(None)))}
    return sorted(n for n in names if n)


@router.get("/classes/{class_id}/materials")
def list_materials(class_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_class_member(db, class_id, user)
    rows = db.execute(select(Material).where(Material.class_id == class_id).order_by(Material.created_at.desc())).scalars()
    return [_material_out(m) for m in rows]


@router.post("/classes/{class_id}/materials")
async def post_material(class_id: str, title: str = Form(..., min_length=2, max_length=200), body: str = Form("", max_length=10000),
                        topic: str | None = Form(None, max_length=80), links: str = Form("", max_length=4000),
                        files: list[UploadFile] = File(default_factory=list), user: User = Depends(current_user),
                        db: Session = Depends(get_db)):
    require_class_staff(db, class_id, user)
    cls = db.get(ClassRoom, class_id)
    urls = [u.strip() for u in re.split(r"[\s,]+", links) if u.strip()]
    for u in urls:
        if not re.match(r"^https?://", u):
            raise HTTPException(422, f"Links must start with http:// or https:// ({u[:60]})")
    if len(files) > 10:
        raise HTTPException(422, "Attach up to 10 files.")
    m = Material(class_id=class_id, title=title.strip(), body=body.strip(), topic=(topic or "").strip() or None,
                 links=urls[:20], created_by=user.id)
    db.add(m)
    db.flush()
    stored = []
    folder = get_settings().storage_dir / cls.workspace_id / "materials" / m.id
    for f in files:
        if not f.filename:
            continue
        name = Path(f.filename).name[:150]
        if Path(name).suffix.lower() not in MATERIAL_TYPES:
            raise HTTPException(422, f"{name}: this file type can't be shared. Use PDF, Office, images, text, notebooks or ZIP.")
        data = await f.read()
        if len(data) > MAX_MATERIAL_MB * 1024 * 1024:
            raise HTTPException(422, f"{name} is larger than {MAX_MATERIAL_MB} MB.")
        folder.mkdir(parents=True, exist_ok=True)
        fid = uid()
        path = folder / f"{fid}{Path(name).suffix.lower()}"
        blobs.put(path, data)
        stored.append({"id": fid, "name": name, "size": len(data), "path": str(path),
                       "content_type": f.content_type or mimetypes.guess_type(name)[0] or "application/octet-stream"})
    m.files = stored
    students = [r.user_id for r in db.execute(select(ClassMember).where(ClassMember.class_id == class_id, ClassMember.role == "student")).scalars()]
    notify(db, students, "material.new", f"New material in {cls.name}: {m.title}", m.topic or "", f"/classes/{class_id}?tab=classwork")
    audit.record(db, action="material.posted", entity="material", entity_id=m.id, actor_id=user.id, data={"class_id": class_id, "title": m.title, "files": len(stored)})
    db.commit()
    db.refresh(m)
    return _material_out(m)


@router.delete("/materials/{material_id}")
def delete_material(material_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    m = db.get(Material, material_id)
    if not m:
        raise HTTPException(404, "Material not found")
    require_class_staff(db, m.class_id, user)
    for f in m.files or []:
        blobs.remove(f["path"])
    audit.record(db, action="material.deleted", entity="material", entity_id=m.id, actor_id=user.id, data={"title": m.title})
    db.delete(m)
    db.commit()
    return {"ok": True}


@router.get("/materials/{material_id}/files/{file_id}")
def material_file(material_id: str, file_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    m = db.get(Material, material_id)
    if not m:
        raise HTTPException(404, "Material not found")
    require_class_member(db, m.class_id, user)
    f = next((f for f in m.files or [] if f["id"] == file_id), None)
    if not f or not blobs.exists(f["path"]):
        raise HTTPException(404, "File not found")
    return FileResponse(f["path"], media_type=f["content_type"], filename=f["name"])


# ---------- To-do ----------

def _student_items(db: Session, user: User) -> list[dict]:
    cids = [m.class_id for m in db.execute(select(ClassMember).where(ClassMember.user_id == user.id, ClassMember.role == "student")).scalars()]
    if not cids:
        return []
    classes = {c.id: c for c in db.execute(select(ClassRoom).where(ClassRoom.id.in_(cids))).scalars()}
    out = []
    for a in db.execute(select(Assignment).where(Assignment.class_id.in_(cids), Assignment.status != "draft")).scalars():
        r = assess(db, a, user)
        released = r.grade is not None and r.grade.status == "released"
        cls = classes[a.class_id]
        out.append({"assignment": {"id": a.id, "title": a.title, "topic": a.topic, "max_marks": float(a.max_marks), "deadline": a.deadline,
                                   "class_id": cls.id, "class_name": cls.name, "class_color": cls.color, "timezone": a.timezone},
                    "state": r.state, "effective_deadline": r.effective_deadline,
                    "received_at": r.submission.received_at if r.submission else None,
                    "final": float(r.final) if released and r.final is not None else None})
    return out


@router.get("/todo")
def todo(user: User = Depends(current_user), db: Session = Depends(get_db)):
    items = _student_items(db, user)
    by = lambda states: sorted([i for i in items if i["state"] in states], key=lambda i: i["effective_deadline"])  # noqa: E731
    return {"assigned": by(("pending", "not_open")), "missing": by(("missing",)),
            "done": sorted([i for i in items if i["received_at"]], key=lambda i: i["received_at"], reverse=True)}


# ---------- calendar ----------

def _events(db: Session, user: User, start: datetime, end: datetime) -> list[dict]:
    events = []
    memberships = db.execute(select(ClassMember).where(ClassMember.user_id == user.id)).scalars().all()
    staff = {m.class_id for m in memberships if m.role in ("teacher", "ta")}
    if staff:
        classes = {c.id: c for c in db.execute(select(ClassRoom).where(ClassRoom.id.in_(staff))).scalars()}
        for a in db.execute(select(Assignment).where(Assignment.class_id.in_(staff), Assignment.deadline >= start, Assignment.deadline < end)).scalars():
            c = classes[a.class_id]
            events.append({"type": "deadline", "id": a.id, "title": a.title, "at": a.deadline, "class_name": c.name, "class_color": c.color,
                           "topic": a.topic, "state": a.status, "link": f"/assignments/{a.id}"})
    for i in _student_items(db, user):
        at = i["effective_deadline"]
        if start <= at < end:
            a = i["assignment"]
            events.append({"type": "deadline", "id": a["id"], "title": a["title"], "at": at, "class_name": a["class_name"],
                           "class_color": a["class_color"], "topic": a["topic"], "state": i["state"],
                           "extended": at != a["deadline"], "link": f"/assignments/{a['id']}"})
    if user.workspace_id:
        for h in db.execute(select(Holiday).where(Holiday.workspace_id == user.workspace_id,
                                                  Holiday.day >= start.date(), Holiday.day < end.date())).scalars():
            events.append({"type": "holiday", "id": h.id, "title": h.name, "at": datetime.combine(h.day, datetime.min.time(), timezone.utc),
                           "all_day": True, "date": h.day.isoformat()})
    return sorted(events, key=lambda e: e["at"])


@router.get("/calendar")
def calendar(start: date, end: date, user: User = Depends(current_user), db: Session = Depends(get_db)):
    if end <= start or (end - start).days > 100:
        raise HTTPException(422, "Ask for up to 100 days at a time.")
    tz = _tz(db, user)
    s = datetime.combine(start, datetime.min.time(), tz).astimezone(timezone.utc)
    e = datetime.combine(end, datetime.min.time(), tz).astimezone(timezone.utc)
    return {"timezone": str(tz), "events": _events(db, user, s, e)}


def _ics(user: User, events: list[dict], base: str) -> str:
    esc = lambda t: (t or "").replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,").replace("\n", "\\n")  # noqa: E731
    stamp = clock.now().strftime("%Y%m%dT%H%M%SZ")
    lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Academia 360//Deadlines//EN", "CALSCALE:GREGORIAN",
             f"X-WR-CALNAME:{esc('Academia 360 · ' + user.name)}", "X-PUBLISHED-TTL:PT1H"]
    for ev in events:
        lines += ["BEGIN:VEVENT", f"UID:{ev['type']}-{ev['id']}@academia360", f"DTSTAMP:{stamp}"]
        if ev.get("all_day"):
            d = ev["date"].replace("-", "")
            lines += [f"DTSTART;VALUE=DATE:{d}", f"SUMMARY:{esc(ev['title'])} (holiday)"]
        else:
            at = ev["at"].astimezone(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
            lines += [f"DTSTART:{at}", f"DTEND:{at}", f"SUMMARY:{esc('Due: ' + ev['title'])}",
                      f"DESCRIPTION:{esc((ev.get('class_name') or '') + (' · extended deadline' if ev.get('extended') else ''))}",
                      f"URL:{base}{ev['link']}", "BEGIN:VALARM", "TRIGGER:-PT24H", "ACTION:DISPLAY", f"DESCRIPTION:{esc(ev['title'])} is due tomorrow", "END:VALARM"]
        lines.append("END:VEVENT")
    lines.append("END:VCALENDAR")
    return "\r\n".join(lines) + "\r\n"


def _feed_window():
    now = clock.now()
    return now - timedelta(days=60), now + timedelta(days=240)


@router.get("/calendar/download.ics")
def calendar_download(user: User = Depends(current_user), db: Session = Depends(get_db)):
    s, e = _feed_window()
    return Response(_ics(user, _events(db, user, s, e), ""), media_type="text/calendar",
                    headers={"Content-Disposition": 'attachment; filename="academia360-deadlines.ics"'})


@router.post("/calendar/feed")
def calendar_feed_token(user: User = Depends(current_user), db: Session = Depends(get_db)):
    """A private address calendar apps can subscribe to. Making a new one turns the old one off."""
    raw, hashed = accounts.new_token()
    user.calendar_token = hashed
    db.commit()
    return {"path": f"/api/calendar/feed/{raw}.ics"}


@router.get("/calendar/feed/{token}.ics")
def calendar_feed(token: str, db: Session = Depends(get_db)):
    user = db.execute(select(User).where(User.calendar_token == accounts.token_hash(token))).scalar_one_or_none()
    if not user or not user.is_active or user.status != "verified":
        raise HTTPException(404, "Calendar not found")
    s, e = _feed_window()
    return Response(_ics(user, _events(db, user, s, e), ""), media_type="text/calendar")


# ---------- focus sessions ----------

class FocusIn(BaseModel):
    minutes: int = Field(ge=1, le=180)
    assignment_id: str | None = None


@router.post("/focus")
def log_focus(body: FocusIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    if body.assignment_id:
        a = db.get(Assignment, body.assignment_id)
        if not a:
            raise HTTPException(404, "Assignment not found")
        require_class_member(db, a.class_id, user)
    db.add(FocusSession(user_id=user.id, assignment_id=body.assignment_id, minutes=body.minutes, ended_at=clock.now()))
    db.commit()
    return focus_summary(user, db)


@router.get("/focus/summary")
def focus_summary(user: User = Depends(current_user), db: Session = Depends(get_db)):
    tz = _tz(db, user)
    today = clock.now().astimezone(tz).date()
    since = datetime.combine(today - timedelta(days=60), datetime.min.time(), tz)
    rows = db.execute(select(FocusSession).where(FocusSession.user_id == user.id, FocusSession.ended_at >= since)).scalars().all()
    per_day: dict[date, int] = {}
    per_assignment: dict[str, int] = {}
    for r in rows:
        d = r.ended_at.astimezone(tz).date()
        per_day[d] = per_day.get(d, 0) + r.minutes
        if r.assignment_id and d > today - timedelta(days=7):
            per_assignment[r.assignment_id] = per_assignment.get(r.assignment_id, 0) + r.minutes
    streak, d = 0, today if per_day.get(today) else today - timedelta(days=1)
    while per_day.get(d):
        streak += 1
        d -= timedelta(days=1)
    top = []
    for aid, mins in sorted(per_assignment.items(), key=lambda x: -x[1])[:5]:
        a = db.get(Assignment, aid)
        if a:
            top.append({"assignment_id": aid, "title": a.title, "minutes": mins})
    return {"today_minutes": per_day.get(today, 0), "week_minutes": sum(m for dd, m in per_day.items() if dd > today - timedelta(days=7)),
            "streak_days": streak, "sessions_today": sum(1 for r in rows if r.ended_at.astimezone(tz).date() == today),
            "days": [{"date": (today - timedelta(days=i)).isoformat(), "minutes": per_day.get(today - timedelta(days=i), 0)} for i in range(6, -1, -1)],
            "by_assignment": top}


# ---------- your data ----------

@router.get("/auth/export")
def export_my_data(user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Everything Academia 360 stores about the signed-in person, as JSON (data portability)."""
    def rows(model, *where):
        out = []
        for r in db.execute(select(model).where(*where)).scalars():
            d = {c.name: getattr(r, c.name) for c in model.__table__.columns}
            for k in ("password_hash", "stored_path", "path", "face_embedding", "calendar_token", "token_hash"):
                d.pop(k, None)
            out.append(d)
        return out
    data = {
        "exported_at": clock.now(),
        "profile": profile_out(user),
        "face_template_stored": bool(user.face_embedding), "profile_photo_stored": bool(user.photo_path),
        "class_memberships": rows(ClassMember, ClassMember.user_id == user.id),
        "submissions": rows(Submission, Submission.student_id == user.id),
        "grades": rows(Grade, Grade.student_id == user.id),
        "extension_requests": rows(Extension, Extension.student_id == user.id),
        "re_evaluation_requests": rows(Appeal, Appeal.student_id == user.id),
        "comments": rows(Comment, Comment.author_id == user.id),
        "focus_sessions": rows(FocusSession, FocusSession.user_id == user.id),
        "notifications": rows(Notification, Notification.user_id == user.id),
    }
    from fastapi.encoders import jsonable_encoder
    return JSONResponse(jsonable_encoder(data), headers={"Content-Disposition": 'attachment; filename="academia360-my-data.json"'})
