"""Hand-built features that compare a student's answer with the model answer.

They are cheap, need no GPU, and give the gradient-boosted scorer something it
can explain: how many of the key ideas were covered, which were missing, and
whether the answer contradicts the reference or just repeats the question.
"""
from __future__ import annotations

import math
import re
from collections import Counter

import numpy as np

STOP = set("""a an the and or but if then so of to in on at by for with from as is are was were be been being it its this that these those
there here which who whom whose what when where why how do does did done have has had having not no yes can could should would
will shall may might must i you he she we they them their our your my me us his her also into than too very just about over under
such each other both any all some more most many much only own same between through during before after above below up down out off
again further once because while until per via eg ie etc using use used uses one two""".split())
NEGATIONS = {"not", "no", "never", "cannot", "can't", "isn't", "doesn't", "don't", "won't", "aren't", "wasn't", "without", "neither", "nor"}
WORD = re.compile(r"[a-z0-9]+(?:[-+'][a-z0-9]+)*")
NUMBER = re.compile(r"\d+(?:\.\d+)?")

FEATURE_NAMES = [
    "ref_recall", "ref_precision", "ref_f1", "bigram_recall", "question_overlap", "novel_vs_question",
    "char_cosine", "word_cosine", "fuzzy_partial", "fuzzy_token_set", "len_ratio", "log_answer_words",
    "number_match", "negation_mismatch", "answer_empty", "keyword_coverage_idf",
]


def stem(w: str) -> str:
    """A light stemmer: plurals the Porter way (processes -> process, process stays), then common endings."""
    if w.endswith("sses"):
        w = w[:-2]
    elif w.endswith("ies") and len(w) > 4:
        w = w[:-3] + "y"
    elif w.endswith("s") and not w.endswith(("ss", "us", "is")) and len(w) > 3:
        w = w[:-1]
    for suf in ("ization", "isation", "ational", "ation", "ment", "ness", "ity", "ing", "ed", "er", "ly"):
        if len(w) > len(suf) + 3 and w.endswith(suf):
            return w[: -len(suf)]
    return w


def tokens(text: str) -> list[str]:
    return [stem(w) for w in WORD.findall(text.lower()) if w not in STOP]


def raw_words(text: str) -> list[str]:
    return WORD.findall(text.lower())


def _cos(a: Counter, b: Counter) -> float:
    if not a or not b:
        return 0.0
    dot = sum(v * b.get(k, 0) for k, v in a.items())
    return dot / (math.sqrt(sum(v * v for v in a.values())) * math.sqrt(sum(v * v for v in b.values())))


def _chargrams(text: str, n: int = 4) -> Counter:
    t = " " + " ".join(raw_words(text)) + " "
    return Counter(t[i:i + n] for i in range(max(0, len(t) - n + 1)))


def _bigrams(ts: list[str]) -> set[tuple[str, str]]:
    return set(zip(ts, ts[1:]))


def key_terms(reference: str, question: str = "", idf: dict[str, float] | None = None, top: int = 12) -> list[str]:
    """Content words of the reference that the question doesn't already give away, most informative first."""
    q = set(tokens(question))
    seen, out = set(), []
    for w in tokens(reference):
        if w in seen or w in q or len(w) < 2:
            continue
        seen.add(w)
        out.append(w)
    if idf:
        out.sort(key=lambda w: -idf.get(w, 1.0))
    return out[:top]


def featurise(question: str, reference: str, answer: str, idf: dict[str, float] | None = None) -> np.ndarray:
    from rapidfuzz import fuzz

    a_t, r_t, q_t = tokens(answer), tokens(reference), tokens(question)
    a_s, r_s, q_s = set(a_t), set(r_t), set(q_t)
    inter = a_s & r_s
    recall = len(inter) / len(r_s) if r_s else 0.0
    precision = len(inter) / len(a_s) if a_s else 0.0
    f1 = 2 * recall * precision / (recall + precision) if recall + precision else 0.0
    rb, ab = _bigrams(r_t), _bigrams(a_t)
    bigram_recall = len(rb & ab) / len(rb) if rb else 0.0
    question_overlap = len(a_s & q_s) / len(a_s) if a_s else 0.0
    novel = a_s - q_s
    novel_vs_question = len(novel & r_s) / len(r_s - q_s) if r_s - q_s else recall
    a_words, r_words = raw_words(answer), raw_words(reference)
    nums_a, nums_r = set(NUMBER.findall(answer)), set(NUMBER.findall(reference))
    number_match = len(nums_a & nums_r) / len(nums_r) if nums_r else 1.0
    neg_a = any(w in NEGATIONS for w in a_words)
    neg_r = any(w in NEGATIONS for w in r_words)
    keys = key_terms(reference, question, idf)
    if keys:
        weights = [idf.get(k, 1.0) if idf else 1.0 for k in keys]
        coverage = sum(w for k, w in zip(keys, weights) if k in a_s) / sum(weights)
    else:
        coverage = recall
    return np.array([
        recall, precision, f1, bigram_recall, question_overlap, novel_vs_question,
        _cos(_chargrams(answer), _chargrams(reference)), _cos(Counter(a_t), Counter(r_t)),
        fuzz.partial_ratio(answer.lower(), reference.lower()) / 100, fuzz.token_set_ratio(answer.lower(), reference.lower()) / 100,
        min(len(a_words) / max(len(r_words), 1), 3.0), math.log1p(len(a_words)),
        number_match, float(neg_a != neg_r), float(len(a_words) == 0), coverage,
    ], dtype=np.float32)


def build_idf(texts: list[str]) -> dict[str, float]:
    df: Counter = Counter()
    for t in texts:
        df.update(set(tokens(t)))
    n = max(len(texts), 1)
    return {w: math.log((n + 1) / (c + 1)) + 1 for w, c in df.items()}


def matrix(rows, idf) -> np.ndarray:
    return np.vstack([featurise(q, r, a, idf) for q, r, a in rows]) if len(rows) else np.zeros((0, len(FEATURE_NAMES)), np.float32)
