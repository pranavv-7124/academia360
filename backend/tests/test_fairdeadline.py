from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from zoneinfo import ZoneInfo

import pytest
try:
    from hypothesis import given, settings
    from hypothesis import strategies as st
except ImportError:  # e.g. Windows Smart App Control blocking hypothesis's native module
    given = settings = st = None

from app.services.fairdeadline import LatePolicy, evaluate, final_marks

IST = ZoneInfo("Asia/Kolkata")
D = Decimal


def spec_policy(**kw):
    # The example from the product spec: 20 marks, Dec 10 11:59 PM, 1 mark/day,
    # 15 min grace, max penalty 10, min marks 0.
    base = dict(
        max_marks=D(20),
        deadline=datetime(2026, 12, 10, 23, 59, tzinfo=IST),
        timezone="Asia/Kolkata",
        grace_minutes=15,
        penalty_rate=D(1),
        max_penalty=D(10),
    )
    base.update(kw)
    return LatePolicy(**base)


def at(*args):
    return datetime(*args, tzinfo=IST)


def test_on_time_exactly_at_deadline():
    e = evaluate(spec_policy(), at(2026, 12, 10, 23, 59, 0))
    assert e.status == "on_time" and e.penalty == 0


def test_one_second_late_is_within_grace():
    e = evaluate(spec_policy(), at(2026, 12, 10, 23, 59, 1))
    assert e.status == "within_grace" and e.penalty == 0


def test_grace_boundary_inclusive():
    assert evaluate(spec_policy(), at(2026, 12, 11, 0, 14, 0)).status == "within_grace"
    e = evaluate(spec_policy(), at(2026, 12, 11, 0, 14, 1))
    assert e.status == "late" and e.penalty == D(1)


def test_spec_example_three_days_late():
    e = evaluate(spec_policy(), at(2026, 12, 13, 10, 0))
    assert e.counted_units == 3 and e.penalty == D(3)
    final, _ = final_marks(spec_policy(), D(17), e)
    assert final == D(14)


def test_max_penalty_cap():
    e = evaluate(spec_policy(), at(2026, 12, 30, 10, 0))
    assert e.penalty == D(10)


def test_floor_never_raises_and_never_goes_below():
    p = spec_policy(min_marks=D(5))
    e = evaluate(p, at(2026, 12, 20, 10, 0))  # 10 marks penalty
    assert final_marks(p, D(12), e)[0] == D(5)
    assert final_marks(p, D(3), e)[0] == D(3)  # floor never raises earned marks


def test_percent_mode():
    p = spec_policy(penalty_mode="percent", penalty_rate=D(10), max_penalty=None)
    e = evaluate(p, at(2026, 12, 12, 10, 0))  # 2 days
    assert e.penalty == D(4)


def test_hourly_ceil_and_exact():
    p = spec_policy(unit="hour", penalty_rate=D("0.5"), grace_minutes=0, max_penalty=None)
    e = evaluate(p, at(2026, 12, 11, 1, 0))  # 61 minutes late
    assert e.counted_units == 2 and e.penalty == D(1)
    p2 = spec_policy(unit="hour", penalty_rate=D(1), grace_minutes=0, max_penalty=None, rounding="exact")
    e2 = evaluate(p2, at(2026, 12, 11, 1, 29))  # 90 min
    assert e2.penalty == D("1.50")


def test_working_days_skip_sunday_and_holiday():
    # Deadline Saturday 5 PM; Sunday is weekend, Monday is a holiday.
    p = LatePolicy(max_marks=D(20), deadline=at(2026, 12, 12, 17, 0), penalty_rate=D(1),
                   day_counting="working", holidays=frozenset({date(2026, 12, 14)}))
    e = evaluate(p, at(2026, 12, 15, 9, 0))  # Tuesday morning
    # periods end Sun 5PM (weekend), Mon 5PM (holiday), Tue 5PM (counts)
    assert e.elapsed_units == 3 and e.counted_units == 1 and e.penalty == D(1)


