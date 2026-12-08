import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Download, FileText, MessageSquareWarning, Sparkles } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { api, download } from "../lib/api";
import { marks, relative } from "../lib/format";
import { Avatar, Button, Empty, Field, Input, PageLoader, Panel, Textarea, cx } from "./ui";

const DEMO = import.meta.env.VITE_DEMO === "1";

/** All of a teacher's mark queries: the list on the left, everything needed to answer one on the right. */
export function MarkQueries() {
  const [params, setParams] = useSearchParams();
  const [show, setShow] = useState<"open" | "all">("open");
  const q = useQuery({ queryKey: ["appeals", "inbox"], queryFn: () => api<any[]>("/api/appeals") });
  const list = (q.data || []).filter((p) => show === "all" || p.status === "open");
  const selected = params.get("id") || list[0]?.id || null;
  if (q.isLoading) return <PageLoader />;
  if (!q.data?.length) {
    return <Empty icon={<MessageSquareWarning className="size-8" />} title="No mark queries yet">
      When students question a mark, their queries collect here with their work, your marks and the AI's reading side by side.</Empty>;
  }
  const pick = (id: string) => { const n = new URLSearchParams(params); n.set("id", id); setParams(n, { replace: true }); };
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(260px,340px)_1fr]">
      <Panel className="flex max-h-[75vh] flex-col overflow-hidden">
        <div className="flex gap-1 border-b border-line p-2" role="tablist" aria-label="Which queries">
          {(["open", "all"] as const).map((v) => (
            <button key={v} role="tab" aria-selected={show === v} onClick={() => setShow(v)}
              className={cx("flex-1 rounded-lg px-3 py-1.5 text-[13px] font-medium", show === v ? "bg-ink-50 text-ink-700" : "text-muted hover:text-slate-ink")}>
              {v === "open" ? `Open · ${(q.data || []).filter((p) => p.status === "open").length}` : "All"}
            </button>
          ))}
        </div>
        <ul className="flex-1 divide-y divide-line overflow-y-auto">
          {list.length === 0 && <li className="px-4 py-6 text-center text-sm text-muted">No open queries. Nice.</li>}
          {list.map((p) => (
            <li key={p.id}>
              <button onClick={() => pick(p.id)} aria-current={selected === p.id}
                className={cx("flex w-full gap-3 px-4 py-3 text-left transition-colors", selected === p.id ? "bg-ink-50" : "hover:bg-paper")}>
                <Avatar name={p.student.name} size={32} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span className="truncate text-sm font-medium">{p.student.name}</span>
                    {p.status === "open" && <span className="size-2 shrink-0 rounded-full bg-marigold-500" aria-label="Open" />}
                  </span>
                  <span className="block truncate text-[13px] text-muted">{p.assignment} · {p.class_name}</span>
                  <span className="mt-1 block truncate text-[12px] text-muted">
                    {p.criteria.length ? p.criteria.map((c: any) => c.title).join(", ") : "Whole mark"} · {relative(p.created_at)}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </Panel>
      {selected ? <QueryWorkspace id={selected} /> : <Panel className="p-8 text-center text-sm text-muted">Pick a query to answer it.</Panel>}
    </div>
  );
}

function QueryWorkspace({ id }: { id: string }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["appeal", id], queryFn: () => api<any>(`/api/appeals/${id}`) });
  const d = q.data;
  const [scores, setScores] = useState<Record<string, string>>({});
  const [reply, setReply] = useState("");
  useEffect(() => {
    if (!d) return;
    setScores(Object.fromEntries(d.rubric.map((r: any) => [r.id, r.current == null ? "" : String(r.current)])));
    setReply("");
  }, [d?.id, d?.status]); // eslint-disable-line react-hooks/exhaustive-deps
  const recheck = useMutation({
    mutationFn: () => api(`/api/appeals/${id}/recheck`, { method: "POST" }),
    onSuccess: (r) => { qc.setQueryData(["appeal", id], r); toast.success("AI re-check done. Compare it with your marks."); },
    onError: (e) => toast.error((e as Error).message),
  });
  const changed = useMemo(() => d ? d.rubric.filter((r: any) => scores[r.id] !== "" && Number(scores[r.id]) !== Number(r.current)) : [], [d, scores]);
  const total = d ? d.rubric.reduce((s: number, r: any) => s + Number(scores[r.id] === "" ? r.current ?? 0 : scores[r.id]), 0) : 0;
  const invalid = d ? d.rubric.some((r: any) => scores[r.id] !== "" && (Number(scores[r.id]) < 0 || Number(scores[r.id]) > r.max)) : false;
  const resolve = useMutation({
    mutationFn: (status: "resolved" | "rejected") => {
      const body: any = { status, response: reply };
      if (status === "resolved" && changed.length) {
        if (d.rubric.length === 1 && d.rubric[0].id === "overall") body.awarded = Number(scores.overall);
        else body.criteria_scores = Object.fromEntries(changed.map((r: any) => [r.id, Number(scores[r.id])]));
      }
      return api(`/api/appeals/${id}/resolve`, { body });
    },
    onSuccess: (r: any) => {
      toast.success(r.outcome ? `Marks updated to ${marks(r.outcome.after.awarded)} and the student was told` : "Reply sent to the student");
      qc.setQueryData(["appeal", id], r);
      qc.invalidateQueries({ queryKey: ["appeals"] });
      qc.invalidateQueries({ queryKey: ["dashboard"] });
    },
    onError: (e) => toast.error((e as Error).message),
  });
  if (q.isLoading || !d) return <Panel className="p-8"><PageLoader /></Panel>;
  const open = d.status === "open";
  const useAi = (key: "ai" | "recheck") => setScores(Object.fromEntries(d.rubric.map((r: any) => [r.id, r[key]?.score != null ? String(r[key].score) : scores[r.id]])));
  return (
    <div className="space-y-4">
      <Panel className="p-5">
        <div className="flex flex-wrap items-start gap-3">
          <Avatar name={d.student.name} size={44} />
          <div className="min-w-0 flex-1">
            <p className="font-semibold">{d.student.name} <span className="font-normal text-muted">{d.student.roll_number}</span></p>
            <p className="text-[13px] text-muted">
              <Link to={`/assignments/${d.assignment_id}`} className="text-ink-600 hover:underline">{d.assignment}</Link> · {d.class_name} · asked {relative(d.created_at)}
            </p>
          </div>
          <div className="text-right">
            <p className="text-2xl font-bold num">{marks(d.awarded)}<span className="text-base font-medium text-muted"> / {marks(d.max_marks)}</span></p>
            <p className="text-[12px] text-muted">current mark{d.assessment?.penalty ? `, ${marks(d.assessment.penalty)} late penalty` : ""}</p>
          </div>
        </div>
        <blockquote className="mt-4 rounded-xl bg-paper px-4 py-3 text-sm leading-relaxed">
          <p className="mb-1 text-[12px] font-semibold text-muted">
            {d.criteria.length ? `About ${d.criteria.map((c: any) => c.title).join(", ")}` : "About the whole mark"}</p>
          {d.message}
        </blockquote>
        {d.earlier.length > 0 && <p className="mt-2 text-[12px] text-muted">{d.earlier.length} earlier {d.earlier.length === 1 ? "query" : "queries"} on this assignment.</p>}
      </Panel>

      <Panel className="overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-5 py-3">
          <p className="flex-1 text-sm font-semibold">Marks, side by side</p>
          {d.ai_configured && open && (
            <Button size="sm" variant="secondary" icon={<Sparkles className="size-4" />} loading={recheck.isPending} onClick={() => recheck.mutate()}>
              {d.rechecked ? "Re-check again" : "Ask AI to re-check"}</Button>
          )}
        </div>
        {recheck.isPending && <p className="border-b border-line bg-paper px-5 py-2 text-[13px] text-muted">Reading the work again with the student's point in mind…</p>}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[620px] text-sm">
            <thead className="text-left text-[12px] text-muted">
              <tr className="border-b border-line">
                <th className="px-5 py-2 font-medium">Criterion</th>
                <th className="px-3 py-2 text-right font-medium">Your mark</th>
                <th className="px-3 py-2 text-right font-medium">AI first marking</th>
                <th className="px-3 py-2 text-right font-medium">AI re-check</th>
                <th className="px-5 py-2 text-right font-medium">{open ? "New mark" : "Mark now"}</th>
              </tr>
            </thead>
            <tbody>
              {d.rubric.map((r: any) => {
                const diff = scores[r.id] !== "" && Number(scores[r.id]) !== Number(r.current);
                return (
                  <tr key={r.id} className={cx("border-b border-line align-top last:border-0", r.questioned && d.criteria.length > 0 && "bg-marigold-100/40")}>
                    <td className="px-5 py-3">
                      <p className="font-medium">{r.title}{r.questioned && d.criteria.length > 0 && <span className="ml-2 rounded bg-marigold-100 px-1.5 py-px text-[11px] font-semibold text-marigold-700">Questioned</span>}</p>
                      {r.comment && <p className="text-[12px] text-muted">Your comment: {r.comment}</p>}
                      {(r.recheck || r.ai) && (
                        <details className="mt-1 text-[12px]">
                          <summary className="cursor-pointer text-ink-600">What the AI saw</summary>
                          {(r.recheck || r.ai).reasoning && <p className="mt-1 text-muted">{(r.recheck || r.ai).reasoning}</p>}
                          {((r.recheck || r.ai).evidence || []).map((e: string, i: number) => <p key={i} className="mt-1 border-l-2 border-ink-300 pl-2 italic">"{e}"</p>)}
                          {(r.recheck || r.ai).missing?.length > 0 && <p className="mt-1"><span className="text-muted">Missing:</span> {(r.recheck || r.ai).missing.join("; ")}</p>}
                        </details>
                      )}
                    </td>
                    <td className="px-3 py-3 text-right num">{marks(r.current)}<span className="text-muted">/{marks(r.max)}</span></td>
                    <td className="px-3 py-3 text-right num text-muted">{r.ai ? marks(r.ai.score) : "–"}</td>
                    <td className={cx("px-3 py-3 text-right num", r.recheck && r.recheck.score > (r.current ?? 0) ? "font-semibold text-ontime" : "text-muted")}>{r.recheck ? marks(r.recheck.score) : "–"}</td>
                    <td className="px-5 py-2.5 text-right">
                      {open ? (
                        <Input type="number" min={0} max={r.max} step="0.5" value={scores[r.id] ?? ""} aria-label={`New mark for ${r.title}`}
                          onChange={(e) => setScores({ ...scores, [r.id]: e.target.value })}
                          className={cx("ml-auto h-9 w-20 text-right num", diff && "border-ink-600 font-semibold", (Number(scores[r.id]) > r.max || Number(scores[r.id]) < 0) && "border-missing")} />
                      ) : <span className="num">{marks(r.current)}</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {open && (d.rubric.some((r: any) => r.ai) || d.rechecked) && (
          <div className="flex flex-wrap gap-2 border-t border-line px-5 py-2.5 text-[13px]">
            <span className="text-muted">Fill in from:</span>
            {d.rubric.some((r: any) => r.ai) && <button className="text-ink-600 hover:underline" onClick={() => useAi("ai")}>AI first marking</button>}
            {d.rechecked && <button className="text-ink-600 hover:underline" onClick={() => useAi("recheck")}>AI re-check</button>}
            <button className="text-ink-600 hover:underline" onClick={() => setScores(Object.fromEntries(d.rubric.map((r: any) => [r.id, String(r.current ?? "")])))}>your marks</button>
          </div>
        )}
      </Panel>

      {d.submission && (
        <Panel className="p-5">
          <div className="flex flex-wrap items-center gap-3">
            <FileText className="size-5 text-ink-600" />
            <p className="flex-1 text-sm"><span className="font-medium">{d.submission.filename}</span>
              <span className="text-muted">{d.submission.page_count ? ` · ${d.submission.page_count} page${d.submission.page_count === 1 ? "" : "s"}` : ""}{d.submission.word_count ? ` · ${d.submission.word_count} words` : ""}</span></p>
            <Button size="sm" variant="secondary" icon={<Download className="size-4" />}
              onClick={() => download(`/api/submissions/${d.submission.id}/download`, d.submission.filename).catch((e) => toast.error(e.message))}>Open the work</Button>
            <Link to={`/assignments/${d.assignment_id}/grade/${d.student.id}`}><Button size="sm" variant="ghost">Full grading page</Button></Link>
          </div>
          {d.submission.text && (
            <details className="mt-3">
              <summary className="cursor-pointer text-[13px] text-ink-600">Read the text here</summary>
              <p className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap rounded-lg bg-paper p-3 text-[13px] leading-relaxed">{d.submission.text}</p>
            </details>
          )}
        </Panel>
      )}

      <Panel className="p-5">
        {open ? (
          <>
            <Field label="Your reply to the student" hint={changed.length ? `Marks will change to ${marks(total)} / ${marks(d.max_marks)} before any late penalty. The change is recorded in the trust ledger.` : "Explain why the marks stay the same, or change a mark above."}>
              <Textarea rows={3} value={reply} onChange={(e) => setReply(e.target.value)}
                placeholder={changed.length ? "You're right: you explained isolation clearly. I've added 2 marks." : "I re-read page 2. The answer doesn't explain why threads are cheaper, so the marks stay."} />
            </Field>
            <div className="mt-3 flex flex-wrap justify-end gap-2">
              <Button variant="secondary" disabled={reply.trim().length < 2 || resolve.isPending} onClick={() => resolve.mutate("rejected")}>Keep marks and reply</Button>
              <Button icon={<Check className="size-4" />} disabled={reply.trim().length < 2 || invalid || !changed.length} loading={resolve.isPending}
                onClick={() => resolve.mutate("resolved")}>Update marks and reply</Button>
            </div>
            {DEMO && <p className="mt-2 text-[12px] text-muted">In this demo, AI re-checks use your own Claude account.</p>}
          </>
        ) : (
          <div className="text-sm">
            <p className="font-medium">{d.outcome ? `Marks changed from ${marks(d.outcome.before.awarded)} to ${marks(d.outcome.after.awarded)}` : "Marks kept"} · {relative(d.resolved_at)}</p>
            <p className="mt-1 text-muted">{d.response}</p>
          </div>
        )}
      </Panel>
    </div>
  );
}
