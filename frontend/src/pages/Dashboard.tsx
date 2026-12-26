import { useQuery } from "@tanstack/react-query";
import { HomeNotices } from "../components/Community";
import { ArrowUpRight, ClipboardCheck, FileText, Inbox, Plus } from "lucide-react";
import { Link } from "react-router-dom";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Countdown } from "../components/Countdown";
import { Button, Empty, ErrorState, PageLoader, Panel, ProgressBar, Section, StatePill, cx } from "../components/ui";
import { WeekLine, type WeekItem } from "../components/Trail";
import { m as motion } from "framer-motion";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { fmtDate, fmtDay, marks, relative } from "../lib/format";
import { JoinClassButton } from "./Classes";


export default function Dashboard() {
  const { user } = useAuth();
  const q = useQuery({ queryKey: ["dashboard"], queryFn: () => api("/api/dashboard") });
  if (q.isLoading) return <PageLoader />;
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  const first = user?.name.replace(/^(Dr|Prof)\.?\s+/i, "").split(" ")[0];
  const today = new Intl.DateTimeFormat("en-IN", { weekday: "long", day: "numeric", month: "long" }).format(new Date());
  if (q.data.teacher) return <TeacherDesk d={q.data.teacher} first={first} today={today} />;
  if (q.data.student) return <StudentWeek d={q.data.student} first={first} today={today} />;
  return user?.role === "student"
    ? <Empty icon={<FileText className="size-8" />} title="Join your first course" action={<JoinClassButton />}>Ask your teacher for the 6-character course code.</Empty>
    : <Empty icon={<Plus className="size-8" />} title="Create your first course" action={<Link to="/classes?new=1"><Button>Create a course</Button></Link>}>Students join with a code, or you can import a roster CSV.</Empty>;
}

function PageTitle({ title, kicker, children }: { title: string; kicker: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4">
      <div>
        <p className="text-sm text-muted">{kicker}</p>
        <h1 className="mt-1 text-[34px] font-extrabold leading-none tracking-[-0.03em] sm:text-[44px]">{title}</h1>
      </div>
      {children}
    </div>
  );
}

function Figure({ label, value, tone }: { label: string; value: React.ReactNode; tone?: "late" | "good" }) {
  return (
    <div className="min-w-[88px]">
      <p className={cx("text-[26px] font-bold leading-none tracking-tight num", tone === "late" ? "text-late" : tone === "good" ? "text-ontime" : "")}>{value}</p>
      <p className="mt-1 text-[12px] text-muted">{label}</p>
    </div>
  );
}

/* ------------------------------ Student: your week ------------------------------ */

function weekItems(d: any): WeekItem[] {
  const seen = new Map<string, WeekItem>();
  const add = (i: any, kind: WeekItem["kind"], at: string, note: string) => {
    const a = i.assignment;
    if (seen.has(a.id)) return;
    seen.set(a.id, { id: a.id, title: a.title, course: a.class_name, color: classColor(a.class_color), at, graceMinutes: a.grace_minutes, kind, note, href: `/assignments/${a.id}` });
  };
  d.graded.forEach((i: any) => add(i, "marked", i.effective_deadline, `${marks(i.final)}/${marks(i.assignment.max_marks)} released`));
  d.recent.forEach((i: any) => add(i, i.state === "late" ? "late" : "submitted", i.effective_deadline, i.state === "late" ? "received late" : `received ${early(i.received_at, i.effective_deadline)}`));
  d.overdue.forEach((i: any) => add(i, "overdue", i.effective_deadline, "overdue"));
  d.upcoming.forEach((i: any) => add(i, i.received_at ? "submitted" : "due", i.effective_deadline, i.received_at ? "received" : `due ${fmtTime(i.effective_deadline)}`));
  return [...seen.values()];
}

function early(received: string, deadline: string) {
  const h = (new Date(deadline).getTime() - new Date(received).getTime()) / 3600000;
  return h >= 48 ? `${Math.floor(h / 24)} days early` : h >= 1 ? `${Math.floor(h)} h early` : "on time";
}

function fmtTime(iso: string) {
  return new Date(iso).toLocaleString("en-IN", { weekday: "short", hour: "numeric", minute: "2-digit" });
}

