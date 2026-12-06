<div align="center">

<img src="frontend/public/favicon.svg" width="64" alt="Academia 360 logo" />

# Academia 360

**Every submission proven. Every deduction explained.**

An assignment platform for colleges that settles the two arguments every teacher knows:
*"I did submit it on time"* and *"why did I lose these marks?"*

![Python](https://img.shields.io/badge/Python-3.12-3776AB?logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-009688?logo=fastapi&logoColor=white)
![React](https://img.shields.io/badge/React_19-20232A?logo=react&logoColor=61DAFB)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![Tailwind CSS](https://img.shields.io/badge/Tailwind_v4-06B6D4?logo=tailwindcss&logoColor=white)
![Tests](https://img.shields.io/badge/tests-39_passing-2ea44f)

<img src="docs/screenshots/landing.png" alt="Academia 360 landing page" width="900" />

</div>

---

## The problem

Most college assignments still run on email, Google Forms and WhatsApp groups. That causes the same problems every semester:

- Students say they submitted on time, and there is no proof either way.
- Late penalties are applied by hand, inconsistently, and nobody can explain the number.
- Grades get changed quietly, with no record of who changed what.
- Teachers spend whole weekends marking work that follows the same rubric.

Academia 360 replaces that with one system where the timing of every upload is provable, the penalty rules are applied the same way for everyone, and every change leaves a trace.

## Highlights

### 🧾 Signed submission receipts
Every upload gets a receipt ID, a SHA-256 fingerprint of the file and the server's own timestamp, all signed with an HMAC. Students can download the receipt as a PDF, and anyone can check it on a public verification page, including whether a file matches the one that was submitted.

### ⚖️ FairDeadline: late penalties as code
Teachers set the policy once: grace period, rate per day or hour, percentage or marks, working days only, holidays, a cap, a minimum score and a hard cutoff. A pure, deterministic engine applies it the same way to every student and writes out the arithmetic in plain words, such as *"29 hours late, partial days count as full days: 2 days × 1 mark = 2. 17 awarded becomes 15."* Extensions and exemptions recalculate everything automatically.

<img src="docs/screenshots/assignment.png" alt="Assignment overview with on-time, late and missing counts" width="900" />

### ✨ GradeSense: AI-assisted marking
GradeSense reads typed text, PDFs and Word files, and renders scanned or handwritten pages as images so they can be read too. It scores each rubric criterion, quotes the lines from the student's work that justify the score, lists what's missing and drafts feedback. It also reports legibility and confidence. Quotes are checked against the submission so nothing is invented.

Marks are always saved as **drafts**. A teacher reviews them and releases them, and students are told when AI assisted. With **Grade all with AI**, a whole class can be marked in one pass.

<img src="docs/screenshots/ai-marking.png" alt="GradeSense rubric scores with evidence quotes beside the student's submission" width="900" />

### 🔗 Trust ledger
Every submission, grade, override, extension and policy change is written to a hash-chained audit log. Each entry includes the fingerprint of the one before it, so a quiet edit to any past entry breaks the chain and shows up immediately.

<img src="docs/screenshots/trust-ledger.png" alt="Trust ledger showing an intact hash chain" width="900" />

### 📊 Insights teachers can act on
Each class has submission-rate, punctuality and grading-backlog numbers, and a chart of on-time, late and missing work per assignment. The support signal flags students who may need help, and always shows the reasons behind the flag.

<img src="docs/screenshots/class-insights.png" alt="Class insights with submission timing chart" width="900" />

### 🎨 Four themes
Classic, Midnight, Aurora and Graphite. Users choose one on their first visit, with a live preview, and can switch any time.

<img src="docs/screenshots/themes.png" alt="Theme picker with four themes" width="900" />

## Everything else it does

| For teachers | For students |
| --- | --- |
| Classes with join codes and CSV roster import | Join with a class code |
| Assignment builder with a live penalty preview | Live deadline countdown that also shows the grace period |
| Rubrics, drafts, release, penalty override with a reason | Versioned uploads that are safe to retry |
| Extension and exemption requests in one inbox | Request an extension or a re-evaluation |
| Similarity check that shows the matching passages | What-if simulator and score trend |
| Closure report (xlsx), CSV export, ZIP of all files | Downloadable PDF receipts |
| Ask-about-your-classes assistant built on the class records | Announcements, Q&A threads, notifications |

Uploads are checked by content, not just by extension: empty, corrupt, mismatched and password-protected files are caught before they count as submitted. Once marks are released, resubmission is locked.

## Architecture

```mermaid
flowchart LR
  UI["React 19 + TypeScript<br/>Tailwind v4, React Query"] -->|REST / JSON| API["FastAPI"]
  API --> FD["FairDeadline engine<br/>(pure, deterministic)"]
  API --> RC["Receipts<br/>SHA-256 + HMAC + PDF"]
  API --> AU["Trust ledger<br/>hash-chained audit log"]
  API --> GS["GradeSense<br/>AI rubric marking"]
  API --> DB[("SQLAlchemy<br/>SQLite / PostgreSQL")]
  API --> FS[("File storage")]
```

- **Penalty logic is a pure function.** The engine has no database and no clock, so results can be reproduced and tested in isolation. Results are always recalculated from stored records, never cached.
- **Times are stored in UTC** and evaluated in each assignment's own timezone, so "days late" means calendar days where the class actually is.
- **The frontend can run with no server.** A browser build carries a TypeScript port of the backend logic, so the full product can be demoed from static files.

## Quality

There are 39 automated tests. The FairDeadline engine is covered by unit tests plus 600 randomized property checks: results are deterministic, penalties never go negative or exceed the cap, final marks never drop below the floor, and submitting later never costs less. Other tests cover the complete API workflow, permissions, file validation, receipt verification and tamper detection on the audit log.

## Tech stack

**Backend:** Python 3.12, FastAPI, SQLAlchemy 2, Pydantic, JWT auth, bcrypt, ReportLab, pytest and Hypothesis
**Frontend:** React 19, TypeScript, Vite, Tailwind CSS v4, TanStack Query, Framer Motion, Recharts, pdf.js
**AI:** Google Gemini by default, with Anthropic models also supported, set in configuration

## Roadmap

- Email notifications and Alembic migrations
- Code assignments with a sandboxed test runner
- Institution admin, departments and SSO
- Student portfolios across semesters

## Getting started

Setup, tests and the project layout are in **[docs/SETUP.md](docs/SETUP.md)**.

---

<div align="center">
Built by <a href="https://github.com/pranavv-7124">Pranav</a>
</div>
