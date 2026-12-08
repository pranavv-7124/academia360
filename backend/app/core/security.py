import hashlib
import hmac
from datetime import datetime, timedelta, timezone

import bcrypt
import jwt
from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.db import get_db
from app.models import ClassMember, User

bearer = HTTPBearer(auto_error=False)
ALGO = "HS256"


def hash_password(password: str) -> str:
    return bcrypt.hashpw(password.encode()[:72], bcrypt.gensalt(rounds=12)).decode()


def verify_password(password: str, hashed: str) -> bool:
    try:
        return bcrypt.checkpw(password.encode()[:72], hashed.encode())
    except ValueError:
        return False


def create_token(user_id: str) -> str:
    s = get_settings()
    now = datetime.now(timezone.utc)  # real time: JWT expiry is checked against the real clock
    return jwt.encode({"sub": user_id, "iat": now, "exp": now + timedelta(minutes=s.access_token_minutes)},
                      s.secret_key, algorithm=ALGO)


def sign(*parts: str) -> str:
    """Server signature used on submission receipts."""
    msg = "|".join(parts).encode()
    return hmac.new(get_settings().secret_key.encode(), msg, hashlib.sha256).hexdigest()


# Paths an account can use before it is verified: its own profile and verification status.
UNVERIFIED_OK = ("/api/auth/me", "/api/auth/verification", "/api/users/")


def current_user(request: Request, creds: HTTPAuthorizationCredentials | None = Depends(bearer),
                 db: Session = Depends(get_db)) -> User:
    if creds is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Not signed in")
    try:
        payload = jwt.decode(creds.credentials, get_settings().secret_key, algorithms=[ALGO])
    except jwt.PyJWTError:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Session expired, please sign in again")
    user = db.get(User, payload.get("sub"))
    if not user or not user.is_active:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Account not found or suspended")
    if user.status != "verified" and not request.url.path.startswith(UNVERIFIED_OK):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Your account is waiting for verification by your college.")
    return user


def require_admin(user: User = Depends(current_user)) -> User:
    if user.role != "admin":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "College admins only")
    return user


def require_teacher(user: User = Depends(current_user)) -> User:
    if user.role not in ("teacher", "admin"):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Teachers only")
    return user


def class_role(db: Session, class_id: str, user: User) -> str | None:
    m = db.query(ClassMember).filter_by(class_id=class_id, user_id=user.id).first()
    return m.role if m else None


def require_class_member(db: Session, class_id: str, user: User) -> str:
    role = class_role(db, class_id, user)
    if role is None:
        # 404 instead of 403 so class ids cannot be probed
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Class not found")
    return role


def require_class_staff(db: Session, class_id: str, user: User) -> str:
    role = require_class_member(db, class_id, user)
    if role not in ("teacher", "ta"):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only class staff can do this")
    return role
