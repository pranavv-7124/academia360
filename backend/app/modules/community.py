"""Class notes exchange (moderated) and class notices with read receipts."""
from __future__ import annotations

from datetime import datetime
from pathlib import Path

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.core import clock
from app.core.config import get_settings
from app.core.db import get_db
from app.core.security import class_role, current_user, require_class_member, require_class_staff
from app.models import Alert, AlertRead, ClassMember, ClassRoom, Note, NoteVote, User, uid
from app.services import audit, moderation
from app.services.files import FileRejected, inspect, safe_name
from app.services.notify import notify

router = APIRouter(prefix="/api", tags=["community"])

NOTE_TYPES = ["pdf", "docx", "pptx", "txt", "md", "png", "jpg", "jpeg"]
MAX_NOTE_MB = 20
HIDE_AFTER_REPORTS = 3


def _staff_ids(db: Session, class_id: str) -> list[str]:
    return [m.user_id for m in db.execute(select(ClassMember).where(ClassMember.class_id == class_id, ClassMember.role.in_(("teacher", "ta")))).scalars()]


def _student_ids(db: Session, class_id: str) -> list[str]:
    return [m.user_id for m in db.execute(select(ClassMember).where(ClassMember.class_id == class_id, ClassMember.role == "student")).scalars()]


# ---------- notes ----------

def _note_out(db: Session, n: Note, viewer: User, staff: bool) -> dict:
    votes = db.execute(select(NoteVote).where(NoteVote.note_id == n.id)).scalars().all()
    mine = n.uploader_id == viewer.id
    out = {"id": n.id, "class_id": n.class_id, "title": n.title, "description": n.description, "topic": n.topic, "status": n.status,
           "files": [{k: f[k] for k in ("id", "name", "size", "content_type")} for f in n.files or []],
           "uploader": {"id": n.uploader.id, "name": n.uploader.name, "is_staff": class_role(db, n.class_id, n.uploader) in ("teacher", "ta")},
           "created_at": n.created_at, "downloads": n.downloads, "mine": mine,
           "helpful": sum(1 for v in votes if v.kind == "helpful"), "i_found_helpful": any(v.kind == "helpful" and v.user_id == viewer.id for v in votes),
           "i_reported": any(v.kind == "report" and v.user_id == viewer.id for v in votes)}
    if staff or mine:
        out["decision_reason"] = n.decision_reason
        out["decided_at"] = n.decided_at
    if staff:
        out["screen"] = n.screen
        out["reports"] = [{"reason": v.reason, "at": v.created_at} for v in votes if v.kind == "report"]
    elif mine and n.status == "rejected":
        out["screen"] = {"result": n.screen.get("result"), "reasons": n.screen.get("reasons", [])} if n.screen.get("result") == "blocked" else None
    return out


@router.get("/classes/{class_id}/notes")
def list_notes(class_id: str, status: str | None = None, user: User = Depends(current_user), db: Session = Depends(get_db)):
    role = require_class_member(db, class_id, user)
    staff = role in ("teacher", "ta")
    q = select(Note).where(Note.class_id == class_id)
    if staff:
        if status:
            q = q.where(Note.status == status)
    else:
        q = q.where(or_(Note.status == "published", Note.uploader_id == user.id))
    rows = db.execute(q.order_by(Note.created_at.desc())).scalars().all()
    return [_note_out(db, n, user, staff) for n in rows]


