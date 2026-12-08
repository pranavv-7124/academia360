"""Identity verification: read a college ID card, compare it with what the person typed,
match their face, and decide whether the account can be trusted.

Each check gives one of three results:
- pass:   fine
- review: unsure, a college admin should look before the account is used
- fail:   clearly wrong, the account is not created
"""
from __future__ import annotations

import re
import unicodedata
from dataclasses import asdict, dataclass, field
from datetime import date
from difflib import SequenceMatcher

import httpx

from app.core import clock
from app.services import faces, gradesense

PASS, REVIEW, FAIL = "pass", "review", "fail"

ID_PROMPT = """You are checking a photo for a college identity verification system.
Read the card in the image and answer with ONLY a JSON object, no other text:
{
  "is_id_card": true | false,          // a real college/university ID card is clearly visible
  "card_type": "student" | "staff" | "unknown",
  "institution": "college or university name exactly as printed, or null",
  "name": "card holder's full name exactly as printed, or null",
  "id_number": "PRN / enrolment / roll / employee number exactly as printed, or null",
  "programme": "course or programme, e.g. B.Tech Computer Engineering, or null",
  "department": "department or school, or null",
  "valid_until": "YYYY-MM-DD if a validity or expiry date is printed, else null",
  "date_of_birth": "YYYY-MM-DD if printed, else null",
  "has_photo": true | false,           // the card has the holder's photo on it
  "legibility": "clear" | "partly readable" | "unreadable",
  "looks_edited": true | false,        // signs of editing, a screen photo of a photo, or a printed copy
  "notes": "one short sentence about anything unusual, or empty"
}
Copy text exactly as printed. Never guess a value you cannot read: use null."""


@dataclass
class Check:
    key: str
    label: str
    result: str
    detail: str


@dataclass
class Report:
    checks: list[Check] = field(default_factory=list)
    extracted: dict = field(default_factory=dict)
    face_score: float | None = None
    liveness: float | None = None
    duplicate_of: str | None = None

    def add(self, key: str, label: str, result: str, detail: str) -> None:
        self.checks.append(Check(key, label, result, detail))

    @property
    def outcome(self) -> str:
        results = {c.result for c in self.checks}
        return FAIL if FAIL in results else REVIEW if REVIEW in results else PASS

    def as_dict(self) -> dict:
        return {"outcome": self.outcome, "checks": [asdict(c) for c in self.checks], "extracted": self.extracted,
                "face_score": self.face_score, "face_threshold": faces.SAME_PERSON, "liveness": self.liveness, "duplicate_of": self.duplicate_of}


# ---------- text matching ----------

TITLES = {"mr", "mrs", "ms", "miss", "dr", "prof", "sri", "shri", "smt", "kumari", "kum"}


def norm_name(s: str | None) -> list[str]:
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode().lower()
    return [t for t in re.findall(r"[a-z]+", s) if t not in TITLES]


def name_similarity(entered: str, printed: str | None) -> float:
    a, b = norm_name(entered), norm_name(printed)
    if not a or not b:
        return 0.0
    # Indian cards often print the surname first or use initials ("RAO ARJUN R."): compare as word sets,
    # and let a single letter match the word it abbreviates.
    def covered(xs, ys):
        hit = 0
        for x in xs:
            if x in ys or (len(x) == 1 and any(y.startswith(x) for y in ys)) or any(len(y) == 1 and x.startswith(y) for y in ys):
                hit += 1
        return hit / len(xs)
    full_words_a = [w for w in a if len(w) > 1]
    full_words_b = [w for w in b if len(w) > 1]
    sets = min(covered(full_words_a or a, b), covered(full_words_b or b, a))
    seq = SequenceMatcher(None, " ".join(sorted(a)), " ".join(sorted(b))).ratio()
    return round(max(sets, seq), 3)


def norm_id(s: str | None) -> str:
    return re.sub(r"[^A-Z0-9]", "", (s or "").upper())


def institution_matches(printed: str | None, names: list[str]) -> bool:
    p = " ".join(norm_name(printed))
    if not p:
        return False
    for n in names:
        q = " ".join(norm_name(n))
        if q and (q in p or p in q or SequenceMatcher(None, p, q).ratio() >= 0.8):
            return True
    return False


# ---------- ID card reading ----------

def read_id_card(data: bytes, content_type: str) -> dict:
    p = gradesense.provider()
    if not p:
        raise gradesense.AIUnavailable("ID card reading needs an AI key (GEMINI_API_KEY or ANTHROPIC_API_KEY).")
    call = gradesense._call_anthropic if p == "anthropic" else gradesense._call_gemini
    try:
        raw, _ = call(ID_PROMPT, (data, content_type))
        return gradesense.parse_json(raw)
    except httpx.HTTPError as exc:
        raise gradesense.AIUnavailable(f"The ID card could not be read right now ({type(exc).__name__}).")
    except (KeyError, IndexError, ValueError):
        raise gradesense.AIUnavailable("The ID card reader returned an unusable answer.")


