import hashlib

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, Response
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.services import blobs
from app.core import clock
from app.core.config import get_settings
from app.core.db import get_db
from app.core.security import class_role, current_user, require_class_member
from app.models import Assignment, ClassMember, ClassRoom, Submission, User
from app.serializers import submission_out
from app.services import audit
from app.services.assess import evaluate_submission, policy_for
from app.services.fairdeadline import evaluate
from app.services.files import FileRejected, inspect, safe_name
from app.services.notify import notify
from app.services.receipts import new_receipt_id, receipt_pdf, signature_for

router = APIRouter(prefix="/api", tags=["submissions"])
CHUNK = 1024 * 1024


async def _read_limited(file: UploadFile, limit_bytes: int) -> bytes:
    parts, total = [], 0
    while chunk := await file.read(CHUNK):
        total += len(chunk)
        if total > limit_bytes:
            raise FileRejected(f"The file exceeds the {limit_bytes // 1048576} MB limit.")
        parts.append(chunk)
    return b"".join(parts)


@router.post("/assignments/{assignment_id}/submit")
async def submit(assignment_id: str, request: Request, file: UploadFile = File(...), note: str | None = Form(default=None),
                 user: User = Depends(current_user), db: Session = Depends(get_db)):
    a = db.get(Assignment, assignment_id)
    if not a or a.status == "draft":
        raise HTTPException(404, "Assignment not found")
    if require_class_member(db, a.class_id, user) != "student":
        raise HTTPException(403, "Only students in this class can submit")
    if a.status == "closed":
        raise HTTPException(403, "This assignment is closed for submissions")
    try:
        data = await _read_limited(file, min(a.max_file_mb, get_settings().max_upload_mb) * 1024 * 1024)
        # Receipt time = the moment the server holds the complete file.
        received_at = clock.now()
        info = inspect(data, file.filename or "file", a.allowed_types, a.max_file_mb)
    except FileRejected as exc:
        audit.record(db, action="submission.rejected_file", entity="assignment", entity_id=a.id, actor_id=user.id,
                     data={"filename": file.filename, "reason": str(exc)})
        db.commit()
        raise HTTPException(422, str(exc))

    if a.opens_at and received_at < a.opens_at:
        raise HTTPException(403, "Submissions for this assignment have not opened yet")

    from app.models import Grade
    released = db.execute(select(Grade).where(Grade.assignment_id == a.id, Grade.student_id == user.id,
                                              Grade.status == "released")).scalar_one_or_none()
    if released:
        raise HTTPException(409, "Your marks for this assignment are already released, so new versions are locked. "
                                 "Ask your teacher if you need to resubmit.")

    previous = db.execute(select(Submission).where(Submission.assignment_id == a.id, Submission.student_id == user.id)
                          .order_by(Submission.version.desc())).scalars().all()
    if previous and previous[0].sha256 == info.sha256:
        # Safe retry after a network failure: same file, same receipt, no new version.
        return {"duplicate": True, "message": f"This exact file is already your version {previous[0].version}. No new version was created.",
                "submission": submission_out(previous[0])}
    if len(previous) >= a.max_versions:
        raise HTTPException(409, f"You have reached the limit of {a.max_versions} versions for this assignment.")

    policy = policy_for(db, a)
    probe = Submission(assignment_id=a.id, student_id=user.id, received_at=received_at)
    ev = evaluate_submission(db, a, probe, policy)
    if not ev.accepted:
        audit.record(db, action="submission.rejected_cutoff", entity="assignment", entity_id=a.id, actor_id=user.id,
                     data={"received_at": received_at, "sha256": info.sha256})
        db.commit()
        raise HTTPException(403, ev.explanation[-1])

    version = (previous[0].version + 1) if previous else 1
    cls = db.get(ClassRoom, a.class_id)
    folder = get_settings().storage_dir / cls.workspace_id / a.id / user.id
    folder.mkdir(parents=True, exist_ok=True)
    name = safe_name(file.filename or f"submission.{info.ext}")
    path = folder / f"v{version}_{info.sha256[:12]}_{name}"
    blobs.put(path, data)

    receipt_id = new_receipt_id()
    sig = signature_for(receipt_id, info.sha256, received_at.isoformat(), user.id, a.id, version)
    sub = Submission(assignment_id=a.id, student_id=user.id, version=version, filename=name, stored_path=str(path),
                     size_bytes=info.size, content_type=info.content_type, sha256=info.sha256, received_at=received_at,
                     receipt_id=receipt_id, signature=sig, status_at_receipt=ev.status, note=(note or None) and note[:1000],
                     page_count=info.page_count, word_count=info.word_count, extracted_text=info.text)
    db.add(sub)
    db.flush()
    audit.record(db, action="submission.received", entity="submission", entity_id=sub.id, actor_id=user.id,
                 workspace_id=cls.workspace_id,
                 data={"assignment_id": a.id, "version": version, "sha256": info.sha256, "received_at": received_at,
                       "receipt_id": receipt_id, "status": ev.status, "size": info.size})
    notify(db, [user.id], "submission.receipt", f"Received: {a.title} (v{version})",
           f"Receipt {receipt_id} · {ev.status.replace('_', ' ')}", link=f"/assignments/{a.id}")
    db.commit()
    return {"duplicate": False, "submission": submission_out(sub, ev), "evaluation": {
        "status": ev.status, "penalty": float(ev.penalty), "explanation": list(ev.explanation)}}


