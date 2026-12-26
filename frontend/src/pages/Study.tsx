import { useMutation, useQuery } from "@tanstack/react-query";
import { m as motion } from "framer-motion";
import { CalendarDays, CalendarPlus, ChevronLeft, ChevronRight, CircleCheck, ClipboardCopy, Download, Flame, Pause, Play, RotateCcw, SkipForward, Sun, Timer } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { Requests } from "./Other";
import { Button, Empty, ErrorState, Input, Modal, PageLoader, Panel, Section, Select, StatePill, Tabs, cx } from "../components/ui";
import { api, DEMO, download } from "../lib/api";
import { useAuth } from "../lib/auth";
import { clockText, PRESETS, useFocus } from "../lib/focus";
import { fmtDate, marks, relative } from "../lib/format";
import { classColor } from "./Dashboard";

function Header({ title, sub, action }: { title: string; sub?: string; action?: React.ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div><h1 className="text-[28px] font-extrabold leading-tight tracking-[-0.025em] sm:text-[36px]">{title}</h1>{sub && <p className="mt-1 text-sm text-muted">{sub}</p>}</div>
      {action}
    </div>
  );
}

const DAY = 86400000;

// ---------- To-do ----------

function TodoRow({ i, kind }: { i: any; kind: "assigned" | "missing" | "done" }) {
  const a = i.assignment;
  const when = kind === "done" ? `Turned in ${relative(i.received_at)}` : kind === "missing" ? `Was due ${relative(i.effective_deadline)}` : `Due ${relative(i.effective_deadline)}`;
  return (
    <Link to={`/assignments/${a.id}`} className="flex items-center gap-4 px-5 py-3.5 hover:bg-paper">
      <span className="h-10 w-1 shrink-0 rounded-full" style={{ background: classColor(a.class_color) }} />
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">{a.title}</p>
        <p className="truncate text-[13px] text-muted">{a.class_name}{a.topic ? ` · ${a.topic}` : ""} · {fmtDate(i.effective_deadline, a.timezone)}</p>
      </div>
      <div className="shrink-0 text-right">
        {kind === "done" && i.final != null ? <p className="text-sm font-semibold num">{marks(i.final)}/{marks(a.max_marks)}</p> : <StatePill state={i.state} />}
        <p className={cx("mt-1 text-xs", kind === "missing" ? "text-missing" : "text-muted")}>{when}</p>
      </div>
    </Link>
  );
}

export function TodoPage() {
  const { user } = useAuth();
  const [tab, setTab] = useState<"assigned" | "missing" | "done" | "requests">("assigned");
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["todo"], queryFn: () => api("/api/todo") });
  const buckets = useMemo(() => {
    if (!data) return [];
    const now = Date.now();
    const end = (days: number) => now + days * DAY;
    const groups: [string, any[]][] = [["Due in the next 7 days", []], ["Next week", []], ["Later", []]];
    for (const i of data.assigned) {
      const t = new Date(i.effective_deadline).getTime();
      groups[t <= end(7) ? 0 : t <= end(14) ? 1 : 2][1].push(i);
    }
    return groups.filter(([, xs]) => xs.length);
  }, [data]);
  if (isLoading) return <PageLoader />;
  if (error) return <ErrorState error={error} onRetry={refetch} />;
  return (
    <div>
      <Header title="To-do" sub="Everything due across your classes, in one list." />
      <Tabs value={tab} onChange={setTab} items={[
        { value: "assigned", label: "Assigned", count: data.assigned.length }, { value: "missing", label: "Missing", count: data.missing.length },
        { value: "done", label: "Done", count: data.done.length }, ...(user?.role === "student" ? [{ value: "requests" as const, label: "My requests" }] : []),
      ]} />
      <div className="mt-5 space-y-6">
        {tab === "assigned" && (!buckets.length ? <Empty icon={<CircleCheck className="size-6" />} title="All caught up">Nothing is due right now. Nice.</Empty>
          : buckets.map(([label, xs]) => (
            <section key={label}><h3 className="mb-2 text-sm font-semibold text-muted">{label}</h3>
              <Panel className="divide-y divide-line">{xs.map((i) => <TodoRow key={i.assignment.id} i={i} kind="assigned" />)}</Panel></section>
          )))}
        {tab === "missing" && (!data.missing.length ? <Empty icon={<CircleCheck className="size-6" />} title="Nothing missing">You haven't missed any deadlines.</Empty>
          : <Panel className="divide-y divide-line">{data.missing.map((i: any) => <TodoRow key={i.assignment.id} i={i} kind="missing" />)}</Panel>)}
        {tab === "done" && (!data.done.length ? <Empty title="Nothing turned in yet" />
          : <Panel className="divide-y divide-line">{data.done.map((i: any) => <TodoRow key={i.assignment.id} i={i} kind="done" />)}</Panel>)}
        {tab === "requests" && <Requests embedded />}
      </div>
    </div>
  );
}

