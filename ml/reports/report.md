# Marking model report (2026.12.08-2034)

Trained on 12,484 graded answers; tested on 2,376 answers to questions the model never saw.
Hardware: GPU NVIDIA GeForce RTX 3050 6GB Laptop GPU, PyTorch 2.6.0+cu124. Took 20.5 minutes.

MAE is the average gap from the human mark as a fraction of the maximum (0.10 = 1 mark out of 10). QWK measures agreement with human examiners beyond chance (1 is perfect, above 0.6 is good). *Too low* is the share of answers marked more than a quarter of the marks below the human mark.

## Scorers
| | MAE | QWK | within 25% | too low | too high | bias |
|---|---|---|---|---|---|---|
| classic | 0.256 | 0.420 | 58% | 22.9% | 19.4% | -0.033 |
| transformer | 0.212 | 0.592 | 68% | 16.7% | 15.5% | -0.011 |
| blend | 0.212 | 0.592 | 68% | 16.7% | 15.5% | -0.011 |
| calibrated (no leaning) | 0.212 | 0.592 | 68% | 16.7% | 15.5% | -0.011 |

## Marking styles (what teachers choose per assignment)
| | MAE | QWK | within 25% | too low | too high | bias |
|---|---|---|---|---|---|---|
| Lenient | 0.273 | 0.265 | 54% | 1.3% | 45.2% | +0.240 |
| Moderate | 0.247 | 0.374 | 59% | 3.2% | 38.2% | +0.180 |
| Strict | 0.212 | 0.553 | 65% | 10.3% | 25.0% | +0.078 |

## Computer-science questions only (moderate)
| | MAE | QWK | within 25% | too low | too high | bias |
|---|---|---|---|---|---|---|
| Moderate | 0.128 | 0.230 | 87% | 0.4% | 12.7% | +0.051 |

## Data
| Source | Answers |
|---|---|
| asag2024/SciEntsBank | 10,275 |
| asag2024/Beetle | 3,897 |
| asag2024/SAF | 2,428 |
| asag2024/Mohler | 615 |
| starter_cs | 57 |

## Handwriting reader
microsoft/trocr-base-handwritten: character error rate 5.1%, word error rate 12.1% on 200 IAM test lines.

| Written | Read as |
|---|---|
| adjourned . | adjourned . |
| over a question of trade rivalry . A rich mer- | over a question of trade rivalry . A rich mer- |
| house . ' She watched him flick | House . " She watched his flick |
| tell ! | tele ! |
| drop the rank - such a mouthful ! " " You 're | drop the ranks to such a monthful ! " " You're |

## Example: a short answer marked with the saved model

| Criterion | Suggested | Why |
|---|---|---|
| Definitions | 5.0 / 5 | Covers 5 of 10 key ideas for this criterion. |
| Comparison | 4.5 / 5 | Covers 1 of 7 key ideas for this criterion. |

![calibration.png](calibration.png)
![styles.png](styles.png)
