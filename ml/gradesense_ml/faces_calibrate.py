"""Calibrate face matching for ID cards whose photo is several years old.

Uses public cross-age face-verification pairs (CALFW and AgeDB-30, from the Hugging Face dataset
cat-claws/face-verification). AgeDB-30 pairs show the same person about 30 years apart, which is
far harder than a 4-5 year old college ID photo, so thresholds set here are on the safe side.

One photo of every pair is made to look like an ID-card photo (small, JPEG-compressed, slightly
blurred, faded or tinted), then the pair is scored the way the app scores a sign-up. From the scores:

- accept:               strangers pass at most 0.1% of the time (face alone is enough)
- accept_with_evidence: strangers pass at most 2% of the time; used only when the card's ID number,
                        name and college all match and the live check passed
- reject:               99% of genuine pairs score above it; below it a sign-up is refused outright,
                        in between the person is asked to retake the photos

Writes backend/models/face_policy.json (read by app/services/faces.py) and ml/reports/faces.md.

    python -m gradesense_ml.faces_calibrate            # from ml/, with the app's virtual environment
    python -m gradesense_ml.faces_calibrate --limit 600  # quick run
"""
from __future__ import annotations

import argparse
import io
import json
import sys
import time
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
REPO = ROOT.parent
DATASET = "cat-claws/face-verification"
SPLITS = ("calfw", "agedb_30")
TARGET_FAR = {"accept": 0.001, "accept_with_evidence": 0.02}
GENUINE_KEEP = 0.99
# Never move the cut-offs outside these, whatever a small or odd sample says.
BOUNDS = {"accept": (0.30, 0.50), "accept_with_evidence": (0.22, 0.40), "reject": (0.10, 0.28)}


# ---------- data ----------

def load_pairs(split: str, limit: int | None):
    from datasets import load_dataset
    try:
        ds = load_dataset(DATASET, data_files={split: f"data/{split}-*"}, split=split)
    except Exception:  # noqa: BLE001 - fall back to the dataset's own split names
        ds = load_dataset(DATASET, split=split)
    if limit and len(ds) > limit:
        ds = ds.shuffle(seed=7).select(range(limit))
    cols = ds.column_names
    a_col, b_col = ("image1", "image2") if "image1" in cols else (cols[0], cols[1])
    t_col = "target" if "target" in cols else ("label" if "label" in cols else cols[2])
    for row in ds:
        yield to_bgr(row[a_col]), to_bgr(row[b_col]), int(bool(row[t_col]))


def to_bgr(img) -> np.ndarray:
    import cv2
    if isinstance(img, dict):
        img = img.get("bytes") or open(img["path"], "rb").read()
    if isinstance(img, (bytes, bytearray)):
        arr = cv2.imdecode(np.frombuffer(img, np.uint8), cv2.IMREAD_COLOR)
    else:  # PIL image
        arr = cv2.cvtColor(np.asarray(img.convert("RGB")), cv2.COLOR_RGB2BGR)
    if arr is None:
        raise ValueError("unreadable image")
    return arr


def as_aligned(img: np.ndarray) -> np.ndarray:
    """The pairs are already aligned face crops; bring them to SFace's 112x112 input."""
    import cv2
    return img if img.shape[:2] == (112, 112) else cv2.resize(img, (112, 112), interpolation=cv2.INTER_AREA)


