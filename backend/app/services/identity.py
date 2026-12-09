"""Identity verification: read a college ID card, compare it with what the person typed,
match their face, and decide whether the account can be trusted.

Each check gives one of three results:
- pass:   fine
- review: unsure. Most of these are things the person can fix (a blurry card, a dark selfie),
          so they are asked to retake; only real exceptions (a face that matches another account,
          no camera, a service being down) go to a college admin.
- fail:   clearly wrong, the account is not created

`finalise` then decides the whole thing automatically: approved, retake, rejected, or (rarely) admin review.
A weaker face match, which is what a 4-5 year old card photo gives, is accepted when the card's ID number,
name and college all match and the live check passed.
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


RETAKE, ADMIN = "retake", "admin"


@dataclass
class Check:
    key: str
    label: str
    result: str
    detail: str
    fix: str | None = None  # for review: "retake" (the person can fix it) or "admin" (a person must look)


@dataclass
class Report:
    checks: list[Check] = field(default_factory=list)
    extracted: dict = field(default_factory=dict)
    face_score: float | None = None
    face_tier: str | None = None  # strong | with_evidence | weak | mismatch
    liveness: float | None = None
    duplicate_of: str | None = None
    thresholds: dict = field(default_factory=dict)

    def add(self, key: str, label: str, result: str, detail: str, fix: str | None = None) -> None:
        self.checks = [c for c in self.checks if c.key != key]  # one result per check
        self.checks.append(Check(key, label, result, detail, fix if result == REVIEW else None))

    def get(self, key: str) -> Check | None:
        return next((c for c in self.checks if c.key == key), None)

    @property
    def outcome(self) -> str:
        results = {c.result for c in self.checks}
        return FAIL if FAIL in results else REVIEW if REVIEW in results else PASS

    @property
    def decision(self) -> str:
        """approved | retake | rejected | review: what happens to the sign-up, with no admin in the loop unless needed."""
        if any(c.result == FAIL for c in self.checks):
            return "rejected"
        reviews = [c for c in self.checks if c.result == REVIEW]
        if any(c.fix == RETAKE for c in reviews):
            return "retake"
        return "review" if reviews else "approved"

    def as_dict(self) -> dict:
        t = self.thresholds or faces.thresholds()
        return {"outcome": self.outcome, "decision": self.decision, "checks": [asdict(c) for c in self.checks],
                "extracted": self.extracted, "face_score": self.face_score, "face_tier": self.face_tier,
                "face_threshold": t["accept"], "face_thresholds": {k: t[k] for k in ("accept", "accept_with_evidence", "reject")},
                "liveness": self.liveness, "duplicate_of": self.duplicate_of}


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
        report.add("card", "College ID card", REVIEW, "The card looks like a photo of a screen or a copy. Photograph the physical card itself.", RETAKE)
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
        report.add("institution", "College", REVIEW, "The college name on the card couldn't be read. Retake the card photo flat, in good light, without glare.", RETAKE)

    printed_id = norm_id(card.get("id_number"))
    if not printed_id:
        report.add("id_number", "ID number", REVIEW, "The ID number on the card couldn't be read. Retake the card photo closer, so the number is sharp.", RETAKE)
    elif printed_id == norm_id(id_number):
        report.add("id_number", "ID number", PASS, f"{card.get('id_number')} matches what you entered.")
    else:
        report.add("id_number", "ID number", FAIL, f"The card shows {card.get('id_number')}, but you entered {id_number}.")

    score = name_similarity(name, card.get("name"))
    if score >= 0.85:
        report.add("name", "Name", PASS, f"“{card.get('name')}” matches.")
    elif score >= 0.6:
        report.add("name", "Name", REVIEW, f"The card says “{card.get('name')}”, which only partly matches “{name}”. Enter your name as printed on the card.", RETAKE)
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
    t = report.thresholds = faces.thresholds()
    try:
        card_t, _ = faces.card_template(card_image)
    except faces.FaceError:
        report.add("card_photo", "Photo on card", REVIEW, "No face photo could be found on the ID card. Retake the card photo "
                   "flat and in good light, with the photo on the card free of glare.", RETAKE)
        return None
    found = []
    for data in frames:
        try:
            found.append(faces.one_face(data, "camera photo"))
        except faces.FaceError as e:
            report.add("selfie", "Live photo", REVIEW, str(e), RETAKE)
            return None
    front, img = found[0]
    selfie_t = faces.selfie_template([f for f, _ in found])
    report.face_score = round(faces.similarity(selfie_t, card_t), 3)
    if report.face_score >= t["accept"]:
        report.face_tier = "strong"
        report.add("face", "Face match", PASS, "Your face matches the photo on the card.")
    elif report.face_score >= t["accept_with_evidence"]:
        # Typical of a card photo taken years ago. Settled in finalise(): accepted if the card's details all match.
        report.face_tier = "with_evidence"
        report.add("face", "Face match", REVIEW, "Your face matches the card photo less closely, as older ID photos often do. "
                   "Retake the selfie facing the camera in good light, without glasses or a mask.", RETAKE)
    elif report.face_score >= t["reject"]:
        report.face_tier = "weak"
        report.add("face", "Face match", REVIEW, "Your face only weakly matches the card photo. Retake the selfie facing the "
                   "camera in good, even light, without glasses, a cap or a mask, and make sure the card photo is sharp.", RETAKE)
    else:
        report.face_tier = "mismatch"
        report.add("face", "Face match", FAIL, "Your face doesn't match the photo on the ID card.")

    if challenge and len(found) >= 2:
        same = min(faces.similarity(front.feature, f.feature) for f, _ in found[1:])
        turn = max(abs(f.yaw - front.yaw) for f, _ in found[1:])
        report.liveness = round(turn, 3)
        if same < t["accept_with_evidence"]:
            report.add("liveness", "Liveness", FAIL, "The camera photos show different people.")
        elif turn >= 0.12:
            report.add("liveness", "Liveness", PASS, "You followed the head-turn prompt.")
        else:
            report.add("liveness", "Liveness", REVIEW, "We couldn't see you turn your head. Try again and turn when asked.", RETAKE)
    elif challenge:
        report.add("liveness", "Liveness", REVIEW, "No live camera check was done. Use the camera so we can see it's you.", RETAKE)
    return front, img


def finalise(report: Report) -> None:
    """Settle the checks that depend on each other, so most sign-ups are decided without an admin.

    - A face match in the 'older card photo' band passes when the card's ID number, name and college all
      match and the live check passed: a stranger would need this person's card, their details and a
      close resemblance, all at once.
    - A name that only partly matches passes when the ID number and the face both match.
    """
    ok = lambda k: (c := report.get(k)) is not None and c.result == PASS  # noqa: E731
    face, name = report.get("face"), report.get("name")
    if name and name.result == REVIEW and ok("id_number") and (ok("face") or report.face_tier == "with_evidence"):
        report.add("name", "Name", PASS, f"{name.detail.split('”')[0]}” is a variant of your name, and the ID number and face match.")
    if face and face.result == REVIEW and report.face_tier == "with_evidence" and all(
            ok(k) for k in ("card", "institution", "id_number", "name", "liveness")) and not report.duplicate_of:
        report.add("face", "Face match", PASS, "Your face matches the card photo, allowing for the photo being a few years old. "
                   "The ID number, name and college on the card also match.")


def check_duplicates(report: Report, feature, others: list[tuple[str, list[float]]]) -> None:
    best_id, best = None, 0.0
    for uid, emb in others:
        if emb:
            s = faces.similarity(feature, emb)
            if s > best:
                best_id, best = uid, s
    if best >= (report.thresholds or faces.thresholds())["duplicate"]:
        report.duplicate_of = best_id
        report.add("duplicate", "One account per person", REVIEW, "This face is very similar to an existing account. "
                   "Your college admin will check it isn't a second account.", ADMIN)
    else:
        report.add("duplicate", "One account per person", PASS, "No other account has this face.")