@router.get("/assignments/{assignment_id}/my-submissions")
def my_submissions(assignment_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    a = db.get(Assignment, assignment_id)
    if not a:
        raise HTTPException(404, "Assignment not found")
    require_class_member(db, a.class_id, user)
    policy = policy_for(db, a)
    rows = db.execute(select(Submission).where(Submission.assignment_id == a.id, Submission.student_id == user.id)
                      .order_by(Submission.version.desc())).scalars().all()
    return [submission_out(s, evaluate_submission(db, a, s, policy)) for s in rows]


@router.get("/assignments/{assignment_id}/students/{student_id}/submissions")
def student_submissions(assignment_id: str, student_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    a = db.get(Assignment, assignment_id)
    if not a or class_role(db, a.class_id, user) not in ("teacher", "ta"):
        raise HTTPException(404, "Assignment not found")
    policy = policy_for(db, a)
    rows = db.execute(select(Submission).where(Submission.assignment_id == a.id, Submission.student_id == student_id)
                      .order_by(Submission.version.desc())).scalars().all()
    return [submission_out(s, evaluate_submission(db, a, s, policy)) for s in rows]


def _authorised_submission(db: Session, submission_id: str, user: User) -> tuple[Submission, Assignment]:
    s = db.get(Submission, submission_id)
    if not s:
        raise HTTPException(404, "Submission not found")
    a = db.get(Assignment, s.assignment_id)
    role = class_role(db, a.class_id, user)
    if not (s.student_id == user.id or role in ("teacher", "ta")):
        raise HTTPException(404, "Submission not found")
    return s, a


@router.get("/submissions/{submission_id}/download")
def download(submission_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    s, a = _authorised_submission(db, submission_id, user)
    path = blobs.local(s.stored_path)
    if path is None:
        raise HTTPException(410, "The stored file is missing. Contact support.")
    if hashlib.sha256(path.read_bytes()).hexdigest() != s.sha256:
        audit.record(db, action="integrity.mismatch", entity="submission", entity_id=s.id, data={"path": str(path)})
        db.commit()
        raise HTTPException(500, "Integrity check failed for this file. It has been reported.")
    audit.record(db, action="submission.downloaded", entity="submission", entity_id=s.id, actor_id=user.id)
    db.commit()
    return FileResponse(path, media_type=s.content_type, filename=s.filename)


@router.get("/submissions/{submission_id}/text")
def submission_text(submission_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    s, _ = _authorised_submission(db, submission_id, user)
    return {"text": s.extracted_text or "", "word_count": s.word_count, "page_count": s.page_count}


@router.get("/submissions/{submission_id}/receipt.pdf")
def receipt(submission_id: str, request: Request, user: User = Depends(current_user), db: Session = Depends(get_db)):
    s, a = _authorised_submission(db, submission_id, user)
    student = db.get(User, s.student_id)
    cls = db.get(ClassRoom, a.class_id)
    origin = request.headers.get("origin") or str(request.base_url).rstrip("/")
    pdf = receipt_pdf(receipt_id=s.receipt_id, student_name=student.name, student_email=student.email, roll=student.roll_number,
                      class_name=cls.name, assignment_title=a.title, filename=s.filename, size_bytes=s.size_bytes,
                      sha256=s.sha256, version=s.version, received_at=s.received_at, tz=a.timezone,
                      status=s.status_at_receipt, signature=s.signature, verify_url=f"{origin}/verify/{s.receipt_id}")
    return Response(pdf, media_type="application/pdf",
                    headers={"Content-Disposition": f'attachment; filename="receipt-{s.receipt_id}.pdf"'})


def _mask(name: str) -> str:
    parts = name.split()
    return " ".join(p[0] + "*" * max(1, len(p) - 1) for p in parts)


@router.get("/verify/{receipt_id}")
def verify_receipt(receipt_id: str, db: Session = Depends(get_db)):
    """Public check: anyone holding a receipt can confirm it is genuine and unaltered."""
    s = db.execute(select(Submission).where(Submission.receipt_id == receipt_id.strip().upper())).scalar_one_or_none()
    if not s:
        return {"valid": False, "message": "No receipt with this ID exists."}
    expected = signature_for(s.receipt_id, s.sha256, s.received_at.isoformat(), s.student_id, s.assignment_id, s.version)
    a = db.get(Assignment, s.assignment_id)
    cls = db.get(ClassRoom, a.class_id)
    student = db.get(User, s.student_id)
    return {"valid": expected == s.signature, "receipt_id": s.receipt_id, "student": _mask(student.name),
            "class_name": cls.name, "assignment": a.title, "version": s.version, "filename": s.filename,
            "sha256": s.sha256, "received_at": s.received_at, "status_at_receipt": s.status_at_receipt,
            "message": "This receipt is genuine and the record is unaltered." if expected == s.signature
            else "Signature mismatch: this record may have been altered."}


@router.post("/verify/{receipt_id}/file")
async def verify_file(receipt_id: str, file: UploadFile = File(...), db: Session = Depends(get_db)):
    s = db.execute(select(Submission).where(Submission.receipt_id == receipt_id.strip().upper())).scalar_one_or_none()
    if not s:
        raise HTTPException(404, "No receipt with this ID exists.")
    h = hashlib.sha256()
    while chunk := await file.read(CHUNK):
        h.update(chunk)
    digest = h.hexdigest()
    return {"match": digest == s.sha256, "uploaded_sha256": digest, "receipt_sha256": s.sha256,
            "message": "This is exactly the file that was submitted." if digest == s.sha256
            else "This file is different from the one that was submitted."}
