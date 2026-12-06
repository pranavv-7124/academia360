from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import (JSON, Boolean, Date, ForeignKey, Integer, Numeric, String, Text, UniqueConstraint)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core import clock
from app.core.db import Base, UTCDateTime


def uid() -> str:
    return uuid.uuid4().hex


class TimestampMixin:
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=clock.now, nullable=False)


class Workspace(TimestampMixin, Base):
    """Tenant boundary. A teacher starts with a personal workspace; institutions come later."""
    __tablename__ = "workspaces"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    name: Mapped[str] = mapped_column(String(200))
    kind: Mapped[str] = mapped_column(String(20), default="personal")  # personal | institution
    timezone: Mapped[str] = mapped_column(String(64), default="Asia/Kolkata")
    weekend_days: Mapped[list] = mapped_column(JSON, default=lambda: [6])
    holidays: Mapped[list["Holiday"]] = relationship(back_populates="workspace", cascade="all, delete-orphan")


class Holiday(Base):
    __tablename__ = "holidays"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"), index=True)
    day: Mapped[date] = mapped_column(Date)
    name: Mapped[str] = mapped_column(String(120))
    workspace: Mapped[Workspace] = relationship(back_populates="holidays")
    __table_args__ = (UniqueConstraint("workspace_id", "day"),)


class User(TimestampMixin, Base):
    __tablename__ = "users"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    email: Mapped[str] = mapped_column(String(254), unique=True, index=True)
    name: Mapped[str] = mapped_column(String(120))
    password_hash: Mapped[str] = mapped_column(String(200))
    role: Mapped[str] = mapped_column(String(20))  # student | teacher | admin
    roll_number: Mapped[str | None] = mapped_column(String(50), nullable=True)
    workspace_id: Mapped[str | None] = mapped_column(ForeignKey("workspaces.id"), nullable=True, index=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    notify_email: Mapped[bool] = mapped_column(Boolean, default=True)


class ClassRoom(TimestampMixin, Base):
    __tablename__ = "classes"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(200))
    subject_code: Mapped[str | None] = mapped_column(String(40), nullable=True)
    section: Mapped[str | None] = mapped_column(String(40), nullable=True)
    term: Mapped[str | None] = mapped_column(String(60), nullable=True)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    join_code: Mapped[str] = mapped_column(String(12), unique=True, index=True)
    color: Mapped[str] = mapped_column(String(20), default="indigo")
    archived: Mapped[bool] = mapped_column(Boolean, default=False)
    owner_id: Mapped[str] = mapped_column(ForeignKey("users.id"))
    members: Mapped[list["ClassMember"]] = relationship(back_populates="classroom", cascade="all, delete-orphan")
    assignments: Mapped[list["Assignment"]] = relationship(back_populates="classroom", cascade="all, delete-orphan")


