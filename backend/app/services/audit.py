"""Academic Trust Ledger: append-only, hash-chained audit entries.

Each entry's hash covers its content plus the previous entry's hash, so any
edit or deletion of a past entry breaks the chain and is detectable by
`verify_chain`. (Detects tampering; it does not by itself prevent a database
administrator from rewriting the whole chain. Periodic anchoring of the head
hash outside the database is a later hardening step.)
"""
import hashlib
import json

from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.core import clock
from app.models import AuditEntry

GENESIS = "0" * 64


def _digest(prev: str, at: str, actor: str | None, action: str, entity: str, entity_id: str, data: dict) -> str:
    payload = json.dumps([prev, at, actor, action, entity, entity_id, data], sort_keys=True, default=str,
                         separators=(",", ":"))
    return hashlib.sha256(payload.encode()).hexdigest()


def record(db: Session, *, action: str, entity: str, entity_id: str, actor_id: str | None = None,
           workspace_id: str | None = None, data: dict | None = None) -> AuditEntry:
    data = json.loads(json.dumps(data or {}, default=str))
    if db.bind is not None and db.bind.dialect.name == "postgresql":
        # serialise chain appends across concurrent transactions
        db.execute(text("SELECT pg_advisory_xact_lock(360360)"))
    last = db.execute(select(AuditEntry).order_by(AuditEntry.seq.desc()).limit(1)).scalar_one_or_none()
    prev = last.hash if last else GENESIS
    at = clock.now()
    h = _digest(prev, at.isoformat(), actor_id, action, entity, entity_id, data)
    entry = AuditEntry(at=at, workspace_id=workspace_id, actor_id=actor_id, action=action, entity=entity,
                       entity_id=entity_id, data=data, prev_hash=prev, hash=h)
    db.add(entry)
    db.flush()
    return entry


def verify_chain(db: Session) -> dict:
    prev = GENESIS
    count = 0
    for e in db.execute(select(AuditEntry).order_by(AuditEntry.seq)).scalars():
        expected = _digest(prev, e.at.isoformat(), e.actor_id, e.action, e.entity, e.entity_id, e.data)
        if e.prev_hash != prev or e.hash != expected:
            return {"valid": False, "broken_at": e.seq, "checked": count}
        prev = e.hash
        count += 1
    return {"valid": True, "checked": count, "head": prev}
