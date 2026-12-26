import { m as motion } from "framer-motion";
import { Check, GraduationCap, IdCard, Mail, ScanFace, School, ShieldCheck, Users } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { Logo } from "../components/Layout";
import { ThemeButton } from "../components/ThemePicker";
import { WorkTrail, type Station } from "../components/Trail";
import { Button, Field, Input, Panel, cx } from "../components/ui";
import { api, DEMO } from "../lib/api";
import { useAuth } from "../lib/auth";
import { fmtExact } from "../lib/format";
import { CONTACT_EMAIL, GUIDES, REPO_URL, TEAM, teamLine } from "../lib/site";

/** Mini live demo of the penalty rule, used on the landing page. */
function PenaltyDemo() {
  const [hours, setHours] = useState(29);
  const grace = 15 / 60;
  const days = hours <= grace ? 0 : Math.ceil(hours / 24);
  const penalty = Math.min(days * 1, 10);
  const status = hours <= 0 ? "On time" : hours <= grace ? "In grace period" : "Late";
  return (
    <div className="rounded-2xl bg-ink-900 p-6 text-white shadow-2xl sm:p-7">
      <p className="text-sm text-ink-200">ER Diagram: Library System, 20 marks</p>
      <p className="mt-0.5 text-sm text-ink-300">1 mark per late day, 15 min grace, at most 10 marks</p>
      <label className="mt-6 block text-sm text-ink-100" htmlFor="hrs">
        Submitted <span className="font-semibold text-marigold-400 num">{hours <= 0 ? `${Math.abs(hours)} h early` : `${hours} h late`}</span>
      </label>
      <input id="hrs" type="range" min={-12} max={300} value={hours} onChange={(e) => setHours(Number(e.target.value))}
        className="mt-3 w-full accent-(--color-marigold-500)" />
      <div className="mt-6 grid grid-cols-3 gap-4 border-t border-white/10 pt-5">
        <div><p className="text-xs text-ink-300">Status</p><p className={cx("mt-1 font-semibold", status === "Late" ? "text-marigold-400" : "text-[#5eead4]")}>{status}</p></div>
        <div><p className="text-xs text-ink-300">Late days</p><p className="mt-1 text-2xl font-bold num">{days}</p></div>
        <div><p className="text-xs text-ink-300">Deduction</p><p className="mt-1 text-2xl font-bold num">−{penalty}</p></div>
      </div>
      <p className="mt-5 rounded-lg bg-white/6 px-3 py-2.5 text-[13px] leading-relaxed text-ink-100">
        {status === "Late"
          ? `Submitted ${hours} hours after the deadline. Partial days count as full days: ${days} late day${days > 1 ? "s" : ""} × 1 mark = ${days}${days * 1 > 10 ? ", capped at 10" : ""}. 17 awarded becomes ${Math.max(0, 17 - penalty)}.`
          : status === "In grace period" ? "Inside the 15-minute grace period. Flagged, but no marks are deducted." : "On time. Nothing is deducted."}
      </p>
    </div>
  );
}

