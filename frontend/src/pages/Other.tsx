import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarX2, CheckCircle2, Download, Inbox, ShieldAlert, ShieldCheck, Trash2 } from "lucide-react";
import { NotesReviewQueue } from "../components/Community";
import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { MarkQueries } from "../components/MarkQueries";
import { teamLine } from "../lib/site";
import { toast } from "sonner";
import { Avatar, Button, Empty, ErrorState, Field, Input, Modal, PageLoader, Panel, Section, Select, StatePill, Tabs, Textarea, cx } from "../components/ui";
import { api, download } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useTheme } from "../lib/theme";
import { ThemeCards } from "../components/ThemePicker";
import { College } from "./Admin";
import { fmtDate, fmtExact, fromLocalInput, relative, TIMEZONES, toLocalInput } from "../lib/format";
import { describe } from "./Assignment";

export function Requests({ embedded = false }: { embedded?: boolean }) {
  const { user } = useAuth();
  const staff = user?.role !== "student";
  const [params, setParams] = useSearchParams();
  const section = params.get("tab") || "queries";
  const counts = useQuery({ queryKey: ["appeals", "inbox"], queryFn: () => api<any[]>("/api/appeals"), enabled: staff });
  const review = useQuery({ queryKey: ["notes-review"], queryFn: () => api<any[]>("/api/notes/review"), enabled: staff });
  const extOpen = useQuery({ queryKey: ["extensions", "pending"], queryFn: () => api<any[]>("/api/extensions?status=pending"), enabled: staff });
  if (!staff) return <RequestList embedded={embedded} staff={false} />;
  const go = (v: string) => { const n = new URLSearchParams(); n.set("tab", v); setParams(n, { replace: true }); };
  return (
    <div className="space-y-5">
      {!embedded && <h1 className="text-[28px] font-extrabold leading-tight tracking-[-0.025em] sm:text-[36px]">Requests</h1>}
      <Tabs value={section} onChange={go} items={[
        { value: "queries", label: "Mark queries", count: (counts.data || []).filter((p) => p.status === "open").length || undefined },
        { value: "time", label: "Time and penalties", count: extOpen.data?.length || undefined },
        { value: "notes", label: "Notes to approve", count: review.data?.length || undefined },
      ]} />
      {section === "queries" && <MarkQueries />}
      {section === "time" && <RequestList embedded staff onlyExtensions />}
      {section === "notes" && (review.data?.length ? <NotesReviewQueue /> :
        <Empty icon={<Inbox className="size-8" />} title="No notes waiting">Notes students share appear here until you approve them.</Empty>)}
    </div>
  );
}