// ---------- Calendar ----------

const dayKey = (d: Date, tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

function SubscribeModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const make = useMutation({ mutationFn: () => api("/api/calendar/feed", { method: "POST" }) });
  const url = make.data ? `${location.origin}${make.data.path}` : "";
  return (
    <Modal open={open} onClose={onClose} title="Add deadlines to your calendar" footer={<Button onClick={onClose}>Done</Button>}>
      <p className="text-sm text-muted">Get a private address that Google Calendar, Apple Calendar or Outlook can subscribe to. Deadlines, extensions and holidays stay in sync, with a reminder the day before.</p>
      {!url ? <Button className="mt-4" loading={make.isPending} onClick={() => make.mutate()} icon={<CalendarPlus className="size-4" />}>Create my calendar address</Button> : (
        <>
          <div className="mt-4 flex gap-2">
            <Input readOnly value={url} className="font-mono text-xs" onFocus={(e) => e.target.select()} aria-label="Calendar address" />
            <Button variant="secondary" icon={<ClipboardCopy className="size-4" />} onClick={() => navigator.clipboard?.writeText(url).then(() => toast.success("Address copied"), () => toast.error("Copy it by hand"))}>Copy</Button>
          </div>
          <ul className="mt-4 space-y-1.5 text-[13px] text-muted">
            <li><b className="text-slate-ink">Google Calendar:</b> Other calendars, +, From URL, paste.</li>
            <li><b className="text-slate-ink">Apple Calendar:</b> File, New Calendar Subscription, paste.</li>
            <li>Keep it private. Creating a new address turns this one off.</li>
          </ul>
        </>
      )}
    </Modal>
  );
}

