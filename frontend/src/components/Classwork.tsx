import { m as motion } from "framer-motion";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BookOpen, ClipboardList, Download, ExternalLink, Lock, MessageSquare, Paperclip, Plus, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { api, download } from "../lib/api";
import { bytes, fmtDate, marks, relative } from "../lib/format";
import { Avatar, Button, Empty, Field, Input, Modal, PageLoader, Panel, ProgressBar, Section, Select, StatePill, Textarea, cx } from "./ui";

const NO_TOPIC = "Not in a topic";

/** Topic box with suggestions from the class's existing topics. */
export function TopicInput({ classId, value, onChange }: { classId: string; value: string; onChange: (v: string) => void }) {
  const { data: topics = [] } = useQuery({ queryKey: ["topics", classId], queryFn: () => api<string[]>(`/api/classes/${classId}/topics`) });
  return (
    <>
      <Input list={`topics-${classId}`} value={value} onChange={(e) => onChange(e.target.value)} maxLength={80} placeholder="e.g. Unit 2: Process scheduling" />
      <datalist id={`topics-${classId}`}>{topics.map((t) => <option key={t} value={t} />)}</datalist>
    </>
  );
}

function PostMaterial({ classId, open, onClose }: { classId: string; open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ title: "", topic: "", body: "", links: "" });
  const [files, setFiles] = useState<File[]>([]);
  const post = useMutation({
    mutationFn: () => {
      const fd = new FormData();
      Object.entries(f).forEach(([k, v]) => v && fd.append(k, v));
      files.forEach((x) => fd.append("files", x, x.name));
      return api(`/api/classes/${classId}/materials`, { form: fd });
    },
    onSuccess: () => {
      toast.success("Material posted. Students have been notified.");
      ["materials", "topics"].forEach((k) => qc.invalidateQueries({ queryKey: [k, classId] }));
      setF({ title: "", topic: "", body: "", links: "" }); setFiles([]); onClose();
    },
    onError: (e) => toast.error((e as Error).message),
  });
  return (
    <Modal open={open} onClose={onClose} title="Post study material"
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={post.isPending} disabled={f.title.trim().length < 2} onClick={() => post.mutate()}>Post</Button></>}>
      <div className="space-y-4">
        <Field label="Title"><Input autoFocus value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="Unit 2 slides" /></Field>
        <Field label="Topic (optional)"><TopicInput classId={classId} value={f.topic} onChange={(topic) => setF({ ...f, topic })} /></Field>
        <Field label="Notes (optional)"><Textarea rows={3} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} placeholder="What to read, and by when" /></Field>
        <Field label="Links (optional)" hint="One per line: videos, readings, a shared drive folder."><Textarea rows={2} value={f.links} onChange={(e) => setF({ ...f, links: e.target.value })} placeholder="https://" /></Field>
        <Field label="Files (optional)" hint="Up to 10 files, 25 MB each. PDF, Office, images, text, notebooks, ZIP.">
          <input type="file" multiple onChange={(e) => setFiles(Array.from(e.target.files || []).slice(0, 10))}
            className="block w-full text-sm text-muted file:mr-3 file:rounded-lg file:border-0 file:bg-ink-50 file:px-3 file:py-2 file:text-sm file:font-medium file:text-ink-700" />
        </Field>
      </div>
    </Modal>
  );
}

