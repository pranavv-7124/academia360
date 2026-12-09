"""Face detection and matching for identity verification.

Uses two small ONNX models from the OpenCV model zoo, run through OpenCV itself:
- YuNet finds faces and five landmarks (eyes, nose, mouth corners).
- SFace turns an aligned face into a 128-number feature vector. Two photos of the
  same person give vectors pointing the same way (cosine similarity near 1).

Models are downloaded once into backend/models/ (see `ensure_models`).

ID card photos are small, printed, faded and often years old, so the card face gets
extra care (see `card_template`): it is cut out of the card at full resolution,
enlarged, cleaned up (contrast evened out, slight sharpening), read both as it is and
mirrored, and the readings are averaged. The selfie side averages every camera frame
that faces the camera. Averaging several readings of each face makes the comparison
steadier, which matters most when age has already moved the two faces apart.

The cut-offs live in backend/models/face_policy.json, written by
`ml/gradesense_ml/faces_calibrate.py` from cross-age face pairs (AgeDB-30 and CALFW,
with the older photo degraded to look like an ID card print). Without that file the
defaults below are used.
"""
from __future__ import annotations

import threading
from dataclasses import dataclass
from pathlib import Path

import numpy as np

MODEL_DIR = Path(__file__).resolve().parents[2] / "models"
ZOO = "https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/"
MODELS = {
    "detector": ("face_detection_yunet_2023mar.onnx", ZOO + "face_detection_yunet/face_detection_yunet_2023mar.onnx"),
    "recognizer": ("face_recognition_sface_2021dec.onnx", ZOO + "face_recognition_sface/face_recognition_sface_2021dec.onnx"),
}

# Defaults, replaced by backend/models/face_policy.json after calibration.
# OpenCV's published operating point for SFace (cosine) is 0.363 for same-age photos.
SAME_PERSON = 0.363
# Between this and SAME_PERSON a match is accepted only when the card's ID number, name and college also match
# and the live check passed: ageing lowers similarity, and those facts make a stranger's card useless.
WITH_EVIDENCE = 0.28
# Above this two accounts almost certainly belong to one person.
DUPLICATE = 0.50
# Below this the selfie clearly does not match the ID photo.
CLEAR_MISMATCH = 0.20
POLICY_FILE = MODEL_DIR / "face_policy.json"


def thresholds() -> dict:
    """The cut-offs in use: calibrated ones if face_policy.json exists, otherwise the defaults."""
    import json
    t = {"accept": SAME_PERSON, "accept_with_evidence": WITH_EVIDENCE, "reject": CLEAR_MISMATCH, "duplicate": DUPLICATE,
         "source": "defaults"}
    try:
        if POLICY_FILE.exists():
            d = json.loads(POLICY_FILE.read_text())
            t.update({k: float(d[k]) for k in ("accept", "accept_with_evidence", "reject", "duplicate") if k in d})
            t["source"] = d.get("source", "calibrated")
    except (ValueError, KeyError, OSError):
        pass
    return t


class FaceError(Exception):
    """A problem the person can fix (no face, several faces, blurry photo)."""


class FaceServiceUnavailable(Exception):
    pass


@dataclass
class Face:
    box: tuple[int, int, int, int]
    score: float
    landmarks: np.ndarray  # 5 x 2: right eye, left eye, nose, right mouth, left mouth
    feature: np.ndarray    # 128, L2-normalised

    @property
    def yaw(self) -> float:
        """Signed head turn: nose offset from the eye midpoint, in eye-distance units."""
        re, le, nose = self.landmarks[0], self.landmarks[1], self.landmarks[2]
        eye_dist = float(np.linalg.norm(le - re)) or 1.0
        return float((nose[0] - (re[0] + le[0]) / 2) / eye_dist)


_lock = threading.Lock()
_models: dict = {}


