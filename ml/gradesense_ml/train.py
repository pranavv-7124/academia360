"""Train the local marking model end to end.

    python -m gradesense_ml.train                 # everything, with sensible defaults
    python -m gradesense_ml.train --offline       # starter set only, no downloads (quick check)
    python -m gradesense_ml.train --cross off     # skip the transformer (no PyTorch needed)
    python -m gradesense_ml.train --htr finetune  # also fine-tune the handwriting reader (GPU)

Writes:
    ml/models/latest/   the model the app loads (classic.joblib, cross/, policy.json, meta.json)
    ml/reports/         report.md, report.json and charts
"""
from __future__ import annotations

import argparse
import json
import platform
import sys
import time
from datetime import datetime
from pathlib import Path

import numpy as np
import pandas as pd

from . import data as D
from .policy import fit as fit_policy, metrics
from .scorers import ClassicScorer

ROOT = Path(__file__).resolve().parents[1]


def log(msg: str) -> None:
    print(msg, flush=True)


def has_torch() -> bool:
    try:
        import torch  # noqa: F401
        import transformers  # noqa: F401
        return True
    except Exception:
        return False


def device_info() -> dict:
    info = {"python": platform.python_version(), "os": platform.platform()}
    try:
        import torch
        info["torch"] = torch.__version__
        info["gpu"] = torch.cuda.get_device_name(0) if torch.cuda.is_available() else None
    except Exception:
        info["torch"] = None
        info["gpu"] = None
    return info


