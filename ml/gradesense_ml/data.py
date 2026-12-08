"""Training data for the local marking model.

Every source is turned into the same table:

    question | reference | answer | score | source | group

`score` is the human mark scaled to 0..1 and `group` identifies the question,
so the train/dev/test split keeps all answers to one question together. The
test set therefore only has questions the model never saw, which is the
situation a teacher's new assignment is in.

Sources (all public, downloaded from Hugging Face on first run):
- ASAG2024 (Meyerger/ASAG2024): about 19k graded answers from seven datasets,
  including two computer-science sets (SAF and Mohler/Texas). Already scaled 0..1.
- Beetle (nkazi/Beetle): about 5k answers on electricity and electronics,
  labelled correct / partially correct / contradictory / irrelevant / non-domain.
- The starter set in ml/data/starter_cs.jsonl: hand-written computer-science
  answers marked the way a moderate examiner would. It is tiny, but it is
  available offline and is what the tests use.
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data"
STARTER = DATA / "starter_cs.jsonl"
COLUMNS = ["question", "reference", "answer", "score", "source", "group"]

# 5-way SemEval labels to a mark out of 1. "Partially correct" earns half,
# which is how the dataset authors describe it: right but incomplete.
FIVE_WAY = {"correct": 1.0, "partially_correct_incomplete": 0.5, "contradictory": 0.0, "irrelevant": 0.0, "non_domain": 0.0}


def _group(question: str) -> str:
    return hashlib.sha1(" ".join(question.lower().split()).encode()).hexdigest()[:12]


def _clean(df: pd.DataFrame) -> pd.DataFrame:
    df = df.dropna(subset=["question", "answer", "score"]).copy()
    for c in ("question", "reference", "answer"):
        df[c] = df[c].fillna("").astype(str).str.strip()
    df = df[(df["answer"].str.len() > 0) & (df["reference"].str.len() > 0)]
    df["score"] = df["score"].astype(float).clip(0, 1)
    df["group"] = df["source"] + ":" + df["question"].map(_group)
    return df[COLUMNS].drop_duplicates(subset=["question", "answer"]).reset_index(drop=True)


def load_starter() -> pd.DataFrame:
    rows = [json.loads(line) for line in STARTER.read_text(encoding="utf-8").splitlines() if line.strip()]
    return _clean(pd.DataFrame([{**r, "source": "starter_cs"} for r in rows]))


def load_asag2024() -> pd.DataFrame:
    # The repository also holds a combined copy and an unrelated ranking folder with other columns,
    # so read only the three split files, and only the columns we use.
    from huggingface_hub import hf_hub_download
    cols = ["question", "provided_answer", "reference_answer", "normalized_grade", "data_source"]
    parts = []
    for name in ("train.parquet", "validation.parquet", "test.parquet"):
        d = pd.read_parquet(hf_hub_download("Meyerger/ASAG2024", name, repo_type="dataset"), columns=cols)
        parts.append(pd.DataFrame({"question": d["question"], "reference": d["reference_answer"], "answer": d["provided_answer"],
                                   "score": d["normalized_grade"], "source": "asag2024/" + d["data_source"].astype(str)}))
    return _clean(pd.concat(parts, ignore_index=True))


def load_beetle() -> pd.DataFrame:
    from datasets import load_dataset
    parts = []
    for split, ds in load_dataset("nkazi/Beetle").items():
        names = ds.features["label"].names
        d = ds.to_pandas()
        parts.append(pd.DataFrame({"question": d["question"], "reference": d["reference_answer"], "answer": d["student_answer"],
                                   "score": d["label"].map(lambda i: FIVE_WAY.get(names[i], 0.0)), "source": "beetle"}))
    return _clean(pd.concat(parts, ignore_index=True))


SOURCES = {"asag2024": load_asag2024, "beetle": load_beetle}


def has_sources(df: pd.DataFrame, sources: list[str]) -> bool:
    """Whether a cached table contains every requested source (a source that failed to download is missing)."""
    have = set(df["source"].str.split("/").str[0])
    return all(s in have for s in sources)


def build(out: Path, sources: list[str], log=print) -> pd.DataFrame:
    """Download the chosen sources, merge them with the starter set and save one parquet file."""
    frames = [load_starter()]
    log(f"  starter_cs: {len(frames[0])} answers")
    for name in sources:
        try:
            df = SOURCES[name]()
        except Exception as exc:  # a dataset that can't be reached shouldn't stop training on the others
            log(f"  {name}: skipped ({type(exc).__name__}: {exc})")
            continue
        if name == "beetle" and any(f["source"].str.contains("beetle", case=False).any() for f in frames):
            log("  beetle: already inside ASAG2024, skipped")
            continue
        frames.append(df)
        log(f"  {name}: {len(df)} answers, {df['group'].nunique()} questions")
    df = pd.concat(frames, ignore_index=True).drop_duplicates(subset=["question", "answer"]).reset_index(drop=True)
    out.parent.mkdir(parents=True, exist_ok=True)
    df.to_parquet(out, index=False)
    return df


def split(df: pd.DataFrame, seed: int = 7, dev: float = 0.1, test: float = 0.15) -> dict[str, pd.DataFrame]:
    """Split by question, so dev and test only contain questions the model never trained on.

    Questions are assigned within each source, so train, dev and test have the same mix of datasets.
    Sources grade on different scales; a dev set dominated by one source would teach the
    calibration the wrong adjustment for the others.
    """
    test_g, dev_g = set(), set()
    for i, (src, part) in enumerate(sorted(df.groupby("source"), key=lambda x: x[0])):
        groups = pd.Series(sorted(part["group"].unique())).sample(frac=1.0, random_state=seed + i).tolist()
        n = len(groups)
        if n < 3:  # too few questions to hold any out
            continue
        n_test, n_dev = max(1, round(n * test)), max(1, round(n * dev))
        test_g |= set(groups[:n_test])
        dev_g |= set(groups[n_test:n_test + n_dev])
    return {"train": df[~df["group"].isin(test_g | dev_g)].reset_index(drop=True),
            "dev": df[df["group"].isin(dev_g)].reset_index(drop=True),
            "test": df[df["group"].isin(test_g)].reset_index(drop=True)}