def ensure_models() -> None:
    import httpx
    MODEL_DIR.mkdir(parents=True, exist_ok=True)
    for name, url in MODELS.values():
        path = MODEL_DIR / name
        if path.exists() and path.stat().st_size > 100_000:
            continue
        with httpx.stream("GET", url, follow_redirects=True, timeout=120) as r:
            r.raise_for_status()
            tmp = path.with_suffix(".part")
            with open(tmp, "wb") as f:
                for chunk in r.iter_bytes():
                    f.write(chunk)
            tmp.replace(path)


def _load():
    with _lock:
        if _models:
            return _models
        try:
            import cv2
        except ImportError as e:  # pragma: no cover
            raise FaceServiceUnavailable("Face checks need opencv-python-headless (pip install -r requirements.txt).") from e
        try:
            ensure_models()
        except Exception as e:
            raise FaceServiceUnavailable("Face models are missing and could not be downloaded. "
                                         "Run: python -m app.services.faces --download") from e
        _models["cv2"] = cv2
        _models["det"] = cv2.FaceDetectorYN.create(str(MODEL_DIR / MODELS["detector"][0]), "", (320, 320), 0.8, 0.3, 5000)
        _models["rec"] = cv2.FaceRecognizerSF.create(str(MODEL_DIR / MODELS["recognizer"][0]), "")
        return _models


def decode(data: bytes) -> np.ndarray:
    m = _load()
    cv2 = m["cv2"]
    img = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
    if img is None:
        raise FaceError("That file isn't a readable image. Use a JPG or PNG photo.")
    h, w = img.shape[:2]
    scale = 1280 / max(h, w)
    if scale < 1:
        img = cv2.resize(img, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)
    return img


def faces_in(img: np.ndarray) -> list[Face]:
    m = _load()
    with _lock:  # OpenCV DNN objects are not thread-safe
        det, rec = m["det"], m["rec"]
        h, w = img.shape[:2]
        det.setInputSize((w, h))
        _, found = det.detect(img)
        out = []
        for row in (found if found is not None else []):
            feat = _feature(rec, rec.alignCrop(img, row))
            x, y, bw, bh = (int(v) for v in row[:4])
            out.append(Face((x, y, bw, bh), float(row[14]), row[4:14].reshape(5, 2).astype(np.float32), feat))
    return sorted(out, key=lambda f: f.box[2] * f.box[3], reverse=True)


def one_face(data: bytes, what: str) -> tuple[Face, np.ndarray]:
    img = decode(data)
    found = faces_in(img)
    if not found:
        raise FaceError(f"No face found in the {what}. Use a sharp, well-lit photo where the face is clearly visible.")
    if what != "ID card" and len(found) > 1:
        second = found[1].box[2] * found[1].box[3] / max(1, found[0].box[2] * found[0].box[3])
        if second > 0.25:
            raise FaceError(f"More than one face is visible in the {what}. Make sure only you are in frame.")
    return found[0], img


def _feature(rec, aligned) -> np.ndarray:
    """Feature of an aligned face, averaged with its mirror image (a cheap, standard way to steady the reading)."""
    import cv2
    a = rec.feature(aligned).flatten().astype(np.float32)
    b = rec.feature(cv2.flip(aligned, 1)).flatten().astype(np.float32)
    f = a / (np.linalg.norm(a) or 1.0) + b / (np.linalg.norm(b) or 1.0)
    return f / (np.linalg.norm(f) or 1.0)


def enhance(img: np.ndarray) -> np.ndarray:
    """Even out contrast and sharpen slightly: helps faded, printed or low-light photos."""
    import cv2
    lab = cv2.cvtColor(img, cv2.COLOR_BGR2LAB)
    lab[:, :, 0] = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(4, 4)).apply(lab[:, :, 0])
    out = cv2.cvtColor(lab, cv2.COLOR_LAB2BGR)
    blur = cv2.GaussianBlur(out, (0, 0), 1.2)
    return cv2.addWeighted(out, 1.4, blur, -0.4, 0)