class ClassMember(TimestampMixin, Base):
    __tablename__ = "class_members"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    class_id: Mapped[str] = mapped_column(ForeignKey("classes.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    role: Mapped[str] = mapped_column(String(20))  # teacher | ta | student
    classroom: Mapped[ClassRoom] = relationship(back_populates="members")
    user: Mapped[User] = relationship()
    __table_args__ = (UniqueConstraint("class_id", "user_id"),)


class ClassInvite(TimestampMixin, Base):
    """Roster entry imported before the student has an account; auto-joins on sign-up."""
    __tablename__ = "class_invites"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    class_id: Mapped[str] = mapped_column(ForeignKey("classes.id", ondelete="CASCADE"), index=True)
    email: Mapped[str] = mapped_column(String(254), index=True)
    name: Mapped[str | None] = mapped_column(String(120), nullable=True)
    roll_number: Mapped[str | None] = mapped_column(String(50), nullable=True)
    __table_args__ = (UniqueConstraint("class_id", "email"),)


class Assignment(TimestampMixin, Base):
    __tablename__ = "assignments"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    class_id: Mapped[str] = mapped_column(ForeignKey("classes.id", ondelete="CASCADE"), index=True)
    title: Mapped[str] = mapped_column(String(200))
    description: Mapped[str] = mapped_column(Text, default="")
    kind: Mapped[str] = mapped_column(String(20), default="document")  # document | code | project | lab
    max_marks: Mapped[Decimal] = mapped_column(Numeric(8, 2))
    opens_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    deadline: Mapped[datetime] = mapped_column(UTCDateTime)
    timezone: Mapped[str] = mapped_column(String(64), default="Asia/Kolkata")
    grace_minutes: Mapped[int] = mapped_column(Integer, default=0)
    penalty_rate: Mapped[Decimal] = mapped_column(Numeric(8, 2), default=0)
    penalty_mode: Mapped[str] = mapped_column(String(10), default="absolute")
    penalty_unit: Mapped[str] = mapped_column(String(10), default="day")
    day_counting: Mapped[str] = mapped_column(String(10), default="calendar")
    rounding: Mapped[str] = mapped_column(String(10), default="ceil")
    max_penalty: Mapped[Decimal | None] = mapped_column(Numeric(8, 2), nullable=True)
    min_marks: Mapped[Decimal] = mapped_column(Numeric(8, 2), default=0)
    hard_cutoff: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    allowed_types: Mapped[list] = mapped_column(JSON, default=list)
    max_file_mb: Mapped[int] = mapped_column(Integer, default=25)
    max_versions: Mapped[int] = mapped_column(Integer, default=10)
    graded_version: Mapped[str] = mapped_column(String(20), default="latest")  # latest | latest_on_time
    status: Mapped[str] = mapped_column(String(20), default="published")  # draft | published | closed
    created_by: Mapped[str] = mapped_column(ForeignKey("users.id"))
    classroom: Mapped[ClassRoom] = relationship(back_populates="assignments")
    criteria: Mapped[list["RubricCriterion"]] = relationship(back_populates="assignment", cascade="all, delete-orphan",
                                                             order_by="RubricCriterion.position")


class RubricCriterion(Base):
    __tablename__ = "rubric_criteria"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    assignment_id: Mapped[str] = mapped_column(ForeignKey("assignments.id", ondelete="CASCADE"), index=True)
    title: Mapped[str] = mapped_column(String(200))
    description: Mapped[str] = mapped_column(Text, default="")
    max_marks: Mapped[Decimal] = mapped_column(Numeric(8, 2))
    position: Mapped[int] = mapped_column(Integer, default=0)
    assignment: Mapped[Assignment] = relationship(back_populates="criteria")


class Submission(Base):
    __tablename__ = "submissions"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    assignment_id: Mapped[str] = mapped_column(ForeignKey("assignments.id", ondelete="CASCADE"), index=True)
    student_id: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)
    version: Mapped[int] = mapped_column(Integer)
    filename: Mapped[str] = mapped_column(String(255))
    stored_path: Mapped[str] = mapped_column(String(500))
    size_bytes: Mapped[int] = mapped_column(Integer)
    content_type: Mapped[str] = mapped_column(String(120))
    sha256: Mapped[str] = mapped_column(String(64), index=True)
    received_at: Mapped[datetime] = mapped_column(UTCDateTime)
    receipt_id: Mapped[str] = mapped_column(String(24), unique=True, index=True)
    signature: Mapped[str] = mapped_column(String(64))
    status_at_receipt: Mapped[str] = mapped_column(String(20))
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    page_count: Mapped[int | None] = mapped_column(Integer, nullable=True)
    word_count: Mapped[int | None] = mapped_column(Integer, nullable=True)
    extracted_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    ai_suggestion: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    student: Mapped[User] = relationship()
    __table_args__ = (UniqueConstraint("assignment_id", "student_id", "version"),)


class Extension(TimestampMixin, Base):
    """Extension requests and exemptions (medical / exceptional cases)."""
    __tablename__ = "extensions"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    assignment_id: Mapped[str] = mapped_column(ForeignKey("assignments.id", ondelete="CASCADE"), index=True)
    student_id: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)
    kind: Mapped[str] = mapped_column(String(20), default="extension")  # extension | exemption
    reason: Mapped[str] = mapped_column(Text)
    requested_deadline: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    status: Mapped[str] = mapped_column(String(20), default="pending")  # pending | approved | rejected | cancelled
    granted_deadline: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    teacher_note: Mapped[str | None] = mapped_column(Text, nullable=True)
    decided_by: Mapped[str | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    decided_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    initiated_by_teacher: Mapped[bool] = mapped_column(Boolean, default=False)
    student: Mapped[User] = relationship(foreign_keys=[student_id])


class Grade(TimestampMixin, Base):
    __tablename__ = "grades"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    assignment_id: Mapped[str] = mapped_column(ForeignKey("assignments.id", ondelete="CASCADE"), index=True)
    student_id: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)
    submission_id: Mapped[str | None] = mapped_column(ForeignKey("submissions.id"), nullable=True)
    criteria_scores: Mapped[dict] = mapped_column(JSON, default=dict)  # criterion_id -> {score, comment}
    awarded: Mapped[Decimal] = mapped_column(Numeric(8, 2))
    feedback: Mapped[str] = mapped_column(Text, default="")
    penalty_override: Mapped[Decimal | None] = mapped_column(Numeric(8, 2), nullable=True)
    override_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[str] = mapped_column(String(20), default="draft")  # draft | released
    released_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    graded_by: Mapped[str] = mapped_column(ForeignKey("users.id"))
    ai_assisted: Mapped[bool] = mapped_column(Boolean, default=False)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=clock.now, onupdate=clock.now)
    __table_args__ = (UniqueConstraint("assignment_id", "student_id"),)


