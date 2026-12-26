"""Marking a whole submission with the trained local model.

The scorers were trained on (model answer, student answer) pairs. A real
assignment is longer and has a rubric, so for each criterion:

1. The "model answer" is the teacher's model answer for that criterion when
   there is one, otherwise the criterion title and description.
2. The submission is cut into overlapping passages of a few sentences, and every
   passage is scored against the criterion. The criterion's raw score mixes the
   best passage with the next best ones, because good answers are often spread
   over a page.
3. Uncertainty comes from the two scorers disagreeing, the classic scorer's own
   spread, and how hard the pages were to read. The moderate policy turns raw
   score and uncertainty into a suggestion that leans towards the student when
   the model isn't sure.
4. Evidence is the passage text copied verbatim, so the teacher can check it.
"""
from __future__ import annotations

import json
import re
from pathlib import Path

import numpy as np
import pandas as pd

from . import features as F
from .policy import Policy, round_marks
from .scorers import ClassicScorer

OFF_TOPIC_RAW = 0.35  # below this raw score, an answer with none of the key ideas is treated as not addressing the criterion
SENT = re.compile(r"(?<=[.!?])\s+|\n+")
THIN_WORDS = 4  # a criterion described in fewer content words than this gives the model nothing to compare against
CODE_HINTS = re.compile(r"\b(select|from|where|join|group by|insert|update|def|return|class|import|public|void|int|for|while|if)\b|[{};=]|\(\)", re.I)


def looks_like_code(text: str) -> bool:
    """True for answers that are mostly program code (SQL, Python, Java...), which a prose model reads poorly."""
    lines = [ln for ln in (text or "").splitlines() if ln.strip()]
    if len(lines) < 2:
        return False
    codey = sum(1 for ln in lines if CODE_HINTS.search(ln) and (ln.rstrip().endswith((";", ":", "{", "}", ")")) or "=" in ln or ln.lstrip().startswith(("--", "#", "//", "SELECT", "select"))))
    return codey / len(lines) >= 0.4


def passages(text: str, size: int = 3, max_words: int = 90, limit: int = 160) -> list[str]:
    sents = [s.strip() for s in SENT.split(text or "") if len(s.split()) >= 2]
    if not sents:
        return [text.strip()] if text and text.strip() else []
    out = []
    for i in range(len(sents)):
        window = " ".join(sents[i:i + size])
        out.append(" ".join(window.split()[:max_words]))
    if len(text.split()) <= 160:
        out.append(" ".join(text.split()))
    return list(dict.fromkeys(out))[:limit]


def _best_sentence(passage: str, reference: str) -> str:
    sents = [s.strip() for s in SENT.split(passage) if s.strip()]
    ref = set(F.tokens(reference))
    return max(sents, key=lambda s: len(set(F.tokens(s)) & ref) / (len(set(F.tokens(s))) ** 0.5 + 1)) if sents else passage


def _missing(reference: str, question: str, answer: str, idf: dict) -> list[str]:
    have = set(F.tokens(answer))
    stems = [k for k in F.key_terms(reference, question, idf, top=10) if k not in have]
    # show the word as the teacher wrote it, not its stem
    words = {F.stem(w): w for w in F.raw_words(reference)}
    return [words.get(s, s) for s in stems][:6]