def charts(folder: Path, test: pd.DataFrame, columns: dict[str, np.ndarray], styles: dict) -> list[str]:
    try:
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt
    except Exception:
        return []
    made = []
    gold = test["score"].to_numpy(float)
    fig, ax = plt.subplots(figsize=(6, 5))
    bins = np.linspace(0, 1, 11)
    centers = (bins[:-1] + bins[1:]) / 2
    for name, pred in columns.items():
        idx = np.clip(np.digitize(pred, bins) - 1, 0, 9)
        mean = [gold[idx == i].mean() if (idx == i).any() else np.nan for i in range(10)]
        ax.plot(centers, mean, marker="o", label=name)
    ax.plot([0, 1], [0, 1], "--", color="grey", label="perfect agreement")
    ax.set_xlabel("Suggested mark (fraction of max)")
    ax.set_ylabel("Mark given by human examiners")
    ax.set_title("Do suggestions match human marks? (unseen questions)")
    ax.legend(fontsize=8)
    fig.tight_layout()
    fig.savefig(folder / "calibration.png", dpi=150)
    plt.close(fig)
    made.append("calibration.png")
    fig, ax = plt.subplots(figsize=(6, 4))
    names = list(styles)
    harsh = [styles[s]["harsh_rate"] * 100 for s in names]
    generous = [styles[s]["generous_rate"] * 100 for s in names]
    x = np.arange(len(names))
    ax.bar(x - 0.2, harsh, 0.4, label="marked too low (> 25% below human)")
    ax.bar(x + 0.2, generous, 0.4, label="marked too high (> 25% above human)")
    ax.set_xticks(x, [n.capitalize() for n in names])
    ax.set_ylabel("% of answers")
    ax.set_title("Marking styles on unseen questions")
    ax.legend(fontsize=8)
    fig.tight_layout()
    fig.savefig(folder / "styles.png", dpi=150)
    plt.close(fig)
    made.append("styles.png")
    return made


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Train the Academia 360 local marking model")
    ap.add_argument("--sources", nargs="*", default=["asag2024", "beetle"], help="datasets to download (asag2024, beetle)")
    ap.add_argument("--offline", action="store_true", help="use only the built-in starter set; no downloads")
    ap.add_argument("--refresh", action="store_true", help="download the datasets again")
    ap.add_argument("--cross", choices=["auto", "on", "off"], default="auto", help="fine-tune the transformer scorer")
    ap.add_argument("--base", default=None, help="cross-encoder checkpoint to start from (default: picked for your hardware)")
    ap.add_argument("--epochs", type=int, default=2)
    ap.add_argument("--batch-size", type=int, default=16)
    ap.add_argument("--max-minutes", type=float, default=None, help="stop transformer training after this many minutes")
    ap.add_argument("--limit", type=int, default=None, help="use at most this many training answers (quick runs)")
    ap.add_argument("--htr", choices=["off", "eval", "finetune"], default="off", help="measure or fine-tune the handwriting reader")
    ap.add_argument("--htr-lines", type=int, default=200)
    ap.add_argument("--out", default=str(ROOT / "models" / "latest"))
    ap.add_argument("--reports", default=str(ROOT / "reports"))
    a = ap.parse_args(argv)

    t0 = time.time()
    out, reports = Path(a.out), Path(a.reports)
    out.mkdir(parents=True, exist_ok=True)
    reports.mkdir(parents=True, exist_ok=True)
    env = device_info()
    log(f"Academia 360 marking model: Python {env['python']}, PyTorch {env['torch'] or 'not installed'}, GPU {env['gpu'] or 'none'}")

    log("1/5 Preparing data")
    cache = ROOT / "data" / ("starter.parquet" if a.offline else "asag.parquet")
    if a.offline:
        df = D.load_starter()
    elif cache.exists() and not a.refresh and D.has_sources(pd.read_parquet(cache, columns=["source"]), a.sources):
        df = pd.read_parquet(cache)
        log(f"  using {cache.name}: {len(df)} answers (pass --refresh to download again)")
    else:
        df = D.build(cache, a.sources, log)
    parts = D.split(df, dev=0.15, test=0.15)
    train, dev, test = parts["train"], parts["dev"], parts["test"]
    if a.limit and len(train) > a.limit:
        train = train.sample(a.limit, random_state=7).reset_index(drop=True)
    log(f"  train {len(train)}, dev {len(dev)}, test {len(test)} answers (questions don't overlap)")
    by_source = df.groupby("source").size().sort_values(ascending=False).to_dict()

    log("2/5 Training the classic scorer")
    classic = ClassicScorer().fit(train, log)
    c_dev, s_dev = classic.predict(dev)
    c_test, s_test = classic.predict(test)
    classic.save(out)
    stages = {"classic": metrics(c_test, test["score"])}
    log(f"  test MAE {stages['classic']['mae']:.3f}, QWK {stages['classic']['qwk']:.3f}")

    log("3/5 Fine-tuning the transformer scorer")
    use_cross = a.cross == "on" or (a.cross == "auto" and has_torch())
    history, w = None, 0.0
    raw_dev, unc_dev, raw_test, unc_test = c_dev, s_dev, c_test, s_test
    if use_cross:
        if not has_torch():
            log("  PyTorch isn't installed; run setup again with the ML extras, or use --cross off")
            return 1
        from .scorers import CrossScorer
        cross = CrossScorer(base=a.base)
        history = cross.fit(train, dev, epochs=a.epochs, batch_size=a.batch_size, max_minutes=a.max_minutes, log=log)
        x_dev, x_test = cross.predict(dev), cross.predict(test)
        stages["transformer"] = metrics(x_test, test["score"])
        # how much to trust each scorer, chosen on the dev questions
        w = min(np.linspace(0, 1, 21), key=lambda k: metrics(k * x_dev + (1 - k) * c_dev, dev["score"])["mae"])
        raw_dev, raw_test = w * x_dev + (1 - w) * c_dev, w * x_test + (1 - w) * c_test
        unc_dev = 0.5 * np.abs(x_dev - c_dev) + 0.5 * s_dev
        unc_test = 0.5 * np.abs(x_test - c_test) + 0.5 * s_test
        stages["blend"] = metrics(raw_test, test["score"])
        cross.save(out / "cross")
        log(f"  transformer test MAE {stages['transformer']['mae']:.3f}; blend weight {w:.2f} -> MAE {stages['blend']['mae']:.3f}")
    else:
        log("  skipped (" + ("--cross off" if a.cross == "off" else "PyTorch not installed") + ")")
        import shutil
        shutil.rmtree(out / "cross", ignore_errors=True)

    log("4/5 Calibrating fair, moderate marking")
    policy, dev_styles = fit_policy(raw_dev, unc_dev, dev["score"].to_numpy(float), dev["group"].to_numpy())
    log(f"  calibration: {dev_styles['calibration']['chosen']} (cross-validated MAE {dev_styles['calibration']['cv_mae']})")
    policy.save(out / "policy.json")
    test_styles = {s: metrics(policy.apply(raw_test, unc_test, s), test["score"]) for s in ("lenient", "moderate", "strict")}
    stages["calibrated (no leaning)"] = metrics(policy.calibrate(raw_test), test["score"])
    for s, m in test_styles.items():
        log(f"  {s:8s}: MAE {m['mae']:.3f}, marked too low {m['harsh_rate'] * 100:.1f}%, too high {m['generous_rate'] * 100:.1f}%")
    cs = test["source"].str.contains("SAF|Mohler|starter", case=False, regex=True)
    cs_metrics = metrics(policy.apply(raw_test[cs.to_numpy()], unc_test[cs.to_numpy()], "moderate"), test["score"][cs]) if cs.any() else {}

    htr = None
    if a.htr != "off":
        log("5/5 Handwriting reader")
        try:
            from . import htr as H
            model_name = H.BASE
            if a.htr == "finetune":
                model_name = str(H.finetune(out / "htr", log=log))
            htr = H.evaluate(model_name, lines=a.htr_lines, log=log)
        except Exception as exc:
            log(f"  skipped: {type(exc).__name__}: {exc}")
            htr = {"error": f"{type(exc).__name__}: {exc}"}
    else:
        log("5/5 Handwriting reader: skipped (pass --htr eval to measure it)")

    version = datetime.now().strftime("%Y.%m.%d-%H%M")
    meta = {"version": version, "blend_weight": float(w), "trained_at": datetime.now().isoformat(timespec="seconds"),
            "train_answers": len(train), "dev_answers": len(dev), "test_answers": len(test), "sources": by_source,
            "cross_base": (json.loads((out / "cross" / "base.json").read_text())["base"] if use_cross else None),
            "htr_model": str(out / "htr") if (out / "htr").exists() else None, "environment": env,
            "test": {"stages": stages, "styles": test_styles, "computer_science": cs_metrics}, "dev_styles": dev_styles,
            "history": history, "htr": htr, "minutes": round((time.time() - t0) / 60, 1)}
    (out / "meta.json").write_text(json.dumps(meta, indent=2, default=float))
    (reports / "report.json").write_text(json.dumps(meta, indent=2, default=float))

    # a quick end-to-end check with the saved model, the way the app will call it
    from .grader import LocalGrader
    sample = LocalGrader(out).grade(
        "Process vs thread", "Explain the difference between a process and a thread.",
        [{"id": "c1", "title": "Definitions", "max_marks": 5,
          "model_answer": "A process is a program in execution with its own address space; a thread is a unit of execution inside a process that shares its memory but has its own stack and registers."},
         {"id": "c2", "title": "Comparison", "max_marks": 5,
          "model_answer": "Threads are cheaper to create and switch than processes; processes are isolated so a crash in one does not affect others."}],
        "A process is a running program with its own memory. Threads live inside a process and share its memory and files, "
        "but each thread has its own stack. Switching between threads is faster than between processes.")
    plots = charts(reports, test, {"raw blend": raw_test, "moderate suggestion": policy.apply(raw_test, unc_test, "moderate")}, test_styles)
    write_report(reports / "report.md", meta, plots, sample)
    log(f"Done in {meta['minutes']} min. Model: {out}  Report: {reports / 'report.md'}")
    return 0