function MaterialRow({ m, staff }: { m: any; staff: boolean }) {
  const qc = useQueryClient();
  const del = useMutation({
    mutationFn: () => api(`/api/materials/${m.id}`, { method: "DELETE" }),
    onSuccess: () => { toast.success("Material removed"); qc.invalidateQueries({ queryKey: ["materials", m.class_id] }); qc.invalidateQueries({ queryKey: ["topics", m.class_id] }); },
  });
  return (
    <div className="flex gap-4 px-5 py-4">
      <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl bg-marigold-100 text-marigold-700"><BookOpen className="size-[18px]" /></span>
      <div className="min-w-0 flex-1">
        <p className="font-medium">{m.title}</p>
        <p className="text-[13px] text-muted">Material · {m.author} · {relative(m.created_at)}</p>
        {m.body && <p className="mt-1.5 whitespace-pre-wrap text-sm leading-relaxed">{m.body}</p>}
        {(m.files.length > 0 || m.links.length > 0) && (
          <div className="mt-2.5 flex flex-wrap gap-2">
            {m.files.map((f: any) => (
              <button key={f.id} onClick={() => download(`/api/materials/${m.id}/files/${f.id}`, f.name)}
                className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-line bg-paper px-2.5 py-1.5 text-[13px] hover:border-ink-300">
                <Paperclip className="size-3.5 shrink-0 text-muted" /><span className="truncate">{f.name}</span><span className="shrink-0 text-muted">{bytes(f.size)}</span><Download className="size-3.5 shrink-0 text-ink-500" />
              </button>
            ))}
            {m.links.map((u: string) => (
              <a key={u} href={u} target="_blank" rel="noreferrer noopener" className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-line bg-paper px-2.5 py-1.5 text-[13px] hover:border-ink-300">
                <ExternalLink className="size-3.5 shrink-0 text-ink-500" /><span className="truncate">{u.replace(/^https?:\/\//, "")}</span>
              </a>
            ))}
          </div>
        )}
      </div>
      {staff && <button onClick={() => confirm(`Remove "${m.title}" for everyone?`) && del.mutate()} className="h-fit rounded-lg p-1.5 text-muted hover:bg-missing-soft hover:text-missing" aria-label={`Remove ${m.title}`}><Trash2 className="size-4" /></button>}
    </div>
  );
}

function AssignmentRow({ a, staff }: { a: any; staff: boolean }) {
  return (
    <Link to={a.status === "draft" ? `/assignments/${a.id}/edit` : `/assignments/${a.id}`} className="flex flex-wrap items-center gap-4 px-5 py-4 hover:bg-paper">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-ink-50 text-ink-600"><ClipboardList className="size-[18px]" /></span>
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">{a.title}</p>
        <p className="text-[13px] text-muted">Due {fmtDate(a.deadline, a.timezone)}, {marks(a.max_marks)} marks</p>
      </div>
      {staff ? (
        a.status === "draft" ? <StatePill state="draft" /> : (
          <div className="flex w-full items-center gap-4 sm:w-auto">
            <div className="w-32"><ProgressBar value={a.stats.students ? (a.stats.submitted / a.stats.students) * 100 : 0} /></div>
            <span className="w-16 text-right text-sm num"><b>{a.stats.submitted}</b><span className="text-muted">/{a.stats.students}</span></span>
            <span className="w-24 text-right text-[13px] text-muted num">{a.stats.graded} graded</span>
          </div>
        )
      ) : (a.me.final !== null ? <span className="text-sm font-semibold num">{marks(a.me.final)}/{marks(a.max_marks)}</span> : <StatePill state={a.me.state} />)}
    </Link>
  );
}

/** A unit is complete once its work is all in and marked, in progress while any of it is still open. */
function unitTone(list: any[], staff: boolean): "done" | "now" | "next" {
  if (!list.length) return "next";
  const now = Date.now();
  if (staff) {
    if (list.every((a) => a.status !== "draft" && new Date(a.deadline).getTime() < now && a.stats?.graded >= a.stats?.submitted)) return "done";
    return list.some((a) => a.status !== "draft") ? "now" : "next";
  }
  if (list.every((a) => a.me && (a.me.final !== null || ["submitted", "late", "graded", "released"].includes(a.me.state)))) return "done";
  return list.some((a) => new Date(a.deadline).getTime() > now || a.me?.state === "pending") ? "now" : "next";
}

/** Assignments and materials, laid out as the course's syllabus trail: one station per unit. */
export function Classwork({ classId, staff, q }: { classId: string; staff: boolean; q: any }) {
  const mq = useQuery({ queryKey: ["materials", classId], queryFn: () => api<any[]>(`/api/classes/${classId}/materials`) });
  const [topic, setTopic] = useState("all");
  const [posting, setPosting] = useState(false);
  const groups = useMemo(() => {
    const map = new Map<string, { assignments: any[]; materials: any[] }>();
    const get = (t: string) => { if (!map.has(t)) map.set(t, { assignments: [], materials: [] }); return map.get(t)!; };
    for (const a of q.data || []) get(a.topic || NO_TOPIC).assignments.push(a);
    for (const m of mq.data || []) get(m.topic || NO_TOPIC).materials.push(m);
    // Order topics like a syllabus: by their earliest deadline (or post date), loose items last.
    const first = (g: { assignments: any[]; materials: any[] }) => Math.min(...g.assignments.map((a) => +new Date(a.deadline)), ...g.materials.map((m) => +new Date(m.created_at)));
    return [...map.entries()].sort(([x, gx], [y, gy]) => (x === NO_TOPIC ? 1 : y === NO_TOPIC ? -1 : first(gx) - first(gy)));
  }, [q.data, mq.data]);
  if (q.isLoading || mq.isLoading) return <PageLoader />;
  const shown = topic === "all" ? groups : groups.filter(([t]) => t === topic);
  const empty = !groups.length;
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {groups.length > 1 ? (
          <Select value={topic} onChange={(e) => setTopic(e.target.value)} className="w-auto min-w-52" aria-label="Show topic">
            <option value="all">All topics</option>
            {groups.map(([t]) => <option key={t} value={t}>{t}</option>)}
          </Select>
        ) : <span />}
        {staff && (
          <div className="flex gap-2">
            <Button variant="secondary" icon={<BookOpen className="size-4" />} onClick={() => setPosting(true)}>Post material</Button>
            <Link to={`/classes/${classId}/assignments/new`}><Button icon={<Plus className="size-4" />}>New assignment</Button></Link>
          </div>
        )}
      </div>
      {empty ? <Empty title="Nothing here yet">{staff ? "Post an assignment or some study material. Give them a topic to build a course outline." : "Your teacher hasn't posted anything yet."}</Empty>
        : (
          <ol className="relative">
            {shown.map(([t, g], n) => {
              const tone = unitTone(g.assignments, staff);
              return (
                <motion.li key={t} className="relative grid grid-cols-[44px_1fr] gap-x-4 pb-10 last:pb-0"
                  initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: n * 0.08, duration: 0.3 }}>
                  {n < shown.length - 1 && <span aria-hidden className={cx("absolute bottom-0 left-[21px] top-11 w-[3px] rounded-full", tone === "done" ? "bg-ink-600" : "trail-dotted")} />}
                  <span className={cx("relative z-[1] flex size-11 items-center justify-center rounded-full border-[3px] text-[15px] font-extrabold num",
                    tone === "done" ? "border-ink-600 bg-ink-600 text-white" : tone === "now" ? "border-marigold-500 bg-marigold-400 text-ink-900" : "border-line bg-surface text-muted")}>
                    {t === NO_TOPIC ? "·" : n + 1}
                  </span>
                  <section aria-label={t} className="min-w-0">
                    <h3 className="flex flex-wrap items-baseline gap-x-3 pt-2 text-[18px] font-bold tracking-tight">{t}
                      <span className="text-[13px] font-normal text-muted">{[g.assignments.length && `${g.assignments.length} assignment${g.assignments.length > 1 ? "s" : ""}`, g.materials.length && `${g.materials.length} material${g.materials.length > 1 ? "s" : ""}`].filter(Boolean).join(", ")}{tone === "done" ? ", complete" : tone === "now" ? ", in progress" : ""}</span></h3>
                    <Panel className="mt-3 divide-y divide-line">
                      {g.assignments.sort((x, y) => x.deadline.localeCompare(y.deadline)).map((a) => <AssignmentRow key={a.id} a={a} staff={staff} />)}
                      {g.materials.map((m) => <MaterialRow key={m.id} m={m} staff={staff} />)}
                    </Panel>
                  </section>
                </motion.li>
              );
            })}
          </ol>
        )}
      <PostMaterial classId={classId} open={posting} onClose={() => setPosting(false)} />
    </div>
  );
}