export function Landing() {
  return (
    <div className="min-h-screen bg-paper">
      <header className="mx-auto flex max-w-6xl items-center justify-between px-5 py-5">
        <Logo />
        <div className="flex items-center gap-2">
          <ThemeButton />
          <Link to="/about" className="hidden sm:block"><Button variant="ghost" size="sm">About</Button></Link>
          <Link to="/verify"><Button variant="ghost" size="sm">Check a receipt</Button></Link>
          <Link to="/login"><Button variant="secondary" size="sm">Sign in</Button></Link>
        </div>
      </header>

      <section className="mx-auto grid max-w-6xl items-center gap-14 px-5 pb-20 pt-8 lg:grid-cols-[1.05fr_1fr] lg:pt-14">
        <div>
          <h1 className="text-[2.9rem] font-extrabold leading-[0.98] tracking-[-0.035em] text-slate-ink sm:text-[4.4rem]">
            Every piece of work leaves a trail.
          </h1>
          <p className="mt-7 max-w-xl text-[19px] leading-relaxed text-slate-ink/75">
            Academia 360 records the life of each assignment, from the moment it's set to the final mark, so a student can prove what they
            handed in and a teacher can show how they marked it. Not a feed of posts: a record nobody can quietly change.
          </p>
          <div className="mt-9 flex flex-wrap gap-3">
            <Link to="/signup"><Button size="lg" icon={<GraduationCap className="size-4" />}>I'm a student</Button></Link>
            <Link to="/signup/teacher"><Button size="lg" variant="secondary" icon={<School className="size-4" />}>I teach here</Button></Link>
          </div>
          <p className="mt-4 max-w-md text-sm text-muted">Students get in with their college ID card and a live selfie, checked in seconds. Teachers are approved by the college.</p>
        </div>
        <HeroTrail />
      </section>

      <section aria-labelledby="feed-h" className="border-y border-line bg-surface">
        <div className="mx-auto max-w-6xl px-5 py-20">
          <h2 id="feed-h" className="max-w-2xl text-[2rem] font-extrabold leading-tight tracking-[-0.025em] sm:text-[2.6rem]">Not a class feed.</h2>
          <p className="mt-3 max-w-2xl text-[17px] text-slate-ink/75">Most coursework tools are a stream of posts with a file folder attached. That's fine until someone asks what happened, and when.</p>
          <div className="mt-10 overflow-hidden rounded-2xl border border-line">
            <div className="grid grid-cols-[1fr_1fr] bg-paper text-[13px] font-semibold text-muted">
              <p className="px-5 py-3">A class feed gives you</p><p className="border-l border-line px-5 py-3 text-ink-700">A trail gives you</p>
            </div>
            {[
              ["An upload time you have to take on trust", "A receipt with the server's time and a file fingerprint, which anyone can check online"],
              ["\"Late\" with no explanation", "The deduction worked out by the rules written on the assignment, sentence by sentence"],
              ["Marks that can change without a trace", "Every mark, override and extension chained into a ledger: editing the past breaks the chain"],
              ["An AI score, or no help at all", "An AI suggestion that leans fair, shows its evidence, and a teacher signs off every mark"],
              ["A comment thread for complaints", "A mark query on the record, answered criterion by criterion, with the outcome logged"],
              ["Anyone with an email address", "Only verified students: ID card read, live face matched to it, one account per person"],
            ].map(([a, b], i) => (
              <motion.div key={a} className="grid grid-cols-[1fr_1fr] border-t border-line text-[15px]"
                initial={{ opacity: 0 }} whileInView={{ opacity: 1 }} viewport={{ once: true, margin: "-40px" }} transition={{ delay: i * 0.06 }}>
                <p className="px-5 py-4 text-muted">{a}</p>
                <p className="flex gap-2.5 border-l border-line bg-ink-50/40 px-5 py-4 font-medium"><Check className="mt-0.5 size-4 shrink-0 text-ontime" strokeWidth={3} />{b}</p>
              </motion.div>
            ))}
          </div>
        </div>
      </section>

      <section aria-labelledby="views-h" className="mx-auto max-w-6xl px-5 py-20">
        <h2 id="views-h" className="text-[2rem] font-extrabold leading-tight tracking-[-0.025em] sm:text-[2.6rem]">One record, three ways in.</h2>
        <div className="mt-10 grid gap-10 md:grid-cols-3">
          {[
            { t: "Your week", who: "Students", d: "The next fourteen days on one line: what's due, what's in, grace periods shaded, and a receipt for everything handed in.", art: <MiniWeek /> },
            { t: "The desk", who: "Teachers", d: "Work to mark as piles on a desk. AI suggests fair marks with the evidence, you decide, and queries arrive in one place.", art: <MiniDesk /> },
            { t: "The gate", who: "College admins", d: "Everyone who signs up, and where they ended up: let in automatically, asked to retake a photo, sent to you, or blocked.", art: <MiniGate /> },
          ].map((v, i) => (
            <motion.div key={v.t} initial={{ opacity: 0, y: 14 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true, margin: "-60px" }} transition={{ delay: i * 0.1 }}>
              <div className="flex h-36 items-center rounded-2xl border border-line bg-surface px-5">{v.art}</div>
              <p className="mt-5 text-[13px] text-muted">{v.who}</p>
              <h3 className="text-[22px] font-bold tracking-tight">{v.t}</h3>
              <p className="mt-2 leading-relaxed text-slate-ink/75">{v.d}</p>
            </motion.div>
          ))}
        </div>
      </section>

      <section aria-labelledby="pen-h" className="border-t border-line bg-surface">
        <div className="mx-auto grid max-w-6xl items-center gap-12 px-5 py-20 lg:grid-cols-[1fr_1.1fr]">
          <div>
            <h2 id="pen-h" className="text-[2rem] font-extrabold leading-tight tracking-[-0.025em] sm:text-[2.6rem]">Deductions you can check yourself.</h2>
            <p className="mt-4 max-w-lg text-[17px] leading-relaxed text-slate-ink/75">Grace periods, per-day or per-hour rates, working days, holidays and caps are written on the assignment. Drag the slider: the deduction is worked out the same way for everyone, and explained.</p>
          </div>
          <PenaltyDemo />
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-5 py-16">
        <div className="flex flex-wrap items-center justify-between gap-6 rounded-2xl bg-ink-900 px-7 py-8 text-white sm:px-10">
          <div>
            <p className="text-[22px] font-bold tracking-tight">Got a receipt code?</p>
            <p className="mt-1 text-ink-200">Anyone can check that a submission was received, when, and that the file hasn't changed since.</p>
          </div>
          <Link to="/verify"><Button size="lg" className="bg-marigold-500 text-ink-900 hover:bg-marigold-400">Check a receipt</Button></Link>
        </div>
      </section>
      <SiteFooter />
    </div>
  );
}

