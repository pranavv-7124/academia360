# Face matching for older ID-card photos

Pairs: calfw 3000, agedb_30 3000. One photo per pair made to look like a printed ID photo (48-72 px, JPEG 35-60, blur, fading, tint).

## Before and after

| | Real students accepted on face alone | Accepted with matching card details | Refused outright | Strangers accepted |
|---|---|---|---|---|
| Before (single read, fixed 0.363) | 72.1% | n/a | 4.6% | 0.4% |
| single read (before) | 60.9% | 85.3% | 1.4% | 0.1% |
| mirror-averaged | 60.7% | 85.9% | 1.3% | 0.1% |
| mirror + clean-up (in use) | 65.5% | 85.4% | 1.1% | 0.1% |

## Thresholds now in use

| | Value |
|---|---|
| accept | 0.401 |
| accept_with_evidence | 0.31 |
| reject | 0.1 |

Strangers in the evidence band still need this person's ID number, name and college on the card and a live head-turn, so a stolen or borrowed card is not enough. Everyone in between is asked to retake the photos, and after three tries a college admin compares them.
