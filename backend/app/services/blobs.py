"""Uploaded files on disk, with an optional copy in the database.

On a normal server files live in STORAGE_DIR and nothing else happens. With MIRROR_FILES_TO_DB on, every file
written through `put` is also stored in the `stored_files` table, and `local` writes a file back to disk from that
copy when the disk has been wiped (a free cloud container restarting). Paths stored in the database stay the same
either way, so the rest of the app reads files exactly as before.
"""
from __future__ import annotations

import logging
import shutil
from pathlib import Path

from app.core.config import get_settings
from app.core.db import SessionLocal

log = logging.getLogger(__name__)


def _on() -> bool:
    return get_settings().mirror_files_to_db


def _key(path: Path | str) -> str | None:
    """The file's path relative to STORAGE_DIR, or None for a file outside it."""
    root = get_settings().storage_dir.resolve()
    try:
        return Path(path).resolve().relative_to(root).as_posix()
    except ValueError:
        return None


def put(path: Path | str, data: bytes) -> Path:
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_bytes(data)
    key = _key(p)
    if _on() and key:
        from app.models import StoredFile
        with SessionLocal() as db:
            row = db.get(StoredFile, key)
            if row:
                row.data, row.size = data, len(data)
            else:
                db.add(StoredFile(key=key, data=data, size=len(data)))
            db.commit()
    return p


def local(path: Path | str | None) -> Path | None:
    """The file on disk, written back from the database copy if the disk lost it. None if there is no file."""
    if not path:
        return None
    p = Path(path)
    if p.exists():
        return p
    key = _key(p)
    if not (_on() and key):
        return None
    from app.models import StoredFile
    with SessionLocal() as db:
        row = db.get(StoredFile, key)
        if row is None:
            return None
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(row.data)
    log.info("Restored %s from the database copy", key)
    return p


def exists(path: Path | str | None) -> bool:
    return local(path) is not None


def read(path: Path | str | None) -> bytes | None:
    p = local(path)
    return p.read_bytes() if p else None


def remove(path: Path | str) -> None:
    Path(path).unlink(missing_ok=True)
    key = _key(path)
    if _on() and key:
        from app.models import StoredFile
        with SessionLocal() as db:
            db.query(StoredFile).filter(StoredFile.key == key).delete()
            db.commit()


def remove_tree(folder: Path | str) -> None:
    shutil.rmtree(folder, ignore_errors=True)
    key = _key(folder)
    if _on() and key:
        from app.models import StoredFile
        with SessionLocal() as db:
            db.query(StoredFile).filter(StoredFile.key.startswith(key.rstrip("/") + "/")).delete(synchronize_session=False)
            db.commit()
