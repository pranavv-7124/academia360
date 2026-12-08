"""The two scorers behind the local marking model.

ClassicScorer: gradient-boosted trees on the features in features.py. Trains in
seconds on a laptop CPU, and gives a spread (20th to 80th percentile) that says
how sure it is.

CrossScorer: a small transformer that reads the model answer and the student's
answer together and predicts the mark. It understands paraphrase ("splits the
array in two halves" vs "halves the search interval") that word overlap misses.
It fine-tunes a public cross-encoder checkpoint:
- with an NVIDIA GPU: cross-encoder/stsb-distilroberta-base (82M parameters)
- on CPU only:        cross-encoder/stsb-TinyBERT-L4 (14M parameters)
"""
from __future__ import annotations

import json
import math
import time
from pathlib import Path

import joblib
import numpy as np
import pandas as pd

from . import features as F

GPU_MODEL = "cross-encoder/stsb-distilroberta-base"
CPU_MODEL = "cross-encoder/stsb-TinyBERT-L4"


def source_weights(df: pd.DataFrame) -> np.ndarray:
    """Each source counts about the same in total, so a large dataset doesn't drown the computer-science ones."""
    counts = df["source"].map(df["source"].value_counts())
    w = 1.0 / np.sqrt(counts.to_numpy(float))
    return w / w.mean()