/** The hero: one piece of work's trail, played out once, station by station. */
function HeroTrail() {
  const stations: Station[] = [
    { key: "set", label: "Set by Dr. Meera Iyer", when: "Mon 14 Dec, 10:00 am", tone: "done", detail: "SQL Lab 3: Joins and Aggregates, 20 marks" },
    { key: "in", label: "Handed in, version 2", when: "Wed 23 Dec, 11:42:08 pm", tone: "done",
      detail: <span className="font-mono text-[12px] text-ink-700">Receipt A360-7MZD-JF2V-X4NS</span> },
    { key: "deadline", label: "Deadline", when: "Wed 23 Dec, 11:59 pm, then 15 minutes' grace", tone: "done", detail: "On time: no deduction" },
    { key: "marked", label: "Marked 15.5 / 20", when: "Sat 26 Dec", tone: "good", detail: "AI suggested it with evidence; Dr. Iyer checked and signed it off" },
    { key: "query", label: "Arjun queried one mark", when: "Sat 26 Dec", tone: "done", detail: "\"Query 4 uses HAVING correctly.\"" },
    { key: "answer", label: "Answered on the record", when: "Sun 27 Dec", tone: "now", detail: "Rechecked criterion by criterion. Outcome logged." },
  ];
  return (
    <motion.div initial={{ opacity: 0, y: 18, rotate: 0.8 }} animate={{ opacity: 1, y: 0, rotate: 0 }} transition={{ duration: 0.6, ease: [0.2, 0.8, 0.2, 1] }}
      className="relative rounded-[22px] border border-line bg-surface p-6 shadow-[0_30px_70px_-35px_rgba(28,35,64,.45)] sm:p-8">
      <div className="flex items-center justify-between gap-3 border-b border-dashed border-line pb-4">
        <div className="flex items-center gap-3">
          <span className="flex size-9 items-center justify-center rounded-xl bg-ink-600 text-[13px] font-bold text-white">AR</span>
          <div><p className="text-[14px] font-semibold leading-tight">Arjun Rao</p><p className="font-mono text-[11px] text-muted">ADT23SOCB0001, verified</p></div>
        </div>
        <span className="text-[12px] text-muted">The trail of one assignment</span>
      </div>
      <WorkTrail stations={stations} className="mt-6" />
      <span className="stamp pressed absolute right-6 top-[176px] text-[11px] text-ontime sm:right-8 sm:top-[184px]" style={{ animationDelay: "0.55s" }}>
        <span>RECEIVED</span><span className="text-[9px] font-semibold">23 DEC 23:42</span>
      </span>
    </motion.div>
  );
}

