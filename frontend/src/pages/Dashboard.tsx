import { useQuery } from "@tanstack/react-query";
import { HomeNotices } from "../components/Community";
import { AlertTriangle, ArrowUpRight, ClipboardCheck, FileText, Inbox, Plus } from "lucide-react";
import { Link } from "react-router-dom";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Countdown } from "../components/Countdown";
import { Button, Empty, ErrorState, PageLoader, Panel, ProgressBar, Section, Stat, StatePill } from "../components/ui";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { fmtDate, fmtDay, marks, relative } from "../lib/format";
import { JoinClassButton } from "./Classes";

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

export default function Dashboard() {
  const { user } = useAuth();
  const q = useQuery({ queryKey: ["dashboard"], queryFn: () => api("/api/dashboard") });
  if (q.isLoading) return <PageLoader />;
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  const first = user?.name.replace(/^(Dr|Prof)\.?\s+/i, "").split(" ")[0];
  return (
    <div className="space-y-10">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight sm:text-[28px]">{greeting()}, {first}</h1>
          <p className="mt-1 text-sm text-muted">{new Intl.DateTimeFormat("en-IN", { weekday: "long", day: "numeric", month: "long" }).format(new Date())}</p>
        </div>
      </div>
      {q.data.teacher && <TeacherHome d={q.data.teacher} />}
      {q.data.student && <StudentHome d={q.data.student} />}
      {!q.data.teacher && !q.data.student && (
        user?.role === "student"
          ? <Empty icon={<FileText className="size-8" />} title="Join your first class" action={<JoinClassButton />}>Ask your teacher for the 6-character class code.</Empty>
          : <Empty icon={<Plus className="size-8" />} title="Create your first class" action={<Link to="/classes?new=1"><Button>Create a class</Button></Link>}>Students join with a code, or you can import a roster CSV.</Empty>
      )}
    </div>
  );
}

