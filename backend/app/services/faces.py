"""Face detection and matching for identity verification.

Uses two small ONNX models from the OpenCV model zoo, run through OpenCV itself:
- YuNet finds faces and five landmarks (eyes, nose, mouth corners).
- SFace turns an aligned face into a 128-number feature vector. Two photos of the
  same person give vectors pointing the same way (cosine similarity near 1).

Models are downloaded once into backend/models/ (see `ensure_models`).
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

# OpenCV's published operating point for SFace (cosine): 0.363 separates same/different people.
SAME_PERSON = 0.363
# Above this two accounts almost certainly belong to one person.
DUPLICATE = 0.50
# Below this the selfie clearly does not match the ID photo.
CLEAR_MISMATCH = 0.25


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
            aligned = rec.alignCrop(img, row)
            feat = rec.feature(aligned).flatten().astype(np.float32)
            feat /= np.linalg.norm(feat) or 1.0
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
