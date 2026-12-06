"""FairDeadline Engine.

A pure, deterministic policy engine. It has no database, no clock and no
network: given a policy, a submission time and optional overrides, it always
returns the same result. Every deduction comes with a plain-language
explanation.

Rules (documented for teachers and students):
- A submission is on time if it arrives at or before the effective deadline.
- Within the grace period (deadline < t <= deadline + grace) it is "within
  grace": flagged, never penalised.
- After the grace period it is late. Lateness is measured from the deadline
  itself, not from the end of the grace period.
- Day units use wall-clock days in the assignment's timezone, so a deadline of
  11:59 PM stays 11:59 PM across daylight-saving changes.
- In working-day mode a late day counts only if the local date on which that
  late day ends is a working day (not a weekend day, not a holiday).
- Penalty = min(units x rate, max penalty). Rate is absolute marks or a
  percentage of maximum marks.
- The penalty never pushes marks below the minimum-marks floor, and the floor
  never raises marks the student did not earn.
- After the hard cutoff, submissions are not accepted.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from decimal import ROUND_HALF_UP, Decimal
from typing import Literal
from zoneinfo import ZoneInfo

Unit = Literal["day", "hour"]
DayCounting = Literal["calendar", "working"]
PenaltyMode = Literal["absolute", "percent"]
Rounding = Literal["ceil", "exact"]
Status = Literal["on_time", "within_grace", "late", "rejected"]

TWO_PLACES = Decimal("0.01")
MAX_DAY_SCAN = 3660  # ten years; prevents unbounded loops on absurd input


def q(value: Decimal) -> Decimal:
    return value.quantize(TWO_PLACES, rounding=ROUND_HALF_UP)


def _aware(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        raise ValueError("datetimes passed to FairDeadline must be timezone-aware")
    return dt.astimezone(timezone.utc)


@dataclass(frozen=True)
class LatePolicy:
    max_marks: Decimal
    deadline: datetime
    timezone: str = "Asia/Kolkata"
    grace_minutes: int = 0
    penalty_rate: Decimal = Decimal("0")
    penalty_mode: PenaltyMode = "absolute"
    unit: Unit = "day"
    day_counting: DayCounting = "calendar"
    rounding: Rounding = "ceil"
    max_penalty: Decimal | None = None
    min_marks: Decimal = Decimal("0")
    hard_cutoff: datetime | None = None
    holidays: frozenset[date] = field(default_factory=frozenset)
    weekend_days: frozenset[int] = field(default_factory=lambda: frozenset({6}))  # Sunday

    def validate(self) -> None:
        if self.max_marks <= 0:
            raise ValueError("max_marks must be positive")
        if self.grace_minutes < 0:
            raise ValueError("grace_minutes cannot be negative")
        if self.penalty_rate < 0:
            raise ValueError("penalty_rate cannot be negative")
        if self.penalty_mode == "percent" and self.penalty_rate > 100:
            raise ValueError("percentage rate cannot exceed 100")
        if self.max_penalty is not None and self.max_penalty < 0:
            raise ValueError("max_penalty cannot be negative")
        if not (0 <= self.min_marks <= self.max_marks):
            raise ValueError("min_marks must be between 0 and max_marks")
        if self.unit == "hour" and self.day_counting == "working":
            raise ValueError("working-day counting requires day units")
        if self.rounding == "exact" and self.day_counting == "working":
            raise ValueError("exact rounding is not available with working days")
        ZoneInfo(self.timezone)  # raises if unknown
        if self.hard_cutoff is not None and _aware(self.hard_cutoff) < _aware(self.deadline):
            raise ValueError("hard cutoff must be at or after the deadline")


@dataclass(frozen=True)
class Evaluation:
    status: Status
    accepted: bool
    effective_deadline: datetime
    submitted_at: datetime
    late_seconds: int
    elapsed_units: Decimal  # units of lateness before working-day filtering
    counted_units: Decimal  # units that attract a penalty
    penalty: Decimal
    exempt: bool
    explanation: tuple[str, ...]


def _fmt_duration(seconds: int) -> str:
    d, rem = divmod(seconds, 86400)
    h, rem = divmod(rem, 3600)
    m, s = divmod(rem, 60)
    parts = []
    if d:
        parts.append(f"{d} day{'s' if d != 1 else ''}")
    if h:
        parts.append(f"{h} hour{'s' if h != 1 else ''}")
    if m:
        parts.append(f"{m} minute{'s' if m != 1 else ''}")
    if not parts:
        parts.append(f"{s} second{'s' if s != 1 else ''}")
    return " ".join(parts)


def _fmt_num(value: Decimal) -> str:
    v = q(value)
    return f"{v.normalize():f}" if v == v.to_integral() else f"{v:f}"


def _day_units(policy: LatePolicy, deadline: datetime, submitted: datetime) -> tuple[int, int]:
    """Return (elapsed_days, counted_days) using wall-clock days in the policy zone."""
    tz = ZoneInfo(policy.timezone)
    local_deadline = deadline.astimezone(tz)
    elapsed = 0
    counted = 0
    for k in range(1, MAX_DAY_SCAN + 1):
        # wall-clock addition, then normalise through UTC so DST is respected
        period_end_local = (local_deadline.replace(tzinfo=None) + timedelta(days=k)).replace(tzinfo=tz)
        period_end = period_end_local.astimezone(timezone.utc)
        elapsed = k
        end_date = period_end_local.date()
        is_working = end_date.weekday() not in policy.weekend_days and end_date not in policy.holidays
        if policy.day_counting == "calendar" or is_working:
            counted += 1
        if submitted <= period_end:
            break
    return elapsed, counted


def evaluate(
    policy: LatePolicy,
    submitted_at: datetime,
    *,
    extended_deadline: datetime | None = None,
    exempt: bool = False,
    exempt_reason: str | None = None,
) -> Evaluation:
    policy.validate()
    submitted = _aware(submitted_at)
    base_deadline = _aware(policy.deadline)
    deadline = base_deadline
    notes: list[str] = []

    if extended_deadline is not None:
        ext = _aware(extended_deadline)
        if ext > base_deadline:
            deadline = ext
            notes.append(f"An approved extension moved your deadline to {_local(ext, policy.timezone)}.")

    cutoff = _aware(policy.hard_cutoff) if policy.hard_cutoff else None
    if cutoff is not None and deadline > cutoff:
        cutoff = deadline  # an extension beyond the cutoff also extends the cutoff

    if cutoff is not None and submitted > cutoff:
        notes.append(f"Submissions closed at {_local(cutoff, policy.timezone)}; this one arrived after that.")
        return Evaluation("rejected", False, deadline, submitted, int((submitted - deadline).total_seconds()),
                          Decimal(0), Decimal(0), Decimal(0), exempt, tuple(notes))

    late_seconds = max(0, math.ceil((submitted - deadline).total_seconds()))
    grace = timedelta(minutes=policy.grace_minutes)

    if late_seconds == 0:
        notes.append(f"Submitted on time, before the deadline of {_local(deadline, policy.timezone)}.")
        return Evaluation("on_time", True, deadline, submitted, 0, Decimal(0), Decimal(0), Decimal(0), exempt, tuple(notes))

    if submitted <= deadline + grace:
        notes.append(
            f"Submitted {_fmt_duration(late_seconds)} after the deadline, inside the "
            f"{policy.grace_minutes}-minute grace period. No penalty."
        )
        return Evaluation("within_grace", True, deadline, submitted, late_seconds,
                          Decimal(0), Decimal(0), Decimal(0), exempt, tuple(notes))

    notes.append(f"Submitted {_fmt_duration(late_seconds)} after the deadline of {_local(deadline, policy.timezone)}.")
    if policy.grace_minutes:
        notes.append(f"That is beyond the {policy.grace_minutes}-minute grace period, so lateness counts from the deadline.")

    if policy.unit == "hour":
        exact = Decimal(late_seconds) / Decimal(3600)
        elapsed = exact if policy.rounding == "exact" else Decimal(math.ceil(late_seconds / 3600))
        counted = elapsed
        unit_word = "hour"
    else:
        if policy.rounding == "exact":
            elapsed = Decimal(late_seconds) / Decimal(86400)
            counted = elapsed
        else:
            e, c = _day_units(policy, deadline, submitted)
            elapsed, counted = Decimal(e), Decimal(c)
        unit_word = "working day" if policy.day_counting == "working" else "day"

    if policy.rounding == "ceil":
        notes.append(f"Partial {policy.unit}s count as a full {policy.unit}: {_fmt_num(elapsed)} late {policy.unit}(s).")
    else:
        notes.append(f"Lateness is prorated: {_fmt_num(elapsed)} {policy.unit}(s).")
    if policy.day_counting == "working" and counted != elapsed:
        notes.append(f"Weekends and holidays are excluded: {_fmt_num(counted)} {unit_word}(s) count.")

    per_unit = policy.penalty_rate if policy.penalty_mode == "absolute" else policy.max_marks * policy.penalty_rate / 100
    raw = counted * per_unit
    penalty = raw
    rate_text = (f"{_fmt_num(policy.penalty_rate)} mark(s)" if policy.penalty_mode == "absolute"
                 else f"{_fmt_num(policy.penalty_rate)}% of {_fmt_num(policy.max_marks)} = {_fmt_num(per_unit)} mark(s)")
    notes.append(f"Penalty rate: {rate_text} per {unit_word}. {_fmt_num(counted)} x {_fmt_num(per_unit)} = {_fmt_num(raw)}.")
    if policy.max_penalty is not None and raw > policy.max_penalty:
        penalty = policy.max_penalty
        notes.append(f"Capped at the maximum penalty of {_fmt_num(policy.max_penalty)} mark(s).")
    penalty = q(penalty)

    if exempt:
        notes.append(f"Penalty waived by exemption{': ' + exempt_reason if exempt_reason else ''}.")
        penalty = Decimal("0.00")

    return Evaluation("late", True, deadline, submitted, late_seconds, q(elapsed), q(counted), penalty, exempt, tuple(notes))


def final_marks(policy: LatePolicy, awarded: Decimal, evaluation: Evaluation) -> tuple[Decimal, tuple[str, ...]]:
    """Apply the evaluation's penalty to awarded marks, honouring the floor."""
    if awarded < 0 or awarded > policy.max_marks:
        raise ValueError("awarded marks must be between 0 and max_marks")
    if not evaluation.accepted:
        return Decimal("0.00"), ("Submission was not accepted, so no marks are awarded.",)
    notes: list[str] = []
    floor = min(awarded, policy.min_marks)
    result = max(floor, awarded - evaluation.penalty)
    applied = awarded - result
    if evaluation.penalty > 0:
        notes.append(f"Awarded {_fmt_num(awarded)} - penalty {_fmt_num(evaluation.penalty)}.")
        if applied < evaluation.penalty:
            notes.append(f"Marks cannot drop below the floor of {_fmt_num(floor)}, so only {_fmt_num(applied)} was deducted.")
    notes.append(f"Final: {_fmt_num(result)} / {_fmt_num(policy.max_marks)}.")
    return q(result), tuple(notes)


def _local(dt: datetime, tz: str) -> str:
    return dt.astimezone(ZoneInfo(tz)).strftime("%d %b %Y, %I:%M %p %Z")