function MiniWeek() {
  return (
    <div className="relative h-16 w-full" aria-hidden>
      <span className="absolute left-0 right-[58%] top-10 h-[3px] rounded-full bg-ink-600" />
      <span className="trail-dotted-x absolute left-[42%] right-0 top-10 h-[3px]" />
      <span className="absolute left-[42%] top-1 bottom-2 w-px bg-marigold-500" />
      <span className="absolute left-[40%] top-0 rounded-full bg-marigold-500 px-1.5 text-[9px] font-bold text-ink-900">now</span>
      {[12, 30, 62, 86].map((x, i) => (
        <span key={x} className={cx("absolute top-[35px] size-3 -translate-x-1/2 rounded-full border-[3px]", i < 2 ? "border-ink-600 bg-ink-600" : "border-ink-600 bg-surface")} style={{ left: `${x}%` }} />
      ))}
      <span className="absolute left-[62%] top-[39px] h-[6px] w-6 rounded-r-full bg-marigold-400/60" />
    </div>
  );
}

function MiniDesk() {
  return (
    <div className="flex w-full items-end justify-center gap-5" aria-hidden>
      {[9, 4, 7].map((n, i) => (
        <div key={i} className="relative">
          {Array.from({ length: Math.min(4, Math.ceil(n / 2.5)) }).map((_, k) => (
            <span key={k} className="absolute h-14 w-16 rounded-md border border-line bg-surface" style={{ transform: `translate(${k * 3}px, ${-k * 3}px) rotate(${(k % 2 ? 1 : -1) * 1.5}deg)` }} />
          ))}
          <span className="relative flex h-14 w-16 items-center justify-center rounded-md border border-line bg-surface text-[20px] font-extrabold text-late">{n}</span>
        </div>
      ))}
    </div>
  );
}

function MiniGate() {
  return (
    <div className="relative h-20 w-full" aria-hidden>
      <span className="absolute left-0 top-3 text-[22px] font-extrabold">20</span>
      <span className="absolute right-0 top-3 text-[22px] font-extrabold text-ontime">12</span>
      <span className="absolute left-9 right-9 top-[26px] h-[3px] rounded-full bg-ink-600" />
      {[35, 55, 75].map((x) => <span key={x} className="absolute top-[21px] size-3 -translate-x-1/2 rounded-full border-[3px] border-ink-600 bg-surface" style={{ left: `${x}%` }} />)}
      <div className="absolute inset-x-0 bottom-0 flex justify-between text-[11px] text-muted">
        <span className="flex items-center gap-1"><span className="size-2 rounded-full bg-marigold-400" />3 retakes</span>
        <span className="flex items-center gap-1"><span className="size-2 rounded-full bg-ink-300" />3 to you</span>
        <span className="flex items-center gap-1"><span className="size-2 rounded-full bg-missing" />2 blocked</span>
      </div>
    </div>
  );
}

const PRIVACY: [string, string[]][] = [
  ["What we collect", [
    "Account details: your name, college email, PRN or employee ID, programme, year and division.",
    "Identity check: a photo of your college ID card and two camera photos, taken once at sign-up.",
    "From the identity check we keep a face template (a list of numbers, not a photo) and a small profile photo, so one person can't hold two accounts.",
    "The identity check is decided automatically: if your card's details match what you entered and your face matches the card photo, you're in straight away. Older card photos are allowed for: a looser face match is accepted when the ID number, name and college on the card also match and the live check passed. If a photo isn't clear you're asked to retake it, and after three tries, or if your face looks like another account's, a college admin compares the photos instead.",
    "Coursework: files you submit, their fingerprints and receipts, grades, feedback, requests and comments.",
    "Focus sessions you choose to log, and notifications sent to you.",
  ]],
  ["What we don't do", [
    "We don't sell data or show ads. Nothing is shared outside your college.",
    "AI is used to read ID cards and to suggest marks. AI suggestions are drafts: a teacher reviews every mark before you see it, and you're told when AI helped.",
  ]],
  ["Who can see what", [
    "Your ID card and camera photos: only your college's admins, and only until a decision is made. Then they are deleted (your college can't turn this off without telling you).",
    "Your CGPA: you and your college's admins. Teachers see coursework marks for their own classes only.",
    "Private comments: you and the teachers of that class. Class questions are visible to the class.",
    "Every grade change, override and identity decision is written to a tamper-evident log your college can audit.",
  ]],
  ["Your rights", [
    "Download everything stored about you at any time from Settings, Your data.",
    "Ask your college admin to correct your record or close your account. Identity data is deleted when an account is closed.",
    "You gave consent for the identity check at sign-up. You can withdraw it by closing your account; coursework records your college must keep for academic reasons are kept as your college's policy requires.",
  ]],
];

