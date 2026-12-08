import os
import sys
import tempfile
from pathlib import Path

_tmp = Path(tempfile.mkdtemp(prefix="a360test-"))
# TEST_DATABASE_URL runs the suite on another database, e.g. a throwaway Postgres; it is wiped first.
os.environ["DATABASE_URL"] = os.environ.get("TEST_DATABASE_URL") or f"sqlite:///{_tmp / 'test.db'}"
os.environ["STORAGE_DIR"] = str(_tmp / "storage")
os.environ["SECRET_KEY"] = "test-secret-key-that-is-long-enough-for-hs256"
os.environ.pop("GEMINI_API_KEY", None)
os.environ["LOCAL_MODEL_ENABLED"] = "false"  # tests that use the local model turn it on themselves
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402

if os.environ.get("TEST_DATABASE_URL"):
    from app.core.db import Base, engine  # noqa: E402
    Base.metadata.drop_all(engine)


@pytest.fixture(scope="session")
def client():
    with TestClient(app) as c:
        yield c


# There is no open sign-up any more: tests create verified accounts directly, the way
# the admin flow or the seed script does.
class _Resp:
    def __init__(self, data):
        self._data = data

    def json(self):
        return self._data


def register(json):
    from app.core.db import SessionLocal
    from app.core.security import create_token
    from app.serializers import profile_out
    from app.services import accounts
    with SessionLocal() as db:
        ws = accounts.ensure_institution(db, "RV College of Engineering")
        u = accounts.create_user(db, name=json["name"], email=json["email"], password=json["password"],
                                 role=json.get("role", "student"), workspace_id=ws.id,
                                 roll_number=json.get("roll_number"))
        from app.modules.auth import _attach_invites
        _attach_invites(db, u)
        db.commit()
        return _Resp({"token": create_token(u.id), "user": profile_out(u)})


def make_admin():
    return register({"name": "College Admin", "email": "admin@college.edu", "password": "admin-pass-1", "role": "admin"}).json()