def id_card_look(img: np.ndarray, rng: np.random.Generator) -> np.ndarray:
    """Make a face crop look like the small printed photo on an ID card, photographed with a phone."""
    import cv2
    h, w = img.shape[:2]
    side = int(rng.integers(48, 73))
    small = cv2.resize(img, (side, max(1, int(side * h / w))), interpolation=cv2.INTER_AREA)
    ok, enc = cv2.imencode(".jpg", small, [cv2.IMWRITE_JPEG_QUALITY, int(rng.integers(35, 61))])
    out = cv2.imdecode(enc, cv2.IMREAD_COLOR)
    out = cv2.resize(out, (w, h), interpolation=cv2.INTER_CUBIC)
    if rng.random() < 0.6:
        out = cv2.GaussianBlur(out, (0, 0), float(rng.uniform(0.4, 1.1)))
    if rng.random() < 0.5:  # faded print: lower contrast, lifted blacks
        out = cv2.addWeighted(out, float(rng.uniform(0.6, 0.85)), np.full_like(out, 200), 0.0, float(rng.uniform(20, 50)))
    if rng.random() < 0.4:  # colour cast from card lamination or room light
        tint = rng.uniform(0.85, 1.15, size=3)
        out = np.clip(out.astype(np.float32) * tint, 0, 255).astype(np.uint8)
    return out


# ---------- scoring ----------

def scorers():
    sys.path.insert(0, str(REPO / "backend"))
    from app.services import faces
    m = faces._load()
    rec = m["rec"]

    def plain(img):
        f = rec.feature(img).flatten().astype(np.float32)
        return f / (np.linalg.norm(f) or 1.0)

    return faces, {
        "single read (before)": lambda img: plain(img),
        "mirror-averaged": lambda img: faces._feature(rec, img),
        "mirror + clean-up (in use)": lambda img: faces.aligned_template(img),
    }


def far_threshold(impostor: np.ndarray, far: float) -> float:
    """Smallest cut-off at which at most `far` of impostor pairs pass."""
    s = np.sort(impostor)[::-1]
    k = int(np.floor(far * len(s)))
    return float(s[k]) + 1e-4 if k < len(s) else float(s[-1])


def pick(genuine: np.ndarray, impostor: np.ndarray) -> dict:
    t = {k: far_threshold(impostor, v) for k, v in TARGET_FAR.items()}
    t["reject"] = float(np.quantile(genuine, 1 - GENUINE_KEEP))
    clamped = {k: float(np.clip(v, *BOUNDS[k])) for k, v in t.items()}
    clamped["accept_with_evidence"] = min(clamped["accept_with_evidence"], clamped["accept"])
    clamped["reject"] = min(clamped["reject"], clamped["accept_with_evidence"] - 0.02)
    return {k: round(v, 3) for k, v in clamped.items()}


def rates(genuine: np.ndarray, impostor: np.ndarray, t: dict) -> dict:
    return {
        "genuine_accepted_face_alone": float(np.mean(genuine >= t["accept"])),
        "genuine_accepted_with_evidence": float(np.mean(genuine >= t["accept_with_evidence"])),
        "genuine_refused_outright": float(np.mean(genuine < t["reject"])),
        "impostor_accepted_face_alone": float(np.mean(impostor >= t["accept"])),
        "impostor_in_evidence_band": float(np.mean(impostor >= t["accept_with_evidence"])),
    }


def safety_problem(result: dict) -> str | None:
    """Reasons the calibrated thresholds must not be used."""
    if result["impostor"] < 500 or result["genuine"] < 500:
        return f"too few pairs ({result['genuine']} genuine, {result['impostor']} different-person)"
    r = result["rates"]
    if r["impostor_accepted_face_alone"] > 0.005:
        return f"strangers would pass on face alone {100 * r['impostor_accepted_face_alone']:.1f}% of the time"
    if r["impostor_in_evidence_band"] > 0.03:
        return f"strangers would reach the evidence band {100 * r['impostor_in_evidence_band']:.1f}% of the time"
    return None


# ---------- main ----------

