import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarX2, CheckCircle2, Inbox, ShieldAlert, ShieldCheck, Trash2 } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { Avatar, Button, Empty, ErrorState, Field, Input, Modal, PageLoader, Panel, Section, Select, StatePill, Tabs, Textarea, cx } from "../components/ui";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useTheme } from "../lib/theme";
import { ThemeCards } from "../components/ThemePicker";
import { fmtDate, fmtExact, fromLocalInput, relative, TIMEZONES, toLocalInput } from "../lib/format";
import { describe } from "./Assignment";

export function Requests() {
  const { user } = useAuth();
  const staff = user?.role !== "student";
  const [tab, setTab] = useState<"pending" | "all">("pending");
  const ext = useQuery({ queryKey: ["extensions", tab], queryFn: () => api(`/api/extensions${tab === "pending" ? "?status=pending" : ""}`) });
  const app = useQuery({ queryKey: ["appeals", tab], queryFn: () => api(`/api/appeals${tab === "pending" ? "?status=open" : ""}`) });
  const [deciding, setDeciding] = useState<any>(null);
  const [resolving, setResolving] = useState<any>(null);
  if (ext.isLoading || app.isLoading) return <PageLoader />;
  if (ext.error) return <ErrorState error={ext.error} />;
  const items = [...(ext.data || []).map((e: any) => ({ ...e, type: "ext" })), ...(app.data || []).map((p: any) => ({ ...p, type: "appeal" }))]
    .sort((x, y) => +new Date(y.created_at) - +new Date(x.created_at));
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold tracking-tight">{staff ? "Requests" : "My requests"}</h1>
      <Tabs value={tab} onChange={setTab} items={[{ value: "pending", label: staff ? "Waiting for you" : "Open" }, { value: "all", label: "All" }]} />
      {items.length === 0 ? <Empty icon={<Inbox className="size-8" />} title={tab === "pending" ? "Nothing waiting" : "No requests yet"}>
        {staff ? "Extension, exemption and re-evaluation requests from students show up here." : "You can request an extension or re-evaluation from any assignment page."}</Empty> : (
        <Panel className="divide-y divide-line">
          {items.map((it: any) => (
            <div key={it.id} className="flex flex-wrap items-start gap-4 px-5 py-4">
              <Avatar name={it.student.name} />
              <div className="min-w-0 flex-1">
                <p className="text-sm">
                  <span className="font-medium">{staff ? it.student.name : "You"}</span>{" "}
                  {it.type === "appeal" ? "asked for re-evaluation of" : it.kind === "exemption" ? "asked to waive the late penalty on" : it.initiated_by_teacher ? "received an extension on" : "asked for more time on"}{" "}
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
                {staff && it.type === "appeal" && it.status === "open" && <>
                  <Link to={`/assignments/${it.assignment_id}/grade/${it.student.id}`}><Button size="sm" variant="secondary">Open grade</Button></Link>
                  <Button size="sm" onClick={() => setResolving(it)}>Respond</Button></>}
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
  const q = useQuery({ queryKey: ["audit-all"], queryFn: () => api("/api/audit?limit=300") });
  const v = useQuery({ queryKey: ["audit-verify"], queryFn: () => api("/api/audit/verify") });
  if (q.isLoading) return <PageLoader />;
  if (q.error) return <ErrorState error={q.error} />;
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Trust ledger</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted">Every submission, grade, override, extension and policy change in your classes, in order. Each entry includes the fingerprint of the one before it, so a quiet edit to any past entry breaks the chain.</p>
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
  const { user, refresh } = useAuth();
  const qc = useQueryClient();
  const staff = user?.role !== "student";
  const { theme, setTheme } = useTheme();
  const [name, setName] = useState(user?.name || "");
  const [roll, setRoll] = useState(user?.roll_number || "");
  const profile = useMutation({
    mutationFn: () => api("/api/auth/me", { method: "PATCH", body: { name, roll_number: roll || null } }),
    onSuccess: () => { refresh(); toast.success("Profile saved"); }, onError: (e) => toast.error((e as Error).message),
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
      <h1 className="text-2xl font-bold tracking-tight">Settings</h1>
      <Section title="Appearance">
        <Panel className="p-5"><ThemeCards value={theme} onPick={setTheme} /></Panel>
      </Section>
      <Section title="Profile">
        <Panel className="space-y-4 p-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
            <Field label="Email"><Input value={user?.email} disabled /></Field>
            {!staff && <Field label="Roll number"><Input value={roll} onChange={(e) => setRoll(e.target.value)} /></Field>}
          </div>
          <Button onClick={() => profile.mutate()} loading={profile.isPending}>Save profile</Button>
        </Panel>
      </Section>
      {staff && ws.data && (
        <>
          <Section title="Workspace">
            <Panel className="space-y-4 p-5">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Name"><Input defaultValue={ws.data.name} onBlur={(e) => e.target.value !== ws.data.name && patchWs.mutate({ name: e.target.value })} /></Field>
                <Field label="Default timezone"><Select value={ws.data.timezone} onChange={(e) => patchWs.mutate({ timezone: e.target.value })}>{TIMEZONES.map((t) => <option key={t}>{t}</option>)}</Select></Field>
              </div>
              <Field label="Weekend days (skipped in working-day penalties)">
                <div className="flex flex-wrap gap-1.5">
                  {DAYS.map((d, i) => {
                    const on = ws.data.weekend_days.includes(i);
                    return <button key={d} aria-pressed={on} onClick={() => patchWs.mutate({ weekend_days: on ? ws.data.weekend_days.filter((x: number) => x !== i) : [...ws.data.weekend_days, i] })}
                      className={cx("w-12 rounded-md border py-1.5 text-sm", on ? "border-ink-500 bg-ink-50 font-medium text-ink-700" : "border-line text-muted")}>{d}</button>;
                  })}
                </div>
              </Field>
            </Panel>
          </Section>
          <Section title="Holidays">
            <Panel className="p-5">
              <div className="flex flex-wrap items-end gap-2">
                <Field label="Date"><Input type="date" value={hDay} onChange={(e) => setHDay(e.target.value)} /></Field>
                <Field label="Name" className="flex-1"><Input value={hName} onChange={(e) => setHName(e.target.value)} placeholder="Diwali" /></Field>
                <Button disabled={!hDay || hName.length < 2} loading={addH.isPending} onClick={() => addH.mutate()}>Add</Button>
              </div>
              {ws.data.holidays.length === 0 ? <p className="mt-4 flex items-center gap-2 text-sm text-muted"><CalendarX2 className="size-4" />No holidays yet.</p> : (
                <ul className="mt-4 divide-y divide-line">
                  {ws.data.holidays.map((h: any) => (
                    <li key={h.id} className="flex items-center justify-between py-2.5 text-sm">
                      <span><b className="num">{new Date(h.day + "T00:00").toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}</b> {h.name}</span>
                      <button onClick={() => delH.mutate(h.id)} className="rounded p-1.5 text-muted hover:bg-missing-soft hover:text-missing" aria-label={`Remove ${h.name}`}><Trash2 className="size-4" /></button>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          </Section>
        </>
      )}
      <p className="flex items-center gap-2 text-xs text-muted"><CheckCircle2 className="size-3.5" />Signed in as {user?.email}</p>
    </div>
  );
}
