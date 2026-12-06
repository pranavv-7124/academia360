import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BookOpen, Copy, Megaphone, Plus, RefreshCw, Upload, UserMinus, Users } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { toast } from "sonner";
import { Avatar, Button, Empty, ErrorState, Field, Input, Modal, PageLoader, Panel, ProgressBar, Section, Select, Stat, StatePill, Tabs, Textarea, cx } from "../components/ui";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { fmtDate, fmtDay, marks, relative } from "../lib/format";
import { classColor } from "./Dashboard";

export function JoinClassButton() {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState("");
  const qc = useQueryClient();
  const nav = useNavigate();
  const join = useMutation({
    mutationFn: () => api("/api/classes/join", { body: { code } }),
    onSuccess: (c) => { toast.success(`Joined ${c.name}`); qc.invalidateQueries(); setOpen(false); nav(`/classes/${c.id}`); },
    onError: (e) => toast.error((e as Error).message),
  });
  return (
    <>
      <Button icon={<Plus className="size-4" />} onClick={() => setOpen(true)}>Join a class</Button>
      <Modal open={open} onClose={() => setOpen(false)} title="Join a class" footer={<>
        <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
        <Button loading={join.isPending} disabled={code.length < 4} onClick={() => join.mutate()}>Join class</Button></>}>
        <Field label="Class code" hint="Your teacher shares a 6-character code.">
          <Input autoFocus value={code} onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))} maxLength={8}
            className="h-14 text-center font-mono text-2xl tracking-[0.3em]" onKeyDown={(e) => e.key === "Enter" && code.length >= 4 && join.mutate()} />
        </Field>
      </Modal>
    </>
  );
}

function CreateClassModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [f, setF] = useState({ name: "", subject_code: "", section: "", term: "", description: "" });
  const qc = useQueryClient();
  const nav = useNavigate();
  const m = useMutation({
    mutationFn: () => api("/api/classes", { body: f }),
    onSuccess: (c) => { qc.invalidateQueries(); toast.success("Class created"); onClose(); nav(`/classes/${c.id}`); },
    onError: (e) => toast.error((e as Error).message),
  });
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <Modal open={open} onClose={onClose} title="Create a class" footer={<>
      <Button variant="ghost" onClick={onClose}>Cancel</Button>
      <Button loading={m.isPending} disabled={f.name.trim().length < 2} onClick={() => m.mutate()}>Create class</Button></>}>
      <div className="space-y-4">
        <Field label="Class name"><Input autoFocus value={f.name} onChange={set("name")} placeholder="Database Management Systems" /></Field>
        <div className="grid grid-cols-3 gap-3">
          <Field label="Subject code"><Input value={f.subject_code} onChange={set("subject_code")} placeholder="CS501" /></Field>
          <Field label="Section"><Input value={f.section} onChange={set("section")} placeholder="A" /></Field>
          <Field label="Term"><Input value={f.term} onChange={set("term")} placeholder="Odd Sem 2026" /></Field>
        </div>
        <Field label="Description (optional)"><Textarea rows={3} value={f.description} onChange={set("description")} /></Field>
      </div>
    </Modal>
  );
}