/** Footer for public pages: who built it, how to reach them, and the policy links. */
export function SiteFooter() {
  const year = new Date().getFullYear();
  return (
    <footer className="border-t border-line">
      <div className="mx-auto grid max-w-6xl gap-8 px-6 py-10 text-sm sm:grid-cols-[1.4fr_1fr_1fr]">
        <div>
          <Logo />
          <p className="mt-3 max-w-xs leading-relaxed text-muted">Fair deadlines, verified identities and AI marking that a teacher always signs off.</p>
          <p className="mt-4 text-muted">Built by {teamLine()}.</p>
        </div>
        <nav aria-label="Academia 360" className="flex flex-col gap-2.5">
          <p className="font-semibold">Academia 360</p>
          <Link to="/about" className="text-muted hover:text-slate-ink">About us</Link>
          <Link to="/about#contact" className="text-muted hover:text-slate-ink">Contact</Link>
          <a href={REPO_URL} target="_blank" rel="noreferrer" className="text-muted hover:text-slate-ink">Source code</a>
        </nav>
        <nav aria-label="Trust" className="flex flex-col gap-2.5">
          <p className="font-semibold">Trust</p>
          <Link to="/privacy" className="text-muted hover:text-slate-ink">Privacy and data</Link>
          <Link to="/verify" className="text-muted hover:text-slate-ink">Check a receipt</Link>
        </nav>
      </div>
      <div className="mx-auto flex max-w-6xl flex-wrap justify-between gap-2 border-t border-line px-6 py-5 text-[13px] text-muted">
        <span>© {year} Academia 360. Owned and run by {teamLine()}.</span>
        {CONTACT_EMAIL && <a href={`mailto:${CONTACT_EMAIL}`} className="hover:text-slate-ink">{CONTACT_EMAIL}</a>}
      </div>
    </footer>
  );
}

const GithubMark = () => (
  <svg viewBox="0 0 16 16" className="size-4 shrink-0" fill="currentColor" aria-hidden><path d="M8 0a8 8 0 0 0-2.53 15.59c.4.07.55-.17.55-.38v-1.33c-2.23.48-2.7-1.07-2.7-1.07-.36-.93-.89-1.17-.89-1.17-.73-.5.05-.49.05-.49.8.06 1.23.83 1.23.83.72 1.22 1.87.87 2.33.67.07-.52.28-.87.5-1.07-1.78-.2-3.65-.89-3.65-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.6 7.6 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.28.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48v2.2c0 .21.15.46.55.38A8 8 0 0 0 8 0Z" /></svg>
);
const LinkedinMark = () => (
  <svg viewBox="0 0 16 16" className="size-4 shrink-0" fill="currentColor" aria-hidden><path d="M0 1.15C0 .51.53 0 1.18 0h13.64C15.47 0 16 .51 16 1.15v13.7c0 .64-.53 1.15-1.18 1.15H1.18C.53 16 0 15.49 0 14.85V1.15Zm4.94 12.24V6.17H2.54v7.22h2.4ZM3.74 5.18c.84 0 1.36-.55 1.36-1.25-.02-.71-.52-1.25-1.34-1.25-.82 0-1.36.54-1.36 1.25 0 .7.52 1.25 1.33 1.25h.01Zm4.91 8.21V9.36c0-.22.02-.43.08-.58.17-.43.57-.88 1.23-.88.87 0 1.22.66 1.22 1.64v3.85h2.4V9.25c0-2.22-1.18-3.25-2.76-3.25-1.27 0-1.84.7-2.16 1.19v.02h-.02l.02-.02V6.17h-2.4c.03.68 0 7.22 0 7.22h2.4Z" /></svg>
);

function initials(name: string) {
  return name.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
}