function StudentHome({ d }: { d: any }) {
  const next = d.upcoming[0];
  const s = d.stats;
  const trend = d.graded.map((g: any) => ({ name: fmtDay(g.assignment.deadline), title: g.assignment.title, pct: Math.round((g.final / g.assignment.max_marks) * 100) }));
  return (
    <>
      <HomeNotices />
      {next ? (
        <div className="relative overflow-hidden rounded-2xl bg-ink-900 px-6 py-7 ring-1 ring-inset ring-white/8 sm:px-8">
          <div className="absolute -right-16 -top-16 size-64 rounded-full border-[28px] border-white/[0.04]" aria-hidden />
          <div className="relative grid gap-6 md:grid-cols-[1fr_auto] md:items-end">
            <div>
              <p className="text-sm text-ink-200">Next due, {next.assignment.class_name}</p>
              <h2 className="mt-1 text-xl font-semibold text-white sm:text-2xl">{next.assignment.title}</h2>
              <p className="mt-1 text-sm text-ink-300">{fmtDate(next.effective_deadline, next.assignment.timezone)}{next.assignment.grace_minutes ? `, with a ${next.assignment.grace_minutes}-minute grace period` : ""}</p>
              <div className="mt-6"><Countdown deadline={next.effective_deadline} graceMinutes={next.assignment.grace_minutes} /></div>
            </div>
            <Link to={`/assignments/${next.assignment.id}`}>
              <Button size="lg" className="bg-marigold-500 text-ink-900 hover:bg-marigold-400">Open and submit</Button>
            </Link>
          </div>
        </div>
      ) : (
        <Panel className="px-6 py-6"><p className="font-semibold">Nothing due right now.</p><p className="text-sm text-muted">New assignments will appear here with a live countdown.</p></Panel>
      )}

      <Panel className="grid grid-cols-2 divide-line md:grid-cols-4 md:divide-x">
        <div className="p-5"><Stat label="Completion" value={s.completion_pct === null ? "–" : `${s.completion_pct}%`} sub="of assignments due so far" /></div>
        <div className="p-5"><Stat label="On time" value={s.on_time_pct === null ? "–" : `${s.on_time_pct}%`} sub="of your submissions" tone={s.on_time_pct !== null && s.on_time_pct < 70 ? "late" : undefined} /></div>
        <div className="p-5"><Stat label="Average score" value={s.avg_pct === null ? "–" : `${s.avg_pct}%`} sub="released marks only" /></div>
        <div className="p-5"><Stat label="Marks lost to lateness" value={marks(s.total_penalty)} tone={s.total_penalty > 0 ? "late" : undefined} sub="across all assignments" /></div>
      </Panel>

      <div className="grid gap-8 lg:grid-cols-[1.25fr_1fr] [&>*]:min-w-0">
        <div className="space-y-8">
          {d.overdue.length > 0 && (
            <Section title="Overdue">
              <Panel className="divide-y divide-line">
                {d.overdue.map((i: any) => <AssignmentRow key={i.assignment.id} i={i} />)}
              </Panel>
            </Section>
          )}
          <Section title="Coming up">
            {d.upcoming.length ? (
              <Panel className="divide-y divide-line">{d.upcoming.slice(0, 8).map((i: any) => <AssignmentRow key={i.assignment.id} i={i} />)}</Panel>
            ) : <Empty title="No upcoming deadlines" />}
          </Section>
          <Section title="Recent submissions">
            {d.recent.length ? (
              <Panel className="divide-y divide-line">{d.recent.map((i: any) => <AssignmentRow key={i.assignment.id} i={i} showReceived />)}</Panel>
            ) : <Empty title="No submissions yet" />}
          </Section>
        </div>
        <Section title="Score trend">
          <Panel className="p-4">
            {trend.length >= 2 ? (
              <div className="h-56">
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
            ) : <p className="py-10 text-center text-sm text-muted">Your trend appears after two graded assignments.</p>}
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
    </>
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

function TeacherHome({ d }: { d: any }) {
  const s = d.stats;
  return (
    <>
      <Panel className="grid grid-cols-2 md:grid-cols-4 md:divide-x divide-line">
        <div className="p-5"><Stat label="Students" value={s.students} sub={`in ${s.classes} class${s.classes === 1 ? "" : "es"}`} /></div>
        <div className="p-5"><Stat label="Assignments" value={s.assignments} /></div>
        <Link to="/classes" className="p-5 hover:bg-paper"><Stat label="Waiting to grade" value={s.to_grade} tone={s.to_grade ? "late" : undefined} sub="submissions" /></Link>
        <Link to="/requests" className="p-5 hover:bg-paper"><Stat label="Open requests" value={s.pending_requests} sub="extensions and re-evaluations" tone={s.pending_requests ? "late" : undefined} /></Link>
      </Panel>

      <div className="grid gap-8 lg:grid-cols-[1.5fr_1fr] [&>*]:min-w-0">
        <div className="space-y-8">
          <Section title="Needs your attention">
            {d.needs_attention.length ? (
              <Panel className="divide-y divide-line">
                {d.needs_attention.slice().reverse().map((a: any) => (
                  <div key={a.id} className="flex flex-wrap items-center gap-4 px-4 py-3.5">
                    <span className="h-9 w-1 shrink-0 rounded-full" style={{ background: classColor(a.class_color) }} />
                    <div className="min-w-0 flex-1">
                      <Link to={`/assignments/${a.id}`} className="block truncate font-medium hover:text-ink-600">{a.title}</Link>
                      <p className="truncate text-[13px] text-muted">{a.class_name}, {new Date(a.deadline) < new Date() ? "closed" : "due"} {fmtDay(a.deadline, a.timezone)}</p>
                    </div>
                    <div className="flex items-center gap-4 text-[13px] num">
                      {a.stats.to_grade > 0 && <span className="font-medium text-late">{a.stats.to_grade} to grade</span>}
                      {a.stats.missing > 0 && <span className="text-missing">{a.stats.missing} missing</span>}
                      {a.stats.to_grade === 0 && a.stats.released < a.stats.submitted && <span className="text-ink-700">Marks not released</span>}
                    </div>
                    <Link to={`/assignments/${a.id}`}><Button size="sm" variant="secondary" icon={<ClipboardCheck className="size-3.5" />}>Open</Button></Link>
                  </div>
                ))}
              </Panel>
            ) : <Empty title="All caught up" icon={<ClipboardCheck className="size-8" />}>Nothing is waiting for grading.</Empty>}
          </Section>

          <Section title="Open now" action={<Link to="/classes" className="text-sm font-medium text-ink-600 hover:underline">All classes</Link>}>
            {d.active.length ? (
              <Panel className="divide-y divide-line">
                {d.active.map((a: any) => (
                  <Link key={a.id} to={`/assignments/${a.id}`} className="block px-4 py-4 hover:bg-paper">
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate font-medium">{a.title}</p>
                        <p className="truncate text-[13px] text-muted">{a.class_name}, due {fmtDate(a.deadline, a.timezone)}</p>
                      </div>
                      <span className="shrink-0 text-sm num"><b>{a.stats.submitted}</b><span className="text-muted">/{a.stats.students}</span></span>
                    </div>
                    <div className="mt-3"><ProgressBar value={a.stats.students ? (a.stats.submitted / a.stats.students) * 100 : 0} /></div>
                  </Link>
                ))}
              </Panel>
            ) : <Empty title="No open assignments" action={<Link to="/classes"><Button size="sm" icon={<Plus className="size-4" />}>New assignment</Button></Link>} />}
          </Section>
        </div>

        <div className="space-y-8">
          {s.pending_requests > 0 && (
            <Link to="/requests" className="flex items-center gap-3 rounded-xl border border-marigold-400/50 bg-marigold-100 px-4 py-3.5 hover:border-marigold-500">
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
          <Section title="Latest submissions">
            <Panel className="divide-y divide-line">
              {d.activity.length === 0 && <p className="px-4 py-8 text-center text-sm text-muted">No submissions yet.</p>}
              {d.activity.map((x: any, i: number) => (
                <Link key={i} to={`/assignments/${x.assignment_id}`} className="flex items-start gap-3 px-4 py-3 hover:bg-paper">
                  {x.status === "late" ? <AlertTriangle className="mt-0.5 size-4 shrink-0 text-late" /> : <FileText className="mt-0.5 size-4 shrink-0 text-ontime" />}
                  <span className="min-w-0 text-sm">
                    <span className="font-medium">{x.student}</span> submitted {x.version > 1 ? `version ${x.version} of ` : ""}<span className="text-muted">{x.assignment}</span>
                    <span className="block text-xs text-muted">{relative(x.received_at)}{x.status === "late" ? ", late" : ""}</span>
                  </span>
                </Link>
              ))}
            </Panel>
          </Section>
        </div>
      </div>
    </>
  );
}
