"""Automatic screening for notes students share with each other.

Every student upload is screened, then still waits for a teacher's approval. Screening only
decides how loudly to flag something, and blocks the clear-cut cases outright:

- blocked: clearly sexual, hateful, violent or harassing content. Never shown, the uploader is told why.
- flagged: possibly inappropriate, personal data, or not study material. The teacher sees the reasons.
- clean:   nothing found. The teacher still approves it before classmates can see it.
"""
from __future__ import annotations

import re
from dataclasses import asdict, dataclass, field

import httpx

from app.services import gradesense

BLOCKED, FLAGGED, CLEAN = "blocked", "flagged", "clean"

# A deliberately short list of unambiguous terms. It catches the obvious cases when no AI key is
# configured; the AI check and the teacher's review do the real work.
EXPLICIT = ["porn", "porno", "pornography", "nude", "nudes", "nsfw", "xxx", "sex video", "sexting", "onlyfans",
            "blowjob", "handjob", "hentai", "camgirl", "escort service"]
ABUSIVE = ["kill yourself", "kys", "go die"]
PROFANITY = ["fuck", "fucking", "motherfucker", "bitch", "bastard", "slut", "whore", "dickhead", "asshole"]
PHONE = re.compile(r"(?<!\d)(?:\+?91[\s-]?)?[6-9]\d{9}(?!\d)")

PROMPT = """You are screening a file that a college student wants to share with classmates as study notes.
Classmates of all backgrounds will see it, and teachers will review it.
Answer with ONLY a JSON object:
{"verdict": "block" | "flag" | "ok",
 "categories": [zero or more of "sexual", "nudity", "hate", "harassment", "violence", "self_harm", "drugs", "personal_data", "not_study_material", "spam", "cheating"],
 "reason": "one short sentence a teacher can act on"}
Use "block" only for clearly sexual or nude content, hate, harassment, threats, or self-harm content.
Use "flag" for borderline content, someone's personal data (phone numbers, addresses, ID numbers),
leaked exam papers or answer keys, advertising, or a file that isn't study material.
Use "ok" for normal notes, slides, diagrams, handwritten pages, solved examples and summaries.

File name: {name}
Text from the file (may be empty for images or scans):
\"\"\"
{text}
\"\"\""""


@dataclass
class Screen:
    result: str = CLEAN
    reasons: list[str] = field(default_factory=list)
    categories: list[str] = field(default_factory=list)
    checked_by: list[str] = field(default_factory=list)

    def raise_to(self, level: str, reason: str, *cats: str) -> None:
        order = {CLEAN: 0, FLAGGED: 1, BLOCKED: 2}
        if order[level] > order[self.result]:
            self.result = level
        if reason not in self.reasons:
            self.reasons.append(reason)
        self.categories += [c for c in cats if c not in self.categories]

    def as_dict(self) -> dict:
        return asdict(self)


def _words(text: str, terms: list[str]) -> list[str]:
    low = text.lower()
    return [t for t in terms if re.search(r"(?<![a-z])" + re.escape(t) + r"(?![a-z])", low)]


def keyword_screen(screen: Screen, text: str) -> None:
    screen.checked_by.append("keywords")
    if hits := _words(text, EXPLICIT):
        screen.raise_to(BLOCKED, f"Contains sexual or explicit terms ({', '.join(hits[:3])}).", "sexual")
    if hits := _words(text, ABUSIVE):
        screen.raise_to(BLOCKED, "Contains abusive language aimed at someone.", "harassment")
    if hits := _words(text, PROFANITY):
        screen.raise_to(FLAGGED, f"Contains profanity ({', '.join(hits[:3])}).", "harassment")
    if PHONE.search(text):
        screen.raise_to(FLAGGED, "Contains what looks like a phone number.", "personal_data")


def ai_screen(screen: Screen, name: str, text: str, image: tuple[bytes, str] | None) -> None:
    p = gradesense.provider()
    if not p:
        return
    call = gradesense._call_anthropic if p == "anthropic" else gradesense._call_gemini
    try:
        raw, _ = call(PROMPT.replace("{name}", name).replace("{text}", text[:8000]), image)
        out = gradesense.parse_json(raw)
    except (httpx.HTTPError, KeyError, IndexError, ValueError, gradesense.AIUnavailable):
        screen.raise_to(FLAGGED, "The automatic content check couldn't run; check this file by hand.")
        return
    screen.checked_by.append("ai")
    cats = [c for c in out.get("categories") or [] if isinstance(c, str)]
    reason = str(out.get("reason") or "").strip()[:300] or "Flagged by the automatic check."
    if out.get("verdict") == "block":
        screen.raise_to(BLOCKED, reason, *cats)
    elif out.get("verdict") == "flag":
        screen.raise_to(FLAGGED, reason, *cats)


def screen_file(name: str, text: str | None, data: bytes, content_type: str) -> Screen:
    s = Screen()
    keyword_screen(s, f"{name}\n{text or ''}")
    image = (data, content_type) if content_type.startswith("image/") or (content_type == "application/pdf" and not (text or "").strip()) else None
    ai_screen(s, name, text or "", image)
    return s


def merge(screens: list[Screen], extra_text: str = "") -> Screen:
    """One result for a whole post: its title/description plus every file."""
    total = Screen()
    keyword_screen(total, extra_text)
    for s in screens:
        for r in s.reasons:
            total.raise_to(s.result, r, *s.categories)
        total.checked_by = sorted(set(total.checked_by) | set(s.checked_by))
    return total
