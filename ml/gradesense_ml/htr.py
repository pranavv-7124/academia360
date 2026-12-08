"""Handwriting reading: measure TrOCR on real handwriting and, with a GPU, fine-tune it.

Uses the IAM handwriting database at line level (Teklia/IAM-line on Hugging
Face, about 10k lines written by 657 people). Reports character and word error
rates (CER and WER: the share of characters or words the reader gets wrong).
"""
from __future__ import annotations

import json
import time
from pathlib import Path

import numpy as np

BASE = "microsoft/trocr-base-handwritten"
SMALL = "microsoft/trocr-small-handwritten"


def error_rates(pred: list[str], gold: list[str]) -> dict:
    from rapidfuzz.distance import Levenshtein

    chars = sum(Levenshtein.distance(p, g) for p, g in zip(pred, gold)) / max(sum(len(g) for g in gold), 1)
    words = sum(Levenshtein.distance(p.split(), g.split()) for p, g in zip(pred, gold)) / max(sum(len(g.split()) for g in gold), 1)
    return {"cer": round(chars, 4), "wer": round(words, 4), "lines": len(gold)}


def _iam(split: str, n: int):
    """n random lines from one IAM split. Downloads only that split's file, not the whole dataset."""
    from datasets import Image, load_dataset
    ds = load_dataset("Teklia/IAM-line", data_files={split: f"data/{split}.parquet"}, split=split)
    ds = ds.cast_column("image", Image())
    return ds.shuffle(seed=7).select(range(min(n, len(ds))))


def evaluate(model_name: str, lines: int = 200, batch_size: int = 8, log=print) -> dict:
    import torch
    from datasets import load_dataset
    from transformers import TrOCRProcessor, VisionEncoderDecoderModel

    dev = "cuda" if torch.cuda.is_available() else "cpu"
    ds = _iam("test", lines)
    proc = TrOCRProcessor.from_pretrained(model_name)
    model = VisionEncoderDecoderModel.from_pretrained(model_name).to(dev).eval()
    preds, t = [], time.time()
    for i in range(0, len(ds), batch_size):
        part = ds[i:i + batch_size]
        px = proc(images=[im.convert("RGB") for im in part["image"]], return_tensors="pt").pixel_values.to(dev)
        with torch.no_grad():
            ids = model.generate(px, max_new_tokens=96)
        preds += proc.batch_decode(ids, skip_special_tokens=True)
    res = error_rates([p.strip() for p in preds], [g.strip() for g in ds["text"]])
    res.update({"model": model_name, "seconds": round(time.time() - t, 1), "examples": [
        {"truth": g, "read": p} for g, p in list(zip(ds["text"], preds))[:5]]})
    log(f"  {model_name}: CER {res['cer']:.3f}, WER {res['wer']:.3f} on {lines} IAM test lines ({res['seconds']}s)")
    return res


def finetune(out: Path, base: str = SMALL, max_lines: int = 3000, epochs: int = 1, batch_size: int = 8, lr: float = 3e-5, log=print) -> Path:
    """Fine-tune TrOCR on IAM training lines. Practical with an NVIDIA GPU; very slow on CPU."""
    import torch
    from datasets import load_dataset
    from transformers import TrOCRProcessor, VisionEncoderDecoderModel

    dev = "cuda" if torch.cuda.is_available() else "cpu"
    ds = _iam("train", max_lines)
    proc = TrOCRProcessor.from_pretrained(base)
    model = VisionEncoderDecoderModel.from_pretrained(base).to(dev)
    model.config.decoder_start_token_id = proc.tokenizer.cls_token_id or proc.tokenizer.bos_token_id
    model.config.pad_token_id = proc.tokenizer.pad_token_id
    opt = torch.optim.AdamW(model.parameters(), lr=lr)
    scaler = torch.amp.GradScaler("cuda", enabled=dev == "cuda")
    model.train()
    step, t = 0, time.time()
    for epoch in range(epochs):
        order = np.random.default_rng(epoch).permutation(len(ds))
        for i in range(0, len(order), batch_size):
            part = ds.select(order[i:i + batch_size].tolist())
            px = proc(images=[im.convert("RGB") for im in part["image"]], return_tensors="pt").pixel_values.to(dev)
            labels = proc.tokenizer(part["text"], padding=True, truncation=True, max_length=96, return_tensors="pt").input_ids
            labels[labels == proc.tokenizer.pad_token_id] = -100
            with torch.autocast(device_type="cuda", enabled=dev == "cuda"):
                loss = model(pixel_values=px, labels=labels.to(dev)).loss
            opt.zero_grad(set_to_none=True)
            scaler.scale(loss).backward()
            scaler.step(opt)
            scaler.update()
            step += 1
            if step % 50 == 0:
                log(f"    htr step {step}  loss {loss.item():.4f}  {(time.time() - t) / 60:.1f} min")
    out.mkdir(parents=True, exist_ok=True)
    model.save_pretrained(out)
    proc.save_pretrained(out)
    (out / "base.json").write_text(json.dumps({"base": base, "lines": max_lines, "epochs": epochs}))
    return out
