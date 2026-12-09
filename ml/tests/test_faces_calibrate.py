import numpy as np

from gradesense_ml import faces_calibrate as fc


def test_thresholds_follow_the_target_error_rates():
    rng = np.random.default_rng(1)
    impostor = rng.normal(0.05, 0.08, 20000)
    genuine = rng.normal(0.45, 0.12, 20000)
    t = fc.pick(genuine, impostor)
    assert abs(np.mean(impostor >= t["accept"]) - 0.001) < 0.001
    assert abs(np.mean(impostor >= t["accept_with_evidence"]) - 0.02) < 0.004
    assert t["reject"] < t["accept_with_evidence"] < t["accept"]
    r = fc.rates(genuine, impostor, t)
    assert r["genuine_refused_outright"] <= 0.011
    assert fc.safety_problem({"genuine": 20000, "impostor": 20000, "rates": r}) is None


def test_unsafe_or_tiny_samples_are_not_used():
    ok = {"impostor_accepted_face_alone": 0.001, "impostor_in_evidence_band": 0.02}
    assert "too few" in fc.safety_problem({"genuine": 40, "impostor": 40, "rates": ok})
    bad = {**ok, "impostor_accepted_face_alone": 0.05}
    assert "strangers" in fc.safety_problem({"genuine": 5000, "impostor": 5000, "rates": bad})


def test_thresholds_stay_in_sane_bounds():
    impostor = np.full(5000, 0.6)  # a broken sample: every stranger looks the same
    t = fc.pick(np.full(5000, 0.7), impostor)
    assert t["accept"] <= 0.50 and t["accept_with_evidence"] <= t["accept"] and t["reject"] < t["accept_with_evidence"]


def test_id_card_look_keeps_size_and_degrades():
    rng = np.random.default_rng(0)
    img = rng.integers(0, 255, (112, 112, 3), dtype=np.uint8)
    out = fc.id_card_look(img, rng)
    assert out.shape == img.shape and np.abs(out.astype(int) - img).mean() > 5