def _row(name: str, m: dict) -> str:
    return (f"| {name} | {m['mae']:.3f} | {m['qwk']:.3f} | {m['within_band'] * 100:.0f}% | {m['harsh_rate'] * 100:.1f}% | "
            f"{m['generous_rate'] * 100:.1f}% | {m['bias']:+.3f} |")


def write_report(path: Path, meta: dict, plots: list[str], sample: dict) -> None:
    t = meta["test"]
    head = "| | MAE | QWK | within 25% | too low | too high | bias |\n|---|---|---|---|---|---|---|"
    lines = [f"# Marking model report ({meta['version']})", "",
             f"Trained on {meta['train_answers']:,} graded answers; tested on {meta['test_answers']:,} answers to questions the model never saw.",
             f"Hardware: GPU {meta['environment'].get('gpu') or 'none'}, PyTorch {meta['environment'].get('torch') or 'not installed'}. "
             f"Took {meta['minutes']} minutes.", "",
             "MAE is the average gap from the human mark as a fraction of the maximum (0.10 = 1 mark out of 10). "
             "QWK measures agreement with human examiners beyond chance (1 is perfect, above 0.6 is good). "
             "*Too low* is the share of answers marked more than a quarter of the marks below the human mark.", "",
             "## Scorers", head] + [_row(k, v) for k, v in t["stages"].items()] + [
             "", "## Marking styles (what teachers choose per assignment)", head] + [_row(k.capitalize(), v) for k, v in t["styles"].items()]
    if t.get("computer_science"):
        lines += ["", "## Computer-science questions only (moderate)", head, _row("Moderate", t["computer_science"])]
    lines += ["", "## Data", "| Source | Answers |", "|---|---|"] + [f"| {k} | {v:,} |" for k, v in meta["sources"].items()]
    if meta.get("htr") and "cer" in meta["htr"]:
        h = meta["htr"]
        lines += ["", "## Handwriting reader", f"{h['model']}: character error rate {h['cer'] * 100:.1f}%, word error rate {h['wer'] * 100:.1f}% on {h['lines']} IAM test lines.",
                  "", "| Written | Read as |", "|---|---|"] + [f"| {e['truth']} | {e['read']} |" for e in h["examples"]]
    lines += ["", "## Example: a short answer marked with the saved model", "", "| Criterion | Suggested | Why |", "|---|---|---|"]
    lines += [f"| {c['title']} | {c['score']} / {c['max']:g} | {c['reasoning']} |" for c in sample["criteria"]]
    lines += [""] + [f"![{p}]({p})" for p in plots]
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


if __name__ == "__main__":
    sys.exit(main())
