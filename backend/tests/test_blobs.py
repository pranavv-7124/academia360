"""Files survive a wiped disk when MIRROR_FILES_TO_DB is on (free cloud hosts reset their disk on restart)."""
import shutil

import pytest

from app.core.config import get_settings
from app.services import blobs


@pytest.fixture
def mirror(monkeypatch, client):
    monkeypatch.setattr(get_settings(), "mirror_files_to_db", True)
    yield get_settings().storage_dir


def test_files_come_back_after_the_disk_is_wiped(mirror):
    p = mirror / "ws1" / "a1" / "u1" / "v1_report.pdf"
    blobs.put(p, b"%PDF-1.4 my report")
    shutil.rmtree(mirror / "ws1")
    assert not p.exists()
    assert blobs.read(p) == b"%PDF-1.4 my report"
    assert p.exists()  # written back, so the app can serve it as a normal file


def test_overwrite_and_remove(mirror):
    p = mirror / "photos" / "someone.jpg"
    blobs.put(p, b"old")
    blobs.put(p, b"new")
    p.unlink()
    assert blobs.read(p) == b"new"
    blobs.remove(p)
    assert not p.exists() and blobs.local(p) is None


def test_removing_a_folder_removes_its_copies(mirror):
    d = mirror / "identity" / "req1"
    blobs.put(d / "id_card.jpg", b"card")
    blobs.put(d / "camera_0.jpg", b"face")
    blobs.put(mirror / "identity" / "req10" / "id_card.jpg", b"other person")
    blobs.remove_tree(d)
    assert blobs.local(d / "id_card.jpg") is None and blobs.local(d / "camera_0.jpg") is None
    assert blobs.read(mirror / "identity" / "req10" / "id_card.jpg") == b"other person"  # a similar name is untouched


def test_off_keeps_nothing_in_the_database(client, monkeypatch):
    monkeypatch.setattr(get_settings(), "mirror_files_to_db", False)
    p = get_settings().storage_dir / "plain" / "f.txt"
    blobs.put(p, b"x")
    p.unlink()
    assert blobs.local(p) is None


def test_files_outside_storage_are_never_copied(mirror, tmp_path):
    p = tmp_path / "elsewhere.txt"
    blobs.put(p, b"x")
    p.unlink()
    assert blobs.local(p) is None


def test_hosted_connection_strings_use_the_installed_driver():
    from app.core.config import Settings
    for given in ("postgres://u:p@h:5432/db", "postgresql://u:p@h:5432/db", "postgresql+psycopg://u:p@h:5432/db"):
        assert Settings(database_url=given).database_url == "postgresql+psycopg://u:p@h:5432/db"
    assert Settings(database_url="sqlite:///x.db").database_url == "sqlite:///x.db"


def test_server_secret_is_made_once_and_kept(client):
    from app.cli import server_secret
    first = server_secret()
    assert len(first) >= 48 and server_secret() == first
