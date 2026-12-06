"""Assignment DNA: explainable similarity between submissions in one assignment.

Uses word 5-gram shingles and Jaccard similarity. It flags pairs for human
review and shows the shared passages as evidence. It never declares
plagiarism: a high score can also come from shared templates, starter code
or quoted questions.
"""
import re
from itertools import combinations

TEMPLATE_HINT = 0.95


def normalise(text: str) -> list[str]:
    text = text.lower()
    text = re.sub(r"#.*|//.*", " ", text)  # drop line comments in code
    return re.findall(r"[a-z0-9_]+", text)


def shingles(words: list[str], k: int = 5) -> set[tuple[str, ...]]:
    if len(words) < k:
        return {tuple(words)} if words else set()
    return {tuple(words[i:i + k]) for i in range(len(words) - k + 1)}


def jaccard(a: set, b: set) -> float:
    if not a or not b:
        return 0.0
    return len(a & b) / len(a | b)


def shared_passages(words_a: list[str], sh_b: set, k: int = 5, limit: int = 3) -> list[str]:
    runs: list[list[str]] = []
    start = None
    last = None
    for i in range(len(words_a) - k + 1):
        if tuple(words_a[i:i + k]) in sh_b:
            if start is None:
                start = i
            last = i
        elif start is not None:
            runs.append(words_a[start:last + k])
            start = None
    if start is not None:
        runs.append(words_a[start:last + k])
    runs.sort(key=len, reverse=True)
    return [" ".join(r[:40]) + (" …" if len(r) > 40 else "") for r in runs[:limit]]


def analyse(items: list[dict], threshold: float) -> list[dict]:
    """items: [{student_id, name, sha256, text}] -> flagged pairs sorted by score."""
    prepared = []
    for it in items:
        words = normalise(it.get("text") or "")
        prepared.append({**it, "words": words, "sh": shingles(words)})
    pairs = []
    for a, b in combinations(prepared, 2):
        identical = a["sha256"] == b["sha256"]
        score = 1.0 if identical else jaccard(a["sh"], b["sh"])
        if score >= threshold:
            pairs.append({
                "a": {"student_id": a["student_id"], "name": a["name"]},
                "b": {"student_id": b["student_id"], "name": b["name"]},
                "score": round(score, 3),
                "identical_file": identical,
                "evidence": [] if identical else shared_passages(a["words"], b["sh"]),
                "note": "Byte-for-byte identical files." if identical else
                        ("Near-identical text; check for a shared template or starter code." if score >= TEMPLATE_HINT
                         else "Substantial overlapping passages."),
            })
    pairs.sort(key=lambda p: p["score"], reverse=True)
    return pairs
