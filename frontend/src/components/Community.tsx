import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BellRing, CalendarX, Check, CheckCheck, Clock, DoorOpen, Download, Eye, EyeOff, FileText, Flag, FlaskConical, ImageIcon,
  Laptop, Megaphone, PenLine, Search, ShieldAlert, ShieldCheck, ThumbsUp, Trash2, Upload,
} from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { api, download } from "../lib/api";
import { bytes, fmtDate, fmtExact, relative } from "../lib/format";
import { TopicInput } from "./Classwork";
import { Avatar, Button, Empty, Field, Input, Modal, PageLoader, Panel, Select, Textarea, cx } from "./ui";

/* ------------------------------------------------------------------ notes exchange */

const ACCEPT = ".pdf,.docx,.pptx,.txt,.md,.png,.jpg,.jpeg";

function fileIcon(ct: string) {
  return ct.startsWith("image/") ? <ImageIcon className="size-[18px]" /> : <FileText className="size-[18px]" />;
}

function ShareNotes({ classId, staff, open, onClose }: { classId: string; staff: boolean; open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ title: "", topic: "", description: "" });
  const [files, setFiles] = useState<File[]>([]);
  const post = useMutation({
    mutationFn: () => {
      const fd = new FormData();
      Object.entries(f).forEach(([k, v]) => v && fd.append(k, v));
      files.forEach((x) => fd.append("files", x, x.name));
      return api(`/api/classes/${classId}/notes`, { form: fd });
    },
    onSuccess: (n: any) => {
      if (n.status === "published") toast.success("Notes shared with the class");
      else if (n.status === "rejected") toast.error("These notes were blocked by the content check. See the reason in Your uploads.");
      else toast.success("Sent for approval. Classmates will see your notes once a teacher approves them.");
      ["notes", "notes-review"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
      setF({ title: "", topic: "", description: "" }); setFiles([]); onClose();
    },
    onError: (e) => toast.error((e as Error).message),
  });
  return (
    <Modal open={open} onClose={onClose} title="Share notes"
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button icon={<Upload className="size-4" />} loading={post.isPending} disabled={f.title.trim().length < 3 || !files.length} onClick={() => post.mutate()}>
          {staff ? "Share with class" : "Send for approval"}</Button></>}>
      <div className="space-y-4">
        <div className={cx("flex gap-3 rounded-xl px-4 py-3 text-[13px] leading-relaxed", staff ? "bg-ontime-soft" : "bg-ink-50")}>
          {staff ? <ShieldCheck className="mt-0.5 size-4 shrink-0 text-ontime" /> : <ShieldAlert className="mt-0.5 size-4 shrink-0 text-ink-600" />}
          <p>{staff
            ? "Notes from teachers are published to the class straight away and marked as from you."
            : "Every upload is checked automatically for adult, abusive or personal content, then a teacher approves it before classmates can see it. Blocked uploads are deleted and your teacher is told."}</p>
        </div>
        <Field label="Title"><Input autoFocus maxLength={200} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="Unit 3 SQL notes" /></Field>
        <Field label="Topic (optional)"><TopicInput classId={classId} value={f.topic} onChange={(topic) => setF({ ...f, topic })} /></Field>
        <Field label="What's in it (optional)"><Textarea rows={2} maxLength={2000} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="Handwritten, covers the lecture on joins plus solved examples" /></Field>
        <Field label="Files" hint="One to five files, 20 MB each: PDF, Word, PowerPoint, images or text.">
          <input type="file" multiple accept={ACCEPT} onChange={(e) => setFiles(Array.from(e.target.files || []).slice(0, 5))}
            className="block w-full text-sm text-muted file:mr-3 file:rounded-lg file:border-0 file:bg-ink-50 file:px-3 file:py-2 file:text-sm file:font-medium file:text-ink-700" />
        </Field>
      </div>
    </Modal>
  );
}

function FileChips({ n }: { n: any }) {
  const qc = useQueryClient();
  return (
    <div className="flex flex-wrap gap-2">
      {n.files.map((f: any) => (
        <button key={f.id} onClick={() => download(`/api/notes/${n.id}/files/${f.id}`, f.name).then(() => qc.invalidateQueries({ queryKey: ["notes", n.class_id] }))}
          className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-line bg-paper px-2.5 py-1.5 text-[13px] hover:border-ink-300">
          <span className="shrink-0 text-muted">{fileIcon(f.content_type)}</span><span className="truncate">{f.name}</span>
          <span className="shrink-0 text-muted">{bytes(f.size)}</span><Download className="size-3.5 shrink-0 text-ink-500" />
        </button>
      ))}
    </div>
  );
}

