from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import (JSON, Boolean, Date, ForeignKey, Integer, LargeBinary, Numeric, String, Text, UniqueConstraint)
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
    # Institution identity settings (kind == "institution")
    short_name: Mapped[str | None] = mapped_column(String(40), nullable=True)
    name_aliases: Mapped[list] = mapped_column(JSON, default=list)       # other ways the name is printed on ID cards
    email_domains: Mapped[list] = mapped_column(JSON, default=list)      # e.g. ["mituniversity.edu.in"]
    require_college_email: Mapped[bool] = mapped_column(Boolean, default=False)
    auto_approve: Mapped[bool] = mapped_column(Boolean, default=True)    # approve students automatically when every check passes
    delete_id_images: Mapped[bool] = mapped_column(Boolean, default=True)  # delete ID and camera photos once a decision is made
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
    # Verification: pending | verified | rejected
    status: Mapped[str] = mapped_column(String(20), default="verified")
    status_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    verified_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    # College record (read-only for the person once verified)
    programme: Mapped[str | None] = mapped_column(String(160), nullable=True)
    department: Mapped[str | None] = mapped_column(String(160), nullable=True)
    year_of_study: Mapped[int | None] = mapped_column(Integer, nullable=True)
    semester: Mapped[int | None] = mapped_column(Integer, nullable=True)
    division: Mapped[str | None] = mapped_column(String(20), nullable=True)
    designation: Mapped[str | None] = mapped_column(String(120), nullable=True)
    cgpa: Mapped[Decimal | None] = mapped_column(Numeric(4, 2), nullable=True)
    cgpa_updated_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    photo_path: Mapped[str | None] = mapped_column(String(400), nullable=True)
    face_embedding: Mapped[list | None] = mapped_column(JSON, nullable=True)
    calendar_token: Mapped[str | None] = mapped_column(String(64), nullable=True, unique=True)  # hash of the private calendar feed token

    __table_args__ = (UniqueConstraint("workspace_id", "roll_number", name="uq_user_college_id"),)


class VerificationRequest(TimestampMixin, Base):
    """One identity check: what the person entered, what the card said, and the decision."""
    __tablename__ = "verification_requests"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    kind: Mapped[str] = mapped_column(String(30))  # student_signup | teacher_invite | teacher_request
    entered: Mapped[dict] = mapped_column(JSON, default=dict)
    report: Mapped[dict] = mapped_column(JSON, default=dict)
    status: Mapped[str] = mapped_column(String(20), default="pending")  # pending | approved | rejected
    auto: Mapped[bool] = mapped_column(Boolean, default=False)
    files: Mapped[dict] = mapped_column(JSON, default=dict)  # {"id_card": path, "frames": [paths]}
    reviewer_id: Mapped[str | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    decision_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    decided_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    user: Mapped[User] = relationship(foreign_keys=[user_id])


class VerificationAttempt(TimestampMixin, Base):
    """Every sign-up try, including failed ones, for rate limiting and abuse review."""
    __tablename__ = "verification_attempts"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    workspace_id: Mapped[str | None] = mapped_column(String(32), nullable=True, index=True)
    email: Mapped[str] = mapped_column(String(254), index=True)
    ip: Mapped[str | None] = mapped_column(String(64), nullable=True, index=True)
    roll_number: Mapped[str | None] = mapped_column(String(50), nullable=True)
    outcome: Mapped[str] = mapped_column(String(20))
    summary: Mapped[str | None] = mapped_column(Text, nullable=True)


class StaffInvite(TimestampMixin, Base):
    """Teachers can only join through an admin's invite or an approved request."""
    __tablename__ = "staff_invites"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"), index=True)
    email: Mapped[str] = mapped_column(String(254), index=True)
    name: Mapped[str] = mapped_column(String(120))
    employee_id: Mapped[str | None] = mapped_column(String(50), nullable=True)
    department: Mapped[str | None] = mapped_column(String(160), nullable=True)
    designation: Mapped[str | None] = mapped_column(String(120), nullable=True)
    role: Mapped[str] = mapped_column(String(20), default="teacher")
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime)
    used_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    revoked: Mapped[bool] = mapped_column(Boolean, default=False)
    created_by: Mapped[str] = mapped_column(ForeignKey("users.id"))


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
    topic: Mapped[str | None] = mapped_column(String(80), nullable=True, index=True)  # groups classwork, e.g. "Unit 2"
    marking_style: Mapped[str] = mapped_column(String(10), default="moderate", server_default="moderate")  # lenient | moderate | strict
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
    model_answer: Mapped[str | None] = mapped_column(Text, nullable=True)  # teachers only; helps AI marking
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
    criteria: Mapped[list] = mapped_column(JSON, default=list, server_default="[]")  # rubric criterion ids the student questions; empty = whole mark
    status: Mapped[str] = mapped_column(String(20), default="open")  # open | resolved | rejected
    ai_recheck: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    outcome: Mapped[dict | None] = mapped_column(JSON, nullable=True)  # {"before": .., "after": ..} when marks changed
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
    # Private comments: a conversation between one student and the class staff about one assignment.
    private_student_id: Mapped[str | None] = mapped_column(ForeignKey("users.id"), nullable=True, index=True)
    author: Mapped[User] = relationship(foreign_keys=[author_id])


