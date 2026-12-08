"""Checks the trained marking model the way the app uses it.

1. Loads ml/models/latest through the backend's local_marker (what "Mark with AI" calls).
2. Marks a strong, a partial and an off-topic answer to the same question; the marks must be in that order.
3. Makes a noisy, tilted "scanned" page, reads it with OCR and marks it.
Prints PASS or FAIL for each step.
"""
import io
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "backend"), str(ROOT / "ml")]
os.environ.setdefault("USE_HUB_KERNELS", "0")
os.chdir(ROOT / "backend")

failures = 0


def check(ok: bool, label: str, detail: str = "") -> None:
    global failures
    failures += not ok
    print(f"{'PASS' if ok else 'FAIL'}  {label}{'  ' + detail if detail else ''}", flush=True)


from app.core.config import get_settings  # noqa: E402
from app.services import gradesense, local_marker  # noqa: E402

s = get_settings()
s.gemini_api_key = s.anthropic_api_key = None  # test the local model on its own
info = local_marker.info()
check(info is not None, "trained model found", str(get_settings().local_model_dir))
if info is None:
    sys.exit(1)
g = local_marker.grader()
check(g is not None, "model loads", g.name if g else str(local_marker.info().get("error")))
if g is None:
    sys.exit(1)
print(f"      version {info['version']}, trained on {info['answers']:,} answers, transformer: {info['transformer']}, "
      f"moderate MAE {info['mae']:.3f}, marked too low {info['harsh_rate'] * 100:.1f}%")

crit = [{"id": "c1", "title": "Definitions", "max_marks": 5,
         "model_answer": "A process is a program in execution with its own address space and resources; a thread is a unit of "
                         "execution inside a process that shares its memory but has its own stack, registers and program counter."},
        {"id": "c2", "title": "Comparison", "max_marks": 5,
         "model_answer": "Threads are cheaper to create and switch than processes; processes are isolated, so a crash in one does "
                         "not affect another, while threads of one process can corrupt each other's data."}]
answers = {
    "strong": "A process is a program in execution with its own address space, files and resources. A thread runs inside a "
              "process and shares the process memory, but every thread has its own stack, registers and program counter. "
              "Creating and switching threads is cheaper than switching processes. Processes are isolated, so if one crashes "
              "the others keep running, whereas a bug in one thread can corrupt data used by the other threads.",
    "partial": "A process is a running program. A thread is a smaller part of a process. Threads are faster.",
    "off-topic": "I enjoyed the lab session on databases and SQL joins last week.",
}
totals = {}
for name, text in answers.items():
    out = gradesense.suggest("Processes and threads", "Explain the difference between a process and a thread.", crit, text,
                             style="moderate")
    totals[name] = out["total"]
    print(f"      {name:9s}: {out['total']:>4} / 10   " + "; ".join(f"{c['title']} {c['score']}" for c in out["criteria"]))
check(totals["strong"] > totals["partial"] > totals["off-topic"], "marks rank strong > partial > off-topic")
check(totals["strong"] >= 7, "a strong answer gets most of the marks", f"{totals['strong']} / 10")
check(totals["off-topic"] <= 4, "an off-topic answer doesn't get many marks", f"{totals['off-topic']} / 10")

try:
    import fitz
    import numpy as np
    from PIL import Image, ImageDraw, ImageFilter, ImageFont

    img = Image.new("L", (1700, 700), 235)
    d = ImageDraw.Draw(img)
    try:
        font = ImageFont.truetype("arial.ttf", 40)
    except OSError:
        font = ImageFont.load_default(size=40)
    for i, line in enumerate(["A process has its own address space and resources.",
                              "Threads share the memory of their process but each",
                              "has its own stack. Switching threads is cheaper."]):
        d.text((90, 110 + i * 90), line, fill=25, font=font)
    img = img.rotate(2, fillcolor=235).filter(ImageFilter.GaussianBlur(0.8))
    arr = np.clip(np.array(img).astype(np.int16) + np.random.default_rng(1).normal(0, 12, (700, 1700)), 0, 255).astype(np.uint8)
    buf = io.BytesIO()
    Image.fromarray(arr).save(buf, format="PNG")
    pdf = fitz.open()
    pdf.new_page(width=850, height=350).insert_image(fitz.Rect(0, 0, 850, 350), stream=buf.getvalue())
    out = gradesense.suggest("Processes and threads", "", crit, "", pdf.tobytes(), "application/pdf", filename="scan.pdf")
    read = out.get("read_text", "")
    check("address space" in read.lower() and "stack" in read.lower(), "scanned page read with OCR", repr(read[:80]))
    check(out["total"] > 0, "scanned answer marked", f"{out['total']} / 10, legibility: {out.get('legibility')}")
except Exception as exc:  # Tesseract missing, etc.
    check(False, "scanned page", f"{type(exc).__name__}: {exc}")

print("\nAll checks passed." if not failures else f"\n{failures} check(s) failed.")
sys.exit(1 if failures else 0)