def test_hard_cutoff_rejects():
    p = spec_policy(hard_cutoff=at(2026, 12, 12, 23, 59))
    assert evaluate(p, at(2026, 12, 12, 23, 59)).accepted
    e = evaluate(p, at(2026, 12, 13, 0, 0))
    assert e.status == "rejected" and not e.accepted
    assert final_marks(p, D(20), e)[0] == 0


def test_extension_moves_deadline_and_cutoff():
    p = spec_policy(hard_cutoff=at(2026, 12, 11, 23, 59))
    e = evaluate(p, at(2026, 12, 14, 12, 0), extended_deadline=at(2026, 12, 15, 23, 59))
    assert e.status == "on_time"


def test_exemption_waives_penalty_but_keeps_status():
    e = evaluate(spec_policy(), at(2026, 12, 13, 10, 0), exempt=True, exempt_reason="Medical")
    assert e.status == "late" and e.penalty == 0 and any("Medical" in n for n in e.explanation)


def test_dst_wall_clock_days():
    ny = ZoneInfo("America/New_York")
    # DST ends 1 Nov 2026 in the US; a day late must still be 11:59 PM local next day
    p = LatePolicy(max_marks=D(10), deadline=datetime(2026, 10, 31, 23, 59, tzinfo=ny),
                   timezone="America/New_York", penalty_rate=D(1))
    assert evaluate(p, datetime(2026, 11, 1, 23, 59, tzinfo=ny)).counted_units == 1
    assert evaluate(p, datetime(2026, 11, 2, 0, 0, tzinfo=ny)).counted_units == 2


def test_naive_datetime_rejected():
    with pytest.raises(ValueError):
        evaluate(spec_policy(), datetime(2026, 12, 11))


def test_invalid_policies():
    for bad in [dict(max_marks=D(0)), dict(min_marks=D(30)), dict(unit="hour", day_counting="working"),
                dict(penalty_mode="percent", penalty_rate=D(150)), dict(timezone="Mars/Base")]:
        with pytest.raises(Exception):
            evaluate(spec_policy(**bad), at(2026, 12, 11, 10, 0))


# ---------- property-based tests ----------
if st is None:
    @pytest.mark.skip(reason="hypothesis can't load on this machine")
    def test_properties():
        pass
else:
    offsets = st.integers(min_value=-5 * 86400, max_value=60 * 86400)
    policies = st.builds(
        lambda rate, cap, grace, mode, unit, floor: spec_policy(
            penalty_rate=D(rate), max_penalty=None if cap is None else D(cap), grace_minutes=grace,
            penalty_mode=mode, unit=unit, min_marks=D(floor)),
        rate=st.integers(0, 20), cap=st.one_of(st.none(), st.integers(0, 20)), grace=st.integers(0, 120),
        mode=st.sampled_from(["absolute", "percent"]), unit=st.sampled_from(["day", "hour"]), floor=st.integers(0, 20),
    )


    @settings(max_examples=400, deadline=None)
    @given(policies, offsets, st.integers(0, 20))
    def test_properties(policy, offset, awarded):
        t = policy.deadline + timedelta(seconds=offset)
        e = evaluate(policy, t)
        # determinism
        assert e == evaluate(policy, t)
        # never negative, respects cap
        assert e.penalty >= 0
        if policy.max_penalty is not None:
            assert e.penalty <= policy.max_penalty
        # on time / grace => no penalty
        if offset <= policy.grace_minutes * 60:
            assert e.penalty == 0 and e.status in ("on_time", "within_grace")
        final, _ = final_marks(policy, D(awarded), e)
        assert 0 <= final <= D(awarded)
        assert final >= min(D(awarded), policy.min_marks)


    @settings(max_examples=200, deadline=None)
    @given(policies, st.integers(0, 30 * 86400), st.integers(1, 86400))
    def test_later_is_never_cheaper(policy, offset, delta):
        a = evaluate(policy, policy.deadline + timedelta(seconds=offset))
        b = evaluate(policy, policy.deadline + timedelta(seconds=offset + delta))
        assert b.penalty >= a.penalty
