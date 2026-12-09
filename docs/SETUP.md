# Setup and development

## Quick start in VS Code (Windows)

Needs Python 3.11+, Node 20+ and Git. Open the project folder in VS Code, then run these from **Terminal > Run Task**:

1. **1. Set up everything (first time)**: Python environment, PyTorch (GPU build if you have an NVIDIA card), app libraries, Tesseract OCR, face models and demo data.
2. **2. Train marking model**: downloads the datasets and trains the local marking model. See [MARKING_MODEL.md](MARKING_MODEL.md).
3. **3. Run the app**: backend on port 8000 and frontend on port 5173. Open http://localhost:5173.

**Calibrate face matching** (optional, a few minutes) scores cross-age face pairs from CALFW and AgeDB-30, with one photo of each pair made to look like a printed ID photo, and writes the sign-up face thresholds to `backend/models/face_policy.json` and a report to `ml/reports/faces.md`. It refuses to write thresholds that would let strangers through more than 0.5% of the time. The committed thresholds (accept 0.401, accept with matching card details 0.31, refuse below 0.10) come from a 6,000-pair run.

**Run all tests** runs the backend and model tests. The *Run and Debug* panel has debugger setups for the backend and for training.

## Run it by hand on Windows (PowerShell)

Needs Python 3.12+ and Node 20+.

```powershell
# 1. Backend
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
Copy-Item .env.example .env
python -m app.services.faces --download   # face models (about 40 MB, once)
python seed_demo.py                 # optional demo data
uvicorn app.main:app --reload --port 8000
```

```powershell
# 2. Frontend (second terminal)
cd frontend
npm install
npm run dev
```

Open http://localhost:5173.
Demo logins (password `demo1234`): admin `admin@demo.edu`, teacher `meera@demo.edu`, student `arjun@demo.edu`.

If you ran an older version, delete `academia360.db` and `storage/` first: the account tables changed.

### Accounts and verification

There is no open sign-up. To start a real college:

```powershell
python -m app.cli create-admin --email registrar@yourcollege.edu --name "Registrar" --college "Your College Name as printed on ID cards"
```

Or set `ADMIN_EMAIL`, `ADMIN_PASSWORD` and `INSTITUTION_NAME` in `.env`; the admin is created at startup.

- Students sign up at `/signup` with their ID card and a live photo. Reading the card needs an AI key (`GEMINI_API_KEY`, or `AI_PROVIDER=anthropic` with `ANTHROPIC_API_KEY`). Without one, sign-ups go to the admin's review queue instead of being approved automatically.
- Students are approved automatically when every check passes. A looser face match (an older card photo) is accepted when the card's ID number, name and college match and the live check passed. Unclear photos get a retake with tips; after three retakes, a matching-face warning against another account, or no camera, the sign-up goes to the admin. Colleges can switch automatic approval off in Settings.
- Teachers join through an invite link the admin creates, or request access at `/signup/teacher` for the admin to approve.
- The live camera needs HTTPS (or localhost).

To run everything from one server, run `npm run build` in `frontend/`. FastAPI then serves the built app at http://localhost:8000.

If PowerShell blocks `Activate.ps1`, run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` once.

## Browser-only demo build

`frontend/src/demo/` holds an in-browser copy of the backend logic and the seeded demo data, so the whole app can run as static files with no server.

```powershell
cd frontend
$env:VITE_DEMO="1"; npm run build -- --outDir dist-demo
```

To refresh the demo's starting data after changing the seed: `python seed_demo.py` then `python export_demo.py` (in `backend/`).

## Tests

```powershell
cd backend
pip install -r requirements-dev.txt
python -m pytest -q
```

To run the same suite against PostgreSQL (it wipes the database you point it at):

```powershell
$env:TEST_DATABASE_URL="postgresql+psycopg://user:pass@localhost/a360_test"; python -m pytest -q
```

There are 66 tests, and they pass on both SQLite and PostgreSQL 16. They cover the FairDeadline engine (unit tests plus 600 randomized property checks), the full API workflow, file validation, permissions, tampering detection and regression cases.

## Project layout

```
backend/app/
  services/fairdeadline.py   Pure penalty engine: no DB, no clock, deterministic
  services/assess.py         Applies the engine to stored records (always recalculated)
  services/audit.py          Hash-chained trust ledger
  services/files.py          Content-based file validation and text extraction
  services/receipts.py       Receipt IDs, HMAC signatures, PDF receipts
  services/similarity.py     Assignment DNA (shingle/Jaccard similarity with evidence)
  services/analytics.py      Class analytics and the explainable support signal
  services/copilot.py        Records-based Q&A (no LLM)
  services/gradesense.py     AI rubric marking for text, PDF, Word and scanned pages
  services/identity.py       ID card reading and matching, face checks, duplicate detection
  services/faces.py          YuNet face detection and SFace face matching (OpenCV)
  modules/admin.py           Verification queue, staff invites, records, college settings
  modules/study.py           Materials and topics, To-do, calendar and .ics feed, focus sessions, data export
  modules/*.py               API routers
backend/migrations/          Alembic migrations (schema history)
frontend/src/
  pages/                     Dashboard, Classes, Assignment, AssignmentForm, Grading, Study (To-do, Calendar, Focus), Admin, Signup, Other, Public
  components/                Layout, Receipt, Countdown, Copilot, UI kit
```

## Database migrations

Schema changes are tracked with Alembic in `backend/migrations/`.

```powershell
cd backend
alembic upgrade head                                  # bring a database up to date
alembic revision --autogenerate -m "what changed"     # after editing app/models.py
```

For local development the app still creates missing tables at startup (`AUTO_CREATE_TABLES=true`, the default). In production set `AUTO_CREATE_TABLES=false` and run `alembic upgrade head` on deploy (the Docker image does this). A database that was created by the app before migrations existed can be adopted with `alembic stamp head`.

## Run with Docker and PostgreSQL

```powershell
copy backend\.env.example .env      # set SECRET_KEY, ADMIN_EMAIL, ADMIN_PASSWORD, INSTITUTION_NAME, an AI key
docker compose up --build
```

This starts PostgreSQL 16 and Academia 360 on http://localhost:8000. The image builds the web app, downloads the face models, runs migrations, then serves with several workers (`WORKERS`, default 2). Uploaded files live in the `storage` volume.

## Before production

- Set a strong `SECRET_KEY`, use PostgreSQL, and run behind HTTPS (the live camera check needs it).
- Move file storage to S3-compatible storage with pre-signed URLs, and add malware scanning.
- Store tokens in httpOnly cookies instead of localStorage, and add rate limiting on login and uploads.
- Send email for invites, reminders and verification decisions (today the admin shares invite links by hand).
- Run heavy work (AI marking, face checks, similarity) in a background queue once a college has thousands of students.
- Use an always-on backend instance. A cold start near a deadline causes disputes.
- Publish the in-app privacy page (`/privacy`) alongside your college's own notice, and agree retention periods with the college.
