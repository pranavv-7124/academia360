"""Submission receipts: IDs, signatures and downloadable PDF receipts."""
import io
import secrets
from zoneinfo import ZoneInfo

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.pdfgen import canvas

from app.core.security import sign

ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"  # no 0/O/1/I confusion


def new_receipt_id() -> str:
    raw = "".join(secrets.choice(ALPHABET) for _ in range(12))
    return f"A360-{raw[:4]}-{raw[4:8]}-{raw[8:]}"


def signature_for(receipt_id: str, sha256: str, received_iso: str, student_id: str, assignment_id: str, version: int) -> str:
    return sign(receipt_id, sha256, received_iso, student_id, assignment_id, str(version))


def receipt_pdf(*, receipt_id: str, student_name: str, student_email: str, roll: str | None, class_name: str,
                assignment_title: str, filename: str, size_bytes: int, sha256: str, version: int, received_at,
                tz: str, status: str, signature: str, verify_url: str) -> bytes:
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=A4)
    w, h = A4
    ink = colors.HexColor("#0f172a")
    muted = colors.HexColor("#64748b")
    accent = colors.HexColor("#4f46e5")

    c.setFillColor(accent)
    c.rect(0, h - 38 * mm, w, 38 * mm, stroke=0, fill=1)
    c.setFillColor(colors.white)
    c.setFont("Helvetica-Bold", 20)
    c.drawString(20 * mm, h - 20 * mm, "ACADEMIA 360")
    c.setFont("Helvetica", 11)
    c.drawString(20 * mm, h - 28 * mm, "Verified Submission Receipt")
    c.setFont("Helvetica-Bold", 12)
    c.drawRightString(w - 20 * mm, h - 20 * mm, receipt_id)

    local = received_at.astimezone(ZoneInfo(tz))
    rows = [
        ("Student", f"{student_name} ({student_email})" + (f"  ·  Roll {roll}" if roll else "")),
        ("Class", class_name),
        ("Assignment", assignment_title),
        ("File", filename),
        ("Size", f"{size_bytes:,} bytes"),
        ("Version", str(version)),
        ("Received (server time)", local.strftime("%d %b %Y, %I:%M:%S %p ") + tz),
        ("Received (UTC)", received_at.strftime("%Y-%m-%d %H:%M:%S UTC")),
        ("Status at receipt", status.replace("_", " ").title()),
        ("SHA-256", sha256),
        ("Server signature", signature),
    ]
    y = h - 55 * mm
    for label, value in rows:
        c.setFillColor(muted)
        c.setFont("Helvetica", 9)
        c.drawString(20 * mm, y, label.upper())
        c.setFillColor(ink)
        c.setFont("Courier" if label in ("SHA-256", "Server signature") else "Helvetica", 10 if label in ("SHA-256", "Server signature") else 11)
        text = value
        if len(text) > 64 and label in ("SHA-256", "Server signature"):
            c.drawString(70 * mm, y, text[:32])
            y -= 5 * mm
            c.drawString(70 * mm, y, text[32:])
        else:
            c.drawString(70 * mm, y, text[:80])
        y -= 10 * mm

    y -= 4 * mm
    c.setStrokeColor(colors.HexColor("#e2e8f0"))
    c.line(20 * mm, y, w - 20 * mm, y)
    y -= 10 * mm
    c.setFillColor(muted)
    c.setFont("Helvetica", 9)
    for line in [
        "The receipt time is the moment the server finished receiving the file. It is set by the server,",
        "not by the student's device. The SHA-256 fingerprint identifies the exact file: any change to the",
        "file produces a different fingerprint. The server signature proves this receipt was issued by",
        "ACADEMIA 360 and has not been edited.",
        "",
        f"Verify this receipt at: {verify_url}",
    ]:
        c.drawString(20 * mm, y, line)
        y -= 5 * mm
    c.showPage()
    c.save()
    return buf.getvalue()
