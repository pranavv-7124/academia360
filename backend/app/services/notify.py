"""In-app notifications. Email delivery is a pluggable later step (outbox pattern)."""
from sqlalchemy.orm import Session

from app.models import Notification


def notify(db: Session, user_ids, kind: str, title: str, body: str = "", link: str | None = None) -> None:
    for uid in {u for u in user_ids if u}:
        db.add(Notification(user_id=uid, kind=kind, title=title, body=body, link=link))
