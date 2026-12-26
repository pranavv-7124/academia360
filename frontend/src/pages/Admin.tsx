import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Ban, Check, ClipboardCopy, FileUp, Link2, Mail, ScanFace, Search, ShieldAlert, UserPlus, Users, X } from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { ChecksList, useAuthedImage, type Check as VCheck } from "../components/Verification";
import { Avatar, Button, Empty, ErrorState, Field, Input, Modal, PageLoader, Panel, Section, Select, StatePill, Tabs, Textarea, cx } from "../components/ui";
import { m as motion, useReducedMotion } from "framer-motion";
import { api, DEMO } from "../lib/api";
import { relative } from "../lib/format";

const KIND: Record<string, string> = { student_signup: "Student", teacher_request: "Teacher request", teacher_invite: "Teacher (invited)" };

function Header({ title, sub, action }: { title: string; sub?: string; action?: React.ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-[28px] font-extrabold leading-tight tracking-[-0.025em] sm:text-[36px]">{title}</h1>
        {sub && <p className="mt-1 text-sm text-muted">{sub}</p>}
      </div>
      {action}
    </div>
  );
}

// ---------- overview ----------

export function AdminHome() {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["admin-overview"], queryFn: () => api("/api/admin/overview") });
  const queue = useQuery({ queryKey: ["admin-verifications", "pending"], queryFn: () => api<any[]>("/api/admin/verifications?status=pending") });
  const attempts = useQuery({ queryKey: ["admin-attempts"], queryFn: () => api<any[]>("/api/admin/attempts") });
  if (isLoading) return <PageLoader />;
  if (error) return <ErrorState error={error} onRetry={refetch} />;
  const failed = (attempts.data || []).filter((a) => a.outcome === "failed" || a.outcome === "duplicate").slice(0, 6);
  const g = data.gate || { days: 30, attempts: 0, let_in: 0, retake: 0, to_admin: 0, blocked: 0 };
  return (
    <div className="space-y-10">
      <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4">
        <div>
          <p className="text-sm text-muted">{data.institution.name}</p>
          <h1 className="mt-1 text-[34px] font-extrabold leading-none tracking-[-0.03em] sm:text-[44px]">The gate</h1>
          <p className="mt-3 max-w-xl text-[15px] text-slate-ink/80">Everyone who gets into Academia 360 at your college comes through here: their ID card read, their face matched to it, one account per person.</p>
        </div>
        <div className="flex gap-2">
          <Link to="/admin/invites"><Button variant="secondary" icon={<UserPlus className="size-4" />}>Invite staff</Button></Link>
          <Link to="/admin/people"><Button variant="secondary" icon={<FileUp className="size-4" />}>Update records</Button></Link>
        </div>
      </div>

      <GateFlow g={g} pending={data.pending} />

      <div className="flex flex-wrap gap-x-10 gap-y-4 border-y border-line py-5">
        <GateFigure label="verified students" value={data.students} />
        <GateFigure label="teaching staff" value={data.teachers} />
        <GateFigure label="open staff invites" value={data.open_invites} />
        <GateFigure label="blocked in the last 24 hours" value={data.failed_24h} tone={data.failed_24h ? "missing" : undefined} />
      </div>

      <div className="grid gap-10 lg:grid-cols-[1.4fr_1fr]">
        <Section title="Waiting for you" action={<Link to="/admin/verifications" className="text-sm font-medium text-ink-600 hover:underline">Open queue</Link>}>
          {!queue.data?.length ? <Panel className="p-8 text-center text-sm text-muted">Nobody is waiting. Sign-ups that pass every check are let in automatically.</Panel> : (
            <Panel className="divide-y divide-line">
              {queue.data.slice(0, 6).map((v) => (
                <Link key={v.id} to={`/admin/verifications?open=${v.id}`} className="flex items-center gap-3 px-4 py-3 hover:bg-paper">
                  <Avatar name={v.user.name} size={36} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{v.user.name} <span className="font-normal text-muted">({KIND[v.kind]})</span></p>
                    <p className="truncate text-xs text-muted">{v.flags.length ? `Check: ${v.flags.join(", ")}` : "All checks passed"}, {relative(v.created_at)}</p>
                  </div>
                  {v.duplicate_of && <ShieldAlert className="size-4 text-missing" aria-label="Possible duplicate account" />}
                </Link>
              ))}
            </Panel>
          )}
        </Section>
        <Section title="Turned away at the gate">
          {!failed.length ? <Panel className="p-8 text-center text-sm text-muted">No blocked attempts.</Panel> : (
            <Panel className="divide-y divide-line">
              {failed.map((a) => (
                <div key={a.id} className="px-4 py-3">
                  <p className="flex items-center gap-2 text-sm font-medium"><Ban className="size-3.5 text-missing" />{a.email}
                    {a.roll_number && <span className="font-mono text-xs text-muted">{a.roll_number}</span>}</p>
                  <p className="mt-0.5 text-xs text-muted">{a.summary}, {relative(a.created_at)}</p>
                </div>
              ))}
            </Panel>
          )}
        </Section>
      </div>
    </div>
  );
}

