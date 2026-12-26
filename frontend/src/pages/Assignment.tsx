import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, m as motion } from "framer-motion";
import { Bell, CalendarClock, ChevronLeft, Copy as CopyIcon, Dna, Download, FileUp, History, MessageSquare, Pencil, Scale, Send, Sparkles, UploadCloud } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { Countdown } from "../components/Countdown";
import { Receipt, type Sub } from "../components/Receipt";
import { WorkLine, type Station } from "../components/Trail";
import { Avatar, Button, Empty, ErrorState, Field, Input, Modal, PageLoader, Panel, ProgressBar, Section, Select, StatePill, Tabs, Textarea, cx } from "../components/ui";
import { PrivateComments } from "../components/Classwork";
import { api, DEMO, download, uploadWithProgress } from "../lib/api";
import { bytes, duration, fmtDate, fmtExact, fmtDay, fromLocalInput, marks, relative, toLocalInput } from "../lib/format";

export default function AssignmentPage() {
  const { assignmentId } = useParams();
  const q = useQuery({ queryKey: ["assignment", assignmentId], queryFn: () => api(`/api/assignments/${assignmentId}`) });
  if (q.isLoading) return <PageLoader />;
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  return q.data.role === "student" ? <StudentWorkspace a={q.data} /> : <TeacherBoard a={q.data} />;
}

export function policySentences(a: any): string[] {
  const p = a.policy;
  const out: string[] = [];
  const unit = p.penalty_unit === "hour" ? "hour" : p.day_counting === "working" ? "working day" : "day";
  if (Number(p.penalty_rate) === 0) out.push("No marks are deducted for late submission.");
  else out.push(`${p.penalty_mode === "percent" ? `${marks(p.penalty_rate)}% of the maximum marks` : `${marks(p.penalty_rate)} mark${p.penalty_rate === 1 ? "" : "s"}`} is deducted for each late ${unit}${p.rounding === "ceil" ? ", and a part counts as a whole" : ", prorated to the minute"}.`);
  if (p.grace_minutes) out.push(`A ${p.grace_minutes}-minute grace period follows the deadline. Lateness after it is counted from the deadline itself.`);
  if (p.day_counting === "working") out.push("Sundays and listed holidays don't count as late days.");
  if (p.max_penalty !== null && Number(p.penalty_rate) > 0) out.push(`The deduction never exceeds ${marks(p.max_penalty)} marks.`);
  if (Number(p.min_marks) > 0) out.push(`Penalties never take marks below ${marks(p.min_marks)}.`);
  if (p.hard_cutoff) out.push(`Submissions close completely at ${fmtDate(p.hard_cutoff, a.timezone)}.`);
  out.push(a.graded_version === "latest_on_time" ? "If you resubmit late, your latest on-time version is graded." : "Your latest version is the one graded.");
  return out;
}

function Header({ a, right }: { a: any; right?: React.ReactNode }) {
  return (
    <div className="space-y-3">
      <Link to={`/classes/${a.class_id}`} className="inline-flex items-center gap-1 text-sm text-muted hover:text-slate-ink"><ChevronLeft className="size-4" />{a.class_name}</Link>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-[28px] font-extrabold leading-tight tracking-[-0.025em] sm:text-[36px]">{a.title}</h1>
          <p className="mt-1 text-sm text-muted">{marks(a.max_marks)} marks, due {fmtDate(a.deadline, a.timezone, true)} <span className="text-xs">({a.timezone})</span></p>
        </div>
        {right}
      </div>
    </div>
  );
}

/* ------------------------------ Student ------------------------------ */

