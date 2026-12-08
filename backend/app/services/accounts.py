"""Creating accounts and storing identity files."""
from __future__ import annotations

import hashlib
import secrets
import shutil
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core import clock
from app.core.config import get_settings
from app.core.security import hash_password
from app.models import User, VerificationRequest, Workspace


def institution(db: Session, workspace_id: str | None = None) -> Workspace | None:
    q = select(Workspace).where(Workspace.kind == "institution")
    if workspace_id:
        q = q.where(Workspace.id == workspace_id)
    return db.execute(q.order_by(Workspace.created_at)).scalars().first()


def institution_names(ws: Workspace) -> list[str]:
    return [ws.name, *(ws.name_aliases or []), *([ws.short_name] if ws.short_name else [])]


def create_user(db: Session, *, name: str, email: str, password: str, role: str, workspace_id: str | None,
                status: str = "verified", **fields) -> User:
    user = User(name=name.strip(), email=email.lower().strip(), password_hash=hash_password(password), role=role,
                workspace_id=workspace_id, status=status, verified_at=clock.now() if status == "verified" else None,
                **fields)
    db.add(user)
    db.flush()
    return user


def ensure_institution(db: Session, name: str, **settings) -> Workspace:
    ws = institution(db)
    if ws:
        return ws
    ws = Workspace(name=name, kind="institution", **settings)
    db.add(ws)
    db.flush()
    return ws


def ensure_admin(db: Session, *, email: str, password: str, name: str, institution_name: str) -> User:
    """Bootstrap the first college admin (from ADMIN_EMAIL / ADMIN_PASSWORD or the CLI)."""
    ws = ensure_institution(db, institution_name)
    existing = db.execute(select(User).where(User.email == email.lower())).scalar_one_or_none()
    if existing:
        return existing
    return create_user(db, name=name, email=email, password=password, role="admin", workspace_id=ws.id)


# ---------- files ----------

def identity_dir(request_id: str) -> Path:
    d = get_settings().storage_dir / "identity" / request_id
    d.mkdir(parents=True, exist_ok=True)
    return d


def save_identity_files(req: VerificationRequest, card: bytes, card_ext: str, frames: list[bytes]) -> None:
    d = identity_dir(req.id)
    (d / f"id_card{card_ext}").write_bytes(card)
    paths = []
    for i, f in enumerate(frames):
        p = d / f"camera_{i}.jpg"
        p.write_bytes(f)
        paths.append(str(p))
    req.files = {"id_card": str(d / f"id_card{card_ext}"), "frames": paths}


def delete_identity_files(req: VerificationRequest) -> None:
    d = get_settings().storage_dir / "identity" / req.id
    shutil.rmtree(d, ignore_errors=True)
    req.files = {"deleted_at": clock.now().isoformat()}


def save_photo(user: User, jpeg: bytes) -> None:
    if not jpeg:
        return
    d = get_settings().storage_dir / "photos"
    d.mkdir(parents=True, exist_ok=True)
    p = d / f"{user.id}.jpg"
    p.write_bytes(jpeg)
    user.photo_path = str(p)


def new_token() -> tuple[str, str]:
    raw = secrets.token_urlsafe(24)
    return raw, hashlib.sha256(raw.encode()).hexdigest()


def token_hash(raw: str) -> str:
    return hashlib.sha256(raw.encode()).hexdigest()