function GateFigure({ label, value, tone }: { label: string; value: React.ReactNode; tone?: "missing" }) {
  return (
    <div>
      <p className={cx("text-[26px] font-bold leading-none tracking-tight num", tone === "missing" && "text-missing")}>{value}</p>
      <p className="mt-1 text-[12px] text-muted">{label}</p>
    </div>
  );
}

/** The month at the door as one line: attempts come in on the left; most leave through "let in", the rest branch off below. */
function GateFlow({ g, pending }: { g: any; pending: number }) {
  const reduce = useReducedMotion();
  const exits = [
    { key: "retake", label: "asked to retake a photo", n: g.retake, tone: "bg-marigold-400 border-marigold-500", text: "text-marigold-700", note: "they fixed it themselves" },
    { key: "admin", label: "sent to you", n: g.to_admin, tone: "bg-ink-100 border-ink-500", text: "text-ink-700", note: pending ? `${pending} still waiting` : "all decided", href: "/admin/verifications" },
    { key: "blocked", label: "blocked", n: g.blocked, tone: "bg-missing border-missing", text: "text-missing", note: "wrong card, wrong face or a second account" },
  ];
  const pct = g.attempts ? Math.round((g.let_in / g.attempts) * 100) : null;
  return (
    <section aria-label={`Sign-ups in the last ${g.days} days`} className="rounded-2xl border border-line bg-surface p-6 sm:p-8">
      <p className="text-sm font-semibold">The last {g.days} days at the gate</p>
      <div className="mt-6 grid items-center gap-y-6 sm:grid-cols-[auto_1fr_auto]">
        <div>
          <p className="text-[44px] font-extrabold leading-none tracking-tight num">{g.attempts}</p>
          <p className="mt-1 text-[13px] text-muted">tried to sign up</p>
        </div>
        <div className="relative mx-0 hidden h-12 sm:mx-6 sm:block" aria-hidden>
          <motion.span className="absolute left-0 right-0 top-1/2 h-[3px] origin-left -translate-y-1/2 rounded-full bg-ink-600"
            initial={reduce ? false : { scaleX: 0 }} animate={{ scaleX: 1 }} transition={{ duration: 0.8, ease: [0.3, 0.7, 0.2, 1] }} />
          {["card read", "face matched", "one per person"].map((t, i) => (
            <motion.span key={t} className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2" style={{ left: `${22 + i * 28}%` }}
              initial={reduce ? false : { scale: 0, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ delay: 0.25 + i * 0.15, type: "spring", stiffness: 500, damping: 24 }}>
              <span className="block size-4 rounded-full border-[3px] border-ink-600 bg-surface" />
              <span className="absolute left-1/2 top-6 -translate-x-1/2 whitespace-nowrap text-[11px] text-muted">{t}</span>
            </motion.span>
          ))}
        </div>
        <div className="sm:text-right">
          <p className="text-[44px] font-extrabold leading-none tracking-tight text-ontime num">{g.let_in}</p>
          <p className="mt-1 text-[13px] text-muted">let in automatically{pct !== null ? `, ${pct}%` : ""}</p>
        </div>
      </div>
      <ul className="mt-8 grid gap-4 border-t border-dashed border-line pt-6 sm:grid-cols-3">
        {exits.map((x, i) => {
          const body = (
            <motion.div className="flex items-start gap-3" initial={reduce ? false : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.7 + i * 0.1 }}>
              <span className={cx("mt-1.5 size-3 shrink-0 rounded-full border-2", x.tone)} />
              <span>
                <span className={cx("block text-[24px] font-bold leading-none num", x.text)}>{x.n}</span>
                <span className="mt-1 block text-[13px] font-medium">{x.label}</span>
                <span className="block text-[12px] text-muted">{x.note}</span>
              </span>
            </motion.div>
          );
          return <li key={x.key}>{x.href ? <Link to={x.href} className="block rounded-lg hover:bg-paper">{body}</Link> : body}</li>;
        })}
      </ul>
    </section>
  );
}