class Material(TimestampMixin, Base):
    """Study material posted to a class: notes, slides, links. Not graded."""
    __tablename__ = "materials"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    class_id: Mapped[str] = mapped_column(ForeignKey("classes.id", ondelete="CASCADE"), index=True)
    topic: Mapped[str | None] = mapped_column(String(80), nullable=True)
    title: Mapped[str] = mapped_column(String(200))
    body: Mapped[str] = mapped_column(Text, default="")
    links: Mapped[list] = mapped_column(JSON, default=list)
    files: Mapped[list] = mapped_column(JSON, default=list)  # [{id, name, size, content_type, path}]
    created_by: Mapped[str] = mapped_column(ForeignKey("users.id"))
    author: Mapped[User] = relationship()


class FocusSession(Base):
    """A finished focus block (Pomodoro), optionally for one assignment."""
    __tablename__ = "focus_sessions"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    assignment_id: Mapped[str | None] = mapped_column(ForeignKey("assignments.id", ondelete="SET NULL"), nullable=True)
    minutes: Mapped[int] = mapped_column(Integer)
    ended_at: Mapped[datetime] = mapped_column(UTCDateTime, index=True)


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


class Note(TimestampMixin, Base):
    """Notes shared in a class. Student uploads are screened, then approved by staff before anyone else sees them."""
    __tablename__ = "notes"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    class_id: Mapped[str] = mapped_column(ForeignKey("classes.id", ondelete="CASCADE"), index=True)
    uploader_id: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)
    title: Mapped[str] = mapped_column(String(200))
    description: Mapped[str] = mapped_column(Text, default="")
    topic: Mapped[str | None] = mapped_column(String(80), nullable=True)
    files: Mapped[list] = mapped_column(JSON, default=list)
    status: Mapped[str] = mapped_column(String(20), default="pending", index=True)  # pending | published | rejected | hidden
    screen: Mapped[dict] = mapped_column(JSON, default=dict)
    reviewer_id: Mapped[str | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    decision_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    decided_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    downloads: Mapped[int] = mapped_column(Integer, default=0)
    uploader: Mapped[User] = relationship(foreign_keys=[uploader_id])


class NoteVote(Base):
    """'Helpful' marks and reports on a shared note (one of each per person)."""
    __tablename__ = "note_votes"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    note_id: Mapped[str] = mapped_column(ForeignKey("notes.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    kind: Mapped[str] = mapped_column(String(10))  # helpful | report
    reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime)
    __table_args__ = (UniqueConstraint("note_id", "user_id", "kind"),)


class Alert(TimestampMixin, Base):
    """A class notice from staff, like a WhatsApp announcement, with read receipts."""
    __tablename__ = "alerts"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    class_id: Mapped[str] = mapped_column(ForeignKey("classes.id", ondelete="CASCADE"), index=True)
    author_id: Mapped[str] = mapped_column(ForeignKey("users.id"))
    kind: Mapped[str] = mapped_column(String(20), default="general")  # general | practical | test | bring | cancelled | room | deadline
    priority: Mapped[str] = mapped_column(String(10), default="normal")  # normal | important | urgent
    title: Mapped[str] = mapped_column(String(160))
    body: Mapped[str] = mapped_column(Text, default="")
    expires_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    author: Mapped[User] = relationship()


class AlertRead(Base):
    __tablename__ = "alert_reads"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    alert_id: Mapped[str] = mapped_column(ForeignKey("alerts.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    read_at: Mapped[datetime] = mapped_column(UTCDateTime)
    __table_args__ = (UniqueConstraint("alert_id", "user_id"),)


class StoredFile(TimestampMixin, Base):
    """A copy of an uploaded file, kept in the database when MIRROR_FILES_TO_DB is on, for hosts whose disk is wiped
    on restart. The file on disk is still what the app serves; this copy is only used to put it back."""
    __tablename__ = "stored_files"
    key: Mapped[str] = mapped_column(String(500), primary_key=True)
    size: Mapped[int] = mapped_column(Integer)
    data: Mapped[bytes] = mapped_column(LargeBinary)
