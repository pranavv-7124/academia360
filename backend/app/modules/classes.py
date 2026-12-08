import csv
import io
import secrets

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core import clock
from app.core.db import get_db
from app.core.security import current_user, require_class_member, require_class_staff, require_teacher
from app.models import Assignment, ClassInvite, ClassMember, ClassRoom, Comment, User
from app.serializers import class_out, user_out
from app.services import audit
from app.services.analytics import class_analytics
from app.services.assess import assess
from app.services.notify import notify

router = APIRouter(prefix="/api/classes", tags=["classes"])
CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
COLORS = ["indigo", "emerald", "amber", "rose", "sky", "violet", "teal", "orange"]


def new_code(db: Session) -> str:
    while True:
        code = "".join(secrets.choice(CODE_ALPHABET) for _ in range(6))
        if not db.execute(select(ClassRoom).where(ClassRoom.join_code == code)).scalar_one_or_none():
            return code


class ClassIn(BaseModel):
    name: str = Field(min_length=2, max_length=200)
    subject_code: str | None = Field(default=None, max_length=40)
    section: str | None = Field(default=None, max_length=40)
    term: str | None = Field(default=None, max_length=60)
    description: str | None = Field(default=None, max_length=2000)
    color: str | None = None


class ClassPatch(ClassIn):
    name: str | None = Field(default=None, min_length=2, max_length=200)
    archived: bool | None = None


class JoinIn(BaseModel):
    code: str = Field(min_length=4, max_length=12)


class RoleIn(BaseModel):
    role: str = Field(pattern="^(student|ta)$")


class PostIn(BaseModel):
    body: str = Field(min_length=1, max_length=5000)


@router.get("")
def my_classes(user: User = Depends(current_user), db: Session = Depends(get_db)):
    rows = db.execute(select(ClassMember, ClassRoom).join(ClassRoom, ClassRoom.id == ClassMember.class_id)
                      .where(ClassMember.user_id == user.id).order_by(ClassRoom.created_at)).all()
    out = []
    now = clock.now()
    for m, c in rows:
        students = db.scalar(select(func.count()).select_from(ClassMember).where(ClassMember.class_id == c.id, ClassMember.role == "student"))
        assignments = db.execute(select(Assignment).where(Assignment.class_id == c.id, Assignment.status != "draft")).scalars().all()
        upcoming = sorted([a for a in assignments if a.deadline > now], key=lambda a: a.deadline)
        teacher = db.get(User, c.owner_id)
        out.append(class_out(c, m.role, students=students, assignments=len(assignments), teacher=teacher.name if teacher else None,
                             next_deadline=upcoming[0].deadline if upcoming else None,
                             next_title=upcoming[0].title if upcoming else None))
    return out


@router.post("")
def create_class(body: ClassIn, user: User = Depends(require_teacher), db: Session = Depends(get_db)):
    count = db.scalar(select(func.count()).select_from(ClassRoom).where(ClassRoom.owner_id == user.id)) or 0
    c = ClassRoom(workspace_id=user.workspace_id, owner_id=user.id, join_code=new_code(db),
                  color=body.color if body.color in COLORS else COLORS[count % len(COLORS)],
                  **body.model_dump(exclude={"color"}))
    db.add(c)
    db.flush()
    db.add(ClassMember(class_id=c.id, user_id=user.id, role="teacher"))
    audit.record(db, action="class.created", entity="class", entity_id=c.id, actor_id=user.id,
                 workspace_id=c.workspace_id, data={"name": c.name})
    db.commit()
    return class_out(c, "teacher", students=0, assignments=0)


