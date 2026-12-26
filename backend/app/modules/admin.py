"""College admin: verification queue, staff invites, student records and college settings."""
from __future__ import annotations

import csv
import io
from datetime import timedelta
from decimal import Decimal, InvalidOperation
from pathlib import Path

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.core import clock
from app.core.db import get_db
from app.core.security import require_admin
from app.models import StaffInvite, User, VerificationAttempt, VerificationRequest, Workspace
from app.serializers import profile_out
from app.services import accounts, audit
from app.services.notify import notify

router = APIRouter(prefix="/api/admin", tags=["admin"])


def _ws(admin: User, db: Session) -> Workspace:
    ws = db.get(Workspace, admin.workspace_id)
    if not ws:
        raise HTTPException(404, "College not found")
    return ws


def _req(db: Session, admin: User, req_id: str) -> VerificationRequest:
    req = db.get(VerificationRequest, req_id)
    if not req or req.workspace_id != admin.workspace_id:
        raise HTTPException(404, "Verification not found")
    return req


def _req_out(r: VerificationRequest, detail: bool = False) -> dict:
    checks = r.report.get("checks", [])
    out = {"id": r.id, "kind": r.kind, "status": r.status, "auto": r.auto, "created_at": r.created_at,
           "decided_at": r.decided_at, "decision_reason": r.decision_reason,
           "user": profile_out(r.user), "outcome": r.report.get("outcome"),
           "flags": [c["label"] for c in checks if c["result"] != "pass"],
           "face_score": r.report.get("face_score"), "duplicate_of": r.report.get("duplicate_of")}
    if detail:
        files = r.files or {}
        out.update(entered=r.entered, report=r.report,
                   files=(["id_card"] if files.get("id_card") else []) + [f"camera_{i}" for i in range(len(files.get("frames", [])))],
                   files_deleted=bool(files.get("deleted_at")))
    return out


@router.get("/overview")
def overview(admin: User = Depends(require_admin), db: Session = Depends(get_db)):
    ws = _ws(admin, db)
    count = lambda q: db.scalar(select(func.count()).select_from(q.subquery()))  # noqa: E731
    users = select(User).where(User.workspace_id == ws.id)
    since = clock.now() - timedelta(days=1)
    return {
        "institution": {"id": ws.id, "name": ws.name},
        "pending": count(select(VerificationRequest).where(VerificationRequest.workspace_id == ws.id, VerificationRequest.status == "pending")),
        "students": count(users.where(User.role == "student", User.status == "verified")),
        "teachers": count(users.where(User.role == "teacher", User.status == "verified")),
        "open_invites": count(select(StaffInvite).where(StaffInvite.workspace_id == ws.id, StaffInvite.used_at.is_(None),
                                                        StaffInvite.revoked.is_(False), StaffInvite.expires_at > clock.now())),
        "failed_24h": count(select(VerificationAttempt).where(VerificationAttempt.workspace_id == ws.id,
                                                              VerificationAttempt.outcome.in_(("failed", "duplicate")),
                                                              VerificationAttempt.created_at >= since)),
        "gate": _gate(db, ws.id),
    }


def _gate(db: Session, ws_id: str, days: int = 30) -> dict:
    """What happened at the door over the last month: every sign-up attempt and where it ended up."""
    rows = db.execute(select(VerificationAttempt.outcome, func.count()).where(
        VerificationAttempt.workspace_id == ws_id, VerificationAttempt.created_at >= clock.now() - timedelta(days=days))
        .group_by(VerificationAttempt.outcome)).all()
    n = {o: c for o, c in rows}
    return {"days": days, "attempts": sum(n.values()), "let_in": n.get("verified", 0), "retake": n.get("retake", 0),
            "to_admin": n.get("pending", 0), "blocked": n.get("failed", 0) + n.get("duplicate", 0)}