export function AboutPage() {
  const { hash } = useLocation();
  useEffect(() => { if (hash) document.getElementById(hash.slice(1))?.scrollIntoView(); }, [hash]);
  return (
    <div className="min-h-screen bg-paper">
      <header className="flex items-center justify-between px-5 py-4 sm:px-8"><Link to="/"><Logo /></Link><ThemeButton /></header>
      <main className="mx-auto max-w-3xl px-5 pb-16 pt-6">
        <h1 className="text-[2.6rem] font-extrabold leading-none tracking-[-0.035em] sm:text-[3.4rem]">About us</h1>
        <p className="mt-4 text-[17px] leading-relaxed">
          Academia 360 started as a question students ask every semester: why does one late upload cost marks with no explanation,
          and why does nobody trust the timestamp? We're building an assignment platform where deadlines are applied the same way
          for everyone, every submission gets a receipt, identities are verified so marks go to the right person, and AI helps
          teachers mark without ever having the last word.
        </p>
        <p className="mt-4 leading-relaxed text-muted">We are students ourselves, building this for our own college first and for any college that wants it next.</p>

        <section className="mt-12" aria-labelledby="team">
          <h2 id="team" className="text-lg font-semibold">The team</h2>
          <p className="mt-1 text-sm text-muted">Academia 360 is owned and run by its founders.</p>
          <ul className="mt-5 grid gap-4 sm:grid-cols-3">
            {TEAM.map((t) => (
              <li key={t.name} className="rounded-2xl border border-line bg-surface p-5">
                <span className="flex size-12 items-center justify-center rounded-full bg-ink-600 text-base font-semibold text-white">{initials(t.name)}</span>
                <p className="mt-4 font-semibold">{t.name}</p>
                <p className="text-sm text-muted">{t.role}</p>
                <div className="mt-4 flex flex-col gap-1.5 text-sm">
                  <a href={`mailto:${t.email}`} className="inline-flex items-center gap-2 break-all text-ink-600 hover:underline"><Mail className="size-4 shrink-0" aria-hidden />{t.email}</a>
                  <a href={t.github} target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 text-ink-600 hover:underline"><GithubMark />GitHub</a>
                  <a href={t.linkedin} target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 text-ink-600 hover:underline"><LinkedinMark />LinkedIn</a>
                </div>
              </li>
            ))}
          </ul>
          <h3 className="mt-8 text-sm font-semibold text-muted">Guided by</h3>
          <ul className="mt-3 grid gap-4 sm:grid-cols-3">
            {GUIDES.map((g) => (
              <li key={g.name} className="rounded-2xl border border-line bg-surface p-5">
                <span className="flex size-12 items-center justify-center rounded-full bg-marigold-100 text-base font-semibold text-marigold-700">{initials(g.name)}</span>
                <p className="mt-4 font-semibold">{g.name}</p>
                <p className="text-sm text-muted">{g.role}</p>
                <p className="mt-3 text-sm text-muted">{g.note}</p>
              </li>
            ))}
          </ul>
        </section>

        <section id="contact" className="mt-12 scroll-mt-6" aria-labelledby="contact-h">
          <h2 id="contact-h" className="text-lg font-semibold">Contact</h2>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <div className="rounded-2xl border border-line bg-surface p-5">
              <p className="font-medium">Colleges and partnerships</p>
              <p className="mt-1 text-sm text-muted">Want Academia 360 for your college, or to try it with one class first?</p>
              {CONTACT_EMAIL
                ? <a href={`mailto:${CONTACT_EMAIL}?subject=Academia%20360%20for%20our%20college`} className="mt-3 inline-block font-medium text-ink-600 hover:underline">{CONTACT_EMAIL}</a>
                : <a href={`${REPO_URL}/issues/new`} target="_blank" rel="noreferrer" className="mt-3 inline-block font-medium text-ink-600 hover:underline">Write to us on GitHub</a>}
            </div>
            <div className="rounded-2xl border border-line bg-surface p-5">
              <p className="font-medium">Students and teachers</p>
              <p className="mt-1 text-sm text-muted">Questions about your account, marks or identity check go to your college admin first. They can see your records; we can't.</p>
              <Link to="/privacy" className="mt-3 inline-block font-medium text-ink-600 hover:underline">How we handle your data</Link>
            </div>
          </div>
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}

export function PrivacyPage() {
  return (
    <div className="min-h-screen bg-paper">
      <header className="flex items-center justify-between px-5 py-4 sm:px-8"><Link to="/"><Logo /></Link><ThemeButton /></header>
      <main className="mx-auto max-w-2xl px-5 pb-20 pt-6">
        <h1 className="text-[2.2rem] font-extrabold leading-tight tracking-[-0.03em] sm:text-[2.8rem]">Privacy and your data</h1>
        <p className="mt-3 text-muted">Academia 360 handles identity documents and academic records, so here is exactly what it keeps, who can see it, and what you can do about it. This page is written to be read; your college's own privacy notice also applies.</p>
        {PRIVACY.map(([h, items]) => (
          <section key={h} className="mt-10">
            <h2 className="text-lg font-semibold">{h}</h2>
            <ul className="mt-3 space-y-2.5 text-[15px] leading-relaxed">{items.map((i) => <li key={i} className="flex gap-3"><ShieldCheck className="mt-1 size-4 shrink-0 text-ink-500" />{i}</li>)}</ul>
          </section>
        ))}
      </main>
      <SiteFooter />
    </div>
  );
}

export function AuthPage() {
  const { signIn } = useAuth();
  const nav = useNavigate();
  const [form, setForm] = useState({ email: "", password: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });

  async function go(email: string, password: string) {
    setBusy(true);
    setError("");
    try { await signIn(email, password); nav("/"); } catch (err) { setError((err as Error).message); }
    setBusy(false);
  }

  return (
    <div className="grid min-h-screen lg:grid-cols-2">
      <div className="hidden flex-col justify-between bg-ink-900 p-10 lg:flex">
        <Link to="/"><Logo light /></Link>
        <div className="max-w-md">
          <p className="text-3xl font-semibold leading-snug text-white">Only verified students and staff get in.</p>
          <p className="mt-4 text-ink-200">Every account is matched to a college ID card and a live face check, so there are no fake or duplicate accounts and no one can sign up as a teacher on their own.</p>
          <ul className="mt-8 space-y-3 text-sm text-ink-100">
            <li className="flex gap-3"><IdCard className="size-5 shrink-0 text-marigold-400" />ID card details read and matched to what you type</li>
            <li className="flex gap-3"><ScanFace className="size-5 shrink-0 text-marigold-400" />Live photo matched to the card photo</li>
            <li className="flex gap-3"><Users className="size-5 shrink-0 text-marigold-400" />One account per person, per college ID</li>
          </ul>
        </div>
        <p className="text-sm text-ink-300">{DEMO ? "Demo logins: admin@, meera@ or arjun@demo.edu, password demo1234" : "\u00a0"}</p>
      </div>
      <div className="flex items-center justify-center px-5 py-12">
        <form onSubmit={(e: FormEvent) => { e.preventDefault(); go(form.email, form.password); }} className="w-full max-w-sm">
          <div className="mb-8 flex items-center justify-between lg:hidden"><Logo /><ThemeButton /></div>
          <h1 className="text-[28px] font-extrabold leading-tight tracking-[-0.025em] sm:text-[36px]">Sign in</h1>
          <p className="mt-1 text-sm text-muted">Use the email you verified with your college.</p>
          <div className="mt-6 space-y-4">
            <Field label="Email"><Input type="email" required value={form.email} onChange={set("email")} autoComplete="email" /></Field>
            <Field label="Password"><Input type="password" required value={form.password} onChange={set("password")} autoComplete="current-password" /></Field>
          </div>
          {error && <p className="mt-4 rounded-lg bg-missing-soft px-3 py-2 text-sm text-missing" role="alert">{error}</p>}
          <Button type="submit" className="mt-6 w-full" size="lg" loading={busy}>Sign in</Button>
          {DEMO && (
            <div className="mt-6 rounded-xl border border-marigold-400/50 bg-marigold-100 p-4">
              <p className="text-sm font-medium text-marigold-700">Try the demo in one click</p>
              <div className="mt-3 grid grid-cols-3 gap-2">
                <Button type="button" variant="secondary" size="sm" loading={busy} onClick={() => go("arjun@demo.edu", "demo1234")} icon={<GraduationCap className="size-4" />}>Student</Button>
                <Button type="button" variant="secondary" size="sm" loading={busy} onClick={() => go("meera@demo.edu", "demo1234")} icon={<School className="size-4" />}>Teacher</Button>
                <Button type="button" variant="secondary" size="sm" loading={busy} onClick={() => go("admin@demo.edu", "demo1234")} icon={<ShieldCheck className="size-4" />}>Admin</Button>
              </div>
            </div>
          )}
          <div className="mt-8 grid gap-2 border-t border-line pt-6 text-sm">
            <Link to="/signup" className="flex items-center justify-between rounded-xl border border-line bg-surface px-4 py-3 hover:border-ink-300">
              <span><span className="block font-medium">New student?</span><span className="text-muted">Create an account with your college ID</span></span><GraduationCap className="size-5 text-ink-500" />
            </Link>
            <Link to="/signup/teacher" className="flex items-center justify-between rounded-xl border border-line bg-surface px-4 py-3 hover:border-ink-300">
              <span><span className="block font-medium">Teaching staff?</span><span className="text-muted">Request access from your college admin</span></span><School className="size-5 text-ink-500" />
            </Link>
          </div>
        </form>
      </div>
    </div>
  );
}

export function VerifyPage({ embedded = false }: { embedded?: boolean }) {
  const params = useParams();
  const [id, setId] = useState(params.receiptId || "");
  const [res, setRes] = useState<any>(null);
  const [fileRes, setFileRes] = useState<any>(null);
  const [busy, setBusy] = useState(false);

  async function check(e?: FormEvent) {
    e?.preventDefault();
    if (!id.trim()) return;
    setBusy(true);
    setFileRes(null);
    try { setRes(await api(`/api/verify/${encodeURIComponent(id.trim())}`)); } catch (err) { toast.error((err as Error).message); }
    setBusy(false);
  }
  async function checkFile(f: File) {
    const fd = new FormData();
    fd.append("file", f);
    try { setFileRes(await api(`/api/verify/${encodeURIComponent(id.trim())}/file`, { form: fd })); } catch (err) { toast.error((err as Error).message); }
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (params.receiptId) check(); }, [params.receiptId]);

  const body = (
    <div className="mx-auto max-w-xl">
      <h1 className="text-[28px] font-extrabold leading-tight tracking-[-0.025em] sm:text-[36px]">Verify a submission receipt</h1>
      <p className="mt-1 text-sm text-muted">Enter the receipt ID printed on a receipt. You can also check whether a file is exactly the one that was submitted.</p>
      <form onSubmit={check} className="mt-6 flex gap-2">
        <Input value={id} onChange={(e) => setId(e.target.value.toUpperCase())} placeholder="A360-XXXX-XXXX-XXXX" className="font-mono" aria-label="Receipt ID" />
        <Button type="submit" loading={busy}>Verify</Button>
      </form>
      {res && (
        <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="mt-6">
          <Panel className={cx("overflow-hidden", res.valid ? "" : "border-missing/40")}>
            <div className={cx("px-5 py-4", res.valid ? "bg-ontime-soft" : "bg-missing-soft")}>
              <p className={cx("font-semibold", res.valid ? "text-ontime" : "text-missing")}>{res.valid ? "Genuine receipt" : "Not verified"}</p>
              <p className="text-sm text-slate-ink/80">{res.message}</p>
            </div>
            {res.receipt_id && (
              <dl className="grid grid-cols-[130px_1fr] gap-y-2 px-5 py-4 text-sm">
                <dt className="text-muted">Student</dt><dd>{res.student}</dd>
                <dt className="text-muted">Class</dt><dd>{res.class_name}</dd>
                <dt className="text-muted">Assignment</dt><dd>{res.assignment}</dd>
                <dt className="text-muted">File</dt><dd>{res.filename} (version {res.version})</dd>
                <dt className="text-muted">Received</dt><dd>{fmtExact(res.received_at)}</dd>
                <dt className="text-muted">Fingerprint</dt><dd className="break-all font-mono text-xs">{res.sha256}</dd>
              </dl>
            )}
            {res.receipt_id && (
              <div className="border-t border-line px-5 py-4">
                <label className="text-sm font-medium">Check a file against this receipt
                  <input type="file" className="mt-2 block w-full text-sm file:mr-3 file:rounded-md file:border-0 file:bg-ink-50 file:px-3 file:py-1.5 file:text-ink-700"
                    onChange={(e) => e.target.files?.[0] && checkFile(e.target.files[0])} />
                </label>
                {fileRes && <p className={cx("mt-3 text-sm font-medium", fileRes.match ? "text-ontime" : "text-missing")}>{fileRes.message}</p>}
              </div>
            )}
          </Panel>
        </motion.div>
      )}
    </div>
  );
  if (embedded) return body;
  return (
    <div className="min-h-screen bg-paper">
      <header className="mx-auto flex max-w-6xl items-center justify-between px-5 py-5">
        <Link to="/"><Logo /></Link>
        <Link to="/login"><Button variant="secondary" size="sm">Sign in</Button></Link>
      </header>
      <div className="px-5 py-10">{body}</div>
    </div>
  );
}
