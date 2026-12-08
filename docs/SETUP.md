# Setup and development

## Run it on Windows (PowerShell, VS Code terminal)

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

There are 59 tests. They cover the FairDeadline engine (unit tests plus 600 randomized property checks), the full API workflow, file validation, permissions, tampering detection and regression cases.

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
  modules/*.py               API routers
frontend/src/
  pages/                     Dashboard, Classes, Assignment, AssignmentForm, Grading, Other, Public
  components/                Layout, Receipt, Countdown, Copilot, UI kit
```

## Before production

- Set a strong `SECRET_KEY` and use PostgreSQL. The current setup creates tables at startup; add Alembic migrations before the schema changes again.
- Move file storage to S3-compatible storage with pre-signed URLs, and add malware scanning.
- Store tokens in httpOnly cookies instead of localStorage, and add rate limiting on login and uploads.
- Use an always-on backend instance. A cold start near a deadline causes disputes.