/** What the automatic check said, for teachers. */
export function ScreenResult({ n }: { n: any }) {
  const s = n.screen || {};
  if (n.status === "hidden") {
    return (
      <div className="rounded-lg bg-missing-soft px-3 py-2 text-[13px] text-missing">
        <p className="flex items-center gap-1.5 font-medium"><EyeOff className="size-3.5" />Hidden after {n.reports?.length} reports from classmates</p>
        <ul className="mt-1 list-disc pl-5">{n.reports?.map((r: any, i: number) => <li key={i}>{r.reason}</li>)}</ul>
      </div>
    );
  }
  if (s.result === "flagged" || s.result === "blocked") {
    return (
      <div className={cx("rounded-lg px-3 py-2 text-[13px]", s.result === "blocked" ? "bg-missing-soft text-missing" : "bg-late-soft text-late")}>
        <p className="flex items-center gap-1.5 font-medium"><ShieldAlert className="size-3.5" />{s.result === "blocked" ? "Blocked by the automatic check" : "Flagged by the automatic check"}</p>
        <ul className="mt-1 list-disc pl-5">{(s.reasons || []).map((r: string) => <li key={r}>{r}</li>)}</ul>
      </div>
    );
  }
  return (
    <p className="flex items-center gap-1.5 text-[13px] text-ontime">
      <ShieldCheck className="size-3.5" />Passed the automatic check{s.checked_by?.includes("ai") ? " (AI and keywords)" : s.checked_by?.length ? " (keywords only)" : ""}
    </p>
  );
}

/** One upload waiting for a teacher: used in the class Notes tab and on the Requests page. */
export function NoteReviewCard({ n, showClass = false }: { n: any; showClass?: boolean }) {
  const qc = useQueryClient();
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const decide = useMutation({
    mutationFn: (approve: boolean) => api(`/api/notes/${n.id}/decision`, { body: { approve, reason: approve ? null : reason } }),
    onSuccess: (r: any) => {
      toast.success(r.status === "published" ? "Published. The class has been notified." : "Sent back to the student with your reason");
      ["notes", "notes-review"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
    },
    onError: (e) => toast.error((e as Error).message),
  });
  return (
    <div className="space-y-3 px-5 py-4">
      <div className="flex flex-wrap items-start gap-3">
        <Avatar name={n.uploader.name} size={36} />
        <div className="min-w-0 flex-1">
          <p className="font-medium">{n.title}</p>
          <p className="text-[13px] text-muted">
            {n.uploader.name} · {relative(n.created_at)}{n.topic && ` · ${n.topic}`}
            {showClass && <> · <Link to={`/classes/${n.class_id}?tab=notes`} className="text-ink-600 hover:underline">{n.class_name}</Link></>}
          </p>
          {n.description && <p className="mt-1.5 text-sm leading-relaxed">{n.description}</p>}
        </div>
      </div>
      <ScreenResult n={n} />
      <FileChips n={n} />
      {rejecting ? (
        <div className="space-y-2">
          <Textarea rows={2} autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="What should the student change? They'll see this." aria-label="Reason" />
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setRejecting(false)}>Cancel</Button>
            <Button size="sm" variant="danger" disabled={!reason.trim()} loading={decide.isPending} onClick={() => decide.mutate(false)}>Don't publish</Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap justify-end gap-2">
          <Button size="sm" variant="secondary" onClick={() => setRejecting(true)}>Don't publish…</Button>
          <Button size="sm" icon={<Check className="size-4" />} loading={decide.isPending} onClick={() => decide.mutate(true)}>
            {n.status === "hidden" ? "Restore for the class" : "Publish to class"}</Button>
        </div>
      )}
    </div>
  );
}