class Appeal(TimestampMixin, Base):
    __tablename__ = "appeals"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    assignment_id: Mapped[str] = mapped_column(ForeignKey("assignments.id", ondelete="CASCADE"), index=True)
    student_id: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)
    message: Mapped[str] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(20), default="open")  # open | resolved | rejected
    response: Mapped[str | None] = mapped_column(Text, nullable=True)
    resolved_by: Mapped[str | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    resolved_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    student: Mapped[User] = relationship(foreign_keys=[student_id])


class Comment(TimestampMixin, Base):
    """Assignment discussion threads and class announcements (assignment_id null)."""
    __tablename__ = "comments"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    class_id: Mapped[str] = mapped_column(ForeignKey("classes.id", ondelete="CASCADE"), index=True)
    assignment_id: Mapped[str | None] = mapped_column(ForeignKey("assignments.id", ondelete="CASCADE"), nullable=True, index=True)
    author_id: Mapped[str] = mapped_column(ForeignKey("users.id"))
    body: Mapped[str] = mapped_column(Text)
    is_announcement: Mapped[bool] = mapped_column(Boolean, default=False)
    author: Mapped[User] = relationship()


class Notification(TimestampMixin, Base):
    __tablename__ = "notifications"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    kind: Mapped[str] = mapped_column(String(40))
    title: Mapped[str] = mapped_column(String(200))
    body: Mapped[str] = mapped_column(Text, default="")
    link: Mapped[str | None] = mapped_column(String(300), nullable=True)
    read: Mapped[bool] = mapped_column(Boolean, default=False)


class AuditEntry(Base):
    """Append-only, hash-chained audit log (the Academic Trust Ledger)."""
    __tablename__ = "audit_log"
    seq: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    at: Mapped[datetime] = mapped_column(UTCDateTime)
    workspace_id: Mapped[str | None] = mapped_column(String(32), index=True, nullable=True)
    actor_id: Mapped[str | None] = mapped_column(String(32), nullable=True)
    action: Mapped[str] = mapped_column(String(60), index=True)
    entity: Mapped[str] = mapped_column(String(40))
    entity_id: Mapped[str] = mapped_column(String(32), index=True)
    data: Mapped[dict] = mapped_column(JSON, default=dict)
    prev_hash: Mapped[str] = mapped_column(String(64))
    hash: Mapped[str] = mapped_column(String(64))
