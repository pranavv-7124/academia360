# The marking model

Academia 360 can suggest marks with a cloud AI (Gemini or Anthropic models), with its own model trained on your machine, or with both. This page covers the model you train yourself.

## What it does

For each rubric criterion, it compares the student's work with the teacher's model answer (or the criterion description when there isn't one) and suggests a mark, with the passage it based that on and the key ideas that were missing.

It works with every kind of submission:

| Submission | How it's read |
|---|---|
| Typed PDF | The text layer, page by page |
| Word (.docx) | Paragraphs and tables, in order |
| Scanned PDF, phone photo | Cleaned up first (noise removal, lighting correction, straightening), then read with Tesseract OCR |
| Handwriting | When Tesseract isn't confident, each text line is read with TrOCR, a transformer trained on handwriting |

Every page records how it was read and how confident the reader was. Pages that were hard to read never cost the student marks: the suggestion leans towards the student, and the teacher is told to check those pages.

## Moderate by design

A model that is right on average still under-marks some students. So the suggestion is not the raw prediction:

1. **Calibration.** Raw scores are mapped to the marks human examiners actually gave, using held-out questions.
2. **Benefit of the doubt.** The less sure the model is (its two scorers disagree, or the page was hard to read), the more the suggestion leans up.
3. **Only for answers that engage.** The lean shrinks with how many of the criterion's key ideas the answer touches. An answer that touches none of them and that the model also rates low gets no marks for that criterion, flagged for the teacher to check, so off-topic text never collects benefit-of-the-doubt marks.
4. **Marking style per assignment.** Teachers pick *Lenient*, *Moderate* (default) or *Strict*. Each one has a limit on how often the model may mark an answer more than a quarter of the marks below the human mark: 3%, 6% and 12%. The training run tunes each style to stay within its limit while keeping as close as possible to human marks.
5. **Rounding.** Lenient and moderate round up to the next half mark.
6. **Second opinion.** With an AI key as well, both mark the work. Where they disagree by more than a quarter of a criterion, the teacher is told, and in moderate and lenient marking the higher mark is suggested.
7. **Rough criteria.** A criterion with fewer than four words of description and no model answer gives the model nothing to compare against, and an answer written mostly in code says what it does in code rather than in the rubric's words. In both cases the work is compared with the assignment brief instead, the key-idea check is skipped so nothing is marked down for not repeating a label, the strict calibration is used, and the criterion is flagged to the teacher as a rough guide.

Nothing is final until the teacher saves and releases it. Students can then raise a **mark query** on specific criteria; the teacher sees the query, their own marks, the AI's first marking, an optional AI re-check that takes the student's argument into account, and the work itself, all on one screen.

## The data

| Dataset | What it is | Size |
|---|---|---|
| [ASAG2024](https://huggingface.co/datasets/Meyerger/ASAG2024) | About 19,000 graded short answers from seven datasets, including two computer-science sets | A few MB |
| [Beetle](https://huggingface.co/datasets/nkazi/Beetle) | About 5,000 graded answers on electricity and electronics | Under 1 MB |
| `ml/data/starter_cs.jsonl` | 57 computer-science answers marked by a moderate examiner; works offline | Tiny |
| [IAM handwriting lines](https://huggingface.co/datasets/Teklia/IAM-line) | About 10,000 handwritten lines, for measuring and fine-tuning the handwriting reader | About 300 MB, only with `--htr` |

Answers are split by question, so the test set only has questions the model never saw, which is the situation a teacher's new assignment is in.

## The two scorers

- **Classic scorer**: gradient-boosted trees on 16 features (key-idea coverage, overlap with the model answer, restating the question, contradiction cues). Trains in seconds on any laptop.
- **Transformer scorer**: a cross-encoder that reads the model answer and the student's answer together, so it understands paraphrase. It fine-tunes `cross-encoder/stsb-distilroberta-base` with an NVIDIA GPU, or the smaller `cross-encoder/stsb-TinyBERT-L4` on CPU.

The two are blended with a weight chosen on held-out questions.

## Train it in VS Code

1. Open the project folder in VS Code and install the recommended extensions when asked.
2. **Terminal > Run Task > 1. Set up everything (first time)**. This creates `.venv`, installs PyTorch (the CUDA build if you have an NVIDIA GPU), the app's libraries and Tesseract, and prepares the demo database.
3. **Terminal > Run Task > 2. Train marking model**. This downloads the datasets, trains both scorers, calibrates the marking styles, measures the handwriting reader, and writes:
   - `ml/models/latest/`: the model the app loads
   - `ml/reports/report.md`: how well it marks, with charts
4. **Terminal > Run Task > 3. Run the app**. The backend picks up the new model by itself; teachers see it under *Mark with AI*.

Rough training times: about 5 minutes with an NVIDIA GPU; about 25 to 40 minutes on a laptop CPU with the smaller transformer. To cap it: `scripts/train.ps1 --max-minutes 20`.

Other options:

```powershell
scripts/train.ps1 --offline --cross off   # 10-second check with the starter set, no downloads
scripts/train.ps1 --htr finetune          # also fine-tune the handwriting reader (NVIDIA GPU)
scripts/train.ps1 --epochs 3 --batch-size 32
```

## Results from a real training run

Trained on a laptop with an RTX 3050 (6 GB) in 20.5 minutes: 12,484 answers for training, 2,412 for calibration, and 2,376 answers to **questions the model never saw** for testing.

| Scorer | MAE | QWK |
|---|---|---|
| Classic (features + gradient boosting) | 0.256 | 0.420 |
| Transformer (fine-tuned cross-encoder) | **0.212** | 0.545 on dev questions |

| Marking style | MAE | Marked too low | Marked too high |
|---|---|---|---|
| Strict | 0.212 | 10.3% | 25.0% |
| **Moderate** (default) | 0.247 | **3.2%** | 38.2% |
| Lenient | 0.273 | 1.3% | 45.2% |

Moderate keeps the share of students marked well below a human examiner at 3.2%, inside its 6% limit. The price is that it leans generous more often; that is the trade-off at this accuracy, and why every suggestion is a draft the teacher reviews. Model answers from teachers, and the cloud AI as a second check, both narrow the gap.

Handwriting reader (`microsoft/trocr-base-handwritten`) on 200 IAM test lines: **5.1% character error rate, 12.1% word error rate.**

## Reading the report

| Measure | Meaning | Aim for |
|---|---|---|
| MAE | Average gap from the human mark as a fraction of the maximum (0.10 = 1 mark out of 10) | Under 0.15 |
| QWK | Agreement with human examiners beyond chance (1 is perfect) | Above 0.6 |
| Too low | Share of answers marked more than a quarter of the marks below the human mark | Within the style's limit |
| Too high | The same, above | As low as possible |

## Limits

- The public datasets are short answers. Long assignments are marked passage by passage against each criterion, which works best when teachers add model answers.
- Handwriting recognition is good on clear handwriting and weaker on rushed or very small writing; those pages are flagged for the teacher instead of being marked down.
- Diagrams are not interpreted by the local model. The cloud AI reads diagrams when a key is set.