function RequestList({ embedded, staff, onlyExtensions = false }: { embedded: boolean; staff: boolean; onlyExtensions?: boolean }) {
  const [tab, setTab] = useState<"pending" | "all">("pending");
  const ext = useQuery({ queryKey: ["extensions", tab], queryFn: () => api(`/api/extensions${tab === "pending" ? "?status=pending" : ""}`) });
  const app = useQuery({ queryKey: ["appeals", tab], queryFn: () => api(`/api/appeals${tab === "pending" ? "?status=open" : ""}`), enabled: !onlyExtensions });
  const [deciding, setDeciding] = useState<any>(null);
  const [resolving, setResolving] = useState<any>(null);
  if (ext.isLoading || (!onlyExtensions && app.isLoading)) return <PageLoader />;
  if (ext.error) return <ErrorState error={ext.error} />;
  const items = [...(ext.data || []).map((e: any) => ({ ...e, type: "ext" })), ...(onlyExtensions ? [] : app.data || []).map((p: any) => ({ ...p, type: "appeal" }))]
    .sort((x, y) => +new Date(y.created_at) - +new Date(x.created_at));
  return (
    <div className="space-y-6">
      {!embedded && !staff && <h1 className="text-[28px] font-extrabold leading-tight tracking-[-0.025em] sm:text-[36px]">My requests</h1>}
      <Tabs value={tab} onChange={setTab} items={[{ value: "pending", label: staff ? "Waiting for you" : "Open" }, { value: "all", label: "All" }]} />
      {items.length === 0 ? <Empty icon={<Inbox className="size-8" />} title={tab === "pending" ? "Nothing waiting" : "No requests yet"}>
        {staff ? "Requests for more time or to waive a late penalty show up here." : "You can ask for more time, or ask about your marks, from any assignment page."}</Empty> : (
        <Panel className="divide-y divide-line">
          {items.map((it: any) => (
            <div key={it.id} className="flex flex-wrap items-start gap-4 px-5 py-4">
              <Avatar name={it.student.name} />
              <div className="min-w-0 flex-1">
                <p className="text-sm">
                  <span className="font-medium">{staff ? it.student.name : "You"}</span>{" "}
                  {it.type === "appeal" ? "asked about the marks for" : it.kind === "exemption" ? "asked to waive the late penalty on" : it.initiated_by_teacher ? "received an extension on" : "asked for more time on"}{" "}
                  <Link to={`/assignments/${it.assignment_id}`} className="font-medium text-ink-600 hover:underline">{it.assignment}</Link>
                </p>
                {it.type === "ext" && it.kind === "extension" && it.requested_deadline && (
                  <p className="mt-0.5 text-[13px] text-muted">Deadline {fmtDate(it.deadline, it.timezone)} to <b className="text-slate-ink">{fmtDate(it.requested_deadline, it.timezone)}</b></p>
                )}
                <p className="mt-2 rounded-lg bg-paper px-3 py-2 text-sm leading-relaxed">{it.type === "appeal" ? it.message : it.reason}</p>
                {(it.teacher_note || it.response) && <p className="mt-2 text-[13px]"><span className="text-muted">Teacher's reply:</span> {it.teacher_note || it.response}</p>}
                <p className="mt-1.5 text-xs text-muted">{relative(it.created_at)}</p>
              </div>
              <div className="flex items-center gap-2">
                <StatePill state={it.status} label={it.status === "pending" ? "Pending" : undefined} />
                {staff && it.type === "ext" && it.status === "pending" && <Button size="sm" onClick={() => setDeciding(it)}>Decide</Button>}
                {staff && it.type === "appeal" && it.status === "open" && <Button size="sm" onClick={() => setResolving(it)}>Respond</Button>}
              </div>
            </div>
          ))}
        </Panel>
      )}
      <DecideModal item={deciding} onClose={() => setDeciding(null)} />
      <ResolveModal item={resolving} onClose={() => setResolving(null)} />
    </div>
  );
}

function DecideModal({ item, onClose }: { item: any; onClose: () => void }) {
  const qc = useQueryClient();
  const [note, setNote] = useState("");
  const [when, setWhen] = useState("");
  const [approving, setApproving] = useState(true);
  const m = useMutation({
    mutationFn: (approve: boolean) => api(`/api/extensions/${item.id}/decide`, { body: {
      approve, note: note || null, granted_deadline: approve && item.kind === "extension" && when ? fromLocalInput(when, item.timezone) : null } }),
    onSuccess: (r) => { toast.success(r.status === "approved" ? "Approved. The penalty was recalculated." : "Declined"); qc.invalidateQueries(); onClose(); setNote(""); setWhen(""); },
    onError: (e) => toast.error((e as Error).message),
  });
  if (!item) return null;
  return (
    <Modal open={!!item} onClose={onClose} title={item.kind === "exemption" ? "Exemption request" : "Extension request"} footer={<>
      <Button variant="secondary" className="text-missing" loading={m.isPending && !approving} onClick={() => { setApproving(false); m.mutate(false); }} disabled={!note.trim()}>Decline</Button>
      <Button loading={m.isPending && approving} onClick={() => { setApproving(true); m.mutate(true); }}>Approve</Button></>}>
      <p className="text-sm"><b>{item.student.name}</b>, {item.assignment}</p>
      <p className="mt-2 rounded-lg bg-paper px-3 py-2 text-sm">{item.reason}</p>
      {item.kind === "extension" && (
        <Field label="Grant until" hint={`Requested: ${fmtDate(item.requested_deadline, item.timezone)}. Leave as is to grant that.`} className="mt-4">
          <Input type="datetime-local" value={when || toLocalInput(item.requested_deadline, item.timezone)} onChange={(e) => setWhen(e.target.value)} />
        </Field>
      )}
      <Field label="Note to the student" hint="Required when declining." className="mt-4"><Textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
    </Modal>
  );
}

function ResolveModal({ item, onClose }: { item: any; onClose: () => void }) {
  const qc = useQueryClient();
  const [resp, setResp] = useState("");
  const m = useMutation({
    mutationFn: (status: string) => api(`/api/appeals/${item.id}/resolve`, { body: { status, response: resp } }),
    onSuccess: () => { toast.success("Response sent"); qc.invalidateQueries(); onClose(); setResp(""); },
    onError: (e) => toast.error((e as Error).message),
  });
  if (!item) return null;
  return (
    <Modal open={!!item} onClose={onClose} title="Respond to re-evaluation" footer={<>
      <Button variant="secondary" disabled={resp.trim().length < 2} onClick={() => m.mutate("rejected")}>Keep marks</Button>
      <Button disabled={resp.trim().length < 2} loading={m.isPending} onClick={() => m.mutate("resolved")}>Mark resolved</Button></>}>
      <p className="rounded-lg bg-paper px-3 py-2 text-sm">{item.message}</p>
      <p className="mt-3 text-xs text-muted">If you changed the marks, update them on the grading page first. The change is recorded in the trust ledger.</p>
      <Field label="Your response" className="mt-3"><Textarea rows={4} value={resp} onChange={(e) => setResp(e.target.value)} /></Field>
    </Modal>
  );
}

export function AuditPage() {
  const { user } = useAuth();
  const q = useQuery({ queryKey: ["audit-all"], queryFn: () => api("/api/audit?limit=300") });
  const v = useQuery({ queryKey: ["audit-verify"], queryFn: () => api("/api/audit/verify") });
  if (q.isLoading) return <PageLoader />;
  if (q.error) return <ErrorState error={q.error} />;
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[28px] font-extrabold leading-tight tracking-[-0.025em] sm:text-[36px]">Trust ledger</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted">Every submission, grade, override, extension and policy change {user?.role === "admin" ? "at your college" : "in your classes"}, in order. Each entry includes the fingerprint of the one before it, so a quiet edit to any past entry breaks the chain.</p>
      </div>
      {v.data && (
        <div className={cx("flex items-center gap-3 rounded-xl px-4 py-3.5", v.data.valid ? "bg-ontime-soft" : "bg-missing-soft")}>
          {v.data.valid ? <ShieldCheck className="size-5 text-ontime" /> : <ShieldAlert className="size-5 text-missing" />}
          <p className="text-sm">{v.data.valid ? <><b>Chain intact.</b> {v.data.checked} entries checked, none altered.</> : <><b>Chain broken at entry #{v.data.broken_at}.</b> A past record was changed outside the app.</>}</p>
          <Button size="sm" variant="ghost" className="ml-auto" onClick={() => v.refetch()} loading={v.isFetching}>Check again</Button>
        </div>
      )}
      <Panel className="overflow-x-auto">
        <table className="w-full min-w-[720px] text-sm">
          <thead className="border-b border-line text-left text-[13px] text-muted">
            <tr><th className="px-4 py-2.5 font-medium">#</th><th className="px-3 py-2.5 font-medium">When</th><th className="px-3 py-2.5 font-medium">Who</th><th className="px-3 py-2.5 font-medium">What</th><th className="px-3 py-2.5 font-medium">Fingerprint</th></tr>
          </thead>
          <tbody className="divide-y divide-line">
            {q.data.map((e: any) => (
              <tr key={e.seq}>
                <td className="px-4 py-2.5 text-muted num">{e.seq}</td>
                <td className="whitespace-nowrap px-3 py-2.5">{fmtExact(e.at)}</td>
                <td className="px-3 py-2.5">{e.actor}</td>
                <td className="px-3 py-2.5">{describe(e)}</td>
                <td className="px-3 py-2.5 font-mono text-xs text-muted">{e.hash.slice(0, 12)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>
    </div>
  );
}

export function SettingsPage() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const staff = user?.role !== "student";
  const { theme, setTheme } = useTheme();
  const admin = user?.role === "admin";
  const [pw, setPw] = useState({ current_password: "", new_password: "" });
  const changePw = useMutation({
    mutationFn: () => api("/api/auth/password", { body: pw }),
    onSuccess: () => { setPw({ current_password: "", new_password: "" }); toast.success("Password changed"); }, onError: (e) => toast.error((e as Error).message),
  });
  const ws = useQuery({ queryKey: ["workspace"], queryFn: () => api("/api/workspace"), enabled: staff });
  const [hDay, setHDay] = useState("");
  const [hName, setHName] = useState("");
  const addH = useMutation({
    mutationFn: () => api("/api/workspace/holidays", { body: { day: hDay, name: hName } }),
    onSuccess: () => { setHDay(""); setHName(""); qc.invalidateQueries({ queryKey: ["workspace"] }); toast.success("Holiday added. Working-day penalties now skip it."); },
    onError: (e) => toast.error((e as Error).message),
  });
  const delH = useMutation({ mutationFn: (id: string) => api(`/api/workspace/holidays/${id}`, { method: "DELETE" }), onSuccess: () => qc.invalidateQueries({ queryKey: ["workspace"] }) });
  const patchWs = useMutation({
    mutationFn: (body: any) => api("/api/workspace", { method: "PATCH", body }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["workspace"] }); toast.success("Saved"); },
  });
  const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  return (
    <div className="max-w-3xl space-y-8">
      <h1 className="text-[28px] font-extrabold leading-tight tracking-[-0.025em] sm:text-[36px]">Settings</h1>
      <Section title="Appearance">
        <Panel className="p-5"><ThemeCards value={theme} onPick={setTheme} /></Panel>
      </Section>
      <Section title="Your college record">
        <Panel className="p-5">
          <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
            {([["Name", user?.name], ["Email", user?.email], [user?.role === "student" ? "PRN" : "Employee ID", user?.roll_number],
              ...(user?.role === "student" ? [["Programme", user?.programme], ["Year and semester", [user?.year_of_study && `Year ${user.year_of_study}`, user?.semester && `Semester ${user.semester}`].filter(Boolean).join(", ")],
                ["Division", user?.division], ["CGPA", user?.cgpa != null ? user.cgpa.toFixed(2) : null]] : [["Designation", user?.designation], ["Department", user?.department]]),
              ["College", user?.institution?.name]] as [string, any][]).map(([k, v]) => (
              <div key={k}><dt className="text-muted">{k}</dt><dd className="mt-0.5 font-medium">{v || "–"}</dd></div>
            ))}
          </dl>
          <p className="mt-4 text-xs text-muted">These details come from your verified ID card and your college's records. Ask your college admin if something is wrong.</p>
        </Panel>
      </Section>
      <Section title="Your data">
        <Panel className="flex flex-wrap items-center justify-between gap-4 p-5">
          <p className="max-w-lg text-sm text-muted">Download everything Academia 360 stores about you as a JSON file: profile, submissions, grades, requests, comments and focus sessions. <Link to="/privacy" className="font-medium text-ink-600 hover:underline">Privacy and data</Link></p>
          <Button variant="secondary" icon={<Download className="size-4" />} onClick={() => download("/api/auth/export", "academia360-my-data.json")}>Download my data</Button>
        </Panel>
      </Section>
      <Section title="Password">
        <Panel className="p-5">
          <form className="grid gap-4 sm:grid-cols-[1fr_1fr_auto] sm:items-end" onSubmit={(e) => { e.preventDefault(); changePw.mutate(); }}>
            <Field label="Current password"><Input type="password" required autoComplete="current-password" value={pw.current_password} onChange={(e) => setPw({ ...pw, current_password: e.target.value })} /></Field>
            <Field label="New password"><Input type="password" required minLength={8} autoComplete="new-password" value={pw.new_password} onChange={(e) => setPw({ ...pw, new_password: e.target.value })} /></Field>
            <Button type="submit" loading={changePw.isPending}>Change</Button>
          </form>
        </Panel>
      </Section>
      {admin && <Section title="College"><College /></Section>}
      {staff && ws.data && (
        <>
          <Section title="College calendar">
            <Panel className="space-y-4 p-5">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="College"><Input value={ws.data.name} disabled /></Field>
                <Field label="Default timezone"><Select disabled={!admin} value={ws.data.timezone} onChange={(e) => patchWs.mutate({ timezone: e.target.value })}>{TIMEZONES.map((t) => <option key={t}>{t}</option>)}</Select></Field>
              </div>
              <Field label="Weekend days (skipped in working-day penalties)">
                <div className="flex flex-wrap gap-1.5">
                  {DAYS.map((d, i) => {
                    const on = ws.data.weekend_days.includes(i);
                    return <button key={d} aria-pressed={on} disabled={!admin} onClick={() => patchWs.mutate({ weekend_days: on ? ws.data.weekend_days.filter((x: number) => x !== i) : [...ws.data.weekend_days, i] })}
                      className={cx("w-12 rounded-md border py-1.5 text-sm", on ? "border-ink-500 bg-ink-50 font-medium text-ink-700" : "border-line text-muted")}>{d}</button>;
                  })}
                </div>
              </Field>
            </Panel>
          </Section>
          <Section title="Holidays">
            <Panel className="p-5">
              {!admin && <p className="mb-3 text-sm text-muted">The college calendar is managed by your college admin. Working-day penalties skip these dates.</p>}
              {admin && <div className="flex flex-wrap items-end gap-2">
                <Field label="Date"><Input type="date" value={hDay} onChange={(e) => setHDay(e.target.value)} /></Field>
                <Field label="Name" className="flex-1"><Input value={hName} onChange={(e) => setHName(e.target.value)} placeholder="Diwali" /></Field>
                <Button disabled={!hDay || hName.length < 2} loading={addH.isPending} onClick={() => addH.mutate()}>Add</Button>
              </div>}
              {ws.data.holidays.length === 0 ? <p className="mt-4 flex items-center gap-2 text-sm text-muted"><CalendarX2 className="size-4" />No holidays yet.</p> : (
                <ul className="mt-4 divide-y divide-line">
                  {ws.data.holidays.map((h: any) => (
                    <li key={h.id} className="flex items-center justify-between py-2.5 text-sm">
                      <span><b className="num">{new Date(h.day + "T00:00").toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}</b> {h.name}</span>
                      {admin && <button onClick={() => delH.mutate(h.id)} className="rounded p-1.5 text-muted hover:bg-missing-soft hover:text-missing" aria-label={`Remove ${h.name}`}><Trash2 className="size-4" /></button>}
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          </Section>
        </>
      )}
      <p className="flex items-center gap-2 text-xs text-muted"><CheckCircle2 className="size-3.5" />Signed in as {user?.email}</p>
      <p className="border-t border-line pt-5 text-[13px] text-muted">
        Academia 360 is built by {teamLine()}. <Link to="/about" className="font-medium text-ink-600 hover:underline">About us</Link>
        {" · "}<Link to="/about#contact" className="font-medium text-ink-600 hover:underline">Contact</Link>
        {" · "}<Link to="/privacy" className="font-medium text-ink-600 hover:underline">Privacy</Link>
      </p>
    </div>
  );
}
