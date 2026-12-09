"""Sign-in and verified sign-up.

There is no open sign-up. Students register with their college ID card and a live camera
check; teachers join only through an admin's invite or a request that an admin approves.
"""
from __future__ import annotations

from datetime import timedelta
from pathlib import Path

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core import clock
from app.core.db import get_db
from app.core.security import create_token, current_user, hash_password, verify_password
from app.models import ClassInvite, ClassMember, StaffInvite, User, VerificationAttempt, VerificationRequest, Workspace
from app.serializers import profile_out
from app.services import accounts, audit, faces, gradesense, identity
from app.services.notify import notify

router = APIRouter(tags=["auth"])

IMAGE_TYPES = {"image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp"}
MAX_IMAGE = 8 * 1024 * 1024
ATTEMPTS_PER_EMAIL_HOUR = 5
ATTEMPTS_PER_IP_HOUR = 20


class LoginIn(BaseModel):
    email: EmailStr
    password: str


class ProfileIn(BaseModel):
    notify_email: bool | None = None


class PasswordIn(BaseModel):
    current_password: str
    new_password: str = Field(min_length=8, max_length=128)


def _attach_invites(db: Session, user: User) -> None:
    if user.status != "verified":
        return
    for inv in db.execute(select(ClassInvite).where(ClassInvite.email == user.email)).scalars().all():
        exists = db.execute(select(ClassMember).where(ClassMember.class_id == inv.class_id,
                                                      ClassMember.user_id == user.id)).scalar_one_or_none()
        if not exists:
            db.add(ClassMember(class_id=inv.class_id, user_id=user.id, role="student"))
            if inv.roll_number and not user.roll_number:
                user.roll_number = inv.roll_number
        db.delete(inv)


def _session(user: User, **extra) -> dict:
    return {"token": create_token(user.id), "user": profile_out(user), **extra}


# ---------- public ----------

@router.get("/api/institutions")
def institutions(db: Session = Depends(get_db)):
    rows = db.execute(select(Workspace).where(Workspace.kind == "institution").order_by(Workspace.name)).scalars()
    return [{"id": w.id, "name": w.name, "short_name": w.short_name, "email_domains": w.email_domains or [],
             "require_college_email": w.require_college_email} for w in rows]


@router.post("/api/auth/login")
def login(body: LoginIn, db: Session = Depends(get_db)):
    user = db.execute(select(User).where(User.email == body.email.lower())).scalar_one_or_none()
    if not user or not verify_password(body.password, user.password_hash):
        raise HTTPException(401, "Incorrect email or password")
    if not user.is_active:
        raise HTTPException(403, "This account has been suspended by your college. Contact your college admin.")
    _attach_invites(db, user)
    db.commit()
    return _session(user)


@router.get("/api/auth/invite/{token}")
def invite_details(token: str, db: Session = Depends(get_db)):
    inv = _valid_invite(db, token)
    ws = db.get(Workspace, inv.workspace_id)
    return {"email": inv.email, "name": inv.name, "employee_id": inv.employee_id, "department": inv.department,
            "designation": inv.designation, "role": inv.role, "institution": {"id": ws.id, "name": ws.name}}


def _valid_invite(db: Session, token: str) -> StaffInvite:
    inv = db.execute(select(StaffInvite).where(StaffInvite.token_hash == accounts.token_hash(token))).scalar_one_or_none()
    if not inv or inv.revoked:
        raise HTTPException(404, "This invite link isn't valid. Ask your college admin for a new one.")
    if inv.used_at:
        raise HTTPException(410, "This invite has already been used.")
    if inv.expires_at < clock.now():
        raise HTTPException(410, "This invite has expired. Ask your college admin for a new one.")
    return inv


# ---------- verified sign-up ----------

async def _read_image(f: UploadFile, what: str) -> tuple[bytes, str]:
    data = await f.read()
    ctype = (f.content_type or "").split(";")[0]
    if ctype not in IMAGE_TYPES:
        raise HTTPException(422, f"The {what} must be a JPG, PNG or WebP photo.")
    if not data or len(data) > MAX_IMAGE:
        raise HTTPException(422, f"The {what} must be under 8 MB.")
    return data, ctype