export default function Classes() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const [creating, setCreating] = useState(params.get("new") === "1");
  const q = useQuery({ queryKey: ["classes"], queryFn: () => api("/api/classes") });
  const isTeacher = user?.role !== "student";
  if (q.isLoading) return <PageLoader />;
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  const active = q.data.filter((c: any) => !c.archived);
  const archived = q.data.filter((c: any) => c.archived);
  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-2xl font-bold tracking-tight">Classes</h1>
        {isTeacher ? <Button icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>New class</Button> : <JoinClassButton />}
      </div>
      {active.length === 0 ? (
        <Empty icon={<BookOpen className="size-8" />} title={isTeacher ? "No classes yet" : "You haven't joined a class"}>
          {isTeacher ? "Create a class, then share its code with students or import your roster." : "Ask your teacher for the class code."}
        </Empty>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {active.map((c: any) => (
            <Link key={c.id} to={`/classes/${c.id}`} className="group relative overflow-hidden rounded-xl border border-line bg-surface p-5 transition-colors hover:border-ink-300">
              <span className="absolute inset-y-0 left-0 w-1" style={{ background: classColor(c.color) }} />
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-[13px] text-muted">{[c.subject_code, c.section && `Section ${c.section}`].filter(Boolean).join(", ") || "Class"}</p>
                  <h2 className="mt-0.5 font-semibold leading-snug group-hover:text-ink-700">{c.name}</h2>
                </div>
                {c.role !== "student" && <span className="rounded-md bg-paper px-2 py-1 font-mono text-xs text-muted">{c.join_code}</span>}
              </div>
              <div className="mt-5 flex items-center gap-4 text-[13px] text-muted">
                <span className="flex items-center gap-1.5"><Users className="size-3.5" />{c.students}</span>
                <span>{c.assignments} assignment{c.assignments === 1 ? "" : "s"}</span>
                {c.role === "student" && c.teacher && <span className="truncate">{c.teacher}</span>}
              </div>
              {c.next_deadline && (
                <p className="mt-3 truncate border-t border-line pt-3 text-[13px]">
                  <span className="text-muted">Next:</span> {c.next_title} <span className="text-marigold-700">{relative(c.next_deadline)}</span>
                </p>
              )}
            </Link>
          ))}
        </div>
      )}
      {archived.length > 0 && <p className="text-sm text-muted">{archived.length} archived class{archived.length > 1 ? "es" : ""} hidden.</p>}
      <CreateClassModal open={creating} onClose={() => { setCreating(false); params.delete("new"); setParams(params); }} />
    </div>
  );
}

export function ClassDetail() {
  const { classId } = useParams();
  const [tab, setTab] = useState<"assignments" | "people" | "insights" | "board">("assignments");
  const q = useQuery({ queryKey: ["class", classId], queryFn: () => api(`/api/classes/${classId}`) });
  const qa = useQuery({ queryKey: ["assignments", classId], queryFn: () => api(`/api/classes/${classId}/assignments`) });
  if (q.isLoading) return <PageLoader />;
  if (q.error) return <ErrorState error={q.error} />;
  const c = q.data;
  const staff = c.role !== "student";
  return (
    <div className="space-y-6">
      <div className="relative overflow-hidden rounded-2xl border border-line bg-surface px-6 py-6">
        <span className="absolute inset-x-0 top-0 h-1" style={{ background: classColor(c.color) }} />
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-sm text-muted">{[c.subject_code, c.section && `Section ${c.section}`, c.term].filter(Boolean).join(", ")}</p>
            <h1 className="mt-1 text-2xl font-bold tracking-tight">{c.name}</h1>
            {c.description && <p className="mt-2 max-w-2xl text-sm text-muted">{c.description}</p>}
          </div>
          {staff && <JoinCode classId={c.id} code={c.join_code} />}
        </div>
      </div>
      <Tabs value={tab} onChange={setTab} items={[
        { value: "assignments", label: "Assignments", count: qa.data?.length },
        ...(staff ? [{ value: "people" as const, label: "People", count: c.student_count }, { value: "insights" as const, label: "Insights" }] : []),
        { value: "board", label: "Announcements" },
      ]} />
      {tab === "assignments" && <AssignmentList classId={c.id} staff={staff} q={qa} />}
      {tab === "people" && staff && <People c={c} />}
      {tab === "insights" && staff && <Insights classId={c.id} />}
      {tab === "board" && <Board classId={c.id} staff={staff} />}
    </div>
  );
}

function JoinCode({ classId, code }: { classId: string; code: string }) {
  const qc = useQueryClient();
  const regen = useMutation({
    mutationFn: () => api(`/api/classes/${classId}/regenerate-code`, { method: "POST" }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["class", classId] }); toast.success("New code created. The old one no longer works."); },
  });
  return (
    <div className="rounded-xl bg-paper px-4 py-3">
      <p className="text-xs text-muted">Class code</p>
      <div className="mt-1 flex items-center gap-2">
        <span className="font-mono text-xl font-semibold tracking-[0.18em]">{code}</span>
        <button className="rounded p-1 text-muted hover:bg-surface" aria-label="Copy code" onClick={() => { navigator.clipboard?.writeText(code); toast.success("Code copied"); }}><Copy className="size-4" /></button>
        <button className="rounded p-1 text-muted hover:bg-surface" aria-label="Create a new code" title="Create a new code" onClick={() => regen.mutate()}><RefreshCw className={cx("size-4", regen.isPending && "animate-spin")} /></button>
      </div>
    </div>
  );
}