def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Calibrate face matching for older ID-card photos")
    ap.add_argument("--limit", type=int, default=3000, help="pairs per split (default 3000)")
    ap.add_argument("--policy", default=str(REPO / "backend" / "models" / "face_policy.json"))
    ap.add_argument("--report", default=str(ROOT / "reports" / "faces.md"))
    a = ap.parse_args(argv)

    faces, variants = scorers()
    rng = np.random.default_rng(42)
    scores = {v: {"genuine": [], "impostor": []} for v in variants}
    per_split = {}
    t0 = time.time()
    for split in SPLITS:
        n = 0
        g_split = []
        for img_a, img_b, same in load_pairs(split, a.limit):
            card = as_aligned(id_card_look(img_a, rng))
            live = as_aligned(img_b)
            for name, feat in variants.items():
                s = float(np.dot(feat(card), feat(live)))
                scores[name]["genuine" if same else "impostor"].append(s)
                if same and name.endswith("(in use)"):
                    g_split.append(s)
            n += 1
            if n % 500 == 0:
                print(f"  {split}: {n} pairs, {time.time() - t0:.0f}s", flush=True)
        per_split[split] = {"pairs": n, "genuine_median": float(np.median(g_split)) if g_split else None}
        print(f"{split}: {n} pairs", flush=True)

    results = {}
    for name in variants:
        g, i = np.array(scores[name]["genuine"]), np.array(scores[name]["impostor"])
        t = pick(g, i)
        results[name] = {"thresholds": t, "rates": rates(g, i, t), "genuine": len(g), "impostor": len(i),
                         "genuine_median": float(np.median(g)), "impostor_p99": float(np.quantile(i, 0.99))}
    used = results["mirror + clean-up (in use)"]
    defaults = {"accept": faces.SAME_PERSON, "accept_with_evidence": faces.WITH_EVIDENCE, "reject": faces.CLEAR_MISMATCH}
    g, i = np.array(scores["single read (before)"]["genuine"]), np.array(scores["single read (before)"]["impostor"])
    before = rates(g, i, defaults)

    problem = safety_problem(used)
    if problem:
        print(f"\nNot writing thresholds: {problem}. The app keeps its current settings.")
        return 1
    policy = {**used["thresholds"], "duplicate": faces.DUPLICATE, "source": f"calibrated on {', '.join(SPLITS)} "
              f"({used['genuine'] + used['impostor']} pairs, ID-card look simulated)", "created": time.strftime("%Y-%m-%d"),
              "rates": used["rates"]}
    Path(a.policy).parent.mkdir(parents=True, exist_ok=True)
    Path(a.policy).write_text(json.dumps(policy, indent=2))

    pct = lambda x: f"{100 * x:.1f}%"  # noqa: E731
    lines = ["# Face matching for older ID-card photos", "",
             "Pairs: " + ", ".join(f"{k} {v['pairs']}" for k, v in per_split.items()) + ". One photo per pair made to look like a "
             "printed ID photo (48-72 px, JPEG 35-60, blur, fading, tint).", "",
             "## Before and after", "",
             "| | Real students accepted on face alone | Accepted with matching card details | Refused outright | Strangers accepted |",
             "|---|---|---|---|---|",
             f"| Before (single read, fixed 0.363) | {pct(before['genuine_accepted_face_alone'])} | n/a | "
             f"{pct(before['genuine_refused_outright'])} | {pct(before['impostor_accepted_face_alone'])} |"]
    for name, r in results.items():
        x = r["rates"]
        lines.append(f"| {name} | {pct(x['genuine_accepted_face_alone'])} | {pct(x['genuine_accepted_with_evidence'])} | "
                     f"{pct(x['genuine_refused_outright'])} | {pct(x['impostor_accepted_face_alone'])} |")
    lines += ["", "## Thresholds now in use", "", "| | Value |", "|---|---|"]
    lines += [f"| {k} | {v} |" for k, v in used["thresholds"].items()]
    lines += ["", "Strangers in the evidence band still need this person's ID number, name and college on the card and a "
              "live head-turn, so a stolen or borrowed card is not enough. Everyone in between is asked to retake the "
              "photos, and after three tries a college admin compares them."]
    Path(a.report).parent.mkdir(parents=True, exist_ok=True)
    Path(a.report).write_text("\n".join(lines) + "\n", encoding="utf-8")
    print("\n".join(lines))
    print(f"\nWrote {a.policy}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
