# ACADEMIA 360

Assignment platform where every submission is provable and every deduction is explained.
FastAPI + SQLAlchemy backend, React + TypeScript + Tailwind frontend.

## Run it on Windows (PowerShell, VS Code terminal)

Needs Python 3.12+ and Node 20+.

```powershell
# 1. Backend
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
Copy-Item .env.example .env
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
Demo logins (password `demo1234`): teacher `meera@demo.edu`, student `arjun@demo.edu`.

To run everything from one server, run `npm run build` in `frontend/`. FastAPI then serves the built app at http://localhost:8000.

If PowerShell blocks `Activate.ps1`, run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` once.

## Browser-only demo build

`frontend/src/demo/` holds an in-browser copy of the backend logic and the seeded demo data. It's used for the shareable demo link.

```powershell
cd frontend
$env:VITE_DEMO="1"; npm run build -- --outDir dist-demo
```

## Tests

```powershell
cd backend
pip install -r requirements-dev.txt
python -m pytest -q
```

There are 39 tests. They cover the FairDeadline engine (unit tests plus 600 randomized property checks), the full API workflow, file validation, permissions, tampering detection and the regressions found during the live demo.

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
  services/gradesense.py     Gemini rubric suggestions (needs GEMINI_API_KEY)
  modules/*.py               API routers
frontend/src/
  pages/                     Dashboard, Classes, Assignment, AssignmentForm, Grading, Other, Public
  components/                Layout, Receipt, Countdown, Copilot, UI kit
```

## Feature status

| Feature | Status |
| --- | --- |
| Accounts, roles (student, teacher, TA), personal workspaces | Tested |
| Classes, join codes, CSV roster import with auto-join invites | Tested |
| Assignments with full late policy (grace, rate, % or marks, day or hour, working days, holidays, cap, floor, hard cutoff, open time) | Tested |
| Live penalty preview in the assignment builder | Tested |
| Uploads with content checks (empty, corrupt, mismatched, encrypted PDF), versions, duplicate-retry safety | Tested |
| Receipts: SHA-256, server time, HMAC signature, PDF, public verification, file match check | Tested |
| Extensions, exemptions, teacher grants, automatic recalculation | Tested |
| Policy changes require a reason and notify students | Tested |
| Rubric grading, penalty override with reason, draft and release, re-evaluation requests | Tested |
| Resubmission locked after marks are released | Tested |
| Hash-chained audit log with tamper detection | Tested |
| Closure workbook (xlsx), CSV, bulk ZIP with manifest | Tested |
| Assignment DNA similarity with evidence passages | Implemented, basic |
| Class insights and support signal with reasons | Implemented |
| Student dashboard, score trend, what-if simulator | Implemented |
| Assignment Copilot (records-based) | Implemented |
| In-app notifications, announcements, Q&A threads | Implemented |
| GradeSense AI marking: typed, PDF, Word, scanned and handwritten pages; Grade all with AI as reviewable drafts | Implemented; request and parsing tested with mocks, not yet against a live API key |
| Four themes with a first-visit picker | Implemented |
| Email notifications, Alembic migrations, code sandbox, OCR, portfolio, institution admin, billing | Planned |

## Before production

- Set a strong `SECRET_KEY` and use PostgreSQL. The current setup creates tables at startup; add Alembic migrations before the schema changes again.
- Move file storage to S3-compatible storage with pre-signed URLs, and add malware scanning.
- Store tokens in httpOnly cookies instead of localStorage, and add rate limiting on login and uploads.
- Use an always-on backend instance. A cold start near a deadline causes disputes.