@router.post("/classes/{class_id}/notes")
async def share_note(class_id: str, title: str = Form(..., min_length=3, max_length=200), description: str = Form("", max_length=2000),
                     topic: str | None = Form(None, max_length=80), files: list[UploadFile] = File(...),
                     user: User = Depends(current_user), db: Session = Depends(get_db)):
    role = require_class_member(db, class_id, user)
    staff = role in ("teacher", "ta")
    files = [f for f in files if f.filename]
    if not 1 <= len(files) <= 5:
        raise HTTPException(422, "Attach one to five files.")
    cls = db.get(ClassRoom, class_id)
    note = Note(class_id=class_id, uploader_id=user.id, title=title.strip(), description=description.strip(),
                topic=(topic or "").strip() or None, status="pending")
    db.add(note)
    db.flush()
    folder = get_settings().storage_dir / cls.workspace_id / "notes" / note.id
    # Check every file before anything is written, so a bad file leaves nothing behind.
    checked = []
    for f in files:
        data = await f.read()
        try:
            checked.append((f.filename, data, inspect(data, f.filename, NOTE_TYPES, MAX_NOTE_MB)))
        except FileRejected as e:
            db.rollback()
            raise HTTPException(422, f"{f.filename}: {e}")
    stored, screens = [], []
    for name, data, info in checked:
        if not staff:
            screens.append(moderation.screen_file(name, info.text, data, info.content_type))
        folder.mkdir(parents=True, exist_ok=True)
        fid = uid()
        path = folder / f"{fid}.{info.ext}"
        path.write_bytes(data)
        stored.append({"id": fid, "name": safe_name(name), "size": info.size, "content_type": info.content_type,
                       "path": str(path), "sha256": info.sha256})
    note.files = stored
    if staff:
        # Staff notes are published straight away, marked as from the teacher.
        note.status, note.reviewer_id, note.decided_at = "published", user.id, clock.now()
        note.screen = {"result": "clean", "reasons": [], "categories": [], "checked_by": ["staff upload"]}
        notify(db, _student_ids(db, class_id), "note.new", f"{user.name} shared notes in {cls.name}: {note.title}", note.topic or "",
               f"/classes/{class_id}?tab=notes")
    else:
        result = moderation.merge(screens, f"{title}\n{description}")
        note.screen = result.as_dict()
        if result.result == moderation.BLOCKED:
            note.status, note.decided_at = "rejected", clock.now()
            note.decision_reason = "Blocked by the automatic content check: " + " ".join(result.reasons)
            for f in stored:  # don't keep blocked files
                Path(f["path"]).unlink(missing_ok=True)
            notify(db, _staff_ids(db, class_id), "note.blocked", f"Blocked upload from {user.name} in {cls.name}",
                   "; ".join(result.reasons)[:140], f"/classes/{class_id}?tab=notes")
        else:
            label = "Flagged notes" if result.result == moderation.FLAGGED else "Notes"
            notify(db, _staff_ids(db, class_id), "note.review", f"{label} to review from {user.name}: {note.title}", cls.name,
                   f"/classes/{class_id}?tab=notes")
    audit.record(db, action="note.shared", entity="note", entity_id=note.id, actor_id=user.id,
                 data={"class_id": class_id, "status": note.status, "screen": note.screen.get("result"), "files": len(stored)})
    db.commit()
    db.refresh(note)
    return _note_out(db, note, user, staff)


def _note(db: Session, note_id: str, user: User) -> tuple[Note, bool]:
    n = db.get(Note, note_id)
    if not n:
        raise HTTPException(404, "Notes not found")
    role = require_class_member(db, n.class_id, user)
    staff = role in ("teacher", "ta")
    if not staff and n.status != "published" and n.uploader_id != user.id:
        raise HTTPException(404, "Notes not found")
    return n, staff