function AssignmentList({ classId, staff, q }: { classId: string; staff: boolean; q: any }) {
  if (q.isLoading) return <PageLoader />;
  const list = q.data || [];
  return (
    <div className="space-y-4">
      {staff && <div className="flex justify-end"><Link to={`/classes/${classId}/assignments/new`}><Button icon={<Plus className="size-4" />}>New assignment</Button></Link></div>}
      {list.length === 0 ? <Empty title="No assignments yet">{staff ? "Create one with its deadline and late policy." : "Your teacher hasn't posted any yet."}</Empty> : (
        <Panel className="divide-y divide-line">
          {list.map((a: any) => (
            <Link key={a.id} to={a.status === "draft" ? `/assignments/${a.id}/edit` : `/assignments/${a.id}`} className="flex flex-wrap items-center gap-4 px-5 py-4 hover:bg-paper">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{a.title}</p>
                <p className="text-[13px] text-muted">Due {fmtDate(a.deadline, a.timezone)}, {marks(a.max_marks)} marks</p>
              </div>
              {staff ? (
                a.status === "draft" ? <StatePill state="draft" /> : (
                  <div className="flex w-full items-center gap-4 sm:w-auto">
                    <div className="w-40"><ProgressBar value={a.stats.students ? (a.stats.submitted / a.stats.students) * 100 : 0} /></div>
                    <span className="w-20 text-right text-sm num"><b>{a.stats.submitted}</b><span className="text-muted">/{a.stats.students}</span></span>
                    <span className="w-28 text-right text-[13px] text-muted num">{a.stats.graded} graded</span>
                  </div>
                )
              ) : (
                a.me.final !== null ? <span className="text-sm font-semibold num">{marks(a.me.final)}/{marks(a.max_marks)}</span> : <StatePill state={a.me.state} />
              )}
            </Link>
          ))}
        </Panel>
      )}
    </div>
  );
}

function People({ c }: { c: any }) {
  const qc = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<any>(null);
  const imp = useMutation({
    mutationFn: () => { const fd = new FormData(); fd.append("file", file!); return api(`/api/classes/${c.id}/roster/import`, { form: fd }); },
    onSuccess: (r) => { setResult(r); setFile(null); qc.invalidateQueries({ queryKey: ["class", c.id] }); },
    onError: (e) => toast.error((e as Error).message),
  });
  const remove = useMutation({
    mutationFn: (uid: string) => api(`/api/classes/${c.id}/members/${uid}`, { method: "DELETE" }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["class", c.id] }); toast.success("Removed from class"); },
  });
  const role = useMutation({
    mutationFn: ({ uid, r }: { uid: string; r: string }) => api(`/api/classes/${c.id}/members/${uid}/role`, { body: { role: r } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["class", c.id] }),
  });
  return (
    <div className="grid gap-8 lg:grid-cols-[1fr_320px]">
      <div className="space-y-6">
        <Section title={`Students (${c.students.length})`}>
          {c.students.length === 0 ? <Empty icon={<Users className="size-8" />} title="No students yet">Share the class code or import a roster.</Empty> : (
            <Panel className="divide-y divide-line">
              {c.students.map((s: any) => (
                <div key={s.id} className="flex items-center gap-3 px-4 py-3">
                  <Avatar name={s.name} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{s.name}</p>
                    <p className="truncate text-xs text-muted">{[s.roll_number, s.email].filter(Boolean).join(", ")}</p>
                  </div>
                  {c.role === "teacher" && (
                    <>
                      <button className="text-xs font-medium text-ink-600 hover:underline" onClick={() => role.mutate({ uid: s.id, r: "ta" })}>Make TA</button>
                      <button className="rounded p-1.5 text-muted hover:bg-missing-soft hover:text-missing" aria-label={`Remove ${s.name}`}
                        onClick={() => confirm(`Remove ${s.name} from this class? Their submissions are kept.`) && remove.mutate(s.id)}><UserMinus className="size-4" /></button>
                    </>
                  )}
                </div>
              ))}
            </Panel>
          )}
        </Section>
        {c.invites.length > 0 && (
          <Section title={`Invited, not signed up yet (${c.invites.length})`}>
            <Panel className="divide-y divide-line">
              {c.invites.map((i: any) => (
                <div key={i.id} className="flex items-center justify-between px-4 py-2.5 text-sm">
                  <span>{i.name || i.email} <span className="text-muted">{i.name ? i.email : ""}</span></span>
                  <span className="text-xs text-muted">{i.roll_number}</span>
                </div>
              ))}
            </Panel>
          </Section>
        )}
      </div>
      <div className="space-y-6">
        <Section title="Staff">
          <Panel className="divide-y divide-line">
            {c.staff.map((s: any) => (
              <div key={s.id} className="flex items-center gap-3 px-4 py-3">
                <Avatar name={s.name} size={28} />
                <span className="min-w-0 flex-1 truncate text-sm">{s.name}</span>
                <span className="text-xs text-muted uppercase">{s.class_role === "ta" ? "TA" : "Teacher"}</span>
                {s.class_role === "ta" && c.role === "teacher" && <button className="text-xs text-ink-600 hover:underline" onClick={() => role.mutate({ uid: s.id, r: "student" })}>Undo</button>}
              </div>
            ))}
          </Panel>
        </Section>
        <Section title="Import a roster">
          <Panel className="p-4">
            <p className="text-sm text-muted">Upload a CSV with columns <code className="text-slate-ink">name, email, roll_number</code>. Students who already have accounts join now; others join automatically when they sign up with that email.</p>
            <input type="file" accept=".csv,text/csv" onChange={(e) => setFile(e.target.files?.[0] || null)}
              className="mt-3 block w-full text-sm file:mr-3 file:rounded-md file:border-0 file:bg-ink-50 file:px-3 file:py-1.5 file:text-ink-700" />
            <Button className="mt-3 w-full" variant="secondary" icon={<Upload className="size-4" />} disabled={!file} loading={imp.isPending} onClick={() => imp.mutate()}>Import</Button>
            {result && (
              <div className="mt-3 rounded-lg bg-paper p-3 text-sm">
                <p>{result.added} added, {result.invited} invited, {result.skipped} already listed.</p>
                {result.errors.length > 0 && <ul className="mt-2 list-disc pl-5 text-xs text-missing">{result.errors.map((e: string) => <li key={e}>{e}</li>)}</ul>}
              </div>
            )}
          </Panel>
        </Section>
      </div>
    </div>
  );
}