def _rate_limit(db: Session, email: str, ip: str | None) -> None:
    since = clock.now() - timedelta(hours=1)
    by_email = db.scalar(select(func.count()).select_from(VerificationAttempt)
                         .where(VerificationAttempt.email == email, VerificationAttempt.created_at >= since))
    by_ip = db.scalar(select(func.count()).select_from(VerificationAttempt)
                      .where(VerificationAttempt.ip == ip, VerificationAttempt.created_at >= since)) if ip else 0
    if by_email >= ATTEMPTS_PER_EMAIL_HOUR or by_ip >= ATTEMPTS_PER_IP_HOUR:
        raise HTTPException(429, "Too many verification attempts. Wait an hour and try again, or contact your college admin.")


def _attempt(db: Session, ws: Workspace | None, email: str, ip: str | None, roll: str | None, outcome: str, summary: str) -> None:
    db.add(VerificationAttempt(workspace_id=ws.id if ws else None, email=email, ip=ip, roll_number=roll,
                               outcome=outcome, summary=summary[:2000]))
    db.commit()


async def _verify_and_create(request: Request, db: Session, *, kind: str, role: str, ws: Workspace, name: str, email: str,
                             password: str, roll: str, fields: dict, id_card: UploadFile, frames: list[UploadFile],
                             live: bool, consent: bool, invite: StaffInvite | None = None) -> dict:
    ip = request.client.host if request.client else None
    email = email.lower().strip()
    roll = roll.strip().upper()
    if not consent:
        raise HTTPException(422, "Please agree to the identity check before continuing.")
    if len(password) < 8:
        raise HTTPException(422, "Use a password of at least 8 characters.")
    if ws.require_college_email and ws.email_domains and email.split("@")[-1] not in ws.email_domains:
        raise HTTPException(422, f"Use your college email ({', '.join('@' + d for d in ws.email_domains)}).")
    if not 1 <= len(frames) <= 3:
        raise HTTPException(422, "Add one to three camera photos.")
    _rate_limit(db, email, ip)
    if db.execute(select(User).where(User.email == email)).scalar_one_or_none():
        _attempt(db, ws, email, ip, roll, "duplicate", "email already registered")
        raise HTTPException(409, "An account with this email already exists. Sign in instead.")
    if db.execute(select(User).where(User.workspace_id == ws.id, func.upper(User.roll_number) == roll)).scalar_one_or_none():
        _attempt(db, ws, email, ip, roll, "duplicate", "college ID already registered")
        raise HTTPException(409, f"{roll} is already registered. If this is your ID, contact your college admin.")

    card, card_type = await _read_image(id_card, "ID card photo")
    shots = [(await _read_image(f, "camera photo"))[0] for f in frames]

    report = identity.Report()
    try:
        data = identity.read_id_card(card, card_type)
        identity.check_card(report, data, role=role, name=name, id_number=roll, institution_names=accounts.institution_names(ws))
    except gradesense.AIUnavailable:
        report.add("card", "College ID card", identity.REVIEW, "The card reader isn't available right now, so your college admin will check it.", identity.ADMIN)

    face = None
    try:
        face = identity.check_faces(report, card_image=card, frames=shots, challenge=True)
        if not live:
            report.add("liveness", "Liveness", identity.REVIEW, "Photos were uploaded instead of taken live (no camera), so your "
                       "college admin will compare them.", identity.ADMIN)
    except faces.FaceServiceUnavailable:
        report.add("face", "Face match", identity.REVIEW, "Face matching isn't available right now, so your college admin will compare the photos.", identity.ADMIN)

    if face:
        others = [(u.id, u.face_embedding) for u in db.execute(
            select(User).where(User.workspace_id == ws.id, User.face_embedding.is_not(None))).scalars()]
        identity.check_duplicates(report, face[0].feature, others)

    identity.finalise(report)
    decision = report.decision
    if decision == "retake":
        # Don't lock out a real student whose card photo is just very old: after two retakes, a person decides.
        earlier = db.scalar(select(func.count()).select_from(VerificationAttempt).where(
            VerificationAttempt.workspace_id == ws.id, func.upper(VerificationAttempt.roll_number) == roll,
            VerificationAttempt.outcome == "retake", VerificationAttempt.created_at >= clock.now() - timedelta(days=1)))
        only_face = all(c.key in ("face", "card_photo") for c in report.checks if c.result == identity.REVIEW)
        if earlier >= 2 and only_face:
            for c in report.checks:
                if c.result == identity.REVIEW:
                    c.fix = identity.ADMIN
                    c.detail = "Your face couldn't be matched to the card photo automatically after three tries, so your college admin will compare them."
            decision = report.decision
    if decision in ("rejected", "retake"):
        problems = "; ".join(c.detail for c in report.checks if c.result != identity.PASS)
        _attempt(db, ws, email, ip, roll, "failed" if decision == "rejected" else "retake", problems)
        msg = "We couldn't verify your identity." if decision == "rejected" else "Almost there. Fix the items below and try again."
        raise HTTPException(422, {"message": msg, "retake": decision == "retake", "report": report.as_dict()})

    outcome = report.outcome
    # Students are approved automatically when every check passes (a college can switch this off);
    # invited staff likewise. Teachers asking without an invite always wait for an admin.
    auto = decision == "approved" and ((kind == "student_signup" and ws.auto_approve) or kind == "teacher_invite")
    user = accounts.create_user(db, name=name, email=email, password=password, role=role, workspace_id=ws.id,
                                status="verified" if auto else "pending", roll_number=roll, **fields)
    if face:
        user.face_embedding = [round(float(x), 6) for x in face[0].feature]
        accounts.save_photo(user, faces.crop_jpeg(face[1], face[0]))
    req = VerificationRequest(workspace_id=ws.id, user_id=user.id, kind=kind, report=report.as_dict(),
                              entered={"name": name, "email": email, "roll_number": roll, **fields, "live_camera": live},
                              status="approved" if auto else "pending", auto=auto, decided_at=clock.now() if auto else None)
    db.add(req)
    db.flush()
    accounts.save_identity_files(req, card, IMAGE_TYPES[card_type], shots)
    if auto and ws.delete_id_images:
        accounts.delete_identity_files(req)
    if invite:
        invite.used_at = clock.now()
    _attempt(db, ws, email, ip, roll, "verified" if auto else "pending", decision)
    audit.record(db, action="user.verified" if auto else "user.verification_requested", entity="user", entity_id=user.id,
                 actor_id=user.id, workspace_id=ws.id,
                 data={"role": role, "kind": kind, "outcome": outcome, "decision": decision, "face_score": report.face_score,
                       "face_tier": report.face_tier})
    if not auto:
        admins = [a.id for a in db.execute(select(User).where(User.workspace_id == ws.id, User.role == "admin")).scalars()]
        label = "Teacher access request" if role == "teacher" else "Student verification"
        notify(db, admins, "verification", f"{label}: {name}", "Needs review before the account can be used.", "/admin/verifications")
    _attach_invites(db, user)
    db.commit()
    return _session(user, verification={"status": req.status, "report": req.report})