@router.get("/verifications")
def verifications(status: str = "pending", admin: User = Depends(require_admin), db: Session = Depends(get_db)):
    q = select(VerificationRequest).where(VerificationRequest.workspace_id == admin.workspace_id)
    if status != "all":
        q = q.where(VerificationRequest.status == status)
    return [_req_out(r) for r in db.execute(q.order_by(VerificationRequest.created_at.desc()).limit(200)).scalars()]


@router.get("/verifications/{req_id}")
def verification(req_id: str, admin: User = Depends(require_admin), db: Session = Depends(get_db)):
    r = _req(db, admin, req_id)
    out = _req_out(r, detail=True)
    if r.report.get("duplicate_of"):
        other = db.get(User, r.report["duplicate_of"])
        out["duplicate_user"] = profile_out(other, private=False) if other else None
    return out


@router.get("/verifications/{req_id}/files/{name}")
def verification_file(req_id: str, name: str, admin: User = Depends(require_admin), db: Session = Depends(get_db)):
    r = _req(db, admin, req_id)
    files = r.files or {}
    path = files.get("id_card") if name == "id_card" else None
    if name.startswith("camera_") and name[7:].isdigit() and int(name[7:]) < len(files.get("frames", [])):
        path = files["frames"][int(name[7:])]
    if not path or not Path(path).exists():
        raise HTTPException(404, "File not available (it may have been deleted after review)")
    return FileResponse(path, headers={"Cache-Control": "private, no-store"})


class DecisionIn(BaseModel):
    approve: bool
    reason: str | None = Field(default=None, max_length=1000)


@router.post("/verifications/{req_id}/decision")
def decide(req_id: str, body: DecisionIn, admin: User = Depends(require_admin), db: Session = Depends(get_db)):
    r = _req(db, admin, req_id)
    if r.status != "pending":
        raise HTTPException(409, "This verification has already been decided.")
    if not body.approve and not (body.reason or "").strip():
        raise HTTPException(422, "Give a reason so the person knows what to fix.")
    user = r.user
    r.status = "approved" if body.approve else "rejected"
    r.reviewer_id, r.decided_at, r.decision_reason = admin.id, clock.now(), (body.reason or "").strip() or None
    user.status = "verified" if body.approve else "rejected"
    user.status_reason = r.decision_reason
    user.verified_at = clock.now() if body.approve else None
    if not body.approve:
        user.face_embedding = None  # a rejected attempt must not block the real person later
        user.roll_number = None
    ws = db.get(Workspace, r.workspace_id)
    if ws and ws.delete_id_images:
        accounts.delete_identity_files(r)
    audit.record(db, action="user.verification_approved" if body.approve else "user.verification_rejected",
                 entity="user", entity_id=user.id, actor_id=admin.id, workspace_id=r.workspace_id,
                 data={"kind": r.kind, "reason": r.decision_reason})
    notify(db, [user.id], "verification", "Your account is verified" if body.approve else "Your verification was not approved",
           r.decision_reason or "", "/")
    db.commit()
    return _req_out(r, detail=True)


# ---------- people and records ----------

@router.get("/users")
def users(role: str | None = None, q: str | None = None, admin: User = Depends(require_admin), db: Session = Depends(get_db)):
    query = select(User).where(User.workspace_id == admin.workspace_id)
    if role:
        query = query.where(User.role == role)
    if q:
        like = f"%{q.strip()}%"
        query = query.where(or_(User.name.ilike(like), User.email.ilike(like), User.roll_number.ilike(like)))
    return [profile_out(u) for u in db.execute(query.order_by(User.role, User.name).limit(500)).scalars()]


class RecordIn(BaseModel):
    programme: str | None = Field(default=None, max_length=160)
    department: str | None = Field(default=None, max_length=160)
    year_of_study: int | None = Field(default=None, ge=1, le=6)
    semester: int | None = Field(default=None, ge=1, le=12)
    division: str | None = Field(default=None, max_length=20)
    designation: str | None = Field(default=None, max_length=120)
    cgpa: float | None = Field(default=None, ge=0, le=10)
    is_active: bool | None = None


