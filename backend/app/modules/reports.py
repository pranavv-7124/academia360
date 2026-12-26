"""One-Click Class Closure: closure workbook, CSV, bulk ZIP, similarity report."""
import csv
import io
import zipfile
from pathlib import Path
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response, StreamingResponse
from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from sqlalchemy.orm import Session

from app.services import blobs
from app.core.config import get_settings
from app.core.db import get_db
from app.core.security import current_user, require_class_staff
from app.models import Assignment, ClassRoom, User
from app.services import audit, similarity
from app.services.analytics import class_students
from app.services.assess import assess, policy_for
from app.services.files import safe_name

router = APIRouter(prefix="/api/assignments", tags=["reports"])


def _load(db: Session, assignment_id: str, user: User):
    a = db.get(Assignment, assignment_id)
    if not a:
        raise HTTPException(404, "Assignment not found")
    require_class_staff(db, a.class_id, user)
    pol = policy_for(db, a)
    rows = [assess(db, a, s, pol) for s in class_students(db, a.class_id)]
    return a, db.get(ClassRoom, a.class_id), rows


def _local(dt, tz):
    return dt.astimezone(ZoneInfo(tz)).strftime("%Y-%m-%d %H:%M:%S") if dt else ""


def _row(a, r):
    s = r.submission
    ev = r.evaluation
    return [r.student.roll_number or "", r.student.name, r.student.email, r.state,
            _local(s.received_at, a.timezone) if s else "", s.version if s else "", r.versions,
            ev.status if ev else "", round(ev.late_seconds / 3600, 2) if ev else "",
            float(ev.counted_units) if ev else "", float(r.grade.awarded) if r.grade else "",
            float(r.penalty) if ev else "", float(r.final) if r.final is not None else "",
            r.grade.override_reason or "" if r.grade else "", s.receipt_id if s else "", s.sha256 if s else "",
            (r.grade.feedback if r.grade else "")]


HEAD = ["Roll", "Name", "Email", "State", "Received (local)", "Graded version", "Versions", "Timing", "Hours late",
        "Late units", "Awarded", "Penalty", "Final", "Override reason", "Receipt ID", "SHA-256", "Feedback"]


def _sheet(ws, header, rows, widths=None):
    ws.append(header)
    for c in ws[1]:
        c.font = Font(bold=True, color="FFFFFF")
        c.fill = PatternFill("solid", fgColor="4F46E5")
        c.alignment = Alignment(vertical="center")
    for r in rows:
        ws.append(r)
    ws.freeze_panes = "A2"
    for i, h in enumerate(header, start=1):
        width = (widths or {}).get(h) or min(max(len(str(h)), *(len(str(r[i - 1])) for r in rows)) + 2 if rows else len(h) + 2, 50)
        ws.column_dimensions[get_column_letter(i)].width = width