def template(features: list[np.ndarray]) -> np.ndarray:
    f = np.mean(np.stack(features), axis=0)
    return f / (np.linalg.norm(f) or 1.0)


def aligned_template(aligned: np.ndarray) -> np.ndarray:
    """Template from an already aligned 112x112 face: as read, and cleaned up. Used by calibration."""
    m = _load()
    with _lock:
        return template([_feature(m["rec"], aligned), _feature(m["rec"], enhance(aligned))])


def card_template(data: bytes) -> tuple[np.ndarray, Face]:
    """The card holder's face as a steady template: cut out at full resolution, enlarged, read plain and cleaned up."""
    m = _load()
    cv2 = m["cv2"]
    img = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
    if img is None:
        raise FaceError("That file isn't a readable image. Use a JPG or PNG photo.")
    small = decode(data)
    found = faces_in(small)
    if not found:
        found = faces_in(enhance(small))
    if not found:
        raise FaceError("No face found in the ID card.")
    face = found[0]
    # Map the box back to the full-resolution card and cut out the photo with some margin.
    k = img.shape[1] / small.shape[1]
    x, y, w, h = (v * k for v in face.box)
    cx, cy, side = x + w / 2, y + h / 2, max(w, h) * 2.0
    H, W = img.shape[:2]
    x0, y0, x1, y1 = int(max(0, cx - side / 2)), int(max(0, cy - side / 2)), int(min(W, cx + side / 2)), int(min(H, cy + side / 2))
    crop = img[y0:y1, x0:x1]
    if crop.size == 0:
        return face.feature, face
    target = 360  # card photos are tiny: enlarge so the detector and the aligner have pixels to work with
    if max(crop.shape[:2]) < target:
        s = target / max(crop.shape[:2])
        crop = cv2.resize(crop, None, fx=s, fy=s, interpolation=cv2.INTER_CUBIC)
    feats = [face.feature]
    with _lock:
        det, rec = m["det"], m["rec"]
        for variant in (crop, enhance(crop)):
            det.setInputSize((variant.shape[1], variant.shape[0]))
            _, rows = det.detect(variant)
            if rows is not None and len(rows):
                row = max(rows, key=lambda r: r[2] * r[3])
                feats.append(_feature(rec, rec.alignCrop(variant, row)))
    return template(feats), face


def selfie_template(found: list[Face], max_yaw: float = 0.25) -> np.ndarray:
    """Average the camera frames that face the camera (turned-head frames are for the live check, not matching)."""
    front = [f.feature for f in found if abs(f.yaw) <= max_yaw] or [found[0].feature]
    return template(front)


def similarity(a, b) -> float:
    a, b = np.asarray(a, np.float32), np.asarray(b, np.float32)
    return float(np.dot(a, b) / ((np.linalg.norm(a) * np.linalg.norm(b)) or 1.0))


def crop_jpeg(img: np.ndarray, face: Face, size: int = 256) -> bytes:
    """Square crop around the face, for the profile photo."""
    cv2 = _load()["cv2"]
    x, y, w, h = face.box
    cx, cy, side = x + w / 2, y + h / 2, max(w, h) * 1.8
    H, W = img.shape[:2]
    x0, y0 = int(max(0, cx - side / 2)), int(max(0, cy - side / 2))
    x1, y1 = int(min(W, cx + side / 2)), int(min(H, cy + side / 2))
    crop = cv2.resize(img[y0:y1, x0:x1], (size, size), interpolation=cv2.INTER_AREA)
    ok, buf = cv2.imencode(".jpg", crop, [cv2.IMWRITE_JPEG_QUALITY, 88])
    return buf.tobytes() if ok else b""


if __name__ == "__main__":
    import sys
    if "--download" in sys.argv:
        ensure_models()
        print("Face models ready in", MODEL_DIR)
