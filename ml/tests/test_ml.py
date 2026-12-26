"""Checks for the marking pipeline that run offline in a few seconds."""
import io

import numpy as np
import pytest

from gradesense_ml import data as D
from gradesense_ml import features as F
from gradesense_ml.policy import HARSH_TARGET, Policy, fit, metrics, qwk, round_marks


def test_starter_set_and_split_keep_questions_apart():
    df = D.load_starter()
    assert len(df) >= 50 and df["score"].between(0, 1).all()
    parts = D.split(df)
    assert not set(parts["train"]["group"]) & set(parts["test"]["group"])
    assert sum(len(p) for p in parts.values()) == len(df)


def test_features_reward_coverage_not_restating_the_question():
    q = "What is a deadlock?"
    ref = "Processes wait forever for resources held by each other; needs mutual exclusion, hold and wait, no preemption and circular wait."
    good = F.featurise(q, ref, "Each process waits for a resource another holds. Mutual exclusion, hold and wait, no preemption, circular wait.")
    restated = F.featurise(q, ref, "A deadlock is a deadlock.")
    i = F.FEATURE_NAMES.index("keyword_coverage_idf")
    assert good[i] > 0.6 > restated[i]
    assert F.stem("normalisation") == F.stem("normalisations")


def test_metrics_and_kappa():
    gold = np.array([0, 0.25, 0.5, 0.75, 1.0])
    assert qwk(np.rint(gold * 4).astype(int), np.rint(gold * 4).astype(int), 5) == pytest.approx(1.0)
    m = metrics(gold - 0.3, gold)
    assert m["harsh_rate"] == 1.0 and m["bias"] == pytest.approx(-0.3)


def test_policy_limits_harsh_marking_and_styles_are_ordered():
    rng = np.random.default_rng(0)
    gold = rng.uniform(0, 1, 4000)
    unc = rng.uniform(0.02, 0.3, 4000)
    raw = np.clip(gold - 0.12 + rng.normal(0, 1, 4000) * unc, 0, 1)  # a slightly harsh, noisy model
    assert metrics(raw, gold)["harsh_rate"] > 0.12
    pol, rep = fit(raw[:2000], unc[:2000], gold[:2000])
    test = {s: metrics(pol.apply(raw[2000:], unc[2000:], s), gold[2000:]) for s in HARSH_TARGET}
    assert test["moderate"]["harsh_rate"] <= HARSH_TARGET["moderate"] + 0.02
    assert test["lenient"]["harsh_rate"] <= test["moderate"]["harsh_rate"] <= test["strict"]["harsh_rate"]
    assert test["moderate"]["mae"] < 0.2  # leaning up must not turn into giving everyone full marks
    p2 = Policy(**{k: getattr(pol, k) for k in ("iso_x", "iso_y", "styles")})
    assert np.allclose(p2.apply([0.4], [0.1]), pol.apply([0.4], [0.1]))


def test_rounding_gives_benefit_of_the_doubt():
    assert round_marks(0.61, 5, "moderate") == 3.5
    assert round_marks(0.61, 5, "strict") == 3.0
    assert round_marks(1.2, 5) == 5.0 and round_marks(-1, 5) == 0.0


def test_train_offline_and_grade(tmp_path):
    from gradesense_ml.grader import LocalGrader, passages
    from gradesense_ml.train import main

    assert main(["--offline", "--cross", "off", "--out", str(tmp_path / "m"), "--reports", str(tmp_path / "r")]) == 0
    assert (tmp_path / "r" / "report.md").read_text().startswith("# Marking model report")
    g = LocalGrader(tmp_path / "m")
    crit = [{"id": "a", "title": "Definition", "max_marks": 4,
             "model_answer": "A stack is last in first out; push and pop happen at the top. A queue is first in first out."}]
    good = g.grade("Stacks and queues", "", crit, "A stack is LIFO: we push and pop at the top. A queue is FIFO, insert at rear, delete at front.")
    bad = g.grade("Stacks and queues", "", crit, "I like programming in Python because it is easy.")
    assert good["criteria"][0]["score"] > bad["criteria"][0]["score"]
    assert good["criteria"][0]["evidence"][0] in "A stack is LIFO: we push and pop at the top. A queue is FIFO, insert at rear, delete at front."
    unsure = g.grade("Stacks and queues", "", crit, "A stack is LIFO: we push and pop at the top.", reading_confidence=0.3)
    sure = g.grade("Stacks and queues", "", crit, "A stack is LIFO: we push and pop at the top.", reading_confidence=1.0)
    assert unsure["criteria"][0]["score"] >= sure["criteria"][0]["score"]  # hard-to-read pages never cost marks
    assert passages("") == []
    off = g.grade("Stacks and queues", "", crit, "I enjoyed the cricket match on Sunday with my friends.")["criteria"][0]
    assert off["off_topic"] and off["score"] == 0 and "doesn't seem to address" in off["reasoning"]
    assert not good["criteria"][0]["off_topic"]

    # A rubric with bare labels and a code answer, like a SQL lab: the label isn't treated as ideas to find
    sql = ("SELECT d.name, COUNT(*) AS total FROM employee e JOIN dept d ON d.id = e.dept_id\n"
           "GROUP BY d.name HAVING COUNT(*) > 5;\n-- query 2: average salary per department\n"
           "SELECT d.name, AVG(e.salary) FROM employee e JOIN dept d ON d.id = e.dept_id GROUP BY d.name;")
    labels = [{"id": "c", "title": "Correctness", "max_marks": 12}, {"id": "q", "title": "Query quality", "max_marks": 5}]
    brief = "Write SQL queries using joins, group by and aggregate functions on the employee and dept tables."
    lab = g.grade("SQL Lab 3: Joins and Aggregates", brief, labels, sql)
    for c in lab["criteria"]:
        assert not c["off_topic"] and c["score"] > 0 and c["rough"] and c["needs_check"] and not c["missing"]
        assert "rough guide" in c["reasoning"]
    assert "quality in more detail" not in lab["feedback"] and "explain" not in lab["feedback"]
    junk = g.grade("SQL Lab 3: Joins and Aggregates", brief, labels, "I enjoyed the cricket match on Sunday with my friends.")
    assert all(c["off_topic"] and c["score"] == 0 for c in junk["criteria"])


