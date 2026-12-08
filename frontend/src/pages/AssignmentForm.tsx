import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { GripVertical, Plus, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { Button, ErrorState, Field, Input, Modal, PageLoader, Panel, Select, StatePill, Textarea, cx } from "../components/ui";
import { TopicInput } from "../components/Classwork";
import { api } from "../lib/api";
import { duration, fmtDate, fromLocalInput, marks, TIMEZONES, toLocalInput } from "../lib/format";
import { policySentences } from "./Assignment";

const ALL_TYPES = ["pdf", "docx", "pptx", "xlsx", "zip", "txt", "md", "py", "java", "c", "cpp", "js", "ts", "sql", "ipynb", "png", "jpg", "jpeg", "mp4"];

type Crit = { id?: string; title: string; description: string; max_marks: number; model_answer?: string };

function defaultDeadline(tz: string) {
  const d = new Date(Date.now() + 7 * 86400000);
  const local = toLocalInput(d.toISOString(), tz).slice(0, 10);
  return `${local}T23:59`;
}

export default function AssignmentForm() {
  const { classId, assignmentId } = useParams();
  const editing = !!assignmentId;
  const existing = useQuery({ queryKey: ["assignment", assignmentId], queryFn: () => api(`/api/assignments/${assignmentId}`), enabled: editing });
  if (editing && existing.isLoading) return <PageLoader />;
  if (editing && existing.error) return <ErrorState error={existing.error} />;
  return <FormBody classId={classId || existing.data?.class_id} initial={existing.data} />;
}

function FormBody({ classId, initial }: { classId: string; initial?: any }) {
  const nav = useNavigate();
  const qc = useQueryClient();
  const tz0 = initial?.timezone || "Asia/Kolkata";
  const [f, setF] = useState(() => ({
    title: initial?.title || "", description: initial?.description || "", kind: initial?.kind || "document", topic: initial?.topic || "",
    max_marks: initial?.max_marks ?? 20, timezone: tz0,
    deadline: initial ? toLocalInput(initial.deadline, tz0) : defaultDeadline(tz0),
    opens_at: initial?.opens_at ? toLocalInput(initial.opens_at, tz0) : "",
    hard_cutoff: initial?.policy.hard_cutoff ? toLocalInput(initial.policy.hard_cutoff, tz0) : "",
    grace_minutes: initial?.policy.grace_minutes ?? 15, penalty_rate: initial?.policy.penalty_rate ?? 1,
    penalty_mode: initial?.policy.penalty_mode || "absolute", penalty_unit: initial?.policy.penalty_unit || "day",
    day_counting: initial?.policy.day_counting || "calendar", rounding: initial?.policy.rounding || "ceil",
    max_penalty: initial ? (initial.policy.max_penalty ?? "") : 10, min_marks: initial?.policy.min_marks ?? 0,
    allowed_types: (initial?.allowed_types || ["pdf", "docx", "zip"]) as string[], max_file_mb: initial?.max_file_mb ?? 25,
    max_versions: initial?.max_versions ?? 10, graded_version: initial?.graded_version || "latest",
    marking_style: initial?.marking_style || "moderate",
  }));
  const [answersOpen, setAnswersOpen] = useState(() => (initial?.criteria || []).some((c: Crit) => c.model_answer));
  const [criteria, setCriteria] = useState<Crit[]>(initial?.criteria || [
    { title: "Concept understanding", description: "", max_marks: 5 }, { title: "Technical accuracy", description: "", max_marks: 5 },
    { title: "Practical implementation", description: "", max_marks: 5 }, { title: "Presentation", description: "", max_marks: 5 },
  ]);
  const [useRubric, setUseRubric] = useState(initial ? initial.criteria.length > 0 : true);
  const [reasonOpen, setReasonOpen] = useState(false);
  const [reason, setReason] = useState("");
  const set = (k: string, v: unknown) => setF((p) => ({ ...p, [k]: v }));
  const rubricTotal = criteria.reduce((s, c) => s + Number(c.max_marks || 0), 0);
  const rubricOk = !useRubric || Math.abs(rubricTotal - Number(f.max_marks)) < 1e-9;
  const isPublished = initial && initial.status !== "draft";

  const payload = (status: "draft" | "published", change_reason?: string) => ({
    title: f.title, description: f.description, kind: f.kind, topic: f.topic.trim() || null, max_marks: Number(f.max_marks), timezone: f.timezone,
    deadline: fromLocalInput(f.deadline, f.timezone), opens_at: f.opens_at ? fromLocalInput(f.opens_at, f.timezone) : null,
    hard_cutoff: f.hard_cutoff ? fromLocalInput(f.hard_cutoff, f.timezone) : null,
    grace_minutes: Number(f.grace_minutes) || 0, penalty_rate: Number(f.penalty_rate) || 0, penalty_mode: f.penalty_mode,
    penalty_unit: f.penalty_unit, day_counting: f.penalty_unit === "hour" ? "calendar" : f.day_counting,
    rounding: f.day_counting === "working" ? "ceil" : f.rounding,
    max_penalty: f.max_penalty === "" || f.max_penalty === null ? null : Number(f.max_penalty), min_marks: Number(f.min_marks) || 0,
    allowed_types: f.allowed_types, max_file_mb: Number(f.max_file_mb), max_versions: Number(f.max_versions),
    graded_version: f.graded_version, marking_style: f.marking_style, status, criteria: useRubric ? criteria.map((c) => ({ ...c, max_marks: Number(c.max_marks) })) : [],
    change_reason: change_reason || null,
  });

  const save = useMutation({
    mutationFn: ({ status, change_reason }: { status: "draft" | "published"; change_reason?: string }) =>
      initial ? api(`/api/assignments/${initial.id}`, { method: "PUT", body: payload(status, change_reason) })
        : api(`/api/classes/${classId}/assignments`, { body: payload(status) }),
    onSuccess: (a, v) => {
      qc.invalidateQueries();
      toast.success(v.status === "draft" ? "Saved as draft" : initial ? "Changes saved. Penalties recalculated." : "Assignment published. Students were notified.");
      nav(v.status === "draft" ? `/classes/${a.class_id}` : `/assignments/${a.id}`);
    },
    onError: (e) => {
      const msg = (e as Error).message;
      if (msg.includes("needs a reason")) setReasonOpen(true);
      else toast.error(msg);
    },
  });
  const remove = useMutation({
    mutationFn: () => api(`/api/assignments/${initial.id}`, { method: "DELETE" }),
    onSuccess: () => { qc.invalidateQueries(); toast.success("Assignment deleted"); nav(`/classes/${initial.class_id}`); },
    onError: (e) => toast.error((e as Error).message),
  });

  const valid = f.title.trim().length >= 2 && Number(f.max_marks) > 0 && f.deadline && rubricOk && f.allowed_types.length > 0;
  const preview = usePreview(f);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link to={initial ? `/assignments/${initial.id}` : `/classes/${classId}`} className="text-sm text-muted hover:text-slate-ink">Cancel</Link>
          <h1 className="mt-1 text-2xl font-bold tracking-tight">{initial ? "Edit assignment" : "New assignment"}</h1>
        </div>
        <div className="flex gap-2">
          {initial && <Button variant="ghost" className="text-missing" icon={<Trash2 className="size-4" />} onClick={() => confirm("Delete this assignment? This only works if nobody has submitted.") && remove.mutate()}>Delete</Button>}
          {!isPublished && <Button variant="secondary" disabled={!valid} loading={save.isPending && save.variables?.status === "draft"} onClick={() => save.mutate({ status: "draft" })}>Save draft</Button>}
          <Button disabled={!valid} loading={save.isPending && save.variables?.status === "published"} onClick={() => save.mutate({ status: "published" })}>{isPublished ? "Save changes" : "Publish"}</Button>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-[1fr_380px]">
        <div className="space-y-6">
          <Panel className="space-y-4 p-5">
            <Field label="Title"><Input value={f.title} onChange={(e) => set("title", e.target.value)} placeholder="ER Diagram: Library System" autoFocus={!initial} /></Field>
            <Field label="Topic (optional)" hint="Groups classwork into a course outline, like units or modules."><TopicInput classId={classId} value={f.topic} onChange={(v) => set("topic", v)} /></Field>
            <Field label="Instructions"><Textarea rows={6} value={f.description} onChange={(e) => set("description", e.target.value)} placeholder="What students should do, and what to submit" /></Field>
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Type">
                <Select value={f.kind} onChange={(e) => set("kind", e.target.value)}>
                  <option value="document">Document</option><option value="code">Code</option><option value="project">Project</option><option value="lab">Lab</option>
                </Select>
              </Field>
              <Field label="Maximum marks"><Input type="number" min={1} step="0.5" value={f.max_marks} onChange={(e) => set("max_marks", e.target.value)} /></Field>
              <Field label="Timezone">
                <Select value={f.timezone} onChange={(e) => set("timezone", e.target.value)}>{TIMEZONES.map((t) => <option key={t}>{t}</option>)}</Select>
              </Field>
            </div>
          </Panel>

          <Panel className="p-5">
            <h2 className="font-semibold">Deadline and late policy</h2>
            <p className="text-sm text-muted">Students see these rules in plain words, and every deduction is calculated from them.</p>
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <Field label="Deadline"><Input type="datetime-local" value={f.deadline} onChange={(e) => set("deadline", e.target.value)} /></Field>
              <Field label="Grace period (minutes)" hint="Late within this window: flagged, not penalised."><Input type="number" min={0} value={f.grace_minutes} onChange={(e) => set("grace_minutes", e.target.value)} /></Field>
              <Field label="Penalty">
                <div className="flex gap-2">
                  <Input type="number" min={0} step="0.25" value={f.penalty_rate} onChange={(e) => set("penalty_rate", e.target.value)} className="w-24" />
                  <Select value={f.penalty_mode} onChange={(e) => set("penalty_mode", e.target.value)}><option value="absolute">marks</option><option value="percent">% of max</option></Select>
                  <Select value={f.penalty_unit} onChange={(e) => set("penalty_unit", e.target.value)}><option value="day">per day</option><option value="hour">per hour</option></Select>
                </div>
              </Field>
              <Field label="Count days as" hint={f.penalty_unit === "hour" ? "Hourly penalties count every hour." : "Working days skip Sundays and your holidays."}>
                <Select value={f.penalty_unit === "hour" ? "calendar" : f.day_counting} disabled={f.penalty_unit === "hour"} onChange={(e) => set("day_counting", e.target.value)}>
                  <option value="calendar">Calendar days</option><option value="working">Working days</option>
                </Select>
              </Field>
              <Field label="Partial units">
                <Select value={f.day_counting === "working" ? "ceil" : f.rounding} disabled={f.day_counting === "working" && f.penalty_unit === "day"} onChange={(e) => set("rounding", e.target.value)}>
                  <option value="ceil">Count as a full {f.penalty_unit}</option><option value="exact">Prorate to the minute</option>
                </Select>
              </Field>
              <Field label="Maximum penalty (marks)" hint="Leave empty for no cap."><Input type="number" min={0} step="0.5" value={f.max_penalty as any} onChange={(e) => set("max_penalty", e.target.value)} /></Field>
              <Field label="Minimum marks after penalty"><Input type="number" min={0} step="0.5" value={f.min_marks} onChange={(e) => set("min_marks", e.target.value)} /></Field>
              <Field label="Stop accepting at (optional)" hint="After this, uploads are refused."><Input type="datetime-local" value={f.hard_cutoff} onChange={(e) => set("hard_cutoff", e.target.value)} /></Field>
              <Field label="Open for submissions from (optional)"><Input type="datetime-local" value={f.opens_at} onChange={(e) => set("opens_at", e.target.value)} /></Field>
              <Field label="If a student resubmits late">
                <Select value={f.graded_version} onChange={(e) => set("graded_version", e.target.value)}>
                  <option value="latest">Grade the latest version</option><option value="latest_on_time">Grade the latest on-time version</option>
                </Select>
              </Field>
            </div>
          </Panel>

          <Panel className="p-5">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="font-semibold">Rubric</h2>
                <p className="text-sm text-muted">Criteria must add up to the maximum marks.</p>
              </div>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={useRubric} onChange={(e) => setUseRubric(e.target.checked)} className="size-4 accent-(--color-ink-600)" />Use a rubric</label>
            </div>
            {useRubric && (
              <div className="mt-4 space-y-2">
                {criteria.map((c, i) => (
                  <div key={i} className="flex items-start gap-2">
                    <GripVertical className="mt-3 size-4 shrink-0 text-line" />
                    <div className="grid flex-1 gap-2 sm:grid-cols-[1fr_1.4fr]">
                      <Input value={c.title} placeholder="Criterion" onChange={(e) => setCriteria(criteria.map((x, j) => j === i ? { ...x, title: e.target.value } : x))} aria-label="Criterion title" />
                      <Input value={c.description} placeholder="What earns full marks (optional)" onChange={(e) => setCriteria(criteria.map((x, j) => j === i ? { ...x, description: e.target.value } : x))} aria-label="Criterion description" />
                    </div>
                    <Input type="number" min={0.5} step="0.5" value={c.max_marks} className="w-20" aria-label="Marks"
                      onChange={(e) => setCriteria(criteria.map((x, j) => j === i ? { ...x, max_marks: e.target.value as any } : x))} />
                    <button className="mt-2 rounded p-1.5 text-muted hover:bg-missing-soft hover:text-missing" aria-label="Remove criterion" onClick={() => setCriteria(criteria.filter((_, j) => j !== i))}><Trash2 className="size-4" /></button>
                  </div>
                ))}
                <div className="flex items-center justify-between pt-2">
                  <Button size="sm" variant="quiet" icon={<Plus className="size-4" />} onClick={() => setCriteria([...criteria, { title: "", description: "", max_marks: 1 }])}>Add criterion</Button>
                  <p className={cx("text-sm num", rubricOk ? "text-muted" : "font-medium text-missing")}>Total {marks(rubricTotal)} of {marks(Number(f.max_marks))}</p>
                </div>
                <div className="border-t border-line pt-3">
                  <button type="button" onClick={() => setAnswersOpen(!answersOpen)} className="text-sm font-medium text-ink-600 hover:underline" aria-expanded={answersOpen}>
                    {answersOpen ? "Hide model answers" : "Add model answers (optional, helps AI marking)"}
                  </button>
                  {answersOpen && (
                    <div className="mt-3 space-y-3">
                      <p className="text-[13px] text-muted">Only teachers see these. The AI compares each student's answer with them, so marks are closer to yours.</p>
                      {criteria.map((c, i) => (
                        <Field key={i} label={c.title || `Criterion ${i + 1}`}>
                          <Textarea rows={2} maxLength={10000} value={c.model_answer || ""} placeholder="What a full-marks answer says"
                            onChange={(e) => setCriteria(criteria.map((x, j) => j === i ? { ...x, model_answer: e.target.value } : x))} />
                        </Field>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
            <div className="mt-5 border-t border-line pt-4">
              <h3 className="text-sm font-semibold">How should AI suggestions mark?</h3>
              <p className="text-[13px] text-muted">Suggestions are always drafts. You review every mark before students see it.</p>
              <div className="mt-3 grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Marking style">
                {[["lenient", "Lenient", "Credit for every correct idea, even if brief"], ["moderate", "Moderate", "Partial credit and benefit of the doubt (recommended)"],
                  ["strict", "Strict", "Marks only for points made clearly"]].map(([v, label, hint]) => (
                  <button key={v} type="button" role="radio" aria-checked={f.marking_style === v} onClick={() => set("marking_style", v)}
                    className={cx("rounded-xl border px-3 py-2.5 text-left transition-colors", f.marking_style === v ? "border-ink-600 bg-ink-50" : "border-line hover:border-ink-300")}>
                    <span className="block text-sm font-medium">{label}</span><span className="block text-[12px] leading-snug text-muted">{hint}</span>
                  </button>
                ))}
              </div>
            </div>
          </Panel>

          <Panel className="p-5">
            <h2 className="font-semibold">Files</h2>
            <div className="mt-3 flex flex-wrap gap-1.5">
              {ALL_TYPES.map((t) => {
                const on = f.allowed_types.includes(t);
                return (
                  <button key={t} type="button" aria-pressed={on} onClick={() => set("allowed_types", on ? f.allowed_types.filter((x) => x !== t) : [...f.allowed_types, t])}
                    className={cx("rounded-md border px-2.5 py-1 font-mono text-xs transition-colors", on ? "border-ink-500 bg-ink-50 text-ink-700" : "border-line text-muted hover:border-ink-300")}>.{t}</button>
                );
              })}
            </div>
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <Field label="Maximum file size (MB)"><Input type="number" min={1} max={500} value={f.max_file_mb} onChange={(e) => set("max_file_mb", e.target.value)} /></Field>
              <Field label="Maximum versions per student"><Input type="number" min={1} max={50} value={f.max_versions} onChange={(e) => set("max_versions", e.target.value)} /></Field>
            </div>
          </Panel>
        </div>

        <aside className="space-y-4 lg:sticky lg:top-20 lg:self-start">
          <Panel className="overflow-hidden">
            <div className="border-b border-line px-5 py-4">
              <h2 className="font-semibold">Live penalty preview</h2>
              <p className="text-xs text-muted">Full marks awarded, submitted at different times.</p>
            </div>
            {preview.error ? <p className="px-5 py-4 text-sm text-missing">{(preview.error as Error).message}</p> : (
              <table className="w-full text-sm">
                <tbody className="divide-y divide-line">
                  {preview.data?.rows.map((r: any, i: number) => (
                    <tr key={i}>
                      <td className="px-5 py-2.5"><span className="block">{r.late_seconds === 0 ? "At the deadline" : `${duration(r.late_seconds)} late`}</span></td>
                      <td className="px-2 py-2.5"><StatePill state={r.status} className="h-5 text-[11px]" /></td>
                      <td className={cx("px-5 py-2.5 text-right font-semibold num", r.penalty > 0 && "text-late")}>{r.status === "rejected" ? "Refused" : r.penalty > 0 ? `−${marks(r.penalty)}` : "0"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Panel>
          <Panel className="p-5">
            <p className="text-sm font-semibold">What students will read</p>
            <ul className="mt-2 list-disc space-y-1.5 pl-5 text-[13px] leading-relaxed text-slate-ink/85">
              {policySentences({ policy: { ...payload("published"), hard_cutoff: f.hard_cutoff ? fromLocalInput(f.hard_cutoff, f.timezone) : null }, timezone: f.timezone, graded_version: f.graded_version }).map((s) => <li key={s}>{s}</li>)}
            </ul>
            <p className="mt-3 text-xs text-muted">Due {fmtDate(fromLocalInput(f.deadline, f.timezone), f.timezone, true)}</p>
          </Panel>
        </aside>
      </div>

      <Modal open={reasonOpen} onClose={() => setReasonOpen(false)} title="Why are you changing the policy?" footer={<>
        <Button variant="ghost" onClick={() => setReasonOpen(false)}>Cancel</Button>
        <Button disabled={reason.trim().length < 3} loading={save.isPending} onClick={() => { setReasonOpen(false); save.mutate({ status: "published", change_reason: reason }); }}>Save and notify students</Button></>}>
        <p className="mb-3 text-sm text-muted">Students have already seen this assignment. Your reason goes to them with the change and is kept in the trust ledger. Every affected penalty is recalculated.</p>
        <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Extended for everyone because the lab server was down" autoFocus />
      </Modal>
    </div>
  );
}

function usePreview(f: any) {
  const body = useMemo(() => ({
    max_marks: Number(f.max_marks) || 1, deadline: fromLocalInput(f.deadline, f.timezone), timezone: f.timezone,
    grace_minutes: Number(f.grace_minutes) || 0, penalty_rate: Number(f.penalty_rate) || 0, penalty_mode: f.penalty_mode,
    penalty_unit: f.penalty_unit, day_counting: f.penalty_unit === "hour" ? "calendar" : f.day_counting,
    rounding: f.day_counting === "working" && f.penalty_unit === "day" ? "ceil" : f.rounding,
    max_penalty: f.max_penalty === "" ? null : Number(f.max_penalty), min_marks: Number(f.min_marks) || 0,
    hard_cutoff: f.hard_cutoff ? fromLocalInput(f.hard_cutoff, f.timezone) : null,
    offsets_minutes: f.penalty_unit === "hour" ? [0, Number(f.grace_minutes) || 1, 61, 60 * 5, 60 * 12, 60 * 30] : [0, Number(f.grace_minutes) || 1, 60 * 3, 60 * 24 + 1, 60 * 72, 60 * 24 * 7, 60 * 24 * 20],
  }), [f]);
  const [debounced, setDebounced] = useState(body);
  useEffect(() => { const t = setTimeout(() => setDebounced(body), 250); return () => clearTimeout(t); }, [body]);
  return useQuery({ queryKey: ["preview", debounced], queryFn: () => api("/api/policy/preview", { body: debounced }), enabled: !!debounced.deadline, placeholderData: (p) => p, retry: false });
}