/** One student's private conversation with the class staff about an assignment. */
export function PrivateComments({ assignmentId, studentId, studentName }: { assignmentId: string; studentId?: string; studentName?: string }) {
  const qc = useQueryClient();
  const [body, setBody] = useState("");
  const qs = studentId ? `?student_id=${studentId}` : "";
  const key = ["private", assignmentId, studentId || "me"];
  const q = useQuery({ queryKey: key, queryFn: () => api<any[]>(`/api/assignments/${assignmentId}/private${qs}`) });
  const post = useMutation({
    mutationFn: () => api(`/api/assignments/${assignmentId}/private${qs}`, { body: { body } }),
    onSuccess: () => { setBody(""); qc.invalidateQueries({ queryKey: key }); },
    onError: (e) => toast.error((e as Error).message),
  });
  return (
    <Section title={studentId ? `Private comments with ${studentName?.split(" ")[0] || "this student"}` : "Private comments with your teacher"}>
      <Panel className="p-5">
        <p className="mb-4 flex items-center gap-2 text-[13px] text-muted"><Lock className="size-3.5" />Only {studentId ? "this student" : "you"} and the class teachers can see these.</p>
        <div className="space-y-4">
          {q.data?.length === 0 && <p className="text-sm text-muted">No private comments yet.</p>}
          {q.data?.map((c) => (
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
          <Input placeholder={studentId ? "Reply privately" : "Message your teacher privately"} value={body} onChange={(e) => setBody(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && body.trim() && post.mutate()} aria-label="Private comment" />
          <Button variant="secondary" disabled={!body.trim()} loading={post.isPending} onClick={() => post.mutate()} icon={<MessageSquare className="size-4" />}>Send</Button>
        </div>
      </Panel>
    </Section>
  );
}
