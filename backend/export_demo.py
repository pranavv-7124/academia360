"""Export the seeded database as the browser demo's starting data.

Usage (from backend/, after python seed_demo.py):  python export_demo.py
Writes frontend/src/demo/seed.json. Passwords are dropped: every demo account uses demo1234.
"""
import base64
import json
import sys
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from sqlalchemy import select  # noqa: E402

from app.core import clock  # noqa: E402
from app.core.db import Base, SessionLocal  # noqa: E402
import app.models  # noqa: E402,F401

OUT = Path(__file__).resolve().parents[1] / "frontend" / "src" / "demo" / "seed.json"


def value(v):
    if isinstance(v, datetime):
        return v.isoformat()
    if isinstance(v, date):
        return v.isoformat()
    if isinstance(v, Decimal):
        return float(v)
    return v


def main():
    tables, files = {}, {}
    with SessionLocal() as db:
        for t in Base.metadata.sorted_tables:
            rows = [dict(r._mapping) for r in db.execute(select(t))]
            for r in rows:
                for k in list(r):
                    r[k] = value(r[k])
                if t.name == "users":
                    r["password_hash"] = None
                    if r.get("photo_path"):
                        files[f"photo:{r['id']}"] = base64.b64encode(Path(r["photo_path"]).read_bytes()).decode()
                        r["photo_path"] = f"photo:{r['id']}"
                if t.name == "submissions" and r.get("stored_path"):
                    files[r["id"]] = base64.b64encode(Path(r["stored_path"]).read_bytes()).decode()
                    r["stored_path"] = None
                if t.name == "notes":
                    for f in r.get("files") or []:
                        if f.get("path") and Path(f["path"]).exists():
                            files[f"note:{r['id']}:{f['id']}"] = base64.b64encode(Path(f["path"]).read_bytes()).decode()
                        f["path"] = f"note:{r['id']}:{f['id']}"
                if t.name == "materials":
                    for f in r.get("files") or []:
                        if f.get("path") and Path(f["path"]).exists():
                            files[f"mat:{r['id']}:{f['id']}"] = base64.b64encode(Path(f["path"]).read_bytes()).decode()
                        f["path"] = f"mat:{r['id']}:{f['id']}"
                if t.name == "users":
                    r["calendar_token"] = None
                if t.name == "verification_requests":
                    f = r.get("files") or {}
                    keep = {}
                    if f.get("id_card") and Path(f["id_card"]).exists():
                        files[f"vr:{r['id']}:id_card"] = base64.b64encode(Path(f["id_card"]).read_bytes()).decode()
                        keep["id_card"] = f"vr:{r['id']}:id_card"
                    frames = []
                    for i, p in enumerate(f.get("frames", [])):
                        if Path(p).exists():
                            files[f"vr:{r['id']}:camera_{i}"] = base64.b64encode(Path(p).read_bytes()).decode()
                            frames.append(f"vr:{r['id']}:camera_{i}")
                    if keep or frames:
                        keep["frames"] = frames
                    r["files"] = keep or f
            tables[t.name] = rows
    out = {"seeded_at": clock.now().isoformat(), "tables": tables, "files": files}
    OUT.write_text(json.dumps(out, separators=(",", ":")))
    print(f"Wrote {OUT} ({OUT.stat().st_size // 1024} KB, {sum(len(v) for v in tables.values())} rows)")


if __name__ == "__main__":
    main()