def _institution_or_404(db: Session, institution_id: str | None, institution_name: str | None = None) -> Workspace:
    """Find the college by id, or by the name the person typed (matched against the name and its other spellings)."""
    if institution_id:
        ws = accounts.institution(db, institution_id)
        if ws:
            return ws
    typed = (institution_name or "").strip()
    if typed:
        for ws in db.execute(select(Workspace).where(Workspace.kind == "institution")).scalars():
            if identity.institution_matches(typed, accounts.institution_names(ws)):
                return ws
        raise HTTPException(404, f"“{typed}” isn't on Academia 360 yet. Ask your college office to set it up, or check the spelling.")
    raise HTTPException(422, "Enter your college name.")


@router.post("/api/auth/signup/student")
async def signup_student(request: Request, db: Session = Depends(get_db),
                         institution_id: str | None = Form(None), institution_name: str | None = Form(None, max_length=200),
                         name: str = Form(..., min_length=2, max_length=120),
                         email: EmailStr = Form(...), password: str = Form(..., max_length=128),
                         roll_number: str = Form(..., min_length=3, max_length=50),
                         programme: str = Form(..., max_length=160), department: str | None = Form(None),
                         year_of_study: int = Form(..., ge=1, le=6), division: str | None = Form(None),
                         consent: bool = Form(False), live: bool = Form(False),
                         id_card: UploadFile = File(...), frames: list[UploadFile] = File(...)):
    ws = _institution_or_404(db, institution_id, institution_name)
    fields = {"programme": programme.strip(), "department": (department or "").strip() or None,
              "year_of_study": year_of_study, "semester": year_of_study * 2 - 1,
              "division": (division or "").strip().upper() or None}
    return await _verify_and_create(request, db, kind="student_signup", role="student", ws=ws, name=name, email=email,
                                    password=password, roll=roll_number, fields=fields, id_card=id_card, frames=frames,
                                    live=live, consent=consent)