@router.patch("/users/{user_id}")
def update_record(user_id: str, body: RecordIn, admin: User = Depends(require_admin), db: Session = Depends(get_db)):
    u = db.get(User, user_id)
    if not u or u.workspace_id != admin.workspace_id:
        raise HTTPException(404, "Person not found")
    if u.id == admin.id and body.is_active is False:
        raise HTTPException(422, "You can't suspend your own account.")
    changes = body.model_dump(exclude_unset=True)
    for k, v in changes.items():
        if k == "cgpa":
            u.cgpa = Decimal(str(v)).quantize(Decimal("0.01")) if v is not None else None
            u.cgpa_updated_at = clock.now()
        else:
            setattr(u, k, v)
    audit.record(db, action="user.record_updated", entity="user", entity_id=u.id, actor_id=admin.id,
                 workspace_id=u.workspace_id, data=changes)
    db.commit()
    return profile_out(u)


@router.post("/records/import")
async def import_records(file: UploadFile = File(...), admin: User = Depends(require_admin), db: Session = Depends(get_db)):
    """CSV with a roll_number column and any of: cgpa, semester, year_of_study, programme, department, division."""
    text = (await file.read()).decode("utf-8-sig", errors="replace")
    rows = list(csv.DictReader(io.StringIO(text)))
    if not rows or "roll_number" not in {k.strip().lower() for k in rows[0].keys()}:
        raise HTTPException(422, "The CSV needs a roll_number column.")
    by_roll = {(u.roll_number or "").upper(): u for u in db.execute(
        select(User).where(User.workspace_id == admin.workspace_id, User.role == "student")).scalars()}
    updated, unknown, errors = 0, [], []
    for i, raw in enumerate(rows, start=2):
        row = {k.strip().lower(): (v or "").strip() for k, v in raw.items() if k}
        u = by_roll.get(row.get("roll_number", "").upper())
        if not u:
            unknown.append(row.get("roll_number", ""))
            continue
        try:
            if row.get("cgpa"):
                g = Decimal(row["cgpa"]).quantize(Decimal("0.01"))
                if not 0 <= g <= 10:
                    raise InvalidOperation
                u.cgpa, u.cgpa_updated_at = g, clock.now()
            for k in ("semester", "year_of_study"):
                if row.get(k):
                    setattr(u, k, int(row[k]))
            for k in ("programme", "department", "division"):
                if row.get(k):
                    setattr(u, k, row[k])
            updated += 1
        except (InvalidOperation, ValueError):
            errors.append(f"Row {i}: invalid number")
    audit.record(db, action="records.imported", entity="workspace", entity_id=admin.workspace_id, actor_id=admin.id,
                 workspace_id=admin.workspace_id, data={"updated": updated, "unknown": len(unknown)})
    db.commit()
    return {"updated": updated, "unknown": unknown[:50], "errors": errors[:50]}


# ---------- staff invites ----------

class InviteIn(BaseModel):
    email: EmailStr
    name: str = Field(min_length=2, max_length=120)
    employee_id: str | None = Field(default=None, max_length=50)
    department: str | None = Field(default=None, max_length=160)
    designation: str | None = Field(default=None, max_length=120)
    role: str = Field(default="teacher", pattern="^(teacher|admin)$")
    days_valid: int = Field(default=7, ge=1, le=30)


def _invite_out(i: StaffInvite) -> dict:
    state = "revoked" if i.revoked else "used" if i.used_at else "expired" if i.expires_at < clock.now() else "open"
    return {"id": i.id, "email": i.email, "name": i.name, "employee_id": i.employee_id, "department": i.department,
            "designation": i.designation, "role": i.role, "expires_at": i.expires_at, "used_at": i.used_at,
            "created_at": i.created_at, "state": state}


@router.get("/invites")
def invites(admin: User = Depends(require_admin), db: Session = Depends(get_db)):
    rows = db.execute(select(StaffInvite).where(StaffInvite.workspace_id == admin.workspace_id)
                      .order_by(StaffInvite.created_at.desc())).scalars()
    return [_invite_out(i) for i in rows]


