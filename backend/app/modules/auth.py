from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.db import get_db
from app.core.security import create_token, current_user, hash_password, verify_password
from app.models import ClassInvite, ClassMember, User, Workspace
from app.serializers import user_out
from app.services import audit

router = APIRouter(prefix="/api/auth", tags=["auth"])


class RegisterIn(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)
    role: str = Field(pattern="^(student|teacher)$")
    roll_number: str | None = Field(default=None, max_length=50)
    institution: str | None = Field(default=None, max_length=200)


class LoginIn(BaseModel):
    email: EmailStr
    password: str


class ProfileIn(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=120)
    roll_number: str | None = Field(default=None, max_length=50)
    notify_email: bool | None = None


def _attach_invites(db: Session, user: User) -> None:
    for inv in db.execute(select(ClassInvite).where(ClassInvite.email == user.email)).scalars().all():
        exists = db.execute(select(ClassMember).where(ClassMember.class_id == inv.class_id,
                                                      ClassMember.user_id == user.id)).scalar_one_or_none()
        if not exists:
            db.add(ClassMember(class_id=inv.class_id, user_id=user.id, role="student"))
            if inv.roll_number and not user.roll_number:
                user.roll_number = inv.roll_number
        db.delete(inv)


def _session(user: User) -> dict:
    return {"token": create_token(user.id), "user": user_out(user)}


@router.post("/register")
def register(body: RegisterIn, db: Session = Depends(get_db)):
    email = body.email.lower()
    if db.execute(select(User).where(User.email == email)).scalar_one_or_none():
        raise HTTPException(409, "An account with this email already exists")
    user = User(name=body.name.strip(), email=email, password_hash=hash_password(body.password), role=body.role,
                roll_number=body.roll_number)
    if body.role == "teacher":
        ws = Workspace(name=body.institution or f"{body.name.split()[0]}'s workspace")
        db.add(ws)
        db.flush()
        user.workspace_id = ws.id
    db.add(user)
    db.flush()
    _attach_invites(db, user)
    audit.record(db, action="user.registered", entity="user", entity_id=user.id, actor_id=user.id,
                 workspace_id=user.workspace_id, data={"role": user.role})
    db.commit()
    return _session(user)


@router.post("/login")
def login(body: LoginIn, db: Session = Depends(get_db)):
    user = db.execute(select(User).where(User.email == body.email.lower())).scalar_one_or_none()
    if not user or not verify_password(body.password, user.password_hash):
        raise HTTPException(401, "Incorrect email or password")
    _attach_invites(db, user)
    db.commit()
    return _session(user)


@router.get("/me")
def me(user: User = Depends(current_user)):
    return {**user_out(user), "notify_email": user.notify_email, "workspace_id": user.workspace_id}


@router.patch("/me")
def update_me(body: ProfileIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    for k, v in body.model_dump(exclude_none=True).items():
        setattr(user, k, v)
    db.merge(user)
    db.commit()
    return user_out(user)