// ---------- verification queue ----------

function Img({ reqId, name, label }: { reqId: string; name: string; label: string }) {
  const src = useAuthedImage(`/api/admin/verifications/${reqId}/files/${name}`);
  return (
    <figure>
      <div className="flex aspect-[4/3] items-center justify-center overflow-hidden rounded-xl bg-paper ring-1 ring-line">
        {src ? <img src={src} alt={label} className="size-full object-contain" /> : <span className="text-xs text-muted">Loading…</span>}
      </div>
      <figcaption className="mt-1.5 text-xs text-muted">{label}</figcaption>
    </figure>
  );
}

function Compare({ entered, extracted }: { entered: Record<string, any>; extracted: Record<string, any> }) {
  const rows: [string, any, any][] = [
    ["Name", entered.name, extracted?.name],
    ["ID number", entered.roll_number, extracted?.id_number],
    ["Programme / department", entered.programme || entered.department, extracted?.programme || extracted?.department],
    ["College", null, extracted?.institution],
    ["Valid until", null, extracted?.valid_until],
  ];
  return (
    <table className="w-full text-sm">
      <thead><tr className="text-left text-xs text-muted"><th className="py-1.5 font-medium" /><th className="py-1.5 font-medium">They entered</th><th className="py-1.5 font-medium">Card says</th></tr></thead>
      <tbody className="divide-y divide-line">
        {rows.filter(([, a, b]) => a || b).map(([k, a, b]) => (
          <tr key={k}><td className="py-2 pr-3 text-muted">{k}</td><td className="py-2 pr-3 font-medium">{a ?? "–"}</td><td className="py-2 font-medium">{b ?? "–"}</td></tr>
        ))}
      </tbody>
    </table>
  );
}

function VerificationDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ["admin-verification", id], queryFn: () => api(`/api/admin/verifications/${id}`) });
  const [reason, setReason] = useState("");
  const [rejecting, setRejecting] = useState(false);
  const decide = useMutation({
    mutationFn: (approve: boolean) => api(`/api/admin/verifications/${id}/decision`, { body: { approve, reason: reason || null } }),
    onSuccess: (_, approve) => {
      toast.success(approve ? "Account verified" : "Verification rejected");
      ["admin-verifications", "admin-overview", "admin-verification", "admin-users"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
      onClose();
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const pending = data?.status === "pending";
  return (
    <Modal open onClose={onClose} title={data ? `${data.user.name} · ${KIND[data.kind]}` : "Verification"} width="max-w-4xl"
      footer={pending ? (rejecting
        ? <><Button variant="ghost" onClick={() => setRejecting(false)}>Cancel</Button><Button variant="danger" loading={decide.isPending} disabled={!reason.trim()} onClick={() => decide.mutate(false)}>Reject</Button></>
        : <><Button variant="secondary" icon={<X className="size-4" />} onClick={() => setRejecting(true)}>Reject…</Button>
            <Button icon={<Check className="size-4" />} loading={decide.isPending} onClick={() => decide.mutate(true)}>Approve and verify</Button></>) : undefined}>
      {isLoading || !data ? <PageLoader /> : (
        <div className="grid gap-6 md:grid-cols-[1.1fr_1fr]">
          <div>
            {data.files_deleted || !data.files.length
              ? <Panel className="p-6 text-center text-sm text-muted">The ID card and camera photos were deleted after the decision, as your college settings require.</Panel>
              : (
                <div className="space-y-3">
                  {data.files.includes("id_card") && <Img reqId={id} name="id_card" label="ID card" />}
                  <div className="grid grid-cols-2 gap-3">
                    {data.files.filter((f: string) => f.startsWith("camera_")).map((f: string, i: number) => <Img key={f} reqId={id} name={f} label={i === 0 ? "Camera: looking straight" : "Camera: head turned"} />)}
                  </div>
                </div>
              )}
            <p className="mt-3 text-xs text-muted">{data.entered.live_camera ? "Photos were taken with the live camera prompt." : "Photos were uploaded, not taken live."}</p>
          </div>
          <div className="space-y-5">
            {data.duplicate_user && (
              <div className="rounded-xl border border-missing/30 bg-missing-soft p-4 text-sm text-missing">
                <p className="flex items-center gap-2 font-semibold"><ShieldAlert className="size-4" />Possible second account</p>
                <p className="mt-1">The face matches <b>{data.duplicate_user.name}</b> ({data.duplicate_user.roll_number || data.duplicate_user.email}), who already has an account.</p>
              </div>
            )}
            <Compare entered={data.entered} extracted={data.report.extracted || {}} />
            {data.face_score != null && <p className="text-sm"><span className="text-muted">Face similarity to the card photo:</span> <b className="num">{Math.round(data.face_score * 100)}%</b>
              <span className="text-muted"> (same person is usually above {Math.round((data.report.face_threshold ?? 0.363) * 100)}%)</span></p>}
            <ChecksList checks={data.report.checks as VCheck[]} compact />
            {!pending && <p className="text-sm"><StatePill state={data.status === "approved" ? "approved" : "high"} label={data.status === "approved" ? "Approved" : "Rejected"} />
              <span className="ml-2 text-muted">{data.auto ? "automatically" : ""} {relative(data.decided_at)}{data.decision_reason ? `: ${data.decision_reason}` : ""}</span></p>}
            {rejecting && (
              <Field label="Reason (the person will see this)">
                <Textarea autoFocus rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="For example: the ID number doesn't match our records. Visit the admin office with your card." />
              </Field>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}

export function Verifications() {
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useState<"pending" | "approved" | "rejected" | "all">("pending");
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["admin-verifications", tab], queryFn: () => api<any[]>(`/api/admin/verifications?status=${tab}`) });
  const open = params.get("open");
  return (
    <div>
      <Header title="Verification queue" sub="Sign-ups that need a person to look at them. Everything else was decided automatically." />
      <Tabs value={tab} onChange={setTab} items={[{ value: "pending", label: "Waiting" }, { value: "approved", label: "Approved" }, { value: "rejected", label: "Rejected" }, { value: "all", label: "All" }]} />
      <div className="mt-5">
        {isLoading ? <PageLoader /> : error ? <ErrorState error={error} onRetry={refetch} /> : !data?.length
          ? <Empty icon={<ScanFace className="size-6" />} title={tab === "pending" ? "Nobody is waiting" : "Nothing here yet"}>New sign-ups that pass every check are approved automatically.</Empty>
          : (
            <Panel className="divide-y divide-line">
              {data.map((v) => (
                <button key={v.id} onClick={() => setParams({ open: v.id })} className="flex w-full items-center gap-3 px-4 py-3.5 text-left hover:bg-paper">
                  <Avatar name={v.user.name} size={38} />
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-x-2 text-sm font-medium">{v.user.name}
                      <span className="font-mono text-xs font-normal text-muted">{v.user.roll_number}</span></p>
                    <p className="truncate text-xs text-muted">{KIND[v.kind]} · {v.user.email} · {relative(v.created_at)}</p>
                  </div>
                  <div className="hidden flex-wrap justify-end gap-1.5 sm:flex">
                    {v.duplicate_of && <StatePill state="high" label="Possible duplicate" />}
                    {v.flags.filter((f: string) => f !== "One account per person").map((f: string) => <StatePill key={f} state="medium" label={f} />)}
                    {v.status !== "pending" && <StatePill state={v.status === "approved" ? "approved" : "high"} label={v.auto ? "Auto-approved" : v.status === "approved" ? "Approved" : "Rejected"} />}
                  </div>
                </button>
              ))}
            </Panel>
          )}
      </div>
      {open && <VerificationDetail id={open} onClose={() => setParams({})} />}
    </div>
  );
}

// ---------- people and records ----------

function RecordEditor({ person, onClose }: { person: any; onClose: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ programme: person.programme || "", department: person.department || "", year_of_study: person.year_of_study ?? "",
    semester: person.semester ?? "", division: person.division || "", designation: person.designation || "", cgpa: person.cgpa ?? "" });
  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) => api(`/api/admin/users/${person.id}`, { method: "PATCH", body }),
    onSuccess: () => { toast.success("Record saved"); qc.invalidateQueries({ queryKey: ["admin-users"] }); onClose(); },
    onError: (e) => toast.error((e as Error).message),
  });
  const num = (v: unknown) => (v === "" || v == null ? null : Number(v));
  const student = person.role === "student";
  return (
    <Modal open onClose={onClose} title={`${person.name}'s college record`}
      footer={<>
        <Button variant={person.is_active ? "ghost" : "secondary"} className={person.is_active ? "mr-auto text-missing" : "mr-auto"} onClick={() => save.mutate({ is_active: !person.is_active })}>
          {person.is_active ? "Suspend account" : "Restore account"}</Button>
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button loading={save.isPending} onClick={() => save.mutate(student
          ? { programme: f.programme || null, department: f.department || null, year_of_study: num(f.year_of_study), semester: num(f.semester), division: f.division || null, cgpa: num(f.cgpa) }
          : { department: f.department || null, designation: f.designation || null })}>Save record</Button>
      </>}>
      <p className="mb-4 text-sm text-muted">{person.email} · <span className="font-mono">{person.roll_number}</span>. Name and ID number come from the verified ID card and can't be changed here.</p>
      <div className="grid gap-4 sm:grid-cols-2">
        {student ? <>
          <Field label="Programme" className="sm:col-span-2"><Input value={f.programme} onChange={(e) => setF({ ...f, programme: e.target.value })} /></Field>
          <Field label="Department"><Input value={f.department} onChange={(e) => setF({ ...f, department: e.target.value })} /></Field>
          <Field label="Division"><Input value={f.division} onChange={(e) => setF({ ...f, division: e.target.value })} /></Field>
          <Field label="Year"><Input type="number" min={1} max={6} value={f.year_of_study} onChange={(e) => setF({ ...f, year_of_study: e.target.value })} /></Field>
          <Field label="Semester"><Input type="number" min={1} max={12} value={f.semester} onChange={(e) => setF({ ...f, semester: e.target.value })} /></Field>
          <Field label="CGPA (out of 10)" hint="Shown on the student's profile. Only admins can change it."><Input type="number" step="0.01" min={0} max={10} value={f.cgpa} onChange={(e) => setF({ ...f, cgpa: e.target.value })} /></Field>
        </> : <>
          <Field label="Department"><Input value={f.department} onChange={(e) => setF({ ...f, department: e.target.value })} /></Field>
          <Field label="Designation"><Input value={f.designation} onChange={(e) => setF({ ...f, designation: e.target.value })} /></Field>
        </>}
      </div>
    </Modal>
  );
}

export function People() {
  const qc = useQueryClient();
  const [role, setRole] = useState<"student" | "teacher" | "admin">("student");
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState<any>(null);
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["admin-users", role], queryFn: () => api<any[]>(`/api/admin/users?role=${role}`) });
  const rows = useMemo(() => (data || []).filter((u) => !q || `${u.name} ${u.email} ${u.roll_number}`.toLowerCase().includes(q.toLowerCase())), [data, q]);
  async function importCsv(file: File) {
    const fd = new FormData();
    fd.append("file", file);
    try {
      const r = await api("/api/admin/records/import", { form: fd });
      toast.success(`Updated ${r.updated} student record${r.updated === 1 ? "" : "s"}`, { description: r.unknown.length ? `Not found: ${r.unknown.slice(0, 5).join(", ")}${r.unknown.length > 5 ? "…" : ""}` : undefined });
      qc.invalidateQueries({ queryKey: ["admin-users"] });
    } catch (e) { toast.error((e as Error).message); }
  }
  return (
    <div>
      <Header title="People and records" sub="Verified accounts at your college. Programme, year and CGPA here are what students see on their profile."
        action={<label className="inline-flex h-10 cursor-pointer items-center gap-2 rounded-lg border border-line bg-surface px-4 text-sm font-medium hover:border-ink-300">
          <FileUp className="size-4" />Import CGPA (CSV)<input type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => e.target.files?.[0] && importCsv(e.target.files[0])} /></label>} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs value={role} onChange={setRole} items={[{ value: "student", label: "Students" }, { value: "teacher", label: "Teachers" }, { value: "admin", label: "Admins" }]} />
        <div className="relative w-full sm:w-64"><Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
          <Input className="pl-9" placeholder="Search name, email or ID" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search people" /></div>
      </div>
      <p className="mt-2 text-xs text-muted">CSV columns: roll_number, then any of cgpa, semester, year_of_study, programme, department, division.</p>
      <div className="mt-4">
        {isLoading ? <PageLoader /> : error ? <ErrorState error={error} onRetry={refetch} /> : !rows.length ? <Empty icon={<Users className="size-6" />} title="No one here yet" /> : (
          <Panel className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead className="border-b border-line text-left text-xs text-muted">
                <tr><th className="px-4 py-2.5 font-medium">Name</th><th className="px-3 py-2.5 font-medium">ID</th>
                  <th className="px-3 py-2.5 font-medium">{role === "student" ? "Programme" : "Department"}</th>
                  {role === "student" && <th className="px-3 py-2.5 text-right font-medium">CGPA</th>}
                  <th className="px-4 py-2.5 text-right font-medium">Status</th></tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((u) => (
                  <tr key={u.id} className="cursor-pointer hover:bg-paper" onClick={() => setEditing(u)}>
                    <td className="px-4 py-2.5"><div className="flex items-center gap-2.5"><Avatar name={u.name} size={30} />
                      <div className="min-w-0"><p className="truncate font-medium">{u.name}</p><p className="truncate text-xs text-muted">{u.email}</p></div></div></td>
                    <td className="px-3 py-2.5 font-mono text-xs">{u.roll_number || "–"}</td>
                    <td className="px-3 py-2.5 text-muted">{role === "student" ? [u.programme, u.year_of_study && `Y${u.year_of_study}`, u.division].filter(Boolean).join(" · ") : [u.designation, u.department].filter(Boolean).join(", ")}</td>
                    {role === "student" && <td className="px-3 py-2.5 text-right font-semibold num">{u.cgpa != null ? u.cgpa.toFixed(2) : "–"}</td>}
                    <td className="px-4 py-2.5 text-right">{!u.is_active ? <StatePill state="high" label="Suspended" /> : u.status === "verified" ? <StatePill state="approved" label="Verified" /> : <StatePill state="medium" label={u.status === "pending" ? "Waiting" : "Rejected"} />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Panel>
        )}
      </div>
      {editing && <RecordEditor person={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

// ---------- staff invites ----------

export function Invites() {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ["admin-invites"], queryFn: () => api<any[]>("/api/admin/invites") });
  const blank = { name: "", email: "", employee_id: "", department: "", designation: "", role: "teacher", days_valid: 7 };
  const [f, setF] = useState(blank);
  const [link, setLink] = useState<{ url: string; email: string } | null>(null);
  const nav = useNavigate();
  const create = useMutation({
    mutationFn: () => api("/api/admin/invites", { body: { ...f, employee_id: f.employee_id || null, days_valid: Number(f.days_valid) } }),
    onSuccess: (r) => {
      const url = `${location.origin}${r.link}`;
      setLink({ url, email: r.email });
      setF(blank);
      qc.invalidateQueries({ queryKey: ["admin-invites"] });
      qc.invalidateQueries({ queryKey: ["admin-overview"] });
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api(`/api/admin/invites/${id}`, { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["admin-invites"] }),
  });
  return (
    <div>
      <Header title="Staff access" sub="Teachers can't sign up on their own. Invite them here, or approve their requests in the verification queue." />
      <div className="grid gap-8 lg:grid-cols-[380px_1fr]">
        <Panel className="h-fit p-5">
          <h2 className="font-semibold">Invite a teacher</h2>
          <p className="mt-1 text-sm text-muted">They'll still verify with their staff ID card and a live photo. The link works once.</p>
          <form className="mt-4 space-y-3" onSubmit={(e: FormEvent) => { e.preventDefault(); create.mutate(); }}>
            <Field label="Full name"><Input required minLength={2} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
            <Field label="College email"><Input required type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
            <Field label="Employee ID" hint="If set, it must match their staff card."><Input value={f.employee_id} className="font-mono" onChange={(e) => setF({ ...f, employee_id: e.target.value.toUpperCase() })} /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Department"><Input value={f.department} onChange={(e) => setF({ ...f, department: e.target.value })} /></Field>
              <Field label="Designation"><Input value={f.designation} onChange={(e) => setF({ ...f, designation: e.target.value })} /></Field>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Access"><Select value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}><option value="teacher">Teacher</option><option value="admin">College admin</option></Select></Field>
              <Field label="Link valid for"><Select value={f.days_valid} onChange={(e) => setF({ ...f, days_valid: Number(e.target.value) })}>{[1, 3, 7, 14, 30].map((d) => <option key={d} value={d}>{d} day{d > 1 ? "s" : ""}</option>)}</Select></Field>
            </div>
            <Button type="submit" className="w-full" loading={create.isPending} icon={<Mail className="size-4" />}>Create invite link</Button>
          </form>
        </Panel>
        <Section title="Invites">
          {isLoading ? <PageLoader /> : !data?.length ? <Empty icon={<UserPlus className="size-6" />} title="No invites yet" /> : (
            <Panel className="divide-y divide-line">
              {data.map((i) => (
                <div key={i.id} className="flex items-center gap-3 px-4 py-3">
                  <Avatar name={i.name} size={34} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{i.name} <span className="font-normal text-muted">· {i.role === "admin" ? "College admin" : i.designation || "Teacher"}</span></p>
                    <p className="truncate text-xs text-muted">{i.email}{i.employee_id ? ` · ${i.employee_id}` : ""} · {i.state === "open" ? `expires ${relative(i.expires_at)}` : i.state === "used" ? `joined ${relative(i.used_at)}` : i.state}</p>
                  </div>
                  <StatePill state={i.state === "open" ? "open" : i.state === "used" ? "approved" : "closed"} label={i.state[0].toUpperCase() + i.state.slice(1)} />
                  {i.state === "open" && <Button variant="ghost" size="sm" onClick={() => revoke.mutate(i.id)}>Revoke</Button>}
                </div>
              ))}
            </Panel>
          )}
        </Section>
      </div>
      <Modal open={!!link} onClose={() => setLink(null)} title="Invite link ready" footer={<Button onClick={() => setLink(null)}>Done</Button>}>
        <p className="text-sm text-muted">Send this link to <b className="text-slate-ink">{link?.email}</b>. It's shown only once and works for that email only.</p>
        <div className="mt-4 flex gap-2">
          <Input readOnly value={link?.url || ""} className="font-mono text-xs" onFocus={(e) => e.target.select()} aria-label="Invite link" />
          <Button variant="secondary" icon={<ClipboardCopy className="size-4" />} onClick={() => { navigator.clipboard?.writeText(link?.url || "").then(() => toast.success("Link copied"), () => toast.error("Copy it by hand")); }}>Copy</Button>
        </div>
        <p className="mt-3 flex items-center gap-2 text-xs text-muted"><Link2 className="size-3.5" />Email delivery comes later; for now share it yourself.</p>
        {DEMO && link && (
          <Button variant="secondary" className="mt-4 w-full" onClick={() => { const u = new URL(link.url); setLink(null); nav(u.pathname + u.search); }}>
            Demo: open this invite here</Button>
        )}
      </Modal>
    </div>
  );
}

// ---------- college settings ----------

export function College() {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ["admin-institution"], queryFn: () => api("/api/admin/institution") });
  const [f, setF] = useState<any>(null);
  useEffect(() => { if (data) setF({ ...data, name_aliases: data.name_aliases.join(", "), email_domains: data.email_domains.join(", ") }); }, [data]);
  const save = useMutation({
    mutationFn: () => api("/api/admin/institution", { method: "PATCH", body: {
      name: f.name, short_name: f.short_name || null, require_college_email: f.require_college_email, auto_approve: f.auto_approve, delete_id_images: f.delete_id_images,
      name_aliases: f.name_aliases.split(",").map((s: string) => s.trim()).filter(Boolean), email_domains: f.email_domains.split(",").map((s: string) => s.trim()).filter(Boolean) } }),
    onSuccess: () => { toast.success("College settings saved"); qc.invalidateQueries({ queryKey: ["admin-institution"] }); },
    onError: (e) => toast.error((e as Error).message),
  });
  if (isLoading || !f) return <PageLoader />;
  const Toggle = ({ k, title, sub }: { k: string; title: string; sub: string }) => (
    <label className="flex items-start gap-3 rounded-xl border border-line p-4">
      <input type="checkbox" checked={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.checked })} className="mt-1 size-4 accent-(--color-ink-600)" />
      <span><span className="block text-sm font-medium">{title}</span><span className="block text-[13px] text-muted">{sub}</span></span>
    </label>
  );
  return (
    <Panel className="p-5">
      <h2 className="font-semibold">Identity checks</h2>
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <Field label="College name" hint="Exactly as printed on ID cards."><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Short name"><Input value={f.short_name || ""} onChange={(e) => setF({ ...f, short_name: e.target.value })} /></Field>
        <Field label="Other ways the name is printed" hint="Comma separated, e.g. older card designs."><Input value={f.name_aliases} onChange={(e) => setF({ ...f, name_aliases: e.target.value })} /></Field>
        <Field label="College email domains" hint="Comma separated, e.g. college.edu.in"><Input value={f.email_domains} onChange={(e) => setF({ ...f, email_domains: e.target.value })} /></Field>
      </div>
      <div className="mt-4 grid gap-3">
        <Toggle k="require_college_email" title="Require a college email address" sub="Students must sign up with an address on one of the domains above." />
        <Toggle k="auto_approve" title="Approve students automatically when every check passes" sub="Off: every student sign-up waits for an admin. Teacher requests always wait." />
        <Toggle k="delete_id_images" title="Delete ID card and camera photos after a decision" sub="Recommended. A face template and a small profile photo are kept to stop duplicate accounts." />
      </div>
      <div className="mt-5 flex items-center justify-between gap-3">
        <p className="flex items-center gap-2 text-xs text-muted"><AlertTriangle className="size-3.5" />Changes apply to new sign-ups.</p>
        <Button loading={save.isPending} onClick={() => save.mutate()}>Save settings</Button>
      </div>
    </Panel>
  );
}