def check_card(report: Report, card: dict, *, role: str, name: str, id_number: str,
               institution_names: list[str], today: date | None = None) -> None:
    report.extracted = {k: card.get(k) for k in ("card_type", "institution", "name", "id_number", "programme",
                                                 "department", "valid_until", "date_of_birth", "legibility", "notes")}
    if not card.get("is_id_card"):
        report.add("card", "College ID card", FAIL, "The photo doesn't look like a college ID card.")
        return
    if card.get("legibility") == "unreadable":
        report.add("card", "College ID card", FAIL, "The card is too blurry or dark to read. Retake it flat, in good light.")
        return
    if card.get("looks_edited"):
        report.add("card", "College ID card", REVIEW, "The card may be edited or photographed from a screen. An admin will check it.")
    else:
        report.add("card", "College ID card", PASS, "A college ID card was found.")

    wanted = "staff" if role == "teacher" else "student"
    ctype = card.get("card_type")
    if ctype and ctype != "unknown" and ctype != wanted:
        report.add("card_type", "Card type", FAIL, f"This is a {ctype} card, but you're registering as a {role}.")

    if institution_matches(card.get("institution"), institution_names):
        report.add("institution", "College", PASS, f"Card is from {card.get('institution')}.")
    elif card.get("institution"):
        report.add("institution", "College", FAIL, f"The card says “{card.get('institution')}”, which isn't {institution_names[0]}.")
    else:
        report.add("institution", "College", REVIEW, "The college name on the card couldn't be read.")

    printed_id = norm_id(card.get("id_number"))
    if not printed_id:
        report.add("id_number", "ID number", REVIEW, "The ID number on the card couldn't be read.")
    elif printed_id == norm_id(id_number):
        report.add("id_number", "ID number", PASS, f"{card.get('id_number')} matches what you entered.")
    else:
        report.add("id_number", "ID number", FAIL, f"The card shows {card.get('id_number')}, but you entered {id_number}.")

    score = name_similarity(name, card.get("name"))
    if score >= 0.85:
        report.add("name", "Name", PASS, f"“{card.get('name')}” matches.")
    elif score >= 0.6:
        report.add("name", "Name", REVIEW, f"The card says “{card.get('name')}”, which only partly matches “{name}”.")
    else:
        report.add("name", "Name", FAIL, f"The card says “{card.get('name') or 'nothing readable'}”, which doesn't match “{name}”.")

    vu = card.get("valid_until")
    if vu:
        try:
            if date.fromisoformat(str(vu)[:10]) < (today or clock.now().date()):
                report.add("validity", "Card validity", FAIL, f"This card expired on {vu}.")
        except ValueError:
            pass


# ---------- faces ----------

def check_faces(report: Report, *, card_image: bytes, frames: list[bytes], challenge: bool = True):
    """Returns (selfie face, selfie image) on success, so the caller can store the embedding and a photo."""
    try:
        card_face, _ = faces.one_face(card_image, "ID card")
    except faces.FaceError:
        report.add("card_photo", "Photo on card", FAIL, "No face photo could be found on the ID card.")
        return None
    found = []
    for i, data in enumerate(frames):
        try:
            found.append(faces.one_face(data, "camera photo"))
        except faces.FaceError as e:
            report.add("selfie", "Live photo", FAIL, str(e))
            return None
    front, img = found[0]
    report.face_score = round(faces.similarity(front.feature, card_face.feature), 3)
    if report.face_score >= faces.SAME_PERSON:
        report.add("face", "Face match", PASS, "Your face matches the photo on the card.")
    elif report.face_score >= faces.CLEAR_MISMATCH:
        report.add("face", "Face match", REVIEW, "Your face only weakly matches the card photo (old photos often do). An admin will compare them.")
    else:
        report.add("face", "Face match", FAIL, "Your face doesn't match the photo on the ID card.")

    if challenge and len(found) >= 2:
        same = min(faces.similarity(front.feature, f.feature) for f, _ in found[1:])
        turn = max(abs(f.yaw - front.yaw) for f, _ in found[1:])
        report.liveness = round(turn, 3)
        if same < faces.SAME_PERSON:
            report.add("liveness", "Liveness", FAIL, "The camera photos show different people.")
        elif turn >= 0.12:
            report.add("liveness", "Liveness", PASS, "You followed the head-turn prompt.")
        else:
            report.add("liveness", "Liveness", REVIEW, "We couldn't see you turn your head. An admin will check the photos.")
    elif challenge:
        report.add("liveness", "Liveness", REVIEW, "No live camera check was done (photos were uploaded instead).")
    return front, img


def check_duplicates(report: Report, feature, others: list[tuple[str, list[float]]]) -> None:
    best_id, best = None, 0.0
    for uid, emb in others:
        if emb:
            s = faces.similarity(feature, emb)
            if s > best:
                best_id, best = uid, s
    if best >= faces.DUPLICATE:
        report.duplicate_of = best_id
        report.add("duplicate", "One account per person", REVIEW, "This face is very similar to an existing account. An admin will check it isn't a second account.")
    else:
        report.add("duplicate", "One account per person", PASS, "No other account has this face.")