function StudentWeek({ d, first, today }: { d: any; first?: string; today: string }) {
  const next = d.upcoming.find((i: any) => !i.received_at) || d.overdue[0];
  const s = d.stats;
  const trend = d.graded.map((g: any) => ({ name: fmtDay(g.assignment.deadline), title: g.assignment.title, pct: Math.round((g.final / g.assignment.max_marks) * 100) }));
  return (
    <div className="space-y-10">
      <PageTitle title="Your week" kicker={`${today}. Hello, ${first}.`}>
        <div className="flex flex-wrap gap-x-8 gap-y-3">
          <Figure label="handed in on time" value={s.on_time_pct === null ? "–" : `${s.on_time_pct}%`} tone={s.on_time_pct !== null && s.on_time_pct < 70 ? "late" : undefined} />
          <Figure label="average score" value={s.avg_pct === null ? "–" : `${Math.round(s.avg_pct)}%`} />
          <Figure label="marks lost to lateness" value={marks(s.total_penalty)} tone={s.total_penalty > 0 ? "late" : "good"} />
        </div>
      </PageTitle>

      <section aria-label="Your next two weeks" className="rounded-2xl border border-line bg-surface px-5 pb-4 pt-5 sm:px-7">
        <div className="mb-1 flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm font-semibold">The next two weeks, on one line</p>
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-muted">
            <li className="flex items-center gap-1.5"><span className="size-2.5 rounded-full border-2 border-ink-600 bg-surface" />due</li>
            <li className="flex items-center gap-1.5"><span className="size-2.5 rounded-full bg-ink-600" />handed in</li>
            <li className="flex items-center gap-1.5"><span className="size-2.5 rounded-full bg-ontime" />marked</li>
            <li className="flex items-center gap-1.5"><span className="h-2 w-4 rounded-r-full bg-marigold-400/60" />grace period</li>
            <li className="flex items-center gap-1.5"><span className="size-2.5 rounded-full bg-missing" />overdue</li>
          </ul>
        </div>
        <WeekLine items={weekItems(d)} />
      </section>

      <div className="grid gap-10 lg:grid-cols-[1.35fr_1fr]">
        <div className="space-y-10">
          {next ? (
            <section aria-labelledby="next-h" className="relative overflow-hidden rounded-2xl bg-ink-900 px-6 py-7 text-white sm:px-8">
              <svg aria-hidden viewBox="0 0 400 120" className="absolute -right-6 bottom-0 h-28 w-[340px] opacity-[0.12]">
                <path d="M0 110 C80 110 90 40 170 60 S280 10 400 20" fill="none" stroke="#fff" strokeWidth="6" strokeDasharray="2 14" strokeLinecap="round" />
              </svg>
              <p id="next-h" className="text-sm text-ink-200">{new Date(next.effective_deadline).getTime() < Date.now() ? "Overdue" : "Next station"}: {next.assignment.class_name}</p>
              <h2 className="mt-1 text-2xl font-bold tracking-tight">{next.assignment.title}</h2>
              <p className="mt-1 text-sm text-ink-300">{fmtDate(next.effective_deadline, next.assignment.timezone)}{next.assignment.grace_minutes ? `, then a ${next.assignment.grace_minutes}-minute grace period` : ""}</p>
              {new Date(next.effective_deadline).getTime() < Date.now() && <p className="mt-2 text-sm text-ink-200">You can still hand it in; the late rule on the assignment says what it costs. Or ask your teacher for an extension.</p>}
              <div className="mt-6 flex flex-wrap items-end justify-between gap-6">
                <Countdown deadline={next.effective_deadline} graceMinutes={next.assignment.grace_minutes} />
                <Link to={`/assignments/${next.assignment.id}`}><Button size="lg" className="bg-marigold-500 text-ink-900 hover:bg-marigold-400">{new Date(next.effective_deadline).getTime() < Date.now() ? "Open it" : "Open and hand in"}</Button></Link>
              </div>
            </section>
          ) : (
            <section className="rounded-2xl border border-dashed border-line px-6 py-8">
              <p className="text-lg font-semibold">Nothing left to hand in.</p>
              <p className="mt-1 text-sm text-muted">Everything due is in. New work appears on your line the moment a teacher sets it.</p>
            </section>
          )}

          {d.overdue.length > 0 && (
            <Section title="Past the deadline">
              <Panel className="divide-y divide-line">{d.overdue.map((i: any) => <AssignmentRow key={i.assignment.id} i={i} />)}</Panel>
            </Section>
          )}

<HomeNotices />
        </div>

        <div className="space-y-10">
          <Section title="Your receipts">
            <p className="-mt-1 mb-3 text-[13px] text-muted">Each one is proof of exactly what you handed in, and when.</p>
            {d.recent.length ? (
              <ul className="space-y-3">
                {d.recent.map((i: any, n: number) => <ReceiptStub key={i.assignment.id} i={i} delay={n * 0.05} />)}
              </ul>
            ) : <Empty title="No receipts yet">Your first hand-in gets a receipt here.</Empty>}
          </Section>
          <Section title="How your marks are going">
            <Panel className="p-4">
              {trend.length >= 2 ? (
                <div className="h-48">
                  <ResponsiveContainer>
                    <LineChart data={trend} margin={{ top: 8, right: 12, left: -18, bottom: 0 }}>
                      <CartesianGrid stroke="var(--color-line)" vertical={false} />
                      <XAxis dataKey="name" tick={{ fontSize: 12, fill: "var(--color-muted)" }} axisLine={false} tickLine={false} />
                      <YAxis domain={[0, 100]} tick={{ fontSize: 12, fill: "var(--color-muted)" }} axisLine={false} tickLine={false} unit="%" />
                      <Tooltip formatter={(v) => [`${v}%`, "Score"]} labelFormatter={(_, p) => p?.[0]?.payload?.title} contentStyle={{ borderRadius: 10, border: "1px solid var(--color-line)", fontSize: 13, background: "var(--color-surface)", color: "var(--color-slate-ink)" }} />
                      <Line type="monotone" dataKey="pct" stroke="var(--color-ink-600)" strokeWidth={2.5} dot={{ r: 4, fill: "var(--color-ink-600)" }} activeDot={{ r: 6 }} />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              ) : <p className="py-8 text-center text-sm text-muted">Your trend appears after two marked assignments.</p>}
              {d.graded.length > 0 && (
                <ul className="mt-3 divide-y divide-line border-t border-line">
                  {d.graded.slice(-4).reverse().map((g: any) => (
                    <li key={g.assignment.id}>
                      <Link to={`/assignments/${g.assignment.id}`} className="flex items-center justify-between gap-3 py-2.5 text-sm hover:text-ink-600">
                        <span className="truncate">{g.assignment.title}</span>
                        <span className="shrink-0 font-semibold num">{marks(g.final)}<span className="font-normal text-muted">/{marks(g.assignment.max_marks)}</span></span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          </Section>
        </div>
      </div>
    </div>
  );
}

/** A receipt in the student's pile: torn-off stub with the stamp it got when it arrived. */
function ReceiptStub({ i, delay }: { i: any; delay: number }) {
  const a = i.assignment;
  const late = i.state === "late";
  return (
    <motion.li initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay, duration: 0.3 }}>
      <Link to={`/assignments/${a.id}`} className="group relative flex items-center gap-4 overflow-hidden rounded-xl border border-line bg-surface py-3.5 pl-5 pr-4 hover:border-ink-300">
        <span aria-hidden className="absolute inset-y-0 left-0 w-1.5" style={{ background: classColor(a.class_color) }} />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold group-hover:text-ink-600">{a.title}</span>
          <span className="block truncate text-[13px] text-muted">{a.class_name}, received {relative(i.received_at)}</span>
        </span>
        <span className={cx("stamp shrink-0 text-[10px]", late ? "text-late" : "text-ontime")}>
          <span>{late ? "LATE" : "RECEIVED"}</span>
          <span className="text-[9px] font-semibold num">{new Date(i.received_at).toLocaleDateString("en-IN", { day: "2-digit", month: "short" }).toUpperCase()}</span>
        </span>
      </Link>
    </motion.li>
  );
}

function AssignmentRow({ i, showReceived }: { i: any; showReceived?: boolean }) {
  const a = i.assignment;
  return (
    <Link to={`/assignments/${a.id}`} className="flex items-center gap-4 px-4 py-3.5 transition-colors hover:bg-paper">
      <span className="h-9 w-1 shrink-0 rounded-full" style={{ background: classColor(a.class_color) }} />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{a.title}</span>
        <span className="block truncate text-[13px] text-muted">
          {a.class_name}, {showReceived && i.received_at ? `submitted ${relative(i.received_at)}` : `due ${fmtDate(i.effective_deadline, a.timezone)}`}
        </span>
      </span>
      {i.final !== null && i.final !== undefined
        ? <span className="text-sm font-semibold num">{marks(i.final)}/{marks(a.max_marks)}</span>
        : <StatePill state={i.state} />}
    </Link>
  );
}

export function classColor(c: string) {
  return ({ indigo: "#4560c6", emerald: "#0f9f7a", amber: "#d4900f", rose: "#d94a64", sky: "#1f8fd1", violet: "#7a5bd6", teal: "#0f8a84", orange: "#e0702a" } as Record<string, string>)[c] || "#4560c6";
}

function TeacherDesk({ d, first, today }: { d: any; first?: string; today: string }) {
  const s = d.stats;
  const piles = d.needs_attention.slice().reverse();
  const nextPile = piles.find((a: any) => a.stats.to_grade > 0);
  const summary = s.to_grade
    ? `${s.to_grade} paper${s.to_grade === 1 ? "" : "s"} to mark across ${piles.filter((a: any) => a.stats.to_grade > 0).length} pile${piles.length === 1 ? "" : "s"}${s.pending_requests ? `, and ${s.pending_requests} request${s.pending_requests === 1 ? "" : "s"} waiting for you` : ""}.`
    : s.pending_requests ? `Nothing to mark. ${s.pending_requests} request${s.pending_requests === 1 ? " is" : "s are"} waiting for you.` : "Your desk is clear.";
  return (
    <div className="space-y-10">
      <PageTitle title="Your desk" kicker={`${today}. Hello, ${first}.`}>
        <div className="flex flex-wrap items-center gap-3">
          {nextPile && <Link to={`/assignments/${nextPile.id}`}><Button size="lg" icon={<ClipboardCheck className="size-4" />}>Start marking</Button></Link>}
          <Link to="/classes"><Button size="lg" variant="secondary" icon={<Plus className="size-4" />}>Set work</Button></Link>
        </div>
      </PageTitle>
      <p className="-mt-4 max-w-2xl text-[17px] text-slate-ink/80">{summary}</p>

      <section aria-labelledby="piles-h">
        <h2 id="piles-h" className="mb-4 text-sm font-semibold">Piles on your desk</h2>
        {piles.length ? (
          <ul className="grid gap-x-6 gap-y-8 sm:grid-cols-2 xl:grid-cols-3">
            {piles.map((a: any, n: number) => <Pile key={a.id} a={a} delay={n * 0.06} />)}
          </ul>
        ) : <Empty title="All caught up" icon={<ClipboardCheck className="size-8" />}>Nothing is waiting to be marked.</Empty>}
      </section>

      <div className="grid gap-10 lg:grid-cols-[1.4fr_1fr]">
        <Section title="Open for hand-ins" action={<Link to="/classes" className="text-sm font-medium text-ink-600 hover:underline">All courses</Link>}>
          {d.active.length ? (
            <Panel className="divide-y divide-line">
              {d.active.map((a: any) => (
                <Link key={a.id} to={`/assignments/${a.id}`} className="block px-4 py-4 hover:bg-paper">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate font-medium">{a.title}</p>
                      <p className="truncate text-[13px] text-muted">{a.class_name}, closes {fmtDate(a.deadline, a.timezone)}</p>
                    </div>
                    <span className="shrink-0 text-sm num"><b>{a.stats.submitted}</b><span className="text-muted"> of {a.stats.students} in</span></span>
                  </div>
                  <div className="mt-3"><ProgressBar value={a.stats.students ? (a.stats.submitted / a.stats.students) * 100 : 0} /></div>
                </Link>
              ))}
            </Panel>
          ) : <Empty title="Nothing open right now" action={<Link to="/classes"><Button size="sm" icon={<Plus className="size-4" />}>Set work</Button></Link>} />}
        </Section>

        <div className="space-y-10">
          {s.pending_requests > 0 && (
            <Link to="/requests" className="flex items-center gap-3 rounded-xl border border-marigold-400/60 bg-marigold-100 px-4 py-3.5 hover:border-marigold-500">
              <Inbox className="size-5 text-marigold-700" />
              <span className="flex-1 text-sm"><b>{s.pending_requests}</b> request{s.pending_requests > 1 ? "s" : ""} waiting for your decision</span>
              <ArrowUpRight className="size-4 text-marigold-700" />
            </Link>
          )}
          {d.drafts.length > 0 && (
            <Section title="Drafts">
              <Panel className="divide-y divide-line">
                {d.drafts.map((a: any) => (
                  <Link key={a.id} to={`/assignments/${a.id}/edit`} className="flex items-center justify-between px-4 py-3 text-sm hover:bg-paper">
                    <span className="truncate">{a.title}</span><StatePill state="draft" />
                  </Link>
                ))}
              </Panel>
            </Section>
          )}
          <Section title="Just arrived">
            <ol className="relative space-y-0 border-l-2 border-dotted border-line pl-5">
              {d.activity.length === 0 && <p className="py-6 text-sm text-muted">No hand-ins yet.</p>}
              {d.activity.map((x: any, i: number) => (
                <li key={i} className="relative py-2.5">
                  <span aria-hidden className={cx("absolute -left-[27px] top-4 size-3 rounded-full border-2 border-surface", x.status === "late" ? "bg-late" : "bg-ink-600")} />
                  <Link to={`/assignments/${x.assignment_id}`} className="block text-sm hover:text-ink-600">
                    <span className="font-medium">{x.student}</span> handed in {x.version > 1 ? `version ${x.version} of ` : ""}<span className="text-muted">{x.assignment}</span>
                    <span className="block text-xs text-muted">{relative(x.received_at)}{x.status === "late" ? ", late" : ""}</span>
                  </Link>
                </li>
              ))}
            </ol>
          </Section>
        </div>
      </div>
    </div>
  );
}

/** One assignment's submissions as a pile of paper: thicker the more there is to mark, with its marking trail below. */
function Pile({ a, delay }: { a: any; delay: number }) {
  const st = a.stats;
  const marked = Math.max(0, st.submitted - st.to_grade);
  const stage = [
    { label: "in", n: st.submitted, of: st.students },
    { label: "marked", n: marked, of: st.submitted },
    { label: "released", n: st.released, of: st.submitted },
  ];
  return (
    <motion.li initial={{ opacity: 0, y: 12, rotate: -0.6 }} animate={{ opacity: 1, y: 0, rotate: 0 }} transition={{ delay, type: "spring", stiffness: 300, damping: 26 }} className="isolate">
      <Link to={`/assignments/${a.id}`} className={cx("pile group block rounded-2xl border border-line bg-surface p-5 transition-transform hover:-translate-y-0.5",
        st.to_grade <= 1 ? "single" : st.to_grade < 6 ? "thin" : "")}>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="flex items-center gap-2 text-[12px] text-muted"><span className="size-2 rounded-full" style={{ background: classColor(a.class_color) }} />{a.class_name}</p>
            <p className="mt-1 truncate text-[17px] font-semibold group-hover:text-ink-600">{a.title}</p>
          </div>
          {st.to_grade > 0
            ? <span className="shrink-0 text-right"><span className="block text-[28px] font-extrabold leading-none tracking-tight text-late num">{st.to_grade}</span><span className="text-[11px] text-muted">to mark</span></span>
            : <span className="shrink-0 rounded-full bg-ontime-soft px-2 py-1 text-[11px] font-semibold text-ontime">marked</span>}
        </div>
        <div className="mt-5 flex items-center" aria-label={stage.map((x) => `${x.n} ${x.label}`).join(", ")}>
          {stage.map((x, i) => {
            const full = x.of > 0 && x.n >= x.of;
            return (
              <div key={x.label} className="flex flex-1 items-center last:flex-none">
                <span className={cx("flex size-6 items-center justify-center rounded-full border-2 text-[10px] font-bold num",
                  full ? "border-ink-600 bg-ink-600 text-white" : x.n > 0 ? "border-ink-600 bg-surface text-ink-700" : "border-line bg-surface text-muted")}>{x.n}</span>
                {i < stage.length - 1 && <span className={cx("mx-1 h-0.5 flex-1", full ? "bg-ink-600" : "trail-dotted-x")} />}
              </div>
            );
          })}
        </div>
        <div className="mt-1.5 flex justify-between text-[11px] text-muted">{stage.map((x) => <span key={x.label}>{x.label}</span>)}</div>
        {st.missing > 0 && <p className="mt-3 text-[12px] text-missing">{st.missing} not handed in</p>}
      </Link>
    </motion.li>
  );
}