@router.get("/notes/{note_id}/files/{file_id}")
def note_file(note_id: str, file_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    n, staff = _note(db, note_id, user)
    f = next((f for f in n.files or [] if f["id"] == file_id), None)
    if not f or not Path(f["path"]).exists():
        raise HTTPException(404, "File not found")
    if n.status == "published" and n.uploader_id != user.id and not staff:
        n.downloads += 1
        db.commit()
    return FileResponse(f["path"], media_type=f["content_type"], filename=f["name"])


@router.post("/notes/{note_id}/helpful")
def toggle_helpful(note_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    n, staff = _note(db, note_id, user)
    if n.status != "published":
        raise HTTPException(409, "Only published notes can be marked helpful.")
    v = db.execute(select(NoteVote).where(NoteVote.note_id == n.id, NoteVote.user_id == user.id, NoteVote.kind == "helpful")).scalar_one_or_none()
    if v:
        db.delete(v)
    else:
        db.add(NoteVote(note_id=n.id, user_id=user.id, kind="helpful", created_at=clock.now()))
    db.commit()
    return _note_out(db, n, user, staff)


class ReportIn(BaseModel):
    reason: str = Field(min_length=3, max_length=500)


@router.post("/notes/{note_id}/report")
def report_note(note_id: str, body: ReportIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    n, staff = _note(db, note_id, user)
    if n.uploader_id == user.id:
        raise HTTPException(422, "You can't report your own notes. Delete them instead.")
    if db.execute(select(NoteVote).where(NoteVote.note_id == n.id, NoteVote.user_id == user.id, NoteVote.kind == "report")).scalar_one_or_none():
        raise HTTPException(409, "You've already reported these notes.")
    db.add(NoteVote(note_id=n.id, user_id=user.id, kind="report", reason=body.reason.strip(), created_at=clock.now()))
    db.flush()
    reports = db.scalar(select(func.count()).select_from(NoteVote).where(NoteVote.note_id == n.id, NoteVote.kind == "report"))
    hidden = n.status == "published" and reports >= HIDE_AFTER_REPORTS
    if hidden:
        n.status = "hidden"  # out of sight until a teacher looks again
    notify(db, _staff_ids(db, n.class_id), "note.reported", f"Notes reported{' and hidden' if hidden else ''}: {n.title}", body.reason[:140],
           f"/classes/{n.class_id}?tab=notes")
    audit.record(db, action="note.reported", entity="note", entity_id=n.id, actor_id=user.id, data={"reports": reports, "hidden": hidden})
    db.commit()
    return {"ok": True, "hidden": hidden}


class DecisionIn(BaseModel):
    approve: bool
    reason: str | None = Field(default=None, max_length=1000)


@router.post("/notes/{note_id}/decision")
def decide_note(note_id: str, body: DecisionIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    n, staff = _note(db, note_id, user)
    if not staff:
        raise HTTPException(403, "Only class staff can approve notes")
    if not body.approve and not (body.reason or "").strip():
        raise HTTPException(422, "Give a reason so the student knows what to change.")
    if n.status == "rejected" and n.screen.get("result") == "blocked" and body.approve:
        raise HTTPException(409, "Blocked uploads can't be published; their files were not kept.")
    n.status = "published" if body.approve else "rejected"
    n.reviewer_id, n.decided_at, n.decision_reason = user.id, clock.now(), (body.reason or "").strip() or None
    if body.approve:  # a fresh approval clears earlier reports
        for v in db.execute(select(NoteVote).where(NoteVote.note_id == n.id, NoteVote.kind == "report")).scalars():
            db.delete(v)
    cls = db.get(ClassRoom, n.class_id)
    if n.uploader_id != user.id:
        notify(db, [n.uploader_id], "note.decided", f"Your notes “{n.title}” were {'published' if body.approve else 'not approved'}",
               n.decision_reason or "", f"/classes/{n.class_id}?tab=notes")
    if body.approve:
        notify(db, [s for s in _student_ids(db, n.class_id) if s != n.uploader_id], "note.new",
               f"New notes in {cls.name}: {n.title}", f"Shared by {n.uploader.name}", f"/classes/{n.class_id}?tab=notes")
    audit.record(db, action="note.approved" if body.approve else "note.rejected", entity="note", entity_id=n.id, actor_id=user.id,
                 data={"reason": n.decision_reason})
    db.commit()
    return _note_out(db, n, user, staff)


@router.delete("/notes/{note_id}")
def delete_note(note_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    n, staff = _note(db, note_id, user)
    if not staff and n.uploader_id != user.id:
        raise HTTPException(403, "You can only delete your own notes")
    for f in n.files or []:
        Path(f["path"]).unlink(missing_ok=True)
    audit.record(db, action="note.deleted", entity="note", entity_id=n.id, actor_id=user.id, data={"title": n.title})
    db.delete(n)
    db.commit()
    return {"ok": True}


@router.get("/notes/review")
def review_queue(user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Notes waiting for this teacher across their classes: new uploads and ones hidden by reports."""
    cids = [m.class_id for m in db.execute(select(ClassMember).where(ClassMember.user_id == user.id, ClassMember.role.in_(("teacher", "ta")))).scalars()]
    if not cids:
        return []
    names = {c.id: c.name for c in db.execute(select(ClassRoom).where(ClassRoom.id.in_(cids))).scalars()}
    rows = db.execute(select(Note).where(Note.class_id.in_(cids), Note.status.in_(("pending", "hidden"))).order_by(Note.created_at)).scalars()
    return [{**_note_out(db, n, user, True), "class_name": names[n.class_id]} for n in rows]


# ---------- notices ----------

KINDS = ("general", "practical", "test", "bring", "cancelled", "room", "deadline")


class AlertIn(BaseModel):
    kind: str = Field(default="general")
    priority: str = Field(default="normal", pattern="^(normal|important|urgent)$")
    title: str = Field(min_length=3, max_length=160)
    body: str = Field(default="", max_length=2000)
    expires_at: datetime | None = None

    @field_validator("kind")
    @classmethod
    def _kind(cls, v):
        if v not in KINDS:
            raise ValueError(f"kind must be one of {', '.join(KINDS)}")
        return v

    @field_validator("expires_at")
    @classmethod
    def _aware(cls, v):
        if v is not None and v.tzinfo is None:
            raise ValueError("expires_at needs a timezone")
        return v


def _alert_out(db: Session, a: Alert, viewer: User, staff: bool, class_name: str | None = None) -> dict:
    out = {"id": a.id, "class_id": a.class_id, "kind": a.kind, "priority": a.priority, "title": a.title, "body": a.body,
           "expires_at": a.expires_at, "created_at": a.created_at, "author": a.author.name,
           "active": a.expires_at is None or a.expires_at > clock.now()}
    if class_name:
        out["class_name"] = class_name
    if staff:
        students = _student_ids(db, a.class_id)
        seen = {r.user_id for r in db.execute(select(AlertRead).where(AlertRead.alert_id == a.id)).scalars()}
        out["seen"] = len(seen & set(students))
        out["students"] = len(students)
    else:
        out["seen_by_me"] = db.execute(select(AlertRead).where(AlertRead.alert_id == a.id, AlertRead.user_id == viewer.id)).first() is not None
    return out


@router.get("/classes/{class_id}/alerts")
def class_alerts(class_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    role = require_class_member(db, class_id, user)
    rows = db.execute(select(Alert).where(Alert.class_id == class_id).order_by(Alert.created_at.desc()).limit(100)).scalars()
    return [_alert_out(db, a, user, role in ("teacher", "ta")) for a in rows]


@router.post("/classes/{class_id}/alerts")
def post_alert(class_id: str, body: AlertIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_class_staff(db, class_id, user)
    cls = db.get(ClassRoom, class_id)
    if body.expires_at and body.expires_at <= clock.now():
        raise HTTPException(422, "Pick a time in the future for the notice to end.")
    a = Alert(class_id=class_id, author_id=user.id, kind=body.kind, priority=body.priority, title=body.title.strip(),
              body=body.body.strip(), expires_at=body.expires_at)
    db.add(a)
    db.flush()
    prefix = {"urgent": "Urgent: ", "important": "Important: "}.get(body.priority, "")
    notify(db, _student_ids(db, class_id), "alert", f"{prefix}{a.title}", f"{cls.name} · {a.body[:120]}", "/")
    audit.record(db, action="alert.posted", entity="alert", entity_id=a.id, actor_id=user.id,
                 data={"class_id": class_id, "priority": a.priority, "kind": a.kind})
    db.commit()
    return _alert_out(db, a, user, True)


@router.delete("/alerts/{alert_id}")
def delete_alert(alert_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    a = db.get(Alert, alert_id)
    if not a:
        raise HTTPException(404, "Notice not found")
    require_class_staff(db, a.class_id, user)
    db.delete(a)
    db.commit()
    return {"ok": True}


@router.post("/alerts/{alert_id}/seen")
def mark_seen(alert_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    a = db.get(Alert, alert_id)
    if not a:
        raise HTTPException(404, "Notice not found")
    require_class_member(db, a.class_id, user)
    if not db.execute(select(AlertRead).where(AlertRead.alert_id == a.id, AlertRead.user_id == user.id)).first():
        db.add(AlertRead(alert_id=a.id, user_id=user.id, read_at=clock.now()))
        db.commit()
    return {"ok": True}


@router.get("/alerts/{alert_id}/seen")
def who_has_seen(alert_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    a = db.get(Alert, alert_id)
    if not a:
        raise HTTPException(404, "Notice not found")
    require_class_staff(db, a.class_id, user)
    reads = {r.user_id: r.read_at for r in db.execute(select(AlertRead).where(AlertRead.alert_id == a.id)).scalars()}
    people = db.execute(select(User).where(User.id.in_(_student_ids(db, a.class_id))).order_by(User.name)).scalars()
    return [{"id": p.id, "name": p.name, "roll_number": p.roll_number, "seen_at": reads.get(p.id)} for p in people]


@router.get("/alerts/active")
def active_alerts(user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Notices still running in the student's classes, newest and most urgent first."""
    cids = [m.class_id for m in db.execute(select(ClassMember).where(ClassMember.user_id == user.id, ClassMember.role == "student")).scalars()]
    if not cids:
        return []
    names = {c.id: c.name for c in db.execute(select(ClassRoom).where(ClassRoom.id.in_(cids))).scalars()}
    now = clock.now()
    rows = db.execute(select(Alert).where(Alert.class_id.in_(cids), or_(Alert.expires_at.is_(None), Alert.expires_at > now))
                      .order_by(Alert.created_at.desc()).limit(30)).scalars().all()
    rank = {"urgent": 0, "important": 1, "normal": 2}
    out = [_alert_out(db, a, user, False, names[a.class_id]) for a in rows]
    # Notices with no end time drop off the home screen after a week.
    out = [o for o in out if o["expires_at"] or (now - o["created_at"]).days < 7]
    return sorted(out, key=lambda o: (o["seen_by_me"], rank[o["priority"]]))