class ClassicScorer:
    def __init__(self, idf: dict | None = None, models: dict | None = None):
        self.idf, self.models = idf or {}, models or {}

    def _x(self, df: pd.DataFrame) -> np.ndarray:
        return F.matrix(list(zip(df["question"], df["reference"], df["answer"])), self.idf)

    def fit(self, train: pd.DataFrame, log=print) -> "ClassicScorer":
        from sklearn.ensemble import HistGradientBoostingRegressor

        self.idf = F.build_idf(list(train["reference"].unique()) + list(train["question"].unique()))
        x, y, w = self._x(train), train["score"].to_numpy(float), source_weights(train)
        leaf = max(3, min(20, len(train) // 50))  # small data (the offline starter set) needs smaller leaves
        common = dict(max_iter=400, learning_rate=0.05, max_leaf_nodes=31, min_samples_leaf=leaf, l2_regularization=0.1, random_state=7)
        t = time.time()
        self.models = {"mean": HistGradientBoostingRegressor(loss="squared_error", **common).fit(x, y, sample_weight=w),
                       "q20": HistGradientBoostingRegressor(loss="quantile", quantile=0.2, **common).fit(x, y, sample_weight=w),
                       "q80": HistGradientBoostingRegressor(loss="quantile", quantile=0.8, **common).fit(x, y, sample_weight=w)}
        log(f"  classic scorer trained on {len(train)} answers in {time.time() - t:.1f}s")
        return self

    def predict(self, df: pd.DataFrame) -> tuple[np.ndarray, np.ndarray]:
        x = self._x(df)
        return self.predict_x(x)

    def predict_x(self, x: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        if not len(x):
            return np.zeros(0), np.zeros(0)
        mean = np.clip(self.models["mean"].predict(x), 0, 1)
        spread = np.clip((self.models["q80"].predict(x) - self.models["q20"].predict(x)) / 2, 0, 0.5)
        return mean, spread

    def save(self, folder: Path) -> None:
        folder.mkdir(parents=True, exist_ok=True)
        joblib.dump({"idf": self.idf, "models": self.models}, folder / "classic.joblib", compress=3)

    @classmethod
    def load(cls, folder: Path) -> "ClassicScorer":
        d = joblib.load(folder / "classic.joblib")
        return cls(d["idf"], d["models"])


def pair_text(question: str, reference: str) -> str:
    return f"Question: {question}\nModel answer: {reference}"


class CrossScorer:
    def __init__(self, folder: Path | None = None, base: str | None = None, device: str | None = None):
        import torch
        from transformers import AutoModelForSequenceClassification, AutoTokenizer

        self.device = device or ("cuda" if torch.cuda.is_available() else "cpu")
        name = str(folder) if folder else (base or (GPU_MODEL if self.device == "cuda" else CPU_MODEL))
        self.tok = AutoTokenizer.from_pretrained(name)
        self.model = AutoModelForSequenceClassification.from_pretrained(name, num_labels=1, ignore_mismatched_sizes=True).to(self.device)
        self.base = base or name
        self.max_len = 256

    def _batches(self, df: pd.DataFrame, bs: int, shuffle: bool, seed: int = 7):
        idx = np.arange(len(df))
        if shuffle:
            np.random.default_rng(seed).shuffle(idx)
        for i in range(0, len(idx), bs):
            part = df.iloc[idx[i:i + bs]]
            enc = self.tok([pair_text(q, r) for q, r in zip(part["question"], part["reference"])], list(part["answer"]),
                           truncation=True, max_length=self.max_len, padding=True, return_tensors="pt")
            yield {k: v.to(self.device) for k, v in enc.items()}, part

    def fit(self, train: pd.DataFrame, dev: pd.DataFrame | None = None, epochs: int = 2, batch_size: int = 16, lr: float = 3e-5,
            max_minutes: float | None = None, log=print) -> dict:
        import torch
        from transformers import get_linear_schedule_with_warmup

        w_all = source_weights(train)
        train = train.assign(_w=w_all)
        steps = epochs * math.ceil(len(train) / batch_size)
        opt = torch.optim.AdamW(self.model.parameters(), lr=lr, weight_decay=0.01)
        sched = get_linear_schedule_with_warmup(opt, int(0.06 * steps), steps)
        use_amp = self.device == "cuda"
        scaler = torch.amp.GradScaler("cuda", enabled=use_amp)
        loss_fn = torch.nn.BCEWithLogitsLoss(reduction="none")
        history, step, t0 = [], 0, time.time()
        log(f"  fine-tuning {self.base} on {self.device}: {len(train)} answers, {epochs} epochs, {steps} steps")
        for epoch in range(epochs):
            self.model.train()
            running = 0.0
            for b, part in self._batches(train, batch_size, True, seed=epoch):
                y = torch.tensor(part["score"].to_numpy(np.float32), device=self.device)
                w = torch.tensor(part["_w"].to_numpy(np.float32), device=self.device)
                with torch.autocast(device_type="cuda", enabled=use_amp):
                    logits = self.model(**b).logits.squeeze(-1)
                    loss = (loss_fn(logits.float(), y) * w).mean()
                opt.zero_grad(set_to_none=True)
                scaler.scale(loss).backward()
                scaler.unscale_(opt)
                torch.nn.utils.clip_grad_norm_(self.model.parameters(), 1.0)
                scaler.step(opt)
                scaler.update()
                sched.step()
                step += 1
                running += loss.item()
                if step % 100 == 0:
                    mins = (time.time() - t0) / 60
                    log(f"    step {step}/{steps}  loss {running / 100:.4f}  {mins:.1f} min")
                    running = 0.0
                if max_minutes and (time.time() - t0) / 60 > max_minutes:
                    log(f"    stopping early: reached the {max_minutes}-minute limit")
                    break
            entry = {"epoch": epoch + 1, "step": step, "minutes": round((time.time() - t0) / 60, 2)}
            if dev is not None and len(dev):
                from .policy import metrics
                m = metrics(self.predict(dev), dev["score"].to_numpy(float))
                entry.update({"dev_mae": round(m["mae"], 4), "dev_qwk": round(m["qwk"], 4)})
                log(f"  epoch {epoch + 1}: dev MAE {m['mae']:.3f}, QWK {m['qwk']:.3f}")
            history.append(entry)
            if max_minutes and (time.time() - t0) / 60 > max_minutes:
                break
        return {"history": history}

    def predict(self, df: pd.DataFrame, batch_size: int = 64) -> np.ndarray:
        import torch

        self.model.eval()
        out = []
        with torch.no_grad():
            for b, _ in self._batches(df, batch_size, False):
                out.append(torch.sigmoid(self.model(**b).logits.squeeze(-1).float()).cpu().numpy())
        return np.concatenate(out) if out else np.zeros(0)

    def save(self, folder: Path) -> None:
        folder.mkdir(parents=True, exist_ok=True)
        self.model.save_pretrained(folder)
        self.tok.save_pretrained(folder)
        (folder / "base.json").write_text(json.dumps({"base": self.base}))
