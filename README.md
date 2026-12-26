<div align="center">

<img src="frontend/public/favicon.svg" width="64" alt="Academia 360 logo" />

# Academia 360

**Every piece of work leaves a trail.**

Not another class feed. Academia 360 records the life of every assignment, from the moment it's set to the final mark,
so the two arguments every teacher knows, *"I did submit it on time"* and *"why did I lose these marks?"*, are settled by the record. Only verified students and staff get in.

![Python](https://img.shields.io/badge/Python-3.12-3776AB?logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-009688?logo=fastapi&logoColor=white)
![React](https://img.shields.io/badge/React_19-20232A?logo=react&logoColor=61DAFB)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![Tailwind CSS](https://img.shields.io/badge/Tailwind_v4-06B6D4?logo=tailwindcss&logoColor=white)
![OpenCV](https://img.shields.io/badge/OpenCV-5C3EE8?logo=opencv&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-4169E1?logo=postgresql&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-2496ED?logo=docker&logoColor=white)
![Tests](https://img.shields.io/badge/tests-109_passing-2ea44f)

<img src="docs/screenshots/landing.png" alt="Landing page: the headline Every piece of work leaves a trail, beside one assignment's trail from set to answered query" width="900" />

</div>

---

## The problem

Most college assignments still run on email, Google Forms and WhatsApp groups. That causes the same problems every semester:

- Students say they submitted on time, and there is no proof either way.
- Late penalties are applied by hand, inconsistently, and nobody can explain the number.
- Grades get changed quietly, with no record of who changed what.
- Teachers spend whole weekends marking work that follows the same rubric.
- Anyone with a class code can join, and anyone can claim to be a teacher.

Academia 360 replaces that with one system where every account belongs to a verified person, the timing of every upload is provable, the penalty rules are applied the same way for everyone, and every change leaves a trace.

## Not a class feed

Classroom tools are built around a stream of posts. Academia 360 is built around the **trail**: each assignment is a line of stations (set, handed in, deadline, marked, queried, answered) that fills in as it happens. Solid where it's done, dotted where it's still ahead. The same record is shown three ways, depending on who opens it.

| | A class feed | Academia 360 |
|---|---|---|
| Proof of hand-in | "Turned in" tick | Signed receipt with the file's fingerprint and server time |
| Late penalty | Typed by hand | Worked out by a rule, with the arithmetic in words |
| Who gets in | Anyone with the class code | Verified ID card and live face check |
| Changed marks | Silent | Every change in a tamper-evident ledger |
| Arguing a mark | Private comment | A query tied to one criterion, answered on the record |

### 🗓️ Students: your week
Home is the next fourteen days on one line. Every deadline is a station, coloured by where it stands: due, handed in, marked, inside the grace period, or overdue. Anything older that's still not handed in is pinned to the start of the line so it can't scroll out of sight. Below it, a countdown to the next station and a stack of stamped receipts for what's already in.

<img src="docs/screenshots/student-week.png" alt="Student home, Your week: a fourteen-day line of deadlines, a countdown to the next one, and stamped hand-in receipts" width="900" />

Open any assignment and its trail reads top to bottom: when it was set, each version handed in with its receipt code, the deadline (or the extended one), the mark, and any query with its answer.

<img src="docs/screenshots/assignment-trail.png" alt="One assignment's trail for a student: set, handed in with receipt, deadline, marked, queried and answered" width="900" />

### 🗂️ Teachers: your desk
Home is a desk with piles of work, one per assignment, each showing how much is in, marked and released. A summary sentence says what's waiting, *Start marking* opens the next paper, and new hand-ins arrive in a feed as they happen.

<img src="docs/screenshots/teacher-desk.png" alt="Teacher home, Your desk: piles of papers per assignment with in, marked and released counts" width="900" />

### 🚪 Admins: the gate
The college admin's home shows the last thirty days at the gate: how many people tried to sign up, how many were let in automatically, how many retook a photo, how many were sent to the admin, and how many were turned away, with who's waiting and why.

<img src="docs/screenshots/admin-gate.png" alt="Admin home, The gate: thirty days of sign-ups flowing from attempts to let in, retakes, sent to the admin and blocked" width="900" />

### 📚 Courses as lines, syllabus as a trail
Each course is a single line with a station per assignment, filled in as you hand them in. Inside a course, the syllabus runs as a numbered trail of units, each with its assignments and study material.

<img src="docs/screenshots/courses.png" alt="Courses page: each course drawn as a line with a station per assignment" width="900" />

<img src="docs/screenshots/syllabus.png" alt="Course syllabus as a numbered trail of units with assignments and materials" width="900" />

## Highlights

### 🪪 Only verified people get in
Students sign up with their **college ID card** and a **live camera check**:

1. The ID card photo is read by a vision model, and the name, PRN, college and validity date on it are compared with what the student typed.
2. The face on the card is matched against a live photo from the camera, using OpenCV's YuNet face detector and SFace face recognition. The card photo is cut out at full resolution, enlarged and cleaned up, and both faces are read plain and mirrored, which steadies the match for small, faded printed photos.
3. A head-turn prompt makes it harder to pass with a printed photo.
4. The face is compared with every existing account, so one person can't hold two accounts, and each PRN can only be registered once.

**Students are approved automatically.** If every check passes, the account is ready at once, with no admin in the loop. ID photos are often four or five years old, so a looser face match is still accepted when the ID number, name and college on the card all match and the live check passed: a stranger would need this person's card, their details and a close likeness all at once. If a photo just isn't clear, the student gets specific tips and retakes it. Only real exceptions reach the college admin: a face that looks like another account, no camera, or a face that still can't be matched after three tries. Clear failures create no account at all.

The face thresholds are calibrated on 6,000 public cross-age face pairs (CALFW and AgeDB-30, where photos of one person can be decades apart, a far harder test than a 4-5 year old college card), with one photo of each pair made to look like a small, faded printed ID photo:

| | Before | Now |
|---|---|---|
| Real students accepted (with matching card details) | 72.1% | **85.4%** |
| Real students refused outright | 4.6% | **1.1%** |
| Strangers accepted on face alone | 0.4% | **0.07%** |

Everyone else gets a retake with tips rather than a refusal.

**Nobody can make themselves a teacher.** Staff join only through a single-use, expiring invite from a college admin, or through a request that an admin approves, and they verify with their staff ID too. Sign-up attempts are rate-limited and logged, ID images are deleted once a decision is made, and the person's consent is recorded.

<img src="docs/screenshots/signup.png" alt="Sign-up wizard asking for a photo of the college ID card" width="900" />

<img src="docs/screenshots/admin-verification.png" alt="Admin review showing the ID card, camera photos, entered vs printed details and a possible duplicate account warning" width="900" />

### 🪪 A verified ID card, one tap away
The chip in the top corner opens each person's verified ID card: photo, PRN, programme, year, division, focus streak and **CGPA**. CGPA comes from the college's records (admins import it as a CSV), so students can't edit it. On phones, navigation moves to a dock at the bottom of the screen.

<img src="docs/screenshots/mobile.png" alt="Phone layout: your week, an assignment trail, and the verified ID card opened from the top corner" width="900" />

### 🧾 Signed submission receipts
Every upload gets a receipt ID, a SHA-256 fingerprint of the file and the server's own timestamp, all signed with an HMAC, and is stamped *Received* on the student's home. Students can download the receipt as a PDF, and anyone can check it on a public verification page, including whether a file matches the one that was submitted.

### ⚖️ FairDeadline: late penalties as code
Teachers set the policy once: grace period, rate per day or hour, percentage or marks, working days only, holidays, a cap, a minimum score and a hard cutoff. A pure, deterministic engine applies it the same way to every student and writes out the arithmetic in plain words, such as *"29 hours late, partial days count as full days: 2 days × 1 mark = 2. 17 awarded becomes 15."* Extensions and exemptions recalculate everything automatically.

<img src="docs/screenshots/assignment.png" alt="Teacher's view of an assignment: the class trail (set, handed in, closed, marked, released) above the list of students" width="900" />

### ✨ GradeSense: AI-assisted marking
GradeSense reads typed text, PDFs and Word files, and renders scanned or handwritten pages as images so they can be read too. It scores each rubric criterion, quotes the lines from the student's work that justify the score, lists what's missing and drafts feedback. It also reports legibility and confidence. Quotes are checked against the submission so nothing is invented.

Marks are always saved as **drafts**. A teacher reviews them and releases them, and students are told when AI assisted. With **Grade all with AI**, a whole class can be marked in one pass.

<img src="docs/screenshots/ai-marking.png" alt="GradeSense rubric scores with evidence quotes beside the student's submission, flagging rough guesses for the teacher to check" width="900" />

### 🧠 A marking model you train yourself, moderate by design
Besides cloud AI (Gemini or Anthropic models), Academia 360 has its own marking model, trained on your machine from public datasets of about 24,000 answers graded by human examiners. It reads every kind of submission: typed PDFs, Word files, scanned pages and phone photos (cleaned up, straightened and read with OCR) and handwriting (read line by line with a handwriting transformer).

It is built not to be harsh:
- Suggestions are **calibrated** against human examiners' marks on questions the model never saw.
- When the model is unsure, or a page was hard to read, the suggestion **leans towards the student** and the teacher is asked to check.
- Teachers choose **Lenient, Moderate or Strict** per assignment. Each style has a ceiling on how often a student may be marked well below what a human examiner would give.
- With an AI key as well, both mark the work. Where they disagree, the teacher is told, and moderate marking suggests the higher mark.
- Teachers can add a **model answer** to each criterion, visible only to staff, so suggestions follow their own marking.

On answers to questions it never saw, the fine-tuned model is off by 0.21 of the marks on average, and moderate marking keeps students marked well below a human examiner to 3.2%. The handwriting reader gets 95% of characters right on real handwriting. Every suggestion is a draft. The teacher makes the final call. [How the model works, full results and how to train it →](docs/MARKING_MODEL.md)

<img src="docs/screenshots/marking-style.png" alt="Assignment form with model answers per criterion and the Lenient, Moderate and Strict marking styles" width="900" />

### 🙋 Mark queries, answered in one place
A student who disagrees with a mark picks the criteria in question and explains why. The teacher's inbox puts everything on one screen: the student's point, their current marks, the AI's first marking, an **AI re-check** that reads the work again with the student's argument in mind, and the submission itself. The teacher changes a mark or keeps it, replies, and the student is told. Every change goes to the trust ledger.

<img src="docs/screenshots/mark-queries.png" alt="Teacher's mark query inbox with marks, AI first marking and AI re-check side by side" width="900" />

<img src="docs/screenshots/mark-query-student.png" alt="Student asking about the marks for one rubric criterion" width="900" />

### 🔗 Trust ledger
Every sign-up decision, submission, grade, override, extension and policy change is written to a hash-chained audit log. Each entry includes the fingerprint of the one before it, so a quiet edit to any past entry breaks the chain and shows up immediately.

<img src="docs/screenshots/trust-ledger.png" alt="Trust ledger showing an intact hash chain" width="900" />

### 📊 Insights teachers can act on
Each class has submission-rate, punctuality and grading-backlog numbers, and a chart of on-time, late and missing work per assignment. The support signal flags students who may need help, and always shows the reasons behind the flag.

<img src="docs/screenshots/class-insights.png" alt="Class insights with submission timing chart" width="900" />

### 📚 Built for how students actually study
- **To-do** lists everything due across every class, split into *Assigned*, *Missing* and *Done*, with extension requests and mark queries alongside.
- **Calendar** shows deadlines, including your personal extensions, and college holidays. Subscribe from Google, Apple or Outlook Calendar and get a reminder the day before.
- **Focus mode** is a Pomodoro timer (25/5, 50/10 or 15/3) linked to an assignment. Finished blocks are logged, so you can see study time per day, per assignment, and your streak. The timer keeps running while you move around the app.
- **Classwork by topic**: assignments and study material (notes, slides, links) are grouped into units, like a course outline.
- **Private comments** between a student and the class teachers on any assignment, separate from the class Q&A.

<img src="docs/screenshots/todo.png" alt="To-do list grouped by due date" width="900" />

<img src="docs/screenshots/calendar.png" alt="Month calendar of deadlines and holidays in the Library theme" width="900" />

<img src="docs/screenshots/focus.png" alt="Focus timer running with weekly study minutes and streak, in the Lo-fi night theme" width="900" />

### 📒 Notes exchange, checked before it's shared
Students upload their notes (PDF, Word, slides, photos of handwritten pages) for classmates to revise from. Every upload goes through two checks before anyone else sees it:

1. **An automatic content check** reads the file, including scanned pages, and looks for adult, abusive or hateful content, other people's phone numbers and leaked answer keys. Clear-cut cases are blocked and deleted on the spot; borderline ones are flagged with the reason.
2. **A teacher approves it.** Flagged uploads show the teacher exactly what was found, and a teacher who says no has to tell the student why.

Once published, classmates can search by topic, download, mark notes as *Helpful* and report problems. Three reports hide the notes until a teacher looks again. Teachers can also post their own exam notes, which go live straight away with a Teacher badge.

<img src="docs/screenshots/notes-exchange.png" alt="Notes shared in a class, with a teacher's exam pointers pinned first and helpful counts" width="900" />

<img src="docs/screenshots/notes-review.png" alt="Teacher review queue showing an upload flagged for containing a phone number" width="900" />

### 📣 Class notices with read receipts
Quick notices, like a class group but official: *practical today, bring your laptops*, *test on Friday*, *lecture cancelled*, *room changed*. Teachers start from one-tap templates, set the priority and how long it stays up, and send it to the whole class. Students see it at the top of their home screen and tap **Got it**; the teacher sees **Seen by 8 of 12** and exactly who hasn't seen it yet.

<img src="docs/screenshots/notices-teacher.png" alt="Notice composer with templates, and a sent notice showing how many students have seen it" width="900" />

### 🎨 Four study-space themes
**Notebook** (ruled paper and ballpoint blue), **Library** (warm reading room), **Chalkboard** (classroom green with chalk colours) and **Lo-fi night** (late-night desk lamp). Users choose on their first visit, with a live preview, and can switch any time.

<img src="docs/screenshots/themes.png" alt="Your week in each of the four themes: Notebook, Library, Chalkboard and Lo-fi night" width="900" />

## Everything else it does

| For college admins | For teachers | For students |
| --- | --- | --- |
| Verification queue with ID card, photos and reasons | Classes with join codes and CSV roster import | Sign up with a college ID card and a live photo |
| Single-use staff invites; approve teacher requests | Assignment builder with a live penalty preview | Live deadline countdown that also shows the grace period |
| Student records and CGPA import (CSV) | Rubrics, drafts, release, penalty override with a reason | Versioned uploads that are safe to retry |
| Suspend accounts; see blocked sign-up attempts | Extension and exemption requests in one inbox | Request an extension, or query a mark on specific criteria |
| College email domains, auto-approval and image-retention rules | Similarity check that shows the matching passages | What-if simulator and score trend |
| College calendar: holidays and weekends | Closure report (xlsx), CSV export, ZIP of all files | Downloadable PDF receipts |
| Privacy page and per-person data export | Study material posts with files and links, grouped by topic | To-do, calendar feed, focus timer and streaks |
|  | Private comments with each student, right in the grading view | Private comments with teachers; download all my data |
|  | Ask-about-your-classes assistant built on the class records | Class notices, shared notes, Q&A threads, notifications |


Uploads are checked by content, not just by extension: empty, corrupt, mismatched and password-protected files are caught before they count as submitted. Once marks are released, resubmission is locked.

## Architecture

```mermaid
flowchart LR
  UI["React 19 + TypeScript<br/>Tailwind v4, React Query"] -->|REST / JSON| API["FastAPI"]
  API --> FD["FairDeadline engine<br/>(pure, deterministic)"]
  API --> RC["Receipts<br/>SHA-256 + HMAC + PDF"]
  API --> AU["Trust ledger<br/>hash-chained audit log"]
  API --> GS["GradeSense<br/>AI rubric marking"]
  GS --> LM["Local marking model<br/>OCR + TrOCR, two scorers,<br/>moderate calibration"]
  API --> ID["Identity checks<br/>ID card reading, YuNet + SFace faces"]
  API --> DB[("PostgreSQL<br/>SQLAlchemy + Alembic")]
  API --> FS[("File storage")]
```

- **Penalty logic is a pure function.** The engine has no database and no clock, so results can be reproduced and tested in isolation. Results are always recalculated from stored records, never cached.
- **Ready to scale up.** PostgreSQL with Alembic migrations, a Docker image that migrates and serves with several workers, and a `docker compose` stack. The whole test suite runs on both SQLite and PostgreSQL.
- **Times are stored in UTC** and evaluated in each assignment's own timezone, so "days late" means calendar days where the class actually is.
- **Verification is decided by rules, not by the model.** The vision model only reads the card; matching, thresholds, duplicate detection and the pass, review or fail decision are plain code with tests.
- **Marking leans fair, on purpose.** The local model's suggestions are calibrated on held-out questions and tuned per marking style to cap how often students are marked below human examiners. Where two scorers or two AIs disagree, the teacher is told.
- **The frontend can run with no server.** A browser build carries a TypeScript port of the backend logic (with face-api.js in place of OpenCV), so the full product can be demoed from static files.

## Quality

There are 109 automated tests: 95 for the app, run on both SQLite and PostgreSQL, and 14 for the marking and face-matching models. The FairDeadline engine is covered by unit tests plus 600 randomized property checks: results are deterministic, penalties never go negative or exceed the cap, final marks never drop below the floor, and submitting later never costs less. Other tests cover the complete API workflow, permissions, file validation, receipt verification and tamper detection on the audit log. Study tests check that private comments stay private, To-do buckets, the calendar feed (including turning an old address off), focus streaks and the personal data export. Marking tests check that model answers stay hidden from students, that moderate marking rounds up and takes the higher of two disagreeing checks, that a noisy, tilted scan is read correctly, that unreadable pages never cost marks, the full mark-query flow, and that criteria with little or no description, or answers written in code, are marked against the brief and flagged as a rough guide rather than marked down. Identity tests cover name matching (including initials and surname-first cards), mismatched or expired cards, someone else's card, older card photos accepted on matching card details, retakes that escalate to an admin after three tries, duplicate faces and PRNs, rate limiting, teacher invites and requests, admin review, CGPA import and suspension. Face calibration tests check that thresholds hit their target error rates and that an unsafe or tiny sample is never used.

## Tech stack

**Backend:** Python 3.12, FastAPI, SQLAlchemy 2, Alembic, PostgreSQL, Pydantic, JWT auth, bcrypt, OpenCV (YuNet, SFace), ReportLab, pytest and Hypothesis
**Deploy:** Docker, docker compose
**Frontend:** React 19, TypeScript, Vite, Tailwind CSS v4, TanStack Query, Framer Motion, Recharts, pdf.js
**AI:** Google Gemini by default, with Anthropic models also supported, set in configuration
**Marking model:** PyTorch, Hugging Face Transformers (cross-encoder, TrOCR), scikit-learn, Tesseract OCR, OpenCV, PyMuPDF

## Roadmap

- Email and push notifications, and a background job queue for AI marking at scale
- Code assignments with a sandboxed test runner
- Certified liveness detection and SSO with college identity providers
- Departments and multi-campus institutions
- Student portfolios across semesters

## Team

Academia 360 is built and owned by its three co-founders, with guidance from their project guide.

| | Email | GitHub | LinkedIn |
|---|---|---|---|
| **Pranav Kalbhor** | [pranavkalbhor07@gmail.com](mailto:pranavkalbhor07@gmail.com) | [pranavv-7124](https://github.com/pranavv-7124) | [pranavkalbhor-7124-](https://www.linkedin.com/in/pranavkalbhor-7124-) |
| **Tejas Gavhane** | [tgavhane340@gmail.com](mailto:tgavhane340@gmail.com) | [tjsss10](https://github.com/tjsss10) | [tejas-gavhane](https://www.linkedin.com/in/tejas-gavhane-b25455324/) |
| **Om Akolkar** | [omakolkar04@gmail.com](mailto:omakolkar04@gmail.com) | [omakolkar4](https://github.com/omakolkar4) | [om-akolkar07](https://www.linkedin.com/in/om-akolkar07/) |

**Project guide:** Chhaya Mhaske guides the project's direction and reviews each milestone with the team.

For a college that wants Academia 360, write to [pranavkalbhor07@gmail.com](mailto:pranavkalbhor07@gmail.com).

## Getting started

Open the folder in VS Code and run the tasks *Set up everything*, *Train marking model* and *Run the app*. Details are in **[docs/SETUP.md](docs/SETUP.md)** and **[docs/MARKING_MODEL.md](docs/MARKING_MODEL.md)**.

---

<div align="center">
Built by <a href="https://github.com/pranavv-7124">Pranav Kalbhor</a>, <a href="https://github.com/tjsss10">Tejas Gavhane</a> and <a href="https://github.com/omakolkar4">Om Akolkar</a>
</div>
