"""Turning raw model scores into fair, moderate mark suggestions.

A model that is right on average still under-marks some students. A teacher
loses trust (and students lose marks) when the AI is harsh, so the suggestion
is not the raw prediction:

1. Calibration: isotonic regression on held-out questions maps raw scores to
   the marks human examiners actually gave.
2. Benefit of the doubt: the less sure the model is (the two scorers disagree,
   or the answer was hard to read), the more the suggestion leans up.
       suggestion = calibrated + lean * uncertainty + nudge
3. Marking style: `lean` and `nudge` are chosen on held-out data so that the
   share of answers marked more than a quarter of the marks below the human
   mark ("harsh") stays under a target, while staying as close as possible to
   the human marks otherwise:
       lenient  : at most 3% harsh
       moderate : at most 6% harsh   (the default)
       strict   : at most 12% harsh
4. Rounding: lenient and moderate round up to the next half mark; strict
   rounds to the nearest half mark.

The teacher always sees the suggestion as a draft and decides the final mark.
"""
from __future__ import annotations

import json
import math
from dataclasses import asdict, dataclass, field
from pathlib import Path

import numpy as np

HARSH_TARGET = {"lenient": 0.03, "moderate": 0.06, "strict": 0.12}
BAND = 0.25  # "more than a quarter of the marks" away from the human mark


def metrics(pred: np.ndarray, gold: np.ndarray) -> dict:
    pred, gold = np.asarray(pred, float), np.asarray(gold, float)
    if not len(gold):
        return {}
    err = pred - gold
    pb, gb = np.rint(pred * 4).astype(int), np.rint(gold * 4).astype(int)
    return {"n": int(len(gold)), "mae": float(np.abs(err).mean()), "rmse": float(math.sqrt((err ** 2).mean())),
            "pearson": float(np.corrcoef(pred, gold)[0, 1]) if gold.std() > 0 and pred.std() > 0 else 0.0,
            "qwk": qwk(pb, gb, 5), "bias": float(err.mean()), "within_band": float((np.abs(err) <= BAND).mean()),
            "harsh_rate": float((err < -BAND).mean()), "generous_rate": float((err > BAND).mean())}


def qwk(a: np.ndarray, b: np.ndarray, k: int) -> float:
    """Quadratic weighted kappa on k ordered bands (0..k-1): agreement beyond chance, 1 is perfect."""
    a, b = np.clip(a, 0, k - 1), np.clip(b, 0, k - 1)
    o = np.zeros((k, k))
    for x, y in zip(a, b):
        o[x, y] += 1
    w = np.array([[(i - j) ** 2 / (k - 1) ** 2 for j in range(k)] for i in range(k)])
    e = np.outer(o.sum(1), o.sum(0)) / max(o.sum(), 1)
    den = (w * e).sum()
    return float(1 - (w * o).sum() / den) if den else 1.0


@dataclass
class Policy:
    iso_x: list[float] = field(default_factory=lambda: [0.0, 1.0])
    iso_y: list[float] = field(default_factory=lambda: [0.0, 1.0])
    styles: dict = field(default_factory=lambda: {"lenient": {"lean": 1.0, "nudge": 0.08}, "moderate": {"lean": 0.6, "nudge": 0.04},
                                                  "strict": {"lean": 0.2, "nudge": 0.0}})

    def calibrate(self, raw) -> np.ndarray:
        return np.interp(np.asarray(raw, float), self.iso_x, self.iso_y)

    def apply(self, raw, uncertainty, style: str = "moderate") -> np.ndarray:
        s = self.styles.get(style) or self.styles["moderate"]
        return np.clip(self.calibrate(raw) + s["lean"] * np.asarray(uncertainty, float) + s["nudge"], 0.0, 1.0)

    def save(self, path: Path) -> None:
        path.write_text(json.dumps(asdict(self), indent=2))

    @classmethod
    def load(cls, path: Path) -> "Policy":
        return cls(**json.loads(path.read_text()))


def fit(raw: np.ndarray, uncertainty: np.ndarray, gold: np.ndarray) -> tuple[Policy, dict]:
    """Fit calibration and pick lean/nudge per style on held-out answers."""
    from sklearn.isotonic import IsotonicRegression

    iso = IsotonicRegression(y_min=0, y_max=1, out_of_bounds="clip").fit(raw, gold)
    xs = np.linspace(0, 1, 41)
    pol = Policy(iso_x=xs.tolist(), iso_y=iso.predict(xs).tolist(), styles={})
    cal = pol.calibrate(raw)
    report = {}
    for style, target in HARSH_TARGET.items():
        best, best_key = None, None
        for lean in np.arange(0, 2.01, 0.1):
            for nudge in np.arange(0, 0.205, 0.01):
                pred = np.clip(cal + lean * uncertainty + nudge, 0, 1)
                m = metrics(pred, gold)
                feasible = m["harsh_rate"] <= target
                # feasible settings first, then the most accurate; among infeasible ones, the least harsh
                key = (0, m["mae"] + 0.5 * m["generous_rate"]) if feasible else (1, m["harsh_rate"])
                if best_key is None or key < best_key:
                    best_key, best = key, {"lean": round(float(lean), 2), "nudge": round(float(nudge), 3), **m}
        pol.styles[style] = {"lean": best["lean"], "nudge": best["nudge"]}
        report[style] = best
    return pol, report


def round_marks(fraction: float, max_marks: float, style: str = "moderate") -> float:
    """Marks out of max_marks in half-mark steps; lenient and moderate round up."""
    halves = fraction * max_marks * 2
    halves = math.ceil(halves - 1e-9) if style in ("lenient", "moderate") else round(halves)
    return float(min(max(halves / 2, 0.0), max_marks))