def _page_image(text_lines, angle=2.0):
    from PIL import Image, ImageDraw, ImageFilter, ImageFont

    img = Image.new("L", (1700, 900), 235)
    d = ImageDraw.Draw(img)
    try:
        font = ImageFont.truetype("DejaVuSans.ttf", 40)
    except OSError:
        font = ImageFont.load_default(size=40)
    for i, line in enumerate(text_lines):
        d.text((90, 90 + i * 80), line, fill=25, font=font)
    img = img.rotate(angle, expand=False, fillcolor=235).filter(ImageFilter.GaussianBlur(0.8))
    arr = np.array(img).astype(np.int16) + np.random.default_rng(1).normal(0, 12, (900, 1700)).astype(np.int16)
    return np.clip(arr, 0, 255).astype(np.uint8)


def test_scanned_pdf_is_cleaned_and_read():
    import shutil

    if not shutil.which("tesseract"):
        pytest.skip("Tesseract OCR is not installed")
    import fitz
    from PIL import Image

    from gradesense_ml import reader

    lines = ["Normalisation removes redundancy from tables.", "It avoids insert, update and delete anomalies.",
             "Third normal form removes transitive dependencies."]
    buf = io.BytesIO()
    Image.fromarray(_page_image(lines)).save(buf, format="PNG")
    pdf = fitz.open()
    page = pdf.new_page(width=850, height=450)
    page.insert_image(page.rect, stream=buf.getvalue())
    doc = reader.read(pdf.tobytes(), "scan.pdf")
    assert doc.pages[0].method == "ocr"
    words = set(F.raw_words(doc.text))
    for w in ("normalisation", "redundancy", "anomalies", "transitive", "dependencies"):
        assert w in words, doc.text
    assert doc.legibility in ("clear handwriting", "hard to read", "unreadable") or doc.confidence > 0.5


def test_typed_pdf_and_word_files():
    import docx
    import fitz

    from gradesense_ml import reader

    pdf = fitz.open()
    page = pdf.new_page()
    page.insert_text((72, 72), "A process has its own address space while threads share memory inside the process and are cheaper.")
    page.insert_text((72, 92), "Each thread keeps its own stack and registers; switching threads is faster than switching processes.")
    doc = reader.read(pdf.tobytes(), "answer.pdf")
    assert doc.pages[0].method == "text" and doc.legibility == "typed" and "address space" in doc.text
    d = docx.Document()
    d.add_paragraph("Stack is LIFO.")
    t = d.add_table(rows=1, cols=2)
    t.rows[0].cells[0].text, t.rows[0].cells[1].text = "Queue", "FIFO"
    buf = io.BytesIO()
    d.save(buf)
    w = reader.read(buf.getvalue(), "a.docx")
    assert "Stack is LIFO." in w.text and "Queue | FIFO" in w.text


def test_line_segmentation_finds_lines():
    from gradesense_ml.reader import preprocess, text_lines

    lines = text_lines(preprocess(_page_image(["first line of text", "second line", "third"], angle=0)))
    assert len(lines) == 3


def test_asag2024_reads_only_the_split_files(tmp_path, monkeypatch):
    import pandas as pd
    import huggingface_hub
    files = {}
    for i, name in enumerate(("train.parquet", "validation.parquet", "test.parquet")):
        df = pd.DataFrame({"question": [f"Q{i}?"], "provided_answer": [f"answer {i}"], "reference_answer": ["ref"],
                           "normalized_grade": [0.5], "data_source": ["SAF"], "grade": [5.0], "__index_level_0__": [i]})
        if i == 1:
            df["index"] = [9]  # the extra column that broke the standard loader
        files[name] = tmp_path / name
        df.to_parquet(files[name])
    seen = []
    monkeypatch.setattr(huggingface_hub, "hf_hub_download", lambda repo, name, repo_type=None: seen.append(name) or str(files[name]))
    out = D.load_asag2024()
    assert seen == ["train.parquet", "validation.parquet", "test.parquet"]
    assert len(out) == 3 and set(out["source"]) == {"asag2024/SAF"}
    assert D.has_sources(out, ["asag2024"]) and not D.has_sources(out, ["asag2024", "beetle"])