function Insights({ classId }: { classId: string }) {
  const q = useQuery({ queryKey: ["analytics", classId], queryFn: () => api(`/api/classes/${classId}/analytics`) });
  const [sort, setSort] = useState<"risk" | "name" | "avg">("risk");
  if (q.isLoading) return <PageLoader />;
  if (q.error) return <ErrorState error={q.error} />;
  const d = q.data;
  const s = d.summary;
  const chart = d.assignments.filter((a: any) => a.past_deadline).map((a: any) => ({
    name: a.title.length > 18 ? a.title.slice(0, 17) + "…" : a.title, "On time": a.on_time, Late: a.late, Missing: a.missing }));
  const order = { high: 0, medium: 1, low: 2, none: 3 } as Record<string, number>;
  const students = [...d.students].sort((a: any, b: any) =>
    sort === "name" ? a.student.name.localeCompare(b.student.name) : sort === "avg" ? (a.avg_pct ?? 999) - (b.avg_pct ?? 999)
      : order[a.risk.level] - order[b.risk.level] || b.risk.score - a.risk.score);
  return (
    <div className="space-y-8">
      <Panel className="grid grid-cols-2 md:grid-cols-4 md:divide-x divide-line">
        <div className="p-5"><Stat label="Submission rate" value={s.submission_rate === null ? "–" : `${s.submission_rate}%`} sub="for closed assignments" /></div>
        <div className="p-5"><Stat label="On time" value={s.on_time_rate === null ? "–" : `${s.on_time_rate}%`} sub="of submissions" /></div>
        <div className="p-5"><Stat label="May need support" value={s.at_risk} tone={s.at_risk ? "late" : undefined} sub="students, see below" /></div>
        <div className="p-5"><Stat label="Waiting to grade" value={s.to_grade} /></div>
      </Panel>
      <Section title="Submission timing by assignment">
        <Panel className="p-4">
          {chart.length ? (
            <div className="h-64">
              <ResponsiveContainer>
                <BarChart data={chart} maxBarSize={72} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
                  <CartesianGrid stroke="var(--color-line)" vertical={false} />
                  <XAxis dataKey="name" tick={{ fontSize: 12, fill: "var(--color-muted)" }} axisLine={false} tickLine={false} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 12, fill: "var(--color-muted)" }} axisLine={false} tickLine={false} />
                  <Tooltip contentStyle={{ borderRadius: 10, border: "1px solid var(--color-line)", fontSize: 13, background: "var(--color-surface)", color: "var(--color-slate-ink)" }} cursor={{ fill: "var(--color-ink-50)" }} />
                  <Bar dataKey="On time" stackId="a" fill="var(--color-ontime)" isAnimationActive={false} />
                  <Bar dataKey="Late" stackId="a" fill="var(--color-marigold-500)" isAnimationActive={false} />
                  <Bar dataKey="Missing" stackId="a" fill="var(--color-missing)" radius={[4, 4, 0, 0]} isAnimationActive={false} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : <p className="py-10 text-center text-sm text-muted">Charts appear once an assignment's deadline has passed.</p>}
          <div className="mt-2 flex gap-4 text-xs text-muted">
            <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-ontime" />On time</span>
            <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-marigold-500" />Late</span>
            <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-missing" />Missing</span>
          </div>
        </Panel>
      </Section>
      <Section title="Students" action={
        <Select value={sort} onChange={(e) => setSort(e.target.value as any)} className="h-8 w-auto text-[13px]" aria-label="Sort students">
          <option value="risk">Sort by support signal</option><option value="avg">Sort by lowest average</option><option value="name">Sort by name</option>
        </Select>}>
        <p className="mb-3 text-[13px] text-muted">The support signal comes from missing work, lateness and score trends. Each flag lists its reasons, and only staff can see it. It's there to help you decide who to check in with.</p>
        <Panel className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-sm">
            <thead className="border-b border-line text-left text-[13px] text-muted">
              <tr><th className="px-4 py-2.5 font-medium">Student</th><th className="px-3 py-2.5 font-medium">Completion</th><th className="px-3 py-2.5 font-medium">On time</th><th className="px-3 py-2.5 font-medium">Average</th><th className="px-3 py-2.5 font-medium">Support signal</th></tr>
            </thead>
            <tbody className="divide-y divide-line">
              {students.map((r: any) => (
                <tr key={r.student.id} className="align-top">
                  <td className="px-4 py-3"><p className="font-medium">{r.student.name}</p><p className="text-xs text-muted">{r.student.roll_number}</p></td>
                  <td className="px-3 py-3 num">{r.completion_pct ?? "–"}{r.completion_pct !== null && "%"}{r.missing > 0 && <span className="ml-1 text-xs text-missing">({r.missing} missing)</span>}</td>
                  <td className="px-3 py-3 num">{r.on_time_pct ?? "–"}{r.on_time_pct !== null && "%"}</td>
                  <td className="px-3 py-3 num">{r.avg_pct ?? "–"}{r.avg_pct !== null && "%"}</td>
                  <td className="px-3 py-3">
                    <StatePill state={r.risk.level} />
                    {r.risk.reasons.length > 0 && <ul className="mt-1.5 space-y-0.5 text-xs text-muted">{r.risk.reasons.map((x: string) => <li key={x}>{x}</li>)}</ul>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      </Section>
    </div>
  );
}

function Board({ classId, staff }: { classId: string; staff: boolean }) {
  const qc = useQueryClient();
  const [body, setBody] = useState("");
  const q = useQuery({ queryKey: ["board", classId], queryFn: () => api(`/api/classes/${classId}/announcements`) });
  const post = useMutation({
    mutationFn: () => api(`/api/classes/${classId}/announcements`, { body: { body } }),
    onSuccess: () => { setBody(""); qc.invalidateQueries({ queryKey: ["board", classId] }); toast.success("Posted to the class"); },
  });
  return (
    <div className="max-w-2xl space-y-5">
      {staff && (
        <Panel className="p-4">
          <Textarea rows={3} placeholder="Write an announcement for the class" value={body} onChange={(e) => setBody(e.target.value)} aria-label="Announcement" />
          <div className="mt-3 flex justify-end"><Button icon={<Megaphone className="size-4" />} disabled={!body.trim()} loading={post.isPending} onClick={() => post.mutate()}>Post</Button></div>
        </Panel>
      )}
      {q.data?.length === 0 && <Empty title="No announcements yet" />}
      {q.data?.map((a: any) => (
        <Panel key={a.id} className="p-4">
          <div className="flex items-center gap-2 text-[13px] text-muted"><Avatar name={a.author} size={24} /><span className="font-medium text-slate-ink">{a.author}</span><span>{fmtDay(a.created_at)}</span></div>
          <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed">{a.body}</p>
        </Panel>
      ))}
    </div>
  );
}