@router.post("/api/auth/signup/teacher")
async def signup_teacher(request: Request, db: Session = Depends(get_db),
                         invite_token: str | None = Form(None), institution_id: str | None = Form(None),
                         institution_name: str | None = Form(None, max_length=200),
                         name: str = Form(..., min_length=2, max_length=120), email: EmailStr = Form(...),
                         password: str = Form(..., max_length=128), employee_id: str = Form(..., min_length=2, max_length=50),
                         department: str = Form(..., max_length=160), designation: str = Form(..., max_length=120),
                         consent: bool = Form(False), live: bool = Form(False),
                         id_card: UploadFile = File(...), frames: list[UploadFile] = File(...)):
    invite = None
    if invite_token:
        invite = _valid_invite(db, invite_token)
        ws = db.get(Workspace, invite.workspace_id)
        if email.lower() != invite.email:
            raise HTTPException(422, f"This invite is for {invite.email}. Use that email address.")
        if invite.employee_id and employee_id.strip().upper() != invite.employee_id.strip().upper():
            raise HTTPException(422, "The employee ID doesn't match the one on your invite.")
    else:
        ws = _institution_or_404(db, institution_id, institution_name)
    fields = {"department": department.strip(), "designation": designation.strip()}
    return await _verify_and_create(request, db, kind="teacher_invite" if invite else "teacher_request",
                                    role=invite.role if invite else "teacher", ws=ws, name=name, email=email,
                                    password=password, roll=employee_id, fields=fields, id_card=id_card, frames=frames,
                                    live=live, consent=consent, invite=invite)


# ---------- the signed-in person ----------

@router.get("/api/auth/me")
def me(user: User = Depends(current_user), db: Session = Depends(get_db)):
    out = profile_out(user)
    ws = db.get(Workspace, user.workspace_id) if user.workspace_id else None
    out["institution"] = {"id": ws.id, "name": ws.name, "short_name": ws.short_name} if ws else None
    return out


@router.get("/api/auth/verification")
def my_verification(user: User = Depends(current_user), db: Session = Depends(get_db)):
    req = db.execute(select(VerificationRequest).where(VerificationRequest.user_id == user.id)
                     .order_by(VerificationRequest.created_at.desc())).scalars().first()
    if not req:
        return {"status": user.status, "request": None}
    return {"status": user.status, "reason": user.status_reason,
            "request": {"kind": req.kind, "status": req.status, "created_at": req.created_at,
                        "decided_at": req.decided_at, "report": req.report, "decision_reason": req.decision_reason}}


@router.patch("/api/auth/me")
def update_me(body: ProfileIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Name, college ID, programme and CGPA come from the college record and can't be edited here."""
    if body.notify_email is not None:
        user.notify_email = body.notify_email
    db.commit()
    return profile_out(user)


@router.post("/api/auth/password")
def change_password(body: PasswordIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    if not verify_password(body.current_password, user.password_hash):
        raise HTTPException(422, "Your current password is wrong.")
    user.password_hash = hash_password(body.new_password)
    db.commit()
    return {"ok": True}


@router.get("/api/users/{user_id}/photo")
def photo(user_id: str, viewer: User = Depends(current_user), db: Session = Depends(get_db)):
    target = db.get(User, user_id)
    if not target or not target.photo_path or not Path(target.photo_path).exists():
        raise HTTPException(404, "No photo")
    allowed = viewer.id == target.id or (viewer.role == "admin" and viewer.workspace_id == target.workspace_id)
    if not allowed and viewer.status == "verified":
        # class staff can see their students' photos
        mine = select(ClassMember.class_id).where(ClassMember.user_id == viewer.id, ClassMember.role.in_(("teacher", "ta")))
        allowed = db.execute(select(ClassMember).where(ClassMember.user_id == target.id,
                                                       ClassMember.class_id.in_(mine))).first() is not None
    if not allowed:
        raise HTTPException(404, "No photo")
    return FileResponse(target.photo_path, media_type="image/jpeg", headers={"Cache-Control": "private, max-age=300"})