@router.get("/{assignment_id}/report.xlsx")
def closure_workbook(assignment_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    a, cls, rows = _load(db, assignment_id, user)
    wb = Workbook()
    ws = wb.active
    ws.title = "Summary"
    submitted = [r for r in rows if r.submission]
    late = [r for r in submitted if r.evaluation.status == "late"]
    finals = [float(r.final) for r in rows if r.final is not None]
    summary = [
        ("Class", cls.name), ("Assignment", a.title), ("Maximum marks", float(a.max_marks)),
        ("Deadline", _local(a.deadline, a.timezone) + f" ({a.timezone})"),
        ("Students", len(rows)), ("Submitted", len(submitted)), ("On time / within grace", len(submitted) - len(late)),
        ("Late", len(late)), ("Missing", sum(1 for r in rows if r.state == "missing")), ("Graded", len(finals)),
        ("Average final", round(sum(finals) / len(finals), 2) if finals else ""),
        ("Highest", max(finals) if finals else ""), ("Lowest", min(finals) if finals else ""),
        ("Penalty policy", f"{a.penalty_rate} {'marks' if a.penalty_mode == 'absolute' else '%'} per {a.penalty_unit}"
                           f" ({a.day_counting}), grace {a.grace_minutes} min, cap {a.max_penalty if a.max_penalty is not None else 'none'}, floor {a.min_marks}"),
    ]
    ws.column_dimensions["A"].width = 26
    ws.column_dimensions["B"].width = 70
    ws.append(["ACADEMIA 360 · Class Closure Report"])
    ws["A1"].font = Font(bold=True, size=14, color="4F46E5")
    ws.append([])
    for k, v in summary:
        ws.append([k, v])
        ws.cell(ws.max_row, 1).font = Font(bold=True)
    _sheet(wb.create_sheet("Marks & penalties"), HEAD, [_row(a, r) for r in rows])
    _sheet(wb.create_sheet("Missing"), ["Roll", "Name", "Email"],
           [[r.student.roll_number or "", r.student.name, r.student.email] for r in rows if r.state == "missing"])
    _sheet(wb.create_sheet("Late"), ["Roll", "Name", "Received (local)", "Hours late", "Penalty"],
           [[r.student.roll_number or "", r.student.name, _local(r.submission.received_at, a.timezone),
             round(r.evaluation.late_seconds / 3600, 2), float(r.penalty)] for r in late])
    crit = a.criteria
    if crit:
        header = ["Roll", "Name"] + [f"{c.title} (/{float(c.max_marks):g})" for c in crit] + ["Feedback"]
        data = []
        for r in rows:
            if r.grade:
                cs = r.grade.criteria_scores or {}
                data.append([r.student.roll_number or "", r.student.name] + [cs.get(c.id, {}).get("score", "") for c in crit] + [r.grade.feedback])
        _sheet(wb.create_sheet("Rubric breakdown"), header, data)
    buf = io.BytesIO()
    wb.save(buf)
    audit.record(db, action="report.exported", entity="assignment", entity_id=a.id, actor_id=user.id, data={"format": "xlsx"})
    db.commit()
    name = safe_name(f"{cls.name} - {a.title} - closure.xlsx")
    return Response(buf.getvalue(), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f'attachment; filename="{name}"'})


@router.get("/{assignment_id}/report.csv")
def closure_csv(assignment_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    a, cls, rows = _load(db, assignment_id, user)
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(HEAD)
    for r in rows:
        w.writerow(_row(a, r))
    name = safe_name(f"{cls.name} - {a.title}.csv")
    return Response("﻿" + buf.getvalue(), media_type="text/csv", headers={"Content-Disposition": f'attachment; filename="{name}"'})


@router.get("/{assignment_id}/submissions.zip")
def bulk_zip(assignment_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    a, cls, rows = _load(db, assignment_id, user)
    buf = io.BytesIO()
    root = get_settings().storage_dir.resolve()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        manifest = ["roll,name,version,filename,sha256,received_utc,receipt_id"]
        for r in rows:
            s = r.submission
            if not s:
                continue
            p = Path(s.stored_path).resolve()
            if not str(p).startswith(str(root)) or not blobs.exists(p):
                continue
            label = safe_name(f"{r.student.roll_number or ''} {r.student.name}".strip())
            zf.write(p, f"{label}/v{s.version}_{s.filename}")
            manifest.append(f"{r.student.roll_number or ''},{r.student.name},{s.version},{s.filename},{s.sha256},"
                            f"{s.received_at.isoformat()},{s.receipt_id}")
        zf.writestr("MANIFEST.csv", "\n".join(manifest))
    audit.record(db, action="report.exported", entity="assignment", entity_id=a.id, actor_id=user.id, data={"format": "zip"})
    db.commit()
    buf.seek(0)
    name = safe_name(f"{a.title} submissions.zip")
    return StreamingResponse(buf, media_type="application/zip", headers={"Content-Disposition": f'attachment; filename="{name}"'})


@router.get("/{assignment_id}/similarity")
def similarity_report(assignment_id: str, threshold: float | None = None, user: User = Depends(current_user), db: Session = Depends(get_db)):
    a, cls, rows = _load(db, assignment_id, user)
    items = [{"student_id": r.student.id, "name": r.student.name, "sha256": r.submission.sha256,
              "text": r.submission.extracted_text or ""} for r in rows if r.submission]
    t = threshold if threshold is not None else get_settings().similarity_threshold
    pairs = similarity.analyse(items, max(0.05, min(t, 1.0)))
    no_text = [i["name"] for i in items if not i["text"].strip()]
    return {"threshold": t, "analysed": len(items), "pairs": pairs, "no_text": no_text,
            "disclaimer": "Similarity is a signal for human review, not proof of misconduct. Shared templates, starter code "
                          "and quoted questions also produce overlap. Give students a chance to explain."}
