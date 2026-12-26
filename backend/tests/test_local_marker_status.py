import json
from types import SimpleNamespace

from app.services import gradesense, local_marker


def test_checking_availability_never_loads_the_model(tmp_path, monkeypatch):
    """Pages ask whether AI marking is available all the time; that must not load PyTorch in a request."""
    (tmp_path / "meta.json").write_text(json.dumps({"version": "test"}))
    monkeypatch.setattr(local_marker, "_folder", lambda: tmp_path)
    monkeypatch.setattr(local_marker, "get_settings", lambda: SimpleNamespace(local_model_enabled=True, local_model_dir=str(tmp_path)))
    monkeypatch.setattr(local_marker, "_cache", {"key": None, "grader": None, "error": None})

    def boom():
        raise AssertionError("the model was loaded")
    monkeypatch.setattr(local_marker, "grader", boom)
    assert local_marker.available() is True
    assert gradesense.is_configured() is True
    assert local_marker.info()["version"] == "test"


def test_a_model_that_failed_to_load_is_reported_unavailable(tmp_path, monkeypatch):
    (tmp_path / "meta.json").write_text("{}")
    monkeypatch.setattr(local_marker, "_folder", lambda: tmp_path)
    monkeypatch.setattr(local_marker, "_cache", {"key": None, "grader": None, "error": "ImportError: torch"})
    assert local_marker.available() is False


def test_warm_up_is_skipped_off_the_main_thread(tmp_path, monkeypatch):
    """The test client starts the app on a worker thread; loading PyTorch there can hang on Windows."""
    import threading
    (tmp_path / "meta.json").write_text("{}")
    monkeypatch.setattr(local_marker, "_folder", lambda: tmp_path)
    monkeypatch.setattr(local_marker, "get_settings", lambda: SimpleNamespace(local_model_enabled=True, local_model_dir=str(tmp_path)))
    loads = []
    monkeypatch.setattr(local_marker, "grader", lambda: loads.append(1))
    t = threading.Thread(target=local_marker.warm)
    t.start(); t.join()
    assert loads == []