export function CalendarPage() {
  const [cursor, setCursor] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const [selected, setSelected] = useState(() => iso(new Date()));
  const [subscribe, setSubscribe] = useState(false);
  const gridStart = useMemo(() => { const d = new Date(cursor); d.setDate(1 - ((d.getDay() + 6) % 7)); return d; }, [cursor]);
  const days = useMemo(() => Array.from({ length: 42 }, (_, i) => new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i)), [gridStart]);
  const start = iso(days[0]), end = iso(new Date(days[41].getFullYear(), days[41].getMonth(), days[41].getDate() + 1));
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["calendar", start, end], queryFn: () => api(`/api/calendar?start=${start}&end=${end}`) });
  const tz = data?.timezone || "Asia/Kolkata";
  const byDay = useMemo(() => {
    const m = new Map<string, any[]>();
    for (const e of data?.events || []) {
      const k = e.date || dayKey(new Date(e.at), tz);
      if (!m.has(k)) m.set(k, []);
      m.get(k)!.push(e);
    }
    return m;
  }, [data, tz]);
  const today = iso(new Date());
  const month = cursor.toLocaleDateString("en-IN", { month: "long", year: "numeric" });
  const picked = byDay.get(selected) || [];
  const shift = (n: number) => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() + n, 1));
  if (error) return <ErrorState error={error} onRetry={refetch} />;
  return (
    <div>
      <Header title="Calendar" sub="Deadlines (including your extensions) and college holidays."
        action={<div className="flex gap-2">
          <Button variant="secondary" icon={<Download className="size-4" />} onClick={() => download("/api/calendar/download.ics", "academia360-deadlines.ics")}>Download .ics</Button>
          {!DEMO && <Button icon={<CalendarPlus className="size-4" />} onClick={() => setSubscribe(true)}>Add to my calendar</Button>}
        </div>} />
      <div className="grid gap-6 lg:grid-cols-[1fr_300px]">
        <Panel className="p-4">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-lg font-semibold">{month}</h2>
            <div className="flex items-center gap-1">
              <Button variant="ghost" size="sm" onClick={() => { const d = new Date(); setCursor(new Date(d.getFullYear(), d.getMonth(), 1)); setSelected(today); }}>Today</Button>
              <button className="rounded-lg p-2 hover:bg-paper" onClick={() => shift(-1)} aria-label="Previous month"><ChevronLeft className="size-4" /></button>
              <button className="rounded-lg p-2 hover:bg-paper" onClick={() => shift(1)} aria-label="Next month"><ChevronRight className="size-4" /></button>
            </div>
          </div>
          <div className="grid grid-cols-7 text-center text-[11px] font-medium text-muted">{["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => <div key={d} className="pb-2">{d}</div>)}</div>
          <div className={cx("grid grid-cols-7 overflow-hidden rounded-xl border border-line", isLoading && "opacity-60")} role="grid" aria-label={month}>
            {days.map((d) => {
              const k = iso(d); const evs = byDay.get(k) || []; const out = d.getMonth() !== cursor.getMonth();
              const holiday = evs.find((e) => e.type === "holiday"); const dl = evs.filter((e) => e.type === "deadline");
              return (
                <button key={k} role="gridcell" aria-selected={k === selected} onClick={() => setSelected(k)}
                  className={cx("flex min-h-[84px] flex-col items-stretch gap-1 border-b border-r border-line p-1.5 text-left transition-colors [&:nth-child(7n)]:border-r-0",
                    out && "bg-paper/60 text-muted", holiday && "bg-marigold-100/50", k === selected ? "ring-2 ring-inset ring-ink-500" : "hover:bg-paper")}>
                  <span className={cx("flex size-6 items-center justify-center self-start rounded-full text-xs num", k === today && "bg-ink-600 font-semibold text-white")}>{d.getDate()}</span>
                  {holiday && <span className="truncate text-[10px] font-medium text-marigold-700">{holiday.title}</span>}
                  {dl.slice(0, 2).map((e) => (
                    <span key={e.id} className="flex items-center gap-1 truncate rounded px-1 py-0.5 text-[11px] leading-tight" style={{ background: `color-mix(in srgb, ${classColor(e.class_color)} 14%, transparent)` }}>
                      <span className="size-1.5 shrink-0 rounded-full" style={{ background: classColor(e.class_color) }} /><span className="truncate">{e.title}</span>
                    </span>
                  ))}
                  {dl.length > 2 && <span className="px-1 text-[10px] text-muted">+{dl.length - 2} more</span>}
                </button>
              );
            })}
          </div>
        </Panel>
        <Section title={new Date(selected + "T12:00:00").toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long" })}>
          {!picked.length ? <Panel className="p-6 text-center text-sm text-muted">Nothing due this day.</Panel> : (
            <Panel className="divide-y divide-line">
              {picked.map((e) => e.type === "holiday" ? (
                <div key={e.id} className="flex items-center gap-3 px-4 py-3"><Sun className="size-4 text-marigold-700" /><span className="text-sm font-medium">{e.title}</span><span className="ml-auto text-xs text-muted">Holiday</span></div>
              ) : (
                <Link key={e.id} to={e.link} className="block px-4 py-3 hover:bg-paper">
                  <p className="flex items-center gap-2 text-sm font-medium"><span className="size-2 shrink-0 rounded-full" style={{ background: classColor(e.class_color) }} />{e.title}</p>
                  <p className="mt-0.5 text-xs text-muted">{e.class_name} · {new Date(e.at).toLocaleTimeString("en-IN", { timeZone: tz, hour: "numeric", minute: "2-digit" })}{e.extended ? " · your extension" : ""}</p>
                  {e.state && e.state !== "published" && <StatePill state={e.state} className="mt-1.5" />}
                </Link>
              ))}
            </Panel>
          )}
        </Section>
      </div>
      <SubscribeModal open={subscribe} onClose={() => setSubscribe(false)} />
    </div>
  );
}

// ---------- Focus ----------

function Ring({ value, phase, children }: { value: number; phase: "focus" | "break"; children: React.ReactNode }) {
  const r = 108, c = 2 * Math.PI * r;
  return (
    <div className="relative mx-auto size-64 sm:size-72">
      <svg viewBox="0 0 240 240" className="size-full -rotate-90" aria-hidden>
        <circle cx="120" cy="120" r={r} fill="none" stroke="var(--color-line)" strokeWidth="10" />
        <motion.circle cx="120" cy="120" r={r} fill="none" stroke={phase === "focus" ? "var(--color-ink-600)" : "var(--color-ontime)"} strokeWidth="10" strokeLinecap="round"
          strokeDasharray={c} animate={{ strokeDashoffset: c * (1 - value) }} transition={{ duration: 0.5, ease: "linear" }} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">{children}</div>
    </div>
  );
}

export function FocusPage() {
  const f = useFocus();
  const todo = useQuery({ queryKey: ["todo"], queryFn: () => api("/api/todo") });
  const sum = useQuery({ queryKey: ["focus"], queryFn: () => api("/api/focus/summary") });
  const options = todo.data?.assigned || [];
  const max = Math.max(60, ...(sum.data?.days || []).map((d: any) => d.minutes));
  const progress = 1 - f.remaining / f.total;
  return (
    <div>
      <Header title="Focus" sub="Work in short, timed blocks. Each finished block is logged so you can see your study time add up." />
      <div className="grid gap-6 lg:grid-cols-[1.2fr_1fr]">
        <Panel className="p-6">
          <div className="mx-auto flex w-fit gap-1 rounded-xl bg-paper p-1" role="radiogroup" aria-label="Timer length">
            {PRESETS.map((p) => (
              <button key={p.id} role="radio" aria-checked={f.preset === p.id} disabled={f.running} onClick={() => f.setPreset(p.id)} title={p.blurb}
                className={cx("rounded-lg px-3.5 py-1.5 text-sm font-medium num transition-colors", f.preset === p.id ? "bg-surface shadow-sm" : "text-muted hover:text-slate-ink", f.running && "cursor-not-allowed")}>{p.label}</button>
            ))}
          </div>
          <div className="mt-6">
            <Ring value={progress} phase={f.phase}>
              <span className={cx("text-xs font-semibold", f.phase === "focus" ? "text-ink-600" : "text-ontime")}>{f.phase === "focus" ? "Focus" : "Break"}</span>
              <span className="mt-1 text-6xl font-bold tracking-tight num" aria-live="off">{clockText(f.remaining)}</span>
              <span className="mt-1 text-xs text-muted">{f.running ? "Phone face down. You've got this." : f.remaining === f.total ? "Ready when you are" : "Paused"}</span>
            </Ring>
          </div>
          <div className="mt-6 flex flex-wrap justify-center gap-2">
            {f.running ? <Button size="lg" variant="secondary" icon={<Pause className="size-4" />} onClick={f.pause}>Pause</Button>
              : <Button size="lg" icon={<Play className="size-4" />} onClick={f.start}>{f.remaining === f.total ? (f.phase === "focus" ? "Start focus" : "Start break") : "Resume"}</Button>}
            <Button size="lg" variant="ghost" icon={<RotateCcw className="size-4" />} onClick={f.reset} aria-label="Reset timer">Reset</Button>
            <Button size="lg" variant="ghost" icon={<SkipForward className="size-4" />} onClick={f.skip} aria-label={f.phase === "focus" ? "Skip to break" : "Skip break"}>Skip</Button>
          </div>
          <div className="mx-auto mt-6 max-w-sm">
            <label className="mb-1.5 block text-center text-xs text-muted" htmlFor="focus-on">Working on</label>
            <Select id="focus-on" value={f.assignmentId || ""} onChange={(e) => f.setAssignment(e.target.value || null)}>
              <option value="">Nothing specific</option>
              {options.map((i: any) => <option key={i.assignment.id} value={i.assignment.id}>{i.assignment.title} ({i.assignment.class_name})</option>)}
            </Select>
          </div>
        </Panel>
        <div className="space-y-6">
          <div className="grid grid-cols-3 gap-3">
            {[["Today", sum.data ? `${sum.data.today_minutes}m` : "–", Timer], ["This week", sum.data ? `${Math.floor(sum.data.week_minutes / 60)}h ${sum.data.week_minutes % 60}m` : "–", CalendarDays],
              ["Streak", sum.data ? `${sum.data.streak_days} day${sum.data.streak_days === 1 ? "" : "s"}` : "–", Flame]].map(([label, value, Icon]: any) => (
              <Panel key={label} className="p-4"><Icon className="size-4 text-ink-500" /><p className="mt-2 text-xl font-bold num">{value}</p><p className="text-xs text-muted">{label}</p></Panel>
            ))}
          </div>
          <Section title="Last 7 days">
            <Panel className="p-5">
              <div className="flex h-36 items-end gap-2">
                {(sum.data?.days || []).map((d: any) => (
                  <div key={d.date} className="flex flex-1 flex-col items-center gap-1.5">
                    <span className="text-[10px] text-muted num">{d.minutes || ""}</span>
                    <div className="w-full rounded-t-md bg-ink-500/85" style={{ height: `${Math.max(3, (d.minutes / max) * 100)}px`, opacity: d.minutes ? 1 : 0.25 }} />
                    <span className="text-[11px] text-muted">{new Date(d.date + "T12:00:00").toLocaleDateString("en-IN", { weekday: "narrow" })}</span>
                  </div>
                ))}
              </div>
            </Panel>
          </Section>
          <Section title="Where your time went this week">
            {!sum.data?.by_assignment?.length ? <Panel className="p-5 text-sm text-muted">Pick an assignment before you start and your focus time shows up here.</Panel> : (
              <Panel className="divide-y divide-line">
                {sum.data.by_assignment.map((x: any) => (
                  <Link key={x.assignment_id} to={`/assignments/${x.assignment_id}`} className="flex items-center justify-between px-4 py-3 text-sm hover:bg-paper"><span className="truncate">{x.title}</span><span className="font-semibold num">{x.minutes}m</span></Link>
                ))}
              </Panel>
            )}
          </Section>
        </div>
      </div>
    </div>
  );
}