function ReportNotes({ n, open, onClose }: { n: any; open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [reason, setReason] = useState("");
  const send = useMutation({
    mutationFn: (r: string) => api(`/api/notes/${n.id}/report`, { body: { reason: r } }),
    onSuccess: (r: any) => {
      toast.success(r.hidden ? "Reported. These notes are hidden until a teacher checks them." : "Reported to your teacher. Thanks for flagging it.");
      qc.invalidateQueries({ queryKey: ["notes", n.class_id] }); setReason(""); onClose();
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const quick = ["Inappropriate or adult content", "Wrong subject or not notes", "Copied exam paper or answer key", "Contains someone's personal details"];
  return (
    <Modal open={open} onClose={onClose} title="Report these notes"
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button variant="danger" disabled={reason.trim().length < 3} loading={send.isPending} onClick={() => send.mutate(reason)}>Report</Button></>}>
      <p className="text-sm text-muted">Your teacher sees who reported and why. Notes reported by three classmates are hidden until a teacher checks them.</p>
      <div className="mt-4 flex flex-wrap gap-2">
        {quick.map((q) => (
          <button key={q} onClick={() => setReason(q)} className={cx("rounded-full border px-3 py-1.5 text-[13px]", reason === q ? "border-ink-600 bg-ink-50 text-ink-700" : "border-line hover:border-ink-300")}>{q}</button>
        ))}
      </div>
      <Textarea className="mt-3" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Or describe the problem" aria-label="Reason" />
    </Modal>
  );
}

function NoteCard({ n, staff }: { n: any; staff: boolean }) {
  const qc = useQueryClient();
  const [reporting, setReporting] = useState(false);
  const helpful = useMutation({
    mutationFn: () => api(`/api/notes/${n.id}/helpful`, { method: "POST" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["notes", n.class_id] }),
  });
  const del = useMutation({
    mutationFn: () => api(`/api/notes/${n.id}`, { method: "DELETE" }),
    onSuccess: () => { toast.success("Notes removed"); ["notes", "notes-review"].forEach((k) => qc.invalidateQueries({ queryKey: [k] })); },
  });
  const fromTeacher = n.uploader.is_staff;
  return (
    <Panel className={cx("flex flex-col p-5", fromTeacher && "ring-1 ring-inset ring-marigold-400/60")}>
      <div className="flex items-start gap-3">
        <span className={cx("flex size-10 shrink-0 items-center justify-center rounded-xl", fromTeacher ? "bg-marigold-100 text-marigold-700" : "bg-ink-50 text-ink-600")}>
          {fileIcon(n.files[0]?.content_type || "")}
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-semibold leading-snug">{n.title}</p>
          <p className="mt-0.5 text-[13px] text-muted">
            {n.uploader.name}{fromTeacher && <span className="ml-1.5 rounded bg-marigold-100 px-1.5 py-px text-[11px] font-semibold text-marigold-700">Teacher</span>}
            {" · "}{relative(n.created_at)}
          </p>
        </div>
      </div>
      {n.topic && <span className="mt-3 w-fit rounded-full bg-paper px-2.5 py-0.5 text-xs text-muted ring-1 ring-inset ring-line">{n.topic}</span>}
      {n.description && <p className="mt-2 text-sm leading-relaxed">{n.description}</p>}
      <div className="mt-3"><FileChips n={n} /></div>
      <div className="mt-auto flex items-center gap-1 pt-4 text-[13px]">
        <button onClick={() => helpful.mutate()} disabled={n.mine} aria-pressed={n.i_found_helpful}
          className={cx("inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 transition-colors disabled:cursor-default",
            n.i_found_helpful ? "bg-ontime-soft font-medium text-ontime" : "text-muted hover:bg-ink-50 hover:text-slate-ink")}>
          <ThumbsUp className="size-3.5" />{n.helpful > 0 ? `Helpful · ${n.helpful}` : "Helpful"}
        </button>
        <span className="inline-flex items-center gap-1.5 px-2 text-muted"><Download className="size-3.5" />{n.downloads}</span>
        <span className="flex-1" />
        {(staff || n.mine) && <button onClick={() => confirm("Remove these notes for everyone?") && del.mutate()} className="rounded-lg p-2 text-muted hover:bg-ink-50 hover:text-missing" aria-label="Remove notes"><Trash2 className="size-4" /></button>}
        {!staff && !n.mine && (n.i_reported
          ? <span className="px-2 text-muted">Reported</span>
          : <button onClick={() => setReporting(true)} className="rounded-lg p-2 text-muted hover:bg-ink-50 hover:text-missing" aria-label="Report notes"><Flag className="size-4" /></button>)}
      </div>
      <ReportNotes n={n} open={reporting} onClose={() => setReporting(false)} />
    </Panel>
  );
}

function MyUploads({ notes }: { notes: any[] }) {
  if (!notes.length) return null;
  return (
    <Panel className="divide-y divide-line">
      <p className="px-5 py-3 text-sm font-semibold">Your uploads</p>
      {notes.map((n) => (
        <div key={n.id} className="flex flex-wrap items-start gap-3 px-5 py-3.5">
          <span className={cx("mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg",
            n.status === "pending" ? "bg-late-soft text-late" : "bg-missing-soft text-missing")}>
            {n.status === "pending" ? <Clock className="size-4" /> : <ShieldAlert className="size-4" />}
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium">{n.title}</p>
            <p className="text-[13px] text-muted">
              {n.status === "pending" ? "Waiting for your teacher to approve it. Only you can see it for now." :
                n.status === "hidden" ? "Hidden after reports from classmates while your teacher checks it." : "Not published"}
            </p>
            {n.status === "rejected" && n.decision_reason && <p className="mt-1 text-[13px] text-missing">{n.decision_reason}</p>}
          </div>
          <span className="text-[13px] text-muted">{relative(n.created_at)}</span>
        </div>
      ))}
    </Panel>
  );
}

export function NotesTab({ classId, staff }: { classId: string; staff: boolean }) {
  const q = useQuery({ queryKey: ["notes", classId], queryFn: () => api<any[]>(`/api/classes/${classId}/notes`) });
  const [sharing, setSharing] = useState(false);
  const [search, setSearch] = useState("");
  const [topic, setTopic] = useState("");
  const [sort, setSort] = useState<"helpful" | "new">("helpful");
  const all = q.data || [];
  const published = all.filter((n) => n.status === "published");
  const topics = useMemo(() => [...new Set(published.map((n) => n.topic).filter(Boolean))].sort() as string[], [published]);
  const shown = published
    .filter((n) => (!topic || n.topic === topic) && (!search || `${n.title} ${n.description} ${n.uploader.name} ${n.files.map((f: any) => f.name).join(" ")}`.toLowerCase().includes(search.toLowerCase())))
    .sort((a, b) => Number(b.uploader.is_staff) - Number(a.uploader.is_staff) ||
      (sort === "helpful" ? b.helpful - a.helpful || b.downloads - a.downloads : 0) || b.created_at.localeCompare(a.created_at));
  const review = all.filter((n) => n.status === "pending" || n.status === "hidden");
  if (q.isLoading) return <PageLoader />;
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-52 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
          <Input className="pl-9" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search notes, files or names" aria-label="Search notes" />
        </div>
        {topics.length > 0 && (
          <Select value={topic} onChange={(e) => setTopic(e.target.value)} aria-label="Topic" className="w-auto">
            <option value="">All topics</option>{topics.map((t) => <option key={t}>{t}</option>)}
          </Select>
        )}
        <Select value={sort} onChange={(e) => setSort(e.target.value as any)} aria-label="Sort" className="w-auto">
          <option value="helpful">Most helpful</option><option value="new">Newest</option>
        </Select>
        <Button icon={<Upload className="size-4" />} onClick={() => setSharing(true)}>Share notes</Button>
      </div>

      {staff && review.length > 0 && (
        <Panel className="divide-y divide-line">
          <p className="flex items-center gap-2 px-5 py-3 text-sm font-semibold"><Eye className="size-4 text-ink-600" />Waiting for your review · {review.length}</p>
          {review.map((n) => <NoteReviewCard key={n.id} n={n} />)}
        </Panel>
      )}
      {!staff && <MyUploads notes={all.filter((n) => n.mine && n.status !== "published")} />}

      {shown.length === 0 ? (
        <Empty icon={<FileText className="size-8" />} title={published.length ? "No notes match" : "No shared notes yet"}
          action={!published.length && <Button variant="secondary" icon={<Upload className="size-4" />} onClick={() => setSharing(true)}>Share the first notes</Button>}>
          {published.length ? "Try another search or topic." : staff
            ? "Upload revision notes for the class, and approve what students share here."
            : "Share your notes so classmates can revise from them. A teacher approves every upload first."}
        </Empty>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">{shown.map((n) => <NoteCard key={n.id} n={n} staff={staff} />)}</div>
      )}
      <ShareNotes classId={classId} staff={staff} open={sharing} onClose={() => setSharing(false)} />
    </div>
  );
}

/** Uploads waiting across all of a teacher's classes (Requests page). */
export function NotesReviewQueue() {
  const q = useQuery({ queryKey: ["notes-review"], queryFn: () => api<any[]>("/api/notes/review") });
  if (!q.data?.length) return null;
  return (
    <Panel className="divide-y divide-line">
      <p className="flex items-center gap-2 px-5 py-3 text-sm font-semibold"><FileText className="size-4 text-ink-600" />Shared notes to approve · {q.data.length}</p>
      {q.data.map((n) => <NoteReviewCard key={n.id} n={n} showClass />)}
    </Panel>
  );
}

/* ------------------------------------------------------------------ notices */

export const KIND: Record<string, { label: string; icon: typeof Megaphone }> = {
  general: { label: "Notice", icon: Megaphone }, practical: { label: "Practical", icon: FlaskConical }, test: { label: "Test", icon: PenLine },
  bring: { label: "Bring", icon: Laptop }, cancelled: { label: "Cancelled", icon: CalendarX }, room: { label: "Room change", icon: DoorOpen },
  deadline: { label: "Deadline", icon: Clock },
};
const PRIORITY: Record<string, { label: string; bar: string; tag: string }> = {
  urgent: { label: "Urgent", bar: "bg-missing", tag: "bg-missing-soft text-missing" },
  important: { label: "Important", bar: "bg-marigold-500", tag: "bg-marigold-100 text-marigold-700" },
  normal: { label: "", bar: "bg-ink-300", tag: "" },
};

type Draft = { kind: string; priority: string; title: string; body: string; ends: string };
const TEMPLATES: { name: string; d: Draft }[] = [
  { name: "Practical today", d: { kind: "practical", priority: "urgent", title: "Practical today in Lab __ at __", body: "Bring your laptops, fully charged, with the lab software installed. Attendance will be taken.", ends: "today" } },
  { name: "Test announced", d: { kind: "test", priority: "important", title: "Test on __: Unit __", body: "Be prepared. __ marks, __ minutes. Revise the solved examples from class.", ends: "week" } },
  { name: "Bring laptops", d: { kind: "bring", priority: "normal", title: "Bring your laptops tomorrow", body: "We'll be working on the lab exercises in class.", ends: "tomorrow" } },
  { name: "Class cancelled", d: { kind: "cancelled", priority: "important", title: "Today's lecture is cancelled", body: "Use the time to finish the pending assignment. The topic will be covered next class.", ends: "today" } },
  { name: "Room change", d: { kind: "room", priority: "normal", title: "Lecture moved to Room __", body: "", ends: "tomorrow" } },
  { name: "Deadline reminder", d: { kind: "deadline", priority: "important", title: "Submission closes tonight", body: "Late submissions get the usual penalty. Upload early in case the network is slow.", ends: "today" } },
];
function endsAt(ends: string): string | null {
  const d = new Date();
  if (ends === "none") return null;
  if (ends === "today") d.setHours(23, 59, 0, 0);
  else if (ends === "tomorrow") { d.setDate(d.getDate() + 1); d.setHours(23, 59, 0, 0); }
  else if (ends === "3days") { d.setDate(d.getDate() + 3); d.setHours(23, 59, 0, 0); }
  else { d.setDate(d.getDate() + 7); d.setHours(23, 59, 0, 0); }
  return d.toISOString();
}

function ComposeNotice({ classId }: { classId: string }) {
  const qc = useQueryClient();
  const blank: Draft = { kind: "general", priority: "normal", title: "", body: "", ends: "week" };
  const [d, setD] = useState<Draft>(blank);
  const post = useMutation({
    mutationFn: () => api(`/api/classes/${classId}/alerts`, { body: { kind: d.kind, priority: d.priority, title: d.title, body: d.body, expires_at: endsAt(d.ends) } }),
    onSuccess: () => { toast.success("Notice sent to every student in the class"); setD(blank); qc.invalidateQueries({ queryKey: ["alerts", classId] }); },
    onError: (e) => toast.error((e as Error).message),
  });
  const blanks = d.title.includes("__") || d.body.includes("__");
  return (
    <Panel className="p-4">
      <div className="flex flex-wrap gap-2">
        {TEMPLATES.map((t) => {
          const I = KIND[t.d.kind].icon;
          return (
            <button key={t.name} onClick={() => setD(t.d)}
              className={cx("inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[13px] transition-colors",
                d.title === t.d.title ? "border-ink-600 bg-ink-50 text-ink-700" : "border-line hover:border-ink-300")}>
              <I className="size-3.5" />{t.name}
            </button>
          );
        })}
      </div>
      <Input className="mt-3 font-medium" maxLength={160} value={d.title} onChange={(e) => setD({ ...d, title: e.target.value })} placeholder="Notice title, e.g. Practical today, bring laptops" aria-label="Title" />
      <Textarea className="mt-2" rows={2} maxLength={2000} value={d.body} onChange={(e) => setD({ ...d, body: e.target.value })} placeholder="Details (optional)" aria-label="Details" />
      {blanks && <p className="mt-1.5 text-[13px] text-late">Fill in the __ blanks before sending.</p>}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Select className="w-auto" value={d.kind} onChange={(e) => setD({ ...d, kind: e.target.value })} aria-label="Type">
          {Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </Select>
        <Select className="w-auto" value={d.priority} onChange={(e) => setD({ ...d, priority: e.target.value })} aria-label="Priority">
          <option value="normal">Normal</option><option value="important">Important</option><option value="urgent">Urgent</option>
        </Select>
        <Select className="w-auto" value={d.ends} onChange={(e) => setD({ ...d, ends: e.target.value })} aria-label="Show on home until">
          <option value="today">On home until tonight</option><option value="tomorrow">Until tomorrow night</option>
          <option value="3days">For 3 days</option><option value="week">For a week</option><option value="none">Until I remove it</option>
        </Select>
        <span className="flex-1" />
        <Button icon={<BellRing className="size-4" />} disabled={d.title.trim().length < 3 || blanks} loading={post.isPending} onClick={() => post.mutate()}>Send notice</Button>
      </div>
    </Panel>
  );
}

function SeenBy({ alert, open, onClose }: { alert: any; open: boolean; onClose: () => void }) {
  const q = useQuery({ queryKey: ["alert-seen", alert.id], queryFn: () => api<any[]>(`/api/alerts/${alert.id}/seen`), enabled: open });
  const seen = (q.data || []).filter((p) => p.seen_at), not = (q.data || []).filter((p) => !p.seen_at);
  return (
    <Modal open={open} onClose={onClose} title="Who has seen this notice">
      {q.isLoading ? <PageLoader /> : (
        <div className="space-y-5">
          {[["Seen", seen], ["Not seen yet", not]].map(([label, list]: any) => (
            <div key={label}>
              <p className="text-[13px] font-semibold text-muted">{label} · {list.length}</p>
              <ul className="mt-2 space-y-2">
                {list.map((p: any) => (
                  <li key={p.id} className="flex items-center gap-3 text-sm">
                    <Avatar name={p.name} size={28} /><span className="flex-1">{p.name} <span className="text-muted">{p.roll_number}</span></span>
                    {p.seen_at && <span className="text-[13px] text-muted">{relative(p.seen_at)}</span>}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}

function useAck() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api(`/api/alerts/${id}/seen`, { method: "POST" }),
    onSuccess: () => ["alerts", "alerts-active"].forEach((k) => qc.invalidateQueries({ queryKey: [k] })),
  });
}

/** A notice as a message bubble, like a class broadcast group. */
export function NoticeBubble({ a, staff, showClass = false }: { a: any; staff: boolean; showClass?: boolean }) {
  const qc = useQueryClient();
  const ack = useAck();
  const [who, setWho] = useState(false);
  const del = useMutation({
    mutationFn: () => api(`/api/alerts/${a.id}`, { method: "DELETE" }),
    onSuccess: () => { toast.success("Notice removed"); qc.invalidateQueries({ queryKey: ["alerts", a.class_id] }); },
  });
  const K = KIND[a.kind] || KIND.general, P = PRIORITY[a.priority] || PRIORITY.normal;
  const fresh = !staff && !a.seen_by_me && a.active;
  return (
    <div className={cx("relative overflow-hidden rounded-2xl rounded-tl-md border bg-surface pl-5 pr-4 py-3.5 shadow-[0_1px_0_rgba(0,0,0,.03)]",
      fresh ? "border-ink-300" : "border-line", !a.active && "opacity-70")}>
      <span className={cx("absolute inset-y-0 left-0 w-1.5", P.bar)} />
      <div className="flex flex-wrap items-center gap-2 text-[12px]">
        <span className="inline-flex items-center gap-1 font-semibold text-ink-700"><K.icon className="size-3.5" />{K.label}</span>
        {P.label && <span className={cx("rounded px-1.5 py-px font-semibold", P.tag)}>{P.label}</span>}
        {showClass && <Link to={`/classes/${a.class_id}?tab=notices`} className="text-muted hover:underline">{a.class_name}</Link>}
        {!a.active && <span className="text-muted">Ended</span>}
        {fresh && <span className="ml-auto size-2 rounded-full bg-marigold-500" aria-label="New" />}
      </div>
      <p className="mt-1.5 font-semibold leading-snug">{a.title}</p>
      {a.body && <p className="mt-1 whitespace-pre-wrap text-sm leading-relaxed">{a.body}</p>}
      <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-2 text-[12px] text-muted">
        <span>{a.author}</span>
        <span title={fmtExact(a.created_at)}>{relative(a.created_at)}</span>
        {a.expires_at && a.active && <span>Until {fmtDate(a.expires_at)}</span>}
        <span className="flex-1" />
        {staff ? (
          <>
            <button onClick={() => setWho(true)} className={cx("inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 hover:bg-ink-50",
              a.students && a.seen === a.students ? "text-ontime" : "text-muted")}>
              <CheckCheck className="size-4" />Seen by {a.seen} of {a.students}
            </button>
            <button onClick={() => confirm("Remove this notice?") && del.mutate()} className="rounded-md p-1 hover:bg-ink-50 hover:text-missing" aria-label="Remove notice"><Trash2 className="size-3.5" /></button>
          </>
        ) : a.seen_by_me ? (
          <span className="inline-flex items-center gap-1 text-ontime"><CheckCheck className="size-4" />Got it</span>
        ) : (
          <Button size="sm" variant="secondary" icon={<Check className="size-3.5" />} loading={ack.isPending} onClick={() => ack.mutate(a.id)}>Got it</Button>
        )}
      </div>
      {staff && <SeenBy alert={a} open={who} onClose={() => setWho(false)} />}
    </div>
  );
}

export function NoticesTab({ classId, staff }: { classId: string; staff: boolean }) {
  const q = useQuery({ queryKey: ["alerts", classId], queryFn: () => api<any[]>(`/api/classes/${classId}/alerts`) });
  return (
    <div className="max-w-2xl space-y-4">
      {staff && <ComposeNotice classId={classId} />}
      {q.isLoading ? <PageLoader /> : q.data?.length === 0 ? (
        <Empty icon={<Megaphone className="size-8" />} title="No notices yet">
          {staff ? "Send quick notices like a practical today or a test tomorrow. Students see them on their home screen and tap Got it." : "Notices from your teachers show up here and on your home screen."}
        </Empty>
      ) : q.data?.map((a) => <NoticeBubble key={a.id} a={a} staff={staff} />)}
    </div>
  );
}

/** Running notices for the student's home screen. */
export function HomeNotices() {
  const q = useQuery({ queryKey: ["alerts-active"], queryFn: () => api<any[]>("/api/alerts/active"), refetchInterval: 60_000 });
  const [showSeen, setShowSeen] = useState(false);
  const list = q.data || [];
  if (!list.length) return null;
  const unseen = list.filter((a) => !a.seen_by_me), seen = list.filter((a) => a.seen_by_me);
  return (
    <section aria-label="Notices" className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="flex items-center gap-2 text-[15px] font-semibold"><BellRing className="size-4 text-ink-600" />Notices{unseen.length > 0 && <span className="rounded-full bg-marigold-500 px-1.5 text-[11px] font-bold leading-5 text-ink-900 num">{unseen.length}</span>}</h2>
        {seen.length > 0 && <button onClick={() => setShowSeen(!showSeen)} className="text-[13px] text-muted hover:text-slate-ink">{showSeen ? "Hide seen" : `Seen (${seen.length})`}</button>}
      </div>
      {unseen.length === 0 && !showSeen && <p className="text-sm text-muted">You're all caught up.</p>}
      <div className="grid gap-3 lg:grid-cols-2">
        {[...unseen, ...(showSeen ? seen : [])].map((a) => <NoticeBubble key={a.id} a={a} staff={false} showClass />)}
      </div>
    </section>
  );
}