class LocalGrader:
    def __init__(self, folder: Path):
        self.folder = Path(folder)
        self.meta = json.loads((self.folder / "meta.json").read_text())
        self.classic = ClassicScorer.load(self.folder)
        self.policy = Policy.load(self.folder / "policy.json")
        self.cross = None
        if (self.folder / "cross").exists():
            try:
                from .scorers import CrossScorer
                self.cross = CrossScorer(self.folder / "cross")
            except Exception:
                self.cross = None  # torch not installed here: the classic scorer still works
        self.w = float(self.meta.get("blend_weight", 0.0)) if self.cross else 0.0

    @property
    def name(self) -> str:
        return f"academia360-local/{self.meta.get('version', 'dev')}" + ("" if self.cross else " (classic)")

    def score_pairs(self, df: pd.DataFrame) -> tuple[np.ndarray, np.ndarray]:
        classic, spread = self.classic.predict(df)
        if self.cross is not None and len(df):
            cross = self.cross.predict(df)
            raw = self.w * cross + (1 - self.w) * classic
            unc = 0.5 * np.abs(cross - classic) + 0.5 * spread
        else:
            raw, unc = classic, spread
        return raw, unc

    def grade(self, title: str, description: str, criteria: list[dict], text: str, reading_confidence: float = 1.0,
              style: str = "moderate") -> dict:
        chunks = passages(text)
        question = f"{title}. {description}".strip()
        code = looks_like_code(text)
        out = []
        for c in criteria:
            given = (c.get("model_answer") or "").strip() or (c.get("description") or "").strip()
            # With no description or model answer, the criterion's name ("Query quality") is a label, not ideas to look for:
            # compare against the brief instead and skip the key-idea check, rather than mark down an answer for not
            # repeating the label. Code is read the same way: it says what it does in code, not in the rubric's words.
            words = len(F.tokens(given))
            thin = words < THIN_WORDS
            rough = thin or code
            reference = f"{c['title']}. {given}".strip() if not thin else f"{c['title']}. {description or title}".strip()
            if not chunks:
                raw, unc, best = 0.0, 0.5, ""
            else:
                df = pd.DataFrame({"question": question, "reference": reference, "answer": chunks})
                r, u = self.score_pairs(df)
                order = np.argsort(-r)
                top = r[order[:3]]
                raw = float(0.6 * top[0] + 0.4 * top.mean())
                unc = float(u[order[0]])
                best = chunks[order[0]]
            unc += 0.5 * (1 - max(0.0, min(1.0, reading_confidence)))
            keys = [] if rough else F.key_terms(reference, question, self.classic.idf, top=10)
            have = set(F.tokens(text))
            covered = sum(1 for k in keys if k in have)
            if rough:  # make sure the model's doubt reaches the teacher
                unc = max(unc, 0.2)
            # Benefit of the doubt is for answers that engage with the criterion: scale the lean by how many of its
            # key ideas appear, and give none to an answer that touches none of them and that the model also rates low.
            # relevance is judged on the criterion's ideas, or for a rough criterion on the brief's own terms
            gate = keys if not rough else F.key_terms(question, "", self.classic.idf, top=10)
            hit = covered if not rough else sum(1 for k in gate if k in have)
            relevance = min(1.0, hit / max(1, len(gate)) / 0.25) if gate else 1.0
            off_topic = bool(gate) and hit == 0 and raw < OFF_TOPIC_RAW and reading_confidence >= 0.8
            mx = float(c["max_marks"])
            if off_topic:
                score = 0.0
            else:
                # a rough mark shouldn't lean further towards the student than the evidence goes: use the cautious calibration
                frac = float(self.policy.apply([raw], [unc], "strict" if rough else style, relevance)[0])
                score = round_marks(frac, mx, style)
            missing = [] if rough else _missing(reference, question, text, self.classic.idf)
            evidence = [_best_sentence(best, reference)] if best and not off_topic else []
            if off_topic:
                reasoning = "The answer doesn't seem to address this criterion: none of its key ideas appear. Please check before saving."
            elif rough:
                why = ("This answer is mostly code" if code else "This criterion has no description or model answer" if words == 0
                       else "This criterion has only a few words of description")
                reasoning = (f"{why}, so it was compared with the assignment brief and the mark is a rough guide. Please check it"
                             + ("; adding a one-line description or a model answer makes future suggestions sharper." if thin else "."))
            else:
                reasoning = (f"Covers {covered} of {len(keys)} key ideas for this criterion." if keys else "Compared with the criterion description.")
                if unc >= 0.2 and relevance > 0.5:
                    reasoning += " The model is unsure here, so the suggestion leans towards the student; please check this one."
            out.append({"id": c["id"], "title": c["title"], "max": mx, "score": score, "raw": round(raw, 3), "uncertainty": round(unc, 3),
                        "evidence": [e[:300] for e in evidence], "verified": bool(evidence), "read_from_image": False,
                        "reasoning": reasoning, "missing": missing if score < mx else [], "off_topic": off_topic,
                        "rough": rough, "needs_check": rough or off_topic})
        strengths = [f"{o['title']}: well covered" for o in out if o["max"] and o["score"] / o["max"] >= 0.75][:3]
        improvements = [f"{o['title']}: add {', '.join(o['missing'][:3])}" for o in out if o["missing"]][:3]
        conf = max((o["uncertainty"] for o in out), default=0.0)
        return {"model": self.name, "full": self.cross is not None, "criteria": out, "strengths": strengths, "improvements": improvements,
                "feedback": _feedback(out), "confidence": "high" if conf < 0.1 else "medium" if conf < 0.2 else "low",
                "total": float(sum(o["score"] for o in out)), "style": style}


def _feedback(rows: list[dict]) -> str:
    good = [r["title"] for r in rows if r["max"] and r["score"] / r["max"] >= 0.75]
    weak = [r for r in rows if r["max"] and r["score"] / r["max"] < 0.5]
    parts = []
    if good:
        parts.append(f"Good work on {', '.join(good[:3])}.")
    for r in weak[:2]:
        if r["missing"]:
            parts.append(f"For {r['title']}, cover {', '.join(r['missing'][:3])} as well.")
        elif r.get("rough"):
            parts.append(f"For {r['title']}, look again at what the brief asks for and show it more clearly.")
        else:
            parts.append(f"For {r['title']}, go deeper and support your points with an example.")
    return " ".join(parts) or "A solid attempt. Check the rubric to see where you can add more depth."