@router.post("/invites")
def create_invite(body: InviteIn, admin: User = Depends(require_admin), db: Session = Depends(get_db)):
    email = body.email.lower()
    if db.execute(select(User).where(User.email == email)).scalar_one_or_none():
        raise HTTPException(409, "Someone already has an account with this email.")
    raw, hashed = accounts.new_token()
    inv = StaffInvite(workspace_id=admin.workspace_id, email=email, name=body.name.strip(),
                      employee_id=(body.employee_id or "").strip().upper() or None, department=body.department,
                      designation=body.designation, role=body.role, token_hash=hashed,
                      expires_at=clock.now() + timedelta(days=body.days_valid), created_by=admin.id)
    db.add(inv)
    db.flush()
    audit.record(db, action="staff.invited", entity="invite", entity_id=inv.id, actor_id=admin.id,
                 workspace_id=admin.workspace_id, data={"email": email, "role": body.role})
    db.commit()
    # The raw token is only ever returned here; the database keeps its hash.
    return {**_invite_out(inv), "token": raw, "link": f"/join/staff?token={raw}"}


@router.delete("/invites/{invite_id}")
def revoke_invite(invite_id: str, admin: User = Depends(require_admin), db: Session = Depends(get_db)):
    inv = db.get(StaffInvite, invite_id)
    if not inv or inv.workspace_id != admin.workspace_id:
        raise HTTPException(404, "Invite not found")
    inv.revoked = True
    audit.record(db, action="staff.invite_revoked", entity="invite", entity_id=inv.id, actor_id=admin.id,
                 workspace_id=admin.workspace_id, data={"email": inv.email})
    db.commit()
    return _invite_out(inv)


# ---------- attempts and settings ----------

@router.get("/attempts")
def attempts(admin: User = Depends(require_admin), db: Session = Depends(get_db)):
    rows = db.execute(select(VerificationAttempt).where(VerificationAttempt.workspace_id == admin.workspace_id)
                      .order_by(VerificationAttempt.created_at.desc()).limit(100)).scalars()
    return [{"id": a.id, "email": a.email, "roll_number": a.roll_number, "outcome": a.outcome, "summary": a.summary,
             "created_at": a.created_at} for a in rows]


class InstitutionIn(BaseModel):
    name: str | None = Field(default=None, min_length=3, max_length=200)
    short_name: str | None = Field(default=None, max_length=40)
    name_aliases: list[str] | None = None
    email_domains: list[str] | None = None
    require_college_email: bool | None = None
    auto_approve: bool | None = None
    delete_id_images: bool | None = None


def _ws_out(ws: Workspace) -> dict:
    return {"id": ws.id, "name": ws.name, "short_name": ws.short_name, "name_aliases": ws.name_aliases or [],
            "email_domains": ws.email_domains or [], "require_college_email": ws.require_college_email,
            "auto_approve": ws.auto_approve, "delete_id_images": ws.delete_id_images}


@router.get("/institution")
def get_institution(admin: User = Depends(require_admin), db: Session = Depends(get_db)):
    return _ws_out(_ws(admin, db))


@router.patch("/institution")
def update_institution(body: InstitutionIn, admin: User = Depends(require_admin), db: Session = Depends(get_db)):
    ws = _ws(admin, db)
    changes = body.model_dump(exclude_unset=True)
    if "email_domains" in changes:
        changes["email_domains"] = sorted({d.strip().lower().lstrip("@") for d in changes["email_domains"] or [] if d.strip()})
    if "name_aliases" in changes:
        changes["name_aliases"] = [a.strip() for a in changes["name_aliases"] or [] if a.strip()]
    for k, v in changes.items():
        setattr(ws, k, v)
    audit.record(db, action="institution.updated", entity="workspace", entity_id=ws.id, actor_id=admin.id,
                 workspace_id=ws.id, data=changes)
    db.commit()
    return _ws_out(ws)