function StudentWorkspace({ a }: { a: any }) {
  const me = a.me;
  const qc = useQueryClient();
  const subs = useQuery({ queryKey: ["my-subs", a.id], queryFn: () => api<Sub[]>(`/api/assignments/${a.id}/my-submissions`) });
  const [justSubmitted, setJustSubmitted] = useState<string | null>(null);
  const [extOpen, setExtOpen] = useState(false);
  const [appealOpen, setAppealOpen] = useState(false);
  const latest = subs.data?.[0];
  const released = me.grade?.status === "released";
  const deadlinePassed = new Date(me.effective_deadline).getTime() < Date.now();
  const extended = me.effective_deadline !== a.deadline && new Date(me.effective_deadline) > new Date(a.deadline);
  const cutoffPassed = a.policy.hard_cutoff && new Date(a.policy.hard_cutoff) < new Date();

  const refresh = () => { qc.invalidateQueries({ queryKey: ["assignment", a.id] }); qc.invalidateQueries({ queryKey: ["my-subs", a.id] }); qc.invalidateQueries({ queryKey: ["dashboard"] }); };
  const appeals = useQuery({ queryKey: ["appeals"], queryFn: () => api<any[]>("/api/appeals") });
  const trail = studentTrail(a, me, subs.data || [], (appeals.data || []).filter((x) => x.assignment_id === a.id));

  return (
    <div className="space-y-8">
      <Header a={a} right={<StatePill state={me.state} className="h-7 px-3 text-[13px]" />} />
      <div className="rounded-2xl border border-line bg-surface px-5 py-5 sm:px-6">
        <p className="mb-4 text-sm font-semibold">The trail of this piece of work</p>
        <WorkLine stations={trail} label="The trail of this piece of work" />
      </div>
      <div className="grid gap-8 lg:grid-cols-[1fr_400px] [&>*]:min-w-0">
        <div className="min-w-0 space-y-8">
          {released && <ResultCard a={a} me={me} onAppeal={() => setAppealOpen(true)} />}
          {!released && me.evaluation && me.evaluation.status === "late" && (
            <Panel className="border-late/30 bg-late-soft/40 p-5">
              <p className="font-semibold text-late">Submitted late: {marks(me.penalty)} mark{me.penalty === 1 ? "" : "s"} will be deducted</p>
              <ul className="mt-2 space-y-1 text-sm text-slate-ink/80">{me.explanation.map((e: string, i: number) => <li key={i}>{e}</li>)}</ul>
              <p className="mt-3 text-sm">Had a genuine reason? <button className="font-medium text-ink-600 hover:underline" onClick={() => setExtOpen(true)}>Ask your teacher for an exemption</button>.</p>
            </Panel>
          )}
          <Section title="Instructions">
            <Panel className="p-5">
              {a.description ? <p className="whitespace-pre-wrap text-[15px] leading-relaxed">{a.description}</p> : <p className="text-sm text-muted">No instructions were added.</p>}
              {a.criteria.length > 0 && (
                <div className="mt-5 border-t border-line pt-4">
                  <p className="text-sm font-semibold">How it's marked</p>
                  <table className="mt-2 w-full text-sm">
                    <tbody className="divide-y divide-line">
                      {a.criteria.map((c: any) => (
                        <tr key={c.id}><td className="py-2 pr-3">{c.title}{c.description && <span className="block text-xs text-muted">{c.description}</span>}</td><td className="py-2 text-right num">{marks(c.max_marks)}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Panel>
          </Section>
          <Section title="Late submission policy">
            <Panel className="p-5">
              <ul className="space-y-2 text-sm leading-relaxed">{policySentences(a).map((s) => <li key={s} className="flex gap-2.5"><Scale className="mt-0.5 size-4 shrink-0 text-ink-400" />{s}</li>)}</ul>
              {!released && <WhatIf a={a} />}
            </Panel>
          </Section>
          <PrivateComments assignmentId={a.id} />
          <Discussion assignmentId={a.id} />
        </div>

        <div className="space-y-6">
          <Panel className="overflow-hidden">
            <div className="bg-ink-900 px-5 py-5">
              <p className="text-sm text-ink-200">{extended ? "Your extended deadline" : "Deadline"}</p>
              <p className="font-medium text-white">{fmtDate(me.effective_deadline, a.timezone)}</p>
              {!me.submission && <div className="mt-4 scale-[0.8] origin-left"><Countdown deadline={me.effective_deadline} graceMinutes={a.policy.grace_minutes} /></div>}
              {me.submission && <p className="mt-2 text-sm text-ink-200">Submitted {relative(me.submission.received_at)}</p>}
            </div>
            <div className="p-5">
              {released ? (
                <p className="text-sm text-muted">Your marks are released, so new versions are locked. Ask your teacher if you need to resubmit.</p>
              ) : a.status === "closed" || cutoffPassed ? (
                <p className="text-sm text-muted">Submissions are closed for this assignment.</p>
              ) : (
                <Uploader a={a} versions={subs.data?.length || 0} onDone={(id) => { setJustSubmitted(id); refresh(); }} />
              )}
              {!released && !me.submission && (
                <button onClick={() => setExtOpen(true)} className="mt-4 flex items-center gap-2 text-sm font-medium text-ink-600 hover:underline">
                  <CalendarClock className="size-4" />{deadlinePassed ? "Request an extension or exemption" : "Need more time? Request an extension"}
                </button>
              )}
            </div>
          </Panel>
          {latest && (
            <AnimatePresence mode="wait">
              <div key={latest.id}><Receipt sub={latest} tz={a.timezone} title={a.title} animate={justSubmitted === latest.id} /></div>
            </AnimatePresence>
          )}
          {subs.data && subs.data.length > 1 && (
            <Section title="Version history">
              <Panel className="divide-y divide-line">
                {subs.data.map((s) => (
                  <div key={s.id} className="flex items-center gap-3 px-4 py-3 text-sm">
                    <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-paper text-xs font-semibold num">v{s.version}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{s.filename}</span>
                      <span className="block text-xs text-muted">{fmtExact(s.received_at, a.timezone)}</span>
                    </span>
                    <StatePill state={s.current_status || s.status_at_receipt} />
                  </div>
                ))}
              </Panel>
            </Section>
          )}
        </div>
      </div>
      <ExtensionModal a={a} open={extOpen} onClose={() => setExtOpen(false)} deadlinePassed={deadlinePassed || !!me.submission} />
      <AppealModal a={a} open={appealOpen} onClose={() => setAppealOpen(false)} />
    </div>
  );
}

function studentTrail(a: any, me: any, subs: Sub[], queries: any[]): Station[] {
  const tz = a.timezone;
  const now = Date.now();
  const due = new Date(me.effective_deadline).getTime();
  const extended = me.effective_deadline !== a.deadline && due > new Date(a.deadline).getTime();
  const out: Station[] = [{ key: "set", label: "Set", when: fmtDay(a.opens_at || a.created_at, tz), tone: "done", detail: `${marks(a.max_marks)} marks` }];
  const versions = [...subs].reverse(); // oldest first
  const shown = versions.length > 3 ? [versions[0], versions[versions.length - 1]] : versions;
  shown.forEach((v) => {
    const st = v.current_status || v.status_at_receipt;
    out.push({ key: v.id, label: versions.length > 3 && v === versions[versions.length - 1] ? `Handed in v${v.version} (of ${versions.length})` : `Handed in v${v.version}`,
      when: fmtExact(v.received_at, tz), tone: st === "late" ? "late" : "done",
      detail: <span className="font-mono text-[11px]">{v.receipt_id}</span> });
  });
  const released = me.grade?.status === "released";
  if (!versions.length) out.push({ key: "hand-in", label: due < now ? "Not handed in" : "Hand it in", tone: due < now ? "missing" : "now", detail: due < now ? "Ask for an extension if you had a reason" : "Your receipt appears here" });
  out.push({ key: "deadline", label: extended ? "Extended deadline" : "Deadline", when: fmtExact(me.effective_deadline, tz),
    tone: due < now ? "done" : "next", detail: a.policy.grace_minutes ? `then ${a.policy.grace_minutes} min grace` : undefined });
  out.push(released
    ? { key: "marked", label: "Marked", when: me.grade.released_at ? fmtDay(me.grade.released_at, tz) : undefined, tone: "good", detail: <b className="num">{marks(me.final)} / {marks(a.max_marks)}</b> }
    : { key: "marked", label: "Marked", tone: "next", detail: "Your teacher marks it, then releases it" });
  for (const q of queries) {
    out.push({ key: `q-${q.id}`, label: "You queried a mark", when: fmtDay(q.created_at, tz), tone: "done" });
    out.push(q.status === "open"
      ? { key: `qa-${q.id}`, label: "Answer", tone: "now", detail: "Waiting for your teacher" }
      : { key: `qa-${q.id}`, label: q.outcome === "changed" ? "Mark changed" : "Answered", when: q.resolved_at ? fmtDay(q.resolved_at, tz) : undefined, tone: "good",
          detail: q.outcome === "changed" ? <b className="num">{marks(q.awarded)} / {marks(q.max_marks)}</b> : undefined });
  }
  return out;
}

function Uploader({ a, versions, onDone }: { a: any; versions: number; onDone: (id: string) => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [note, setNote] = useState("");
  const [drag, setDrag] = useState(false);
  const [pct, setPct] = useState<number | null>(null);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const accept = a.allowed_types.map((t: string) => "." + t).join(",");

  const pick = (f: File | undefined | null) => {
    setError("");
    if (!f) return;
    const ext = f.name.split(".").pop()?.toLowerCase() || "";
    if (!a.allowed_types.includes(ext)) { setError(`.${ext} files aren't accepted here. Allowed: ${a.allowed_types.map((t: string) => "." + t).join(", ")}`); return; }
    if (f.size === 0) { setError("That file is empty."); return; }
    if (f.size > a.max_file_mb * 1048576) { setError(`That file is ${bytes(f.size)}; the limit is ${a.max_file_mb} MB.`); return; }
    setFile(f);
  };

  async function submit() {
    if (!file) return;
    const fd = new FormData();
    fd.append("file", file);
    if (note.trim()) fd.append("note", note.trim());
    setPct(0);
    setError("");
    try {
      const r = await uploadWithProgress(`/api/assignments/${a.id}/submit`, fd, setPct);
      if (r.duplicate) toast.info(r.message);
      else toast.success(`Received. Receipt ${r.submission.receipt_id}`);
      setFile(null);
      setNote("");
      onDone(r.submission.id);
    } catch (e) {
      setError((e as Error).message);
    }
    setPct(null);
  }

  return (
    <div>
      <div
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); pick(e.dataTransfer.files?.[0]); }}
        onClick={() => input.current?.click()} role="button" tabIndex={0} onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && input.current?.click()}
        className={cx("flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-4 py-7 text-center transition-colors",
          drag ? "border-ink-500 bg-ink-50" : "border-line hover:border-ink-300 hover:bg-paper")}>
        <UploadCloud className={cx("size-7", drag ? "text-ink-600" : "text-ink-300")} />
        {file ? (
          <p className="mt-2 text-sm"><span className="font-medium">{file.name}</span> <span className="text-muted">({bytes(file.size)})</span></p>
        ) : (
          <>
            <p className="mt-2 text-sm font-medium">{versions ? "Upload a new version" : "Drop your file here or click to browse"}</p>
            <p className="mt-1 text-xs text-muted">{a.allowed_types.map((t: string) => "." + t).join(" ")} up to {a.max_file_mb} MB</p>
          </>
        )}
        <input ref={input} type="file" accept={accept} className="hidden" onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ""; }} />
      </div>
      {file && <Input className="mt-3" placeholder="Note for your teacher (optional)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />}
      {pct !== null && <div className="mt-3"><ProgressBar value={pct} /><p className="mt-1 text-xs text-muted num">Uploading {pct}%</p></div>}
      {error && <p className="mt-3 rounded-lg bg-missing-soft px-3 py-2 text-sm text-missing" role="alert">{error}</p>}
      <Button className="mt-3 w-full" size="lg" disabled={!file} loading={pct !== null} onClick={submit} icon={<FileUp className="size-4" />}>
        {versions ? `Submit version ${versions + 1}` : "Submit"}
      </Button>
      <p className="mt-2 text-center text-xs text-muted">The receipt time is when our server finishes receiving your file.</p>
    </div>
  );
}

function WhatIf({ a }: { a: any }) {
  const [when, setWhen] = useState(() => toLocalInput(new Date(Math.max(Date.now(), new Date(a.deadline).getTime() + 26 * 3600000)).toISOString(), a.timezone));
  const [awarded, setAwarded] = useState(String(Math.round(a.max_marks * 0.85)));
  const iso = fromLocalInput(when, a.timezone);
  const q = useQuery({
    queryKey: ["simulate", a.id, iso, awarded],
    queryFn: () => api(`/api/assignments/${a.id}/simulate?at=${encodeURIComponent(iso!)}&awarded=${Number(awarded) || 0}`),
    enabled: !!iso, placeholderData: (p) => p,
  });
  return (
    <div className="mt-5 rounded-xl bg-paper p-4">
      <p className="text-sm font-semibold">What if?</p>
      <p className="text-xs text-muted">See what a submission at a given time would cost, using your real deadline and any extension.</p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <Field label="If I submit at"><Input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} /></Field>
        <Field label="And I earn"><Input type="number" min={0} max={a.max_marks} step="0.5" value={awarded} onChange={(e) => setAwarded(e.target.value)} /></Field>
      </div>
      {q.data && (
        <div className="mt-3 flex flex-wrap items-baseline gap-x-6 gap-y-1">
          <p className="text-sm"><StatePill state={q.data.accepted ? q.data.status : "rejected"} label={q.data.accepted ? undefined : "Not accepted"} /></p>
          <p className="text-sm">Deduction <b className="num">{marks(q.data.penalty)}</b></p>
          <p className="text-sm">Final <b className="num">{marks(q.data.final)}</b>/{marks(a.max_marks)}</p>
        </div>
      )}
    </div>
  );
}