@router.post("/join")
def join_class(body: JoinIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    c = db.execute(select(ClassRoom).where(ClassRoom.join_code == body.code.strip().upper())).scalar_one_or_none()
    if not c or c.archived:
        raise HTTPException(404, "No active class with that code")
    if db.execute(select(ClassMember).where(ClassMember.class_id == c.id, ClassMember.user_id == user.id)).scalar_one_or_none():
        raise HTTPException(409, "You are already in this class")
    if user.role != "student":
        raise HTTPException(403, "Only student accounts can join with a code. Ask the owner to add you as a TA.")
    if c.workspace_id != user.workspace_id:
        raise HTTPException(404, "No active class with that code")
    db.add(ClassMember(class_id=c.id, user_id=user.id, role="student"))
    audit.record(db, action="class.joined", entity="class", entity_id=c.id, actor_id=user.id, workspace_id=c.workspace_id)
    notify(db, [c.owner_id], "class.joined", f"{user.name} joined {c.name}", link=f"/classes/{c.id}")
    db.commit()
    return class_out(c, "student")


@router.get("/{class_id}")
def class_detail(class_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    role = require_class_member(db, class_id, user)
    c = db.get(ClassRoom, class_id)
    members = db.execute(select(ClassMember).where(ClassMember.class_id == class_id)).scalars().all()
    staff = [dict(user_out(m.user), class_role=m.role) for m in members if m.role in ("teacher", "ta")]
    students = [dict(user_out(m.user), class_role=m.role, joined_at=m.created_at) for m in members if m.role == "student"]
    invites = db.execute(select(ClassInvite).where(ClassInvite.class_id == class_id)).scalars().all() if role in ("teacher", "ta") else []
    return class_out(c, role, staff=staff,
                     students=sorted(students, key=lambda s: s["name"]) if role in ("teacher", "ta") else [],
                     student_count=len(students),
                     invites=[{"id": i.id, "email": i.email, "name": i.name, "roll_number": i.roll_number} for i in invites])


@router.patch("/{class_id}")
def update_class(class_id: str, body: ClassPatch, user: User = Depends(current_user), db: Session = Depends(get_db)):
    if require_class_staff(db, class_id, user) != "teacher":
        raise HTTPException(403, "Only the class teacher can edit the class")
    c = db.get(ClassRoom, class_id)
    changes = body.model_dump(exclude_none=True)
    for k, v in changes.items():
        setattr(c, k, v)
    audit.record(db, action="class.updated", entity="class", entity_id=c.id, actor_id=user.id, workspace_id=c.workspace_id, data=changes)
    db.commit()
    return class_out(c, "teacher")


@router.post("/{class_id}/regenerate-code")
def regenerate_code(class_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_class_staff(db, class_id, user)
    c = db.get(ClassRoom, class_id)
    c.join_code = new_code(db)
    db.commit()
    return {"join_code": c.join_code}


@router.post("/{class_id}/roster/import")
async def import_roster(class_id: str, file: UploadFile = File(...), user: User = Depends(current_user), db: Session = Depends(get_db)):
    """CSV with columns: name, email, roll_number. Existing accounts join now; others join when they sign up."""
    require_class_staff(db, class_id, user)
    raw = (await file.read()).decode("utf-8-sig", errors="replace")
    reader = csv.DictReader(io.StringIO(raw))
    if not reader.fieldnames or "email" not in [f.strip().lower() for f in reader.fieldnames]:
        raise HTTPException(422, "The CSV needs a header row with at least an 'email' column (optionally name, roll_number).")
    added, invited, skipped, errors = 0, 0, 0, []
    for i, row in enumerate(reader, start=2):
        row = {k.strip().lower(): (v or "").strip() for k, v in row.items() if k}
        email = row.get("email", "").lower()
        if "@" not in email:
            errors.append(f"Row {i}: invalid email '{email}'")
            continue
        existing = db.execute(select(User).where(User.email == email)).scalar_one_or_none()
        if existing:
            if existing.role != "student":
                errors.append(f"Row {i}: {email} is not a student account")
                continue
            if db.execute(select(ClassMember).where(ClassMember.class_id == class_id, ClassMember.user_id == existing.id)).scalar_one_or_none():
                skipped += 1
                continue
            db.add(ClassMember(class_id=class_id, user_id=existing.id, role="student"))
            if row.get("roll_number") and not existing.roll_number:
                existing.roll_number = row["roll_number"]
            added += 1
        else:
            if db.execute(select(ClassInvite).where(ClassInvite.class_id == class_id, ClassInvite.email == email)).scalar_one_or_none():
                skipped += 1
                continue
            db.add(ClassInvite(class_id=class_id, email=email, name=row.get("name") or None, roll_number=row.get("roll_number") or None))
            invited += 1
    audit.record(db, action="roster.imported", entity="class", entity_id=class_id, actor_id=user.id,
                 data={"added": added, "invited": invited, "skipped": skipped, "errors": len(errors)})
    db.commit()
    return {"added": added, "invited": invited, "skipped": skipped, "errors": errors[:50]}


@router.delete("/{class_id}/invites/{invite_id}")
def delete_invite(class_id: str, invite_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_class_staff(db, class_id, user)
    inv = db.get(ClassInvite, invite_id)
    if inv and inv.class_id == class_id:
        db.delete(inv)
        db.commit()
    return {"ok": True}


@router.delete("/{class_id}/members/{member_user_id}")
def remove_member(class_id: str, member_user_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    if require_class_staff(db, class_id, user) != "teacher":
        raise HTTPException(403, "Only the class teacher can remove members")
    m = db.execute(select(ClassMember).where(ClassMember.class_id == class_id, ClassMember.user_id == member_user_id)).scalar_one_or_none()
    if not m or m.role == "teacher":
        raise HTTPException(404, "Member not found")
    db.delete(m)
    audit.record(db, action="class.member_removed", entity="class", entity_id=class_id, actor_id=user.id, data={"user_id": member_user_id})
    db.commit()
    return {"ok": True}


@router.post("/{class_id}/members/{member_user_id}/role")
def set_member_role(class_id: str, member_user_id: str, body: RoleIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    if require_class_staff(db, class_id, user) != "teacher":
        raise HTTPException(403, "Only the class teacher can change roles")
    m = db.execute(select(ClassMember).where(ClassMember.class_id == class_id, ClassMember.user_id == member_user_id)).scalar_one_or_none()
    if not m or m.role == "teacher":
        raise HTTPException(404, "Member not found")
    m.role = body.role
    audit.record(db, action="class.role_changed", entity="class", entity_id=class_id, actor_id=user.id,
                 data={"user_id": member_user_id, "role": body.role})
    db.commit()
    return {"ok": True}


@router.get("/{class_id}/announcements")
def announcements(class_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_class_member(db, class_id, user)
    rows = db.execute(select(Comment).where(Comment.class_id == class_id, Comment.is_announcement.is_(True))
                      .order_by(Comment.created_at.desc()).limit(50)).scalars().all()
    return [{"id": r.id, "body": r.body, "created_at": r.created_at, "author": r.author.name} for r in rows]


@router.post("/{class_id}/announcements")
def post_announcement(class_id: str, body: PostIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_class_staff(db, class_id, user)
    c = db.get(ClassRoom, class_id)
    r = Comment(class_id=class_id, author_id=user.id, body=body.body, is_announcement=True)
    db.add(r)
    ids = [m.user_id for m in db.execute(select(ClassMember).where(ClassMember.class_id == class_id, ClassMember.role == "student")).scalars()]
    notify(db, ids, "announcement", f"New announcement in {c.name}", body.body[:140], link=f"/classes/{class_id}")
    db.commit()
    return {"id": r.id}


@router.get("/{class_id}/analytics")
def analytics(class_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_class_staff(db, class_id, user)
    return class_analytics(db, class_id)


@router.get("/{class_id}/my-progress")
def my_progress(class_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_class_member(db, class_id, user)
    rows = db.execute(select(Assignment).where(Assignment.class_id == class_id, Assignment.status != "draft")
                      .order_by(Assignment.deadline)).scalars().all()
    out = []
    for a in rows:
        r = assess(db, a, user)
        released = r.grade is not None and r.grade.status == "released"
        out.append({"id": a.id, "title": a.title, "deadline": a.deadline, "max_marks": float(a.max_marks),
                    "state": r.state, "final": float(r.final) if released and r.final is not None else None,
                    "penalty": float(r.penalty)})
    return out