function ResultCard({ a, me, onAppeal }: { a: any; me: any; onAppeal: () => void }) {
  const pct = me.final !== null ? (me.final / a.max_marks) * 100 : 0;
  return (
    <Panel className="overflow-hidden">
      <div className="flex flex-wrap items-center gap-6 px-6 py-6">
        <div className="relative size-24 shrink-0">
          <svg viewBox="0 0 36 36" className="size-24 -rotate-90">
            <circle cx="18" cy="18" r="15.5" fill="none" stroke="var(--color-line)" strokeWidth="3.2" />
            <motion.circle cx="18" cy="18" r="15.5" fill="none" stroke="var(--color-ink-600)" strokeWidth="3.2" strokeLinecap="round"
              strokeDasharray={97.4} initial={{ strokeDashoffset: 97.4 }} animate={{ strokeDashoffset: 97.4 * (1 - pct / 100) }} transition={{ duration: 0.9, ease: "easeOut" }} />
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center">
            <span className="text-2xl font-bold num leading-none">{marks(me.final)}</span>
            <span className="text-xs text-muted">of {marks(a.max_marks)}</span>
          </div>
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-sm text-muted">Your marks</p>
          <p className="text-lg font-semibold">
            {marks(me.grade.awarded)} awarded{me.penalty > 0 ? `, ${marks(me.penalty)} deducted for lateness` : ""}
          </p>
          {me.grade.feedback && <p className="mt-2 rounded-lg bg-paper px-3 py-2 text-sm leading-relaxed">"{me.grade.feedback}"</p>}
        </div>
      </div>
      {a.criteria.length > 0 && (
        <div className="border-t border-line px-6 py-4">
          <table className="w-full text-sm">
            <tbody className="divide-y divide-line">
              {a.criteria.map((c: any) => {
                const s = me.grade.criteria_scores?.[c.id];
                return (
                  <tr key={c.id}>
                    <td className="py-2.5 pr-3">{c.title}{s?.comment && <span className="block text-xs text-muted">{s.comment}</span>}</td>
                    <td className="w-40 py-2.5"><ProgressBar value={s ? (s.score / c.max_marks) * 100 : 0} /></td>
                    <td className="w-16 py-2.5 text-right num"><b>{marks(s?.score)}</b>/{marks(c.max_marks)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <details className="group border-t border-line px-6 py-4">
        <summary className="cursor-pointer list-none text-sm font-medium text-ink-600">How your final mark was worked out</summary>
        <ol className="mt-3 list-decimal space-y-1 pl-5 text-sm text-slate-ink/85">{me.explanation.map((e: string, i: number) => <li key={i}>{e}</li>)}</ol>
      </details>
      <div className="flex items-center justify-between border-t border-line bg-paper/60 px-6 py-3">
        <p className="text-xs text-muted">Released {relative(me.grade.released_at)}{me.grade.ai_assisted ? ". Marked with AI assistance and reviewed by your teacher." : ""}</p>
        <Button size="sm" variant="secondary" onClick={onAppeal}>Ask about my marks</Button>
      </div>
      <MyQueries assignmentId={a.id} />
    </Panel>
  );
}

function MyQueries({ assignmentId }: { assignmentId: string }) {
  const q = useQuery({ queryKey: ["appeals"], queryFn: () => api<any[]>("/api/appeals") });
  const mine = (q.data || []).filter((p) => p.assignment_id === assignmentId);
  if (!mine.length) return null;
  return (
    <div className="space-y-3 border-t border-line px-6 py-4">
      <p className="text-sm font-semibold">Your mark queries</p>
      {mine.map((p) => (
        <div key={p.id} className="rounded-xl bg-paper px-4 py-3 text-sm">
          <div className="flex flex-wrap items-center gap-2 text-[13px]">
            <span className={cx("rounded px-1.5 py-px text-[12px] font-semibold",
              p.status === "open" ? "bg-late-soft text-late" : p.outcome ? "bg-ontime-soft text-ontime" : "bg-ink-50 text-ink-700")}>
              {p.status === "open" ? "Waiting for your teacher" : p.outcome ? "Marks changed" : "Answered"}</span>
            {p.criteria.length > 0 && <span className="text-muted">{p.criteria.map((c: any) => c.title).join(", ")}</span>}
            <span className="ml-auto text-muted">{relative(p.created_at)}</span>
          </div>
          <p className="mt-1.5 text-muted">{p.message}</p>
          {p.response && <p className="mt-2 border-l-2 border-ink-300 pl-3">{p.response}</p>}
          {p.outcome && <p className="mt-1.5 text-[13px] font-medium text-ontime num">{marks(p.outcome.before.awarded)} → {marks(p.outcome.after.awarded)} marks</p>}
        </div>
      ))}
    </div>
  );
}

function ExtensionModal({ a, open, onClose, deadlinePassed }: { a: any; open: boolean; onClose: () => void; deadlinePassed: boolean }) {
  const qc = useQueryClient();
  const [kind, setKind] = useState<"extension" | "exemption">(deadlinePassed ? "exemption" : "extension");
  const [reason, setReason] = useState("");
  const [when, setWhen] = useState(() => toLocalInput(new Date(new Date(a.deadline).getTime() + 3 * 86400000).toISOString(), a.timezone));
  useEffect(() => { setKind(deadlinePassed ? "exemption" : "extension"); }, [deadlinePassed]);
  const m = useMutation({
    mutationFn: () => api(`/api/assignments/${a.id}/extensions`, { body: { kind, reason, requested_deadline: kind === "extension" ? fromLocalInput(when, a.timezone) : null } }),
    onSuccess: () => { toast.success("Request sent to your teacher"); qc.invalidateQueries({ queryKey: ["extensions"] }); onClose(); setReason(""); },
    onError: (e) => toast.error((e as Error).message),
  });
  return (
    <Modal open={open} onClose={onClose} title="Ask your teacher" footer={<>
      <Button variant="ghost" onClick={onClose}>Cancel</Button>
      <Button loading={m.isPending} disabled={reason.trim().length < 10} onClick={() => m.mutate()} icon={<Send className="size-4" />}>Send request</Button></>}>
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-2">
          {(["extension", "exemption"] as const).map((k) => (
            <button key={k} onClick={() => setKind(k)} className={cx("rounded-xl border p-3 text-left transition-colors", kind === k ? "border-ink-500 bg-ink-50" : "border-line hover:border-ink-300")}>
              <p className="text-sm font-semibold">{k === "extension" ? "More time" : "Waive the penalty"}</p>
              <p className="text-xs text-muted">{k === "extension" ? "Move your personal deadline" : "For medical or exceptional cases"}</p>
            </button>
          ))}
        </div>
        {kind === "extension" && <Field label="New deadline you're asking for" hint={`Times are in ${a.timezone}.`}><Input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} /></Field>}
        <Field label="Reason" hint="Your teacher sees this. Mention any document you can show (minimum 10 characters).">
          <Textarea rows={4} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

function AppealModal({ a, open, onClose }: { a: any; open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [msg, setMsg] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const m = useMutation({
    mutationFn: () => api(`/api/assignments/${a.id}/appeals`, { body: { message: msg, criteria: picked } }),
    onSuccess: () => { toast.success("Query sent. Your teacher will look at it again."); qc.invalidateQueries({ queryKey: ["appeals"] }); onClose(); setMsg(""); setPicked([]); },
    onError: (e) => toast.error((e as Error).message),
  });
  return (
    <Modal open={open} onClose={onClose} title="Ask about my marks" footer={<>
      <Button variant="ghost" onClick={onClose}>Cancel</Button>
      <Button loading={m.isPending} disabled={msg.trim().length < 10} onClick={() => m.mutate()} icon={<Send className="size-4" />}>Send query</Button></>}>
      <div className="space-y-4">
        {a.criteria.length > 0 && (
          <fieldset>
            <legend className="text-sm font-medium">Which parts? <span className="font-normal text-muted">(leave empty for the whole mark)</span></legend>
            <div className="mt-2 flex flex-wrap gap-2">
              {a.criteria.map((c: any) => {
                const on = picked.includes(c.id);
                return (
                  <button key={c.id} type="button" aria-pressed={on} onClick={() => setPicked(on ? picked.filter((x) => x !== c.id) : [...picked, c.id])}
                    className={cx("rounded-full border px-3 py-1.5 text-[13px]", on ? "border-ink-600 bg-ink-50 text-ink-700" : "border-line hover:border-ink-300")}>{c.title}</button>
                );
              })}
            </div>
          </fieldset>
        )}
        <Field label="What should your teacher look at again?" hint="Point to the exact part of your work, like a page or a question, and say why you think it deserves more.">
          <Textarea rows={5} value={msg} onChange={(e) => setMsg(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

function Discussion({ assignmentId }: { assignmentId: string }) {
  const qc = useQueryClient();
  const [body, setBody] = useState("");
  const q = useQuery({ queryKey: ["comments", assignmentId], queryFn: () => api(`/api/assignments/${assignmentId}/comments`) });
  const post = useMutation({
    mutationFn: () => api(`/api/assignments/${assignmentId}/comments`, { body: { body } }),
    onSuccess: () => { setBody(""); qc.invalidateQueries({ queryKey: ["comments", assignmentId] }); },
    onError: (e) => toast.error((e as Error).message),
  });
  return (
    <Section title="Questions and answers">
      <Panel className="p-5">
        {q.data?.length === 0 && <p className="pb-4 text-sm text-muted">No questions yet. Questions here are visible to the whole class.</p>}
        <div className="space-y-4">
          {q.data?.map((c: any) => (
            <div key={c.id} className="flex gap-3">
              <Avatar name={c.author} size={30} />
              <div className="min-w-0">
                <p className="text-sm"><span className="font-medium">{c.author}</span>{c.is_staff && <span className="ml-1.5 rounded bg-ink-100 px-1.5 py-0.5 text-[11px] font-medium text-ink-700">Teacher</span>} <span className="text-xs text-muted">{relative(c.created_at)}</span></p>
                <p className="mt-0.5 whitespace-pre-wrap text-sm leading-relaxed">{c.body}</p>
              </div>
            </div>
          ))}
        </div>
        <div className="mt-4 flex gap-2 border-t border-line pt-4">
          <Input placeholder="Ask a question about this assignment" value={body} onChange={(e) => setBody(e.target.value)} onKeyDown={(e) => e.key === "Enter" && body.trim() && post.mutate()} aria-label="Question for the class" />
          <Button variant="secondary" disabled={!body.trim()} loading={post.isPending} onClick={() => post.mutate()} icon={<MessageSquare className="size-4" />}>Post</Button>
        </div>
      </Panel>
    </Section>
  );
}

/* ------------------------------ Teacher ------------------------------ */

type Filter = "all" | "submitted" | "late" | "missing" | "pending" | "graded" | "released";

function TeacherBoard({ a }: { a: any }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const q = useQuery({ queryKey: ["roster", a.id], queryFn: () => api(`/api/assignments/${a.id}/roster`), refetchInterval: 20000 });
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [grant, setGrant] = useState<any>(null);
  const [simOpen, setSimOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  const remind = useMutation({ mutationFn: () => api(`/api/assignments/${a.id}/remind`, { method: "POST" }), onSuccess: (r) => toast.success(`Reminder sent to ${r.reminded} student${r.reminded === 1 ? "" : "s"}`) });
  const release = useMutation({
    mutationFn: () => api(`/api/assignments/${a.id}/release`, { body: {} }),
    onSuccess: (r) => { toast.success(`Marks released to ${r.released} student${r.released === 1 ? "" : "s"}`); qc.invalidateQueries({ queryKey: ["roster", a.id] }); },
  });
  const dup = useMutation({
    mutationFn: () => api(`/api/assignments/${a.id}/duplicate`, { body: { shift_days: 7 } }),
    onSuccess: (b) => { toast.success("Copied as a draft, one week later"); nav(`/assignments/${b.id}/edit`); },
  });

  const rows: any[] = q.data?.rows || [];
  const counts = useMemo(() => {
    const c: Record<string, number> = { all: rows.length };
    for (const r of rows) {
      const k = r.state === "graded" || r.state === "released" ? r.state : r.state;
      c[k] = (c[k] || 0) + 1;
      if (r.evaluation?.status === "late") c.late_any = (c.late_any || 0) + 1;
    }
    return c;
  }, [rows]);
  const matches = (r: any, f: Filter) => f === "all" || (f === "submitted" ? !!r.submission && !r.grade : f === "late" ? r.evaluation?.status === "late" : r.state === f);
  const visible = rows.filter((r) => matches(r, filter)
    && (!search || `${r.student.name} ${r.student.roll_number || ""} ${r.student.email}`.toLowerCase().includes(search.toLowerCase())));
  const submitted = rows.filter((r) => r.submission).length;
  const draftGrades = rows.filter((r) => r.grade?.status === "draft").length;
  const firstToGrade = rows.find((r) => r.submission && !r.grade) || rows.find((r) => r.submission);

  return (
    <div className="space-y-6">
      <Header a={a} right={
        <div className="flex flex-wrap gap-2">
          <Link to={`/assignments/${a.id}/edit`}><Button variant="secondary" size="sm" icon={<Pencil className="size-3.5" />}>Edit</Button></Link>
          <Button variant="secondary" size="sm" icon={<CopyIcon className="size-3.5" />} loading={dup.isPending} onClick={() => dup.mutate()}>Duplicate</Button>
          <Button variant="secondary" size="sm" icon={<History className="size-3.5" />} onClick={() => setHistoryOpen(true)}>History</Button>
        </div>} />

      <div className="rounded-2xl border border-line bg-surface px-5 py-5 sm:px-6">
        <p className="mb-4 text-sm font-semibold">Where this assignment is</p>
        <WorkLine label="Where this assignment is" stations={classTrail(a, rows, submitted, counts)} />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {firstToGrade && <Link to={`/assignments/${a.id}/grade/${firstToGrade.student.id}`}><Button icon={<Sparkles className="size-4" />}>Start grading</Button></Link>}
        <Button variant="secondary" disabled={!draftGrades} loading={release.isPending}
          onClick={() => confirm(`Release marks to ${draftGrades} student${draftGrades === 1 ? "" : "s"}? They'll be notified.`) && release.mutate()}>
          Release marks{draftGrades ? ` (${draftGrades})` : ""}
        </Button>
        <Button variant="secondary" icon={<Bell className="size-4" />} loading={remind.isPending} disabled={!rows.some((r) => !r.submission)} onClick={() => remind.mutate()}>Remind non-submitters</Button>
        <Button variant="secondary" icon={<Sparkles className="size-4" />} onClick={() => setBulkOpen(true)}
          disabled={!rows.some((r) => r.submission && !r.grade)}>Grade all with AI</Button>
        <Button variant="secondary" icon={<Dna className="size-4" />} onClick={() => setSimOpen(true)}>Similarity check</Button>
        <div className="flex-1" />
        <ExportMenu a={a} />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs value={filter} onChange={setFilter} items={[
          { value: "all", label: "All", count: counts.all || 0 }, { value: "submitted", label: "To grade", count: rows.filter((r) => matches(r, "submitted")).length },
          { value: "late", label: "Late", count: counts.late_any || 0 }, { value: "missing", label: "Missing", count: counts.missing || 0 },
          { value: "pending", label: "Not yet", count: counts.pending || 0 }, { value: "graded", label: "Graded", count: counts.graded || 0 },
          { value: "released", label: "Released", count: counts.released || 0 },
        ]} />
        <Input placeholder="Search name or roll number" value={search} onChange={(e) => setSearch(e.target.value)} className="h-9 w-60" aria-label="Search students" />
      </div>

      {q.isLoading ? <PageLoader /> : visible.length === 0 ? <Empty title="No students match this filter" /> : (
        <Panel className="overflow-x-auto">
          <table className="w-full min-w-[820px] text-sm">
            <thead className="border-b border-line text-left text-[13px] text-muted">
              <tr>
                <th className="px-4 py-2.5 font-medium">Student</th><th className="px-3 py-2.5 font-medium">Status</th>
                <th className="px-3 py-2.5 font-medium">Received</th><th className="px-3 py-2.5 text-right font-medium">Penalty</th>
                <th className="px-3 py-2.5 text-right font-medium">Awarded</th><th className="px-3 py-2.5 text-right font-medium">Final</th>
                <th className="px-3 py-2.5" />
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {visible.map((r) => (
                <tr key={r.student.id} className="hover:bg-paper/70">
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-3">
                      <Avatar name={r.student.name} size={30} />
                      <div className="min-w-0"><p className="truncate font-medium">{r.student.name}</p><p className="text-xs text-muted">{r.student.roll_number || r.student.email}</p></div>
                    </div>
                  </td>
                  <td className="px-3 py-3">
                    <StatePill state={r.state} label={r.grade?.ai_assisted && r.grade?.status === "draft" ? "AI draft" : undefined} />
                    {r.evaluation?.exempt && <span className="ml-1.5 text-xs text-ontime">exempt</span>}
                    {r.grade?.ai_assisted && r.grade?.status === "released" && <Sparkles className="ml-1.5 inline size-3.5 text-ink-400" aria-label="AI-assisted" />}
                  </td>
                  <td className="px-3 py-3 text-[13px]">
                    {r.submission ? (
                      <>
                        <span>{fmtDay(r.submission.received_at, a.timezone)}, {new Intl.DateTimeFormat("en-IN", { timeZone: a.timezone, hour: "numeric", minute: "2-digit" }).format(new Date(r.submission.received_at))}</span>
                        <span className="block text-xs text-muted">{r.evaluation?.status === "late" ? `${duration(r.evaluation.late_seconds)} late` : r.evaluation?.status === "within_grace" ? "in grace period" : "on time"}{r.versions > 1 ? `, ${r.versions} versions` : ""}</span>
                      </>
                    ) : <span className="text-muted">–</span>}
                  </td>
                  <td className={cx("px-3 py-3 text-right num", r.penalty > 0 && "text-late font-medium")}>{r.submission ? marks(r.penalty) : "–"}</td>
                  <td className="px-3 py-3 text-right num">{marks(r.grade?.awarded)}</td>
                  <td className="px-3 py-3 text-right font-semibold num">{marks(r.final)}</td>
                  <td className="px-3 py-3 text-right">
                    <div className="flex justify-end gap-1">
                      <button className="rounded-md px-2 py-1 text-xs font-medium text-muted hover:bg-surface hover:text-slate-ink" onClick={() => setGrant(r)}>Extend</button>
                      <Link to={`/assignments/${a.id}/grade/${r.student.id}`} className="rounded-md px-2 py-1 text-xs font-medium text-ink-600 hover:bg-ink-50">{r.grade ? "Review" : "Grade"}</Link>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      )}
      <GrantModal a={a} row={grant} onClose={() => setGrant(null)} />
      <SimilarityModal a={a} open={simOpen} onClose={() => setSimOpen(false)} />
      <BulkAiModal a={a} rows={rows} open={bulkOpen} onClose={() => setBulkOpen(false)} onDone={() => qc.invalidateQueries({ queryKey: ["roster", a.id] })} />
      <AssignmentHistory a={a} open={historyOpen} onClose={() => setHistoryOpen(false)} />
    </div>
  );
}

function classTrail(a: any, rows: any[], submitted: number, counts: Record<string, number>): Station[] {
  const tz = a.timezone;
  const closed = new Date(a.deadline).getTime() < Date.now();
  const graded = rows.filter((r) => r.grade).length;
  const released = rows.filter((r) => r.grade?.status === "released").length;
  const all = rows.length;
  return [
    { key: "set", label: a.status === "draft" ? "Draft" : "Set", when: fmtDay(a.opens_at || a.created_at, tz), tone: a.status === "draft" ? "now" : "done" },
    { key: "in", label: `${submitted} of ${all} handed in`, tone: submitted >= all && all ? "done" : closed ? (submitted ? "done" : "missing") : "now",
      detail: <span>{counts.late_any ? <span className="text-late">{counts.late_any} late</span> : "none late"}{counts.missing ? <span className="text-missing">, {counts.missing} missing</span> : ""}</span> },
    { key: "deadline", label: closed ? "Closed" : "Deadline", when: fmtExact(a.deadline, tz), tone: closed ? "done" : "next" },
    { key: "marked", label: `${graded} of ${submitted} marked`, tone: submitted && graded >= submitted ? "done" : graded ? "now" : "next" },
    { key: "released", label: released ? `${released} released` : "Released", tone: submitted && released >= submitted ? "good" : released ? "now" : "next",
      detail: released && released < submitted ? `${submitted - released} still to release` : undefined },
  ];
}

function BulkAiModal({ a, rows, open, onClose, onDone }: { a: any; rows: any[]; open: boolean; onClose: () => void; onDone: () => void }) {
  const todo = rows.filter((r) => r.submission && !r.grade);
  const status = useQuery({ queryKey: ["ai-status"], queryFn: () => api("/api/ai/status"), enabled: open });
  const [running, setRunning] = useState(false);
  const [log, setLog] = useState<{ name: string; ok: boolean; text: string }[]>([]);
  const [current, setCurrent] = useState<string | null>(null);
  const [total, setTotal] = useState(0);
  const stop = useRef(false);
  useEffect(() => { if (open) { setLog([]); stop.current = false; } }, [open]);

  async function run() {
    const batch = [...todo];
    setTotal(batch.length); setRunning(true); stop.current = false; setLog([]);
    for (const r of batch) {
      if (stop.current) break;
      setCurrent(r.student.name);
      try {
        const s = await api(`/api/assignments/${a.id}/grade/${r.student.id}/ai-suggest`, { method: "POST" });
        const criteria_scores = a.criteria.length ? Object.fromEntries(s.criteria.map((c: any) => [c.id, { score: c.score, comment: c.reasoning || "" }])) : {};
        await api(`/api/assignments/${a.id}/grade/${r.student.id}`, { method: "PUT", body: {
          criteria_scores, awarded: a.criteria.length ? null : s.criteria[0]?.score ?? 0, feedback: s.feedback || "", accepted_ai: true, release: false } });
        setLog((l) => [...l, { name: r.student.name, ok: true, text: `${marks(s.total)} / ${marks(a.max_marks)}${s.confidence === "low" ? ", low confidence" : ""}` }]);
      } catch (e: any) {
        setLog((l) => [...l, { name: r.student.name, ok: false, text: e.message }]);
        if ([403, 429, 503].includes(e.status)) break; // access, limits or setup: stop rather than hammer
      }
    }
    setCurrent(null); setRunning(false); onDone();
  }
  const done = log.filter((x) => x.ok).length;
  return (
    <Modal open={open} onClose={() => { if (!running) onClose(); }} title="Grade all with AI" width="max-w-xl" footer={running
      ? <Button variant="secondary" onClick={() => { stop.current = true; }}>Stop after this one</Button>
      : <><Button variant="ghost" onClick={onClose}>{log.length ? "Close" : "Cancel"}</Button>
        {!log.length && <Button icon={<Sparkles className="size-4" />} disabled={!status.data?.configured || !todo.length} onClick={run}>Mark {todo.length} submission{todo.length === 1 ? "" : "s"}</Button>}</>}>
      {!log.length && !running && (
        <div className="space-y-3 text-sm">
          <p>GradeSense reads each ungraded submission (typed, PDF, Word, or scanned and handwritten pages) and marks it against {a.criteria.length ? "your rubric" : "the instructions, as one overall score"}, with quoted evidence and feedback.</p>
          <p className="rounded-lg bg-paper px-3 py-2 text-[13px] text-muted">Marks are saved as <b className="text-slate-ink">AI drafts</b>. Students see nothing until you review and release them. Late penalties are applied by the deadline rules, not by the AI.</p>
          {status.data && !status.data.configured && <p className="text-[13px] text-late">{DEMO ? "AI marking runs when this demo is opened inside Claude, using your own Claude account." : "AI marking isn't set up on this server yet (needs an API key)."}</p>}
        </div>
      )}
      {(running || log.length > 0) && (
        <div>
          <div className="flex items-center justify-between text-sm"><span>{running ? `Marking ${current}…` : "Finished"}</span><span className="num text-muted">{log.length} of {total}</span></div>
          <div className="mt-2"><ProgressBar value={(log.length / Math.max(1, total)) * 100} /></div>
          <ul className="mt-4 max-h-72 divide-y divide-line overflow-y-auto text-sm">
            {log.map((x, i) => (
              <li key={i} className="flex items-center justify-between gap-3 py-2">
                <span>{x.name}</span><span className={cx("text-right text-[13px]", x.ok ? "num" : "text-missing")}>{x.text}</span>
              </li>
            ))}
          </ul>
          {!running && done > 0 && <p className="mt-3 text-[13px] text-muted">{done} AI draft{done === 1 ? "" : "s"} saved. Open each from the list to review, then use Release marks.</p>}
        </div>
      )}
    </Modal>
  );
}

function ExportMenu({ a }: { a: any }) {
  const [busy, setBusy] = useState<string | null>(null);
  const run = useCallback(async (kind: string, path: string, name: string) => {
    setBusy(kind);
    try { await download(path, name); } catch (e) { toast.error((e as Error).message); }
    setBusy(null);
  }, []);
  return (
    <div className="flex gap-2">
      <Button variant="secondary" size="sm" loading={busy === "xlsx"} icon={<Download className="size-3.5" />} onClick={() => run("xlsx", `/api/assignments/${a.id}/report.xlsx`, "closure.xlsx")}>Closure report</Button>
      <Button variant="ghost" size="sm" loading={busy === "csv"} onClick={() => run("csv", `/api/assignments/${a.id}/report.csv`, "marks.csv")}>CSV</Button>
      <Button variant="ghost" size="sm" loading={busy === "zip"} onClick={() => run("zip", `/api/assignments/${a.id}/submissions.zip`, "submissions.zip")}>All files (ZIP)</Button>
    </div>
  );
}

function GrantModal({ a, row, onClose }: { a: any; row: any; onClose: () => void }) {
  const qc = useQueryClient();
  const [kind, setKind] = useState<"extension" | "exemption">("extension");
  const [reason, setReason] = useState("");
  const [when, setWhen] = useState(() => toLocalInput(new Date(new Date(a.deadline).getTime() + 2 * 86400000).toISOString(), a.timezone));
  const m = useMutation({
    mutationFn: () => api(`/api/assignments/${a.id}/extensions/grant`, { body: { student_id: row.student.id, kind, reason, deadline: kind === "extension" ? fromLocalInput(when, a.timezone) : null } }),
    onSuccess: () => { toast.success("Granted. Penalties recalculated."); qc.invalidateQueries({ queryKey: ["roster", a.id] }); onClose(); setReason(""); },
    onError: (e) => toast.error((e as Error).message),
  });
  return (
    <Modal open={!!row} onClose={onClose} title={row ? `Adjust deadline for ${row.student.name}` : ""} footer={<>
      <Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={m.isPending} disabled={reason.trim().length < 3} onClick={() => m.mutate()}>Grant</Button></>}>
      <div className="space-y-4">
        <Select value={kind} onChange={(e) => setKind(e.target.value as any)} aria-label="Type">
          <option value="extension">Extend this student's deadline</option>
          <option value="exemption">Waive the late penalty (medical or exceptional)</option>
        </Select>
        {kind === "extension" && <Field label="New deadline" hint={`In ${a.timezone}`}><Input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} /></Field>}
        <Field label="Reason" hint="Recorded in the trust ledger and shown to the student."><Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

function SimilarityModal({ a, open, onClose }: { a: any; open: boolean; onClose: () => void }) {
  const [threshold, setThreshold] = useState(0.45);
  const q = useQuery({ queryKey: ["similarity", a.id, threshold], queryFn: () => api(`/api/assignments/${a.id}/similarity?threshold=${threshold}`), enabled: open });
  return (
    <Modal open={open} onClose={onClose} title="Assignment DNA: similarity check" width="max-w-3xl">
      <p className="rounded-lg bg-marigold-100 px-3 py-2 text-[13px] text-marigold-700">{q.data?.disclaimer || "Similarity is a signal for review, not proof of misconduct."}</p>
      <div className="mt-4 flex items-center gap-3">
        <label htmlFor="th" className="text-sm">Flag pairs above</label>
        <input id="th" type="range" min={0.1} max={0.95} step={0.05} value={threshold} onChange={(e) => setThreshold(Number(e.target.value))} className="flex-1 accent-(--color-ink-600)" />
        <span className="w-12 text-right text-sm font-semibold num">{Math.round(threshold * 100)}%</span>
      </div>
      {q.isLoading ? <PageLoader /> : q.data && (
        <div className="mt-4 space-y-3">
          <p className="text-sm text-muted">Compared {q.data.analysed} submissions. {q.data.pairs.length} pair{q.data.pairs.length === 1 ? "" : "s"} flagged.</p>
          {q.data.no_text.length > 0 && <p className="text-xs text-muted">No readable text (scanned or image-only): {q.data.no_text.join(", ")}</p>}
          {q.data.pairs.map((p: any, i: number) => (
            <Panel key={i} className="p-4">
              <div className="flex items-center justify-between gap-3">
                <p className="text-sm font-medium">{p.a.name} and {p.b.name}</p>
                <span className={cx("rounded-full px-2.5 py-0.5 text-sm font-semibold num", p.score >= 0.8 ? "bg-missing-soft text-missing" : "bg-late-soft text-late")}>{Math.round(p.score * 100)}%</span>
              </div>
              <p className="mt-1 text-xs text-muted">{p.note}</p>
              {p.evidence.length > 0 && <div className="mt-3 space-y-2">{p.evidence.map((e: string, j: number) => <blockquote key={j} className="border-l-2 border-marigold-500 pl-3 text-[13px] italic text-slate-ink/80">{e}</blockquote>)}</div>}
            </Panel>
          ))}
        </div>
      )}
    </Modal>
  );
}

export function AssignmentHistory({ a, open, onClose }: { a: any; open: boolean; onClose: () => void }) {
  const q = useQuery({ queryKey: ["audit", a.id], queryFn: () => api(`/api/audit?entity_id=${a.id}&limit=200`), enabled: open });
  return (
    <Modal open={open} onClose={onClose} title="History of this assignment" width="max-w-2xl">
      {q.isLoading ? <PageLoader /> : (
        <ol className="relative space-y-4 border-l border-line pl-5">
          {q.data?.map((e: any) => (
            <li key={e.seq} className="relative">
              <span className="absolute -left-[25px] top-1.5 size-2.5 rounded-full border-2 border-white bg-ink-500" />
              <p className="text-sm"><span className="font-medium">{e.actor}</span> {describe(e)}</p>
              <p className="text-xs text-muted">{fmtExact(e.at, a.timezone)} <span className="font-mono">#{e.seq} {e.hash.slice(0, 10)}</span></p>
            </li>
          ))}
        </ol>
      )}
    </Modal>
  );
}

export function describe(e: any): string {
  const d = e.data || {};
  switch (e.action) {
    case "assignment.created": return "created the assignment";
    case "assignment.updated": return Object.keys(d.policy_changes || {}).length ? `changed ${Object.keys(d.policy_changes).join(", ").replace(/_/g, " ")}${d.reason ? ` (reason: ${d.reason})` : ""}` : "edited the assignment";
    case "submission.received": return `submitted version ${d.version} (${d.status?.replace("_", " ")}), receipt ${d.receipt_id}`;
    case "submission.rejected_file": return `had a file rejected: ${d.reason}`;
    case "submission.rejected_cutoff": return "tried to submit after the cutoff";
    case "grade.saved": return `saved a grade: awarded ${d.awarded}, penalty ${d.penalty}, final ${d.final}${d.override !== "None" ? `, penalty override (${d.override_reason})` : ""}${d.released ? ", released" : ""}`;
    case "grades.released": return `released marks to ${d.count} student${d.count === 1 ? "" : "s"}`;
    case "extension.requested": return `requested ${d.kind === "exemption" ? "an exemption" : "an extension"}`;
    case "extension.granted": return `granted ${d.kind === "exemption" ? "an exemption" : "an extension"} (penalty ${d.penalty_before} → ${d.penalty_after})`;
    case "extension.approved": return `approved a request (penalty ${d.penalty_before} → ${d.penalty_after})`;
    case "extension.rejected": return "declined a request";
    case "report.exported": return `exported the ${d.format?.toUpperCase()} report`;
    case "assignment.reminder_sent": return `sent a reminder to ${d.count} student${d.count === 1 ? "" : "s"}`;
    case "ai.suggestion_generated": return `generated AI suggested marks (${d.total})`;
    case "appeal.created": return "requested re-evaluation";
    case "appeal.resolved": return `marked a re-evaluation request ${d.status}`;
    case "submission.downloaded": return "downloaded a submission";
    default: return e.action.replace(/[._]/g, " ");
  }
}
