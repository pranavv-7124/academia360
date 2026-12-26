import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Download, FileText, Sparkles, TriangleAlert } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { Avatar, Button, ErrorState, Field, Input, PageLoader, Panel, StatePill, Tabs, Textarea, cx } from "../components/ui";
import { PrivateComments } from "../components/Classwork";
import { api, DEMO, download, tokenStore } from "../lib/api";
import { duration, fmtExact, marks } from "../lib/format";

const QUICK = ["Well structured and clear.", "Explain your reasoning in more detail.", "Check the edge cases.", "Cite your sources.", "Good use of examples."];

export default function Grading() {
  const { assignmentId, studentId } = useParams();
  const q = useQuery({ queryKey: ["grade", assignmentId, studentId], queryFn: () => api(`/api/assignments/${assignmentId}/grade/${studentId}`) });
  if (q.isLoading) return <PageLoader />;
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  return <Workspace key={studentId} d={q.data} />;
}

function useFileUrl(sub: any) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const previewable = DEMO ? ["image/png", "image/jpeg"] : ["application/pdf", "image/png", "image/jpeg"];
    if (!sub || !previewable.includes(sub.content_type)) { setUrl(null); return; }
    let revoked = false;
    let u = "";
    fetch(`/api/submissions/${sub.id}/download`, { headers: { Authorization: `Bearer ${tokenStore.get()}` } })
      .then((r) => (r.ok ? r.blob() : Promise.reject()))
      .then((b) => { if (!revoked) { u = URL.createObjectURL(b); setUrl(u); } })
      .catch(() => setUrl(null));
    return () => { revoked = true; if (u) URL.revokeObjectURL(u); };
  }, [sub?.id]);
  return url;
}

function Workspace({ d }: { d: any }) {
  const a = d.assignment;
  const r = d.assessment;
  const nav = useNavigate();
  const qc = useQueryClient();
  const sub = r.submission;
  const fileUrl = useFileUrl(sub);
  const [view, setView] = useState<"file" | "text">(fileUrl || !d.text ? "file" : "text");
  useEffect(() => { if (fileUrl) setView("file"); else if (d.text) setView("text"); }, [fileUrl, d.text]);

  const [scores, setScores] = useState<Record<string, { score: string; comment: string }>>(() => {
    const o: Record<string, { score: string; comment: string }> = {};
    for (const c of a.criteria) {
      const s = r.grade?.criteria_scores?.[c.id];
      o[c.id] = { score: s ? String(s.score) : "", comment: s?.comment || "" };
    }
    return o;
  });
  const [awarded, setAwarded] = useState(r.grade && !a.criteria.length ? String(r.grade.awarded) : "");
  const [feedback, setFeedback] = useState(r.grade?.feedback || "");
  const [override, setOverride] = useState(r.grade?.penalty_override !== null && r.grade?.penalty_override !== undefined);
  const [overrideVal, setOverrideVal] = useState(r.grade?.penalty_override != null ? String(r.grade.penalty_override) : String(r.evaluation?.penalty ?? 0));
  const [overrideReason, setOverrideReason] = useState(r.grade?.override_reason || "");
  const [ai, setAi] = useState<any>(d.ai_suggestion);
  const [usedAi, setUsedAi] = useState(false);

  const total = useMemo(() => a.criteria.length ? a.criteria.reduce((s: number, c: any) => s + (Number(scores[c.id]?.score) || 0), 0) : Number(awarded) || 0, [scores, awarded, a.criteria]);
  const calcPenalty = r.evaluation?.penalty ?? 0;
  const penalty = override ? Number(overrideVal) || 0 : calcPenalty;
  const floor = Math.min(total, a.policy.min_marks || 0);
  const final = sub ? Math.max(floor, total - penalty) : total;
  const complete = a.criteria.length ? a.criteria.every((c: any) => scores[c.id]?.score !== "") : awarded !== "";
  const overLimit = a.criteria.some((c: any) => Number(scores[c.id]?.score) > c.max_marks) || total > a.max_marks;

  const save = useMutation({
    mutationFn: (opts: { release: boolean; next: boolean }) => api(`/api/assignments/${a.id}/grade/${d.student.id}`, {
      method: "PUT", body: {
        criteria_scores: Object.fromEntries(Object.entries(scores).filter(([, v]) => v.score !== "").map(([k, v]) => [k, { score: Number(v.score), comment: v.comment }])),
        awarded: a.criteria.length ? null : Number(awarded), feedback, release: opts.release, accepted_ai: usedAi,
        penalty_override: override ? Number(overrideVal) : null, override_reason: override ? overrideReason : null,
      },
    }),
    onSuccess: (_, opts) => {
      qc.invalidateQueries({ queryKey: ["roster", a.id] });
      qc.invalidateQueries({ queryKey: ["grade", a.id, d.student.id] });
      qc.invalidateQueries({ queryKey: ["dashboard"] });
      toast.success(opts.release ? "Saved and released" : "Saved");
      if (opts.next && d.next_student) nav(`/assignments/${a.id}/grade/${d.next_student}`);
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const suggest = useMutation({
    mutationFn: () => api(`/api/assignments/${a.id}/grade/${d.student.id}/ai-suggest`, { method: "POST" }),
    onSuccess: setAi,
    onError: (e) => toast.error((e as Error).message),
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && complete && !overLimit) { e.preventDefault(); save.mutate({ release: false, next: true }); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  function applyAi() {
    if (!a.criteria.length) {
      const overall = ai.criteria.find((c: any) => c.id === "overall");
      if (overall) setAwarded(String(overall.score));
    } else {
      const next = { ...scores };
      for (const c of ai.criteria) if (next[c.id]) next[c.id] = { ...next[c.id], score: String(c.score), comment: next[c.id].comment || c.reasoning || "" };
      setScores(next);
    }
    if (!feedback && ai.feedback) setFeedback(ai.feedback);
    setUsedAi(true);
    toast.info("Suggested marks filled in. Review them before saving.");
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <Link to={`/assignments/${a.id}`} className="rounded-lg p-1.5 text-muted hover:bg-surface" aria-label="Back to submissions"><ChevronLeft className="size-5" /></Link>
          <Avatar name={d.student.name} size={38} />
          <div className="min-w-0">
            <p className="truncate font-semibold">{d.student.name} <span className="font-normal text-muted">{d.student.roll_number}</span></p>
            <p className="truncate text-[13px] text-muted">{a.title}</p>
          </div>
          <StatePill state={r.state} />
        </div>
        <div className="flex items-center gap-1">
          <span className="mr-2 text-sm text-muted num">{d.position} of {d.total}</span>
          <Button variant="secondary" size="sm" disabled={!d.prev_student} onClick={() => nav(`/assignments/${a.id}/grade/${d.prev_student}`)} aria-label="Previous student"><ChevronLeft className="size-4" /></Button>
          <Button variant="secondary" size="sm" disabled={!d.next_student} onClick={() => nav(`/assignments/${a.id}/grade/${d.next_student}`)} aria-label="Next student"><ChevronRight className="size-4" /></Button>
        </div>
      </div>

      {d.appeals.filter((p: any) => p.status === "open").map((p: any) => (
        <div key={p.id} className="flex gap-3 rounded-xl border border-marigold-400/50 bg-marigold-100 px-4 py-3 text-sm">
          <TriangleAlert className="size-4 shrink-0 text-marigold-700" />
          <p><b>Mark query:</b> {p.message} <Link to={`/requests?tab=queries&id=${p.id}`} className="font-medium text-ink-600 hover:underline">Answer it</Link></p>
        </div>
      ))}

      <div className="grid gap-4 xl:grid-cols-[1fr_440px]">
        <Panel className="flex min-h-[70vh] flex-col overflow-hidden">
          {sub ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-2">
                <Tabs value={view} onChange={setView} items={[{ value: "file", label: "Submission" }, { value: "text", label: "Extracted text" }]} />
                <div className="flex items-center gap-3 text-[13px] text-muted">
                  <span>v{sub.version}{d.versions.length > 1 ? ` of ${d.versions.length}` : ""}, {fmtExact(sub.received_at, a.timezone)}</span>
                  <Button size="sm" variant="ghost" icon={<Download className="size-3.5" />} onClick={() => download(`/api/submissions/${sub.id}/download`, sub.filename).catch((e) => toast.error(e.message))}>{sub.filename}</Button>
                </div>
              </div>
              <div className="flex-1 bg-paper">
                {view === "file" && fileUrl && sub.content_type === "application/pdf" && <iframe title="Submission" src={fileUrl} className="h-full min-h-[66vh] w-full" />}
                {view === "file" && fileUrl && sub.content_type.startsWith("image/") && <img src={fileUrl} alt="Submission" className="mx-auto max-h-[70vh] p-4" />}
                {view === "file" && !fileUrl && (
                  d.text ? <pre className="h-full max-h-[70vh] overflow-auto whitespace-pre-wrap p-5 font-mono text-[13px] leading-relaxed">{d.text}</pre>
                    : <div className="flex h-full flex-col items-center justify-center p-10 text-center text-sm text-muted"><FileText className="mb-2 size-8 text-ink-300" />No preview for this file type. Download it to review.</div>
                )}
                {view === "text" && (d.text ? <div className="max-h-[70vh] overflow-auto whitespace-pre-wrap p-6 text-[14px] leading-relaxed">{d.text}</div>
                  : <p className="p-10 text-center text-sm text-muted">No text could be extracted (scanned or image-only file).</p>)}
              </div>
              {sub.note && <p className="border-t border-line px-4 py-2.5 text-sm"><span className="text-muted">Student's note:</span> {sub.note}</p>}
            </>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center p-10 text-center">
              <FileText className="size-8 text-ink-300" />
              <p className="mt-2 font-medium">No online submission</p>
              <p className="text-sm text-muted">You can still enter marks, for example for paper submissions.</p>
            </div>
          )}
        </Panel>

        <div className="space-y-4">
          {sub && (
            <Panel className="p-4">
              <div className="flex items-center justify-between gap-3">
                <p className="flex items-center gap-2 text-sm font-semibold"><Sparkles className="size-4 text-ink-500" />GradeSense AI marking</p>
                {d.ai_configured
                  ? <Button size="sm" variant="secondary" loading={suggest.isPending} onClick={() => suggest.mutate()}>{ai ? "Mark again" : "Mark with AI"}</Button>
                  : <span className="text-xs text-muted">Not set up here</span>}
              </div>
              {!d.ai_configured && <p className="mt-2 text-xs text-muted">{DEMO ? "AI marking runs when this demo is opened inside Claude, using your own Claude account." : "Train the local marking model (in VS Code: Run Task > 2. Train marking model), or add GEMINI_API_KEY or ANTHROPIC_API_KEY to the backend settings. Marks are always saved as drafts for you to review."}</p>}
              {suggest.isPending && <p className="mt-3 text-xs text-muted">Reading the submission and marking it against the rubric. Scanned and handwritten pages take longer.</p>}
              {ai && (
                <div className="mt-3 space-y-2">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                    <span className="text-sm font-semibold text-slate-ink num">{marks(ai.total)} / {marks(a.max_marks)}</span>
                    {ai.legibility && <span>{ai.legibility}</span>}
                    {ai.confidence && <span className={cx(ai.confidence === "low" && "font-medium text-late")}>{ai.confidence} confidence</span>}
                    {ai.pages_read && <span>read {ai.pages_read} page image{ai.pages_read > 1 ? "s" : ""}</span>}
                    <span className="capitalize">{ai.style || a.marking_style || "moderate"} marking</span>
                  </div>
                  <p className="text-[11px] text-muted">{ai.model}{ai.second_model && (ai.second_advisory ? <> · the local model's marks are shown for reference</> : <> · cross-checked with {ai.second_model}</>)}</p>
                  {ai.confidence === "low" && <p className="rounded-lg bg-late-soft px-2.5 py-1.5 text-xs text-late">Low confidence: check this one carefully before saving.</p>}
                  {ai.needs_check && <p className="rounded-lg bg-late-soft px-2.5 py-1.5 text-xs text-late">Parts of this submission were hard to read. Nothing was deducted for what couldn't be read; please check those pages yourself.</p>}
                  {ai.read_text && (
                    <details className="rounded-lg border border-line px-2.5 py-1.5 text-[12px]">
                      <summary className="cursor-pointer text-muted">What was read from the scanned pages</summary>
                      <p className="mt-1.5 max-h-48 overflow-auto whitespace-pre-wrap">{ai.read_text}</p>
                    </details>
                  )}
                  {ai.criteria.map((c: any) => (
                    <div key={c.id} className="rounded-lg bg-paper p-2.5 text-[13px]">
                      <div className="flex justify-between gap-2"><span className="font-medium">{c.title}</span><span className="shrink-0 num">{marks(c.score)}/{marks(c.max)}</span></div>
                      {c.off_topic && <p className="mt-1 text-[12px] font-medium text-late">This part doesn't seem to answer the criterion. Check before saving.</p>}
                      {c.needs_check && <p className="mt-1 text-[12px] font-medium text-late empty:hidden">{c.second_opinion != null && Math.abs(c.second_opinion - (c.first_opinion ?? c.score)) >= 0.25 * c.max
                        ? `The two checks disagree here (${marks(c.first_opinion ?? c.score)} and ${marks(c.second_opinion)}). Please look at this one.`
                        : c.rough ? "A rough guide only. Please look at this one." : c.off_topic ? "" : "Please look at this one."}</p>}
                      {c.reasoning && <p className="mt-1 text-muted">{c.reasoning}</p>}
                      {ai.second_advisory && c.second_opinion != null && <p className="mt-1 text-[12px] text-muted">Local model: {marks(c.second_opinion)}/{marks(c.max)}, for reference only.</p>}
                      {c.evidence.map((e: string, i: number) => <p key={i} className="mt-1 border-l-2 border-ink-300 pl-2 italic">"{e}"</p>)}
                      {c.read_from_image && <p className="mt-1 text-[11px] text-muted">Quoted from the page image</p>}
                      {!c.verified && !c.read_from_image && c.evidence.length > 0 && <p className="mt-1 text-[11px] text-late">Quote not found in the extracted text</p>}
                      {c.missing?.length > 0 && <p className="mt-1 text-[12px]"><span className="text-muted">Missing:</span> {c.missing.join("; ")}</p>}
                    </div>
                  ))}
                  {ai.feedback && <p className="rounded-lg border border-line p-2.5 text-[13px] leading-relaxed">{ai.feedback}</p>}
                  <Button size="sm" className="w-full" onClick={applyAi}>Use these marks and feedback</Button>
                </div>
              )}
            </Panel>
          )}

          <Panel className="p-4">
            <p className="text-sm font-semibold">Marks</p>
            {a.criteria.length ? (
              <div className="mt-3 space-y-3">
                {a.criteria.map((c: any) => {
                  const v = scores[c.id];
                  const bad = Number(v.score) > c.max_marks;
                  return (
                    <div key={c.id}>
                      <div className="flex items-center gap-3">
                        <div className="min-w-0 flex-1"><p className="text-sm font-medium">{c.title}</p>{c.description && <p className="truncate text-xs text-muted">{c.description}</p>}</div>
                        <div className="flex items-center gap-1.5">
                          <Input type="number" min={0} max={c.max_marks} step="0.5" value={v.score} aria-label={`${c.title} score`}
                            onChange={(e) => setScores({ ...scores, [c.id]: { ...v, score: e.target.value } })}
                            className={cx("h-9 w-20 text-right num", bad && "border-missing")} />
                          <span className="w-8 text-sm text-muted num">/{marks(c.max_marks)}</span>
                        </div>
                      </div>
                      <div className="mt-1.5 flex gap-1">
                        {[0, 0.5, 0.75, 1].map((f) => (
                          <button key={f} onClick={() => setScores({ ...scores, [c.id]: { ...v, score: String(Math.round(c.max_marks * f * 2) / 2) } })}
                            className="rounded border border-line px-1.5 py-0.5 text-[11px] text-muted hover:border-ink-300 hover:text-slate-ink num">{marks(Math.round(c.max_marks * f * 2) / 2)}</button>
                        ))}
                        <Input value={v.comment} onChange={(e) => setScores({ ...scores, [c.id]: { ...v, comment: e.target.value } })} placeholder="Comment" className="ml-1 h-6 flex-1 px-2 text-xs" aria-label={`${c.title} comment`} />
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <Field label={`Marks awarded (out of ${marks(a.max_marks)})`} className="mt-3"><Input type="number" min={0} max={a.max_marks} step="0.5" value={awarded} onChange={(e) => setAwarded(e.target.value)} /></Field>
            )}

            <div className="mt-4 rounded-lg bg-paper p-3 text-sm">
              <div className="flex justify-between"><span>Awarded</span><span className="num">{marks(total)}</span></div>
              {sub && (
                <div className="mt-1 flex justify-between">
                  <span>Late penalty {r.evaluation?.status === "late" ? <span className="text-xs text-muted">({duration(r.evaluation.late_seconds)} late)</span> : r.evaluation?.exempt ? <span className="text-xs text-ontime">(exempt)</span> : null}</span>
                  <span className={cx("num", penalty > 0 && "text-late")}>{penalty > 0 ? `−${marks(penalty)}` : "0"}{override && <span className="ml-1 text-xs">(override)</span>}</span>
                </div>
              )}
              <div className="mt-2 flex justify-between border-t border-line pt-2 text-base font-semibold"><span>Final</span><span className="num">{marks(final)} / {marks(a.max_marks)}</span></div>
            </div>
            {sub && r.evaluation?.status === "late" && (
              <div className="mt-3">
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={override} onChange={(e) => setOverride(e.target.checked)} className="size-4 accent-(--color-ink-600)" />Override the calculated penalty ({marks(calcPenalty)})</label>
                {override && (
                  <div className="mt-2 grid grid-cols-[90px_1fr] gap-2">
                    <Input type="number" min={0} step="0.5" value={overrideVal} onChange={(e) => setOverrideVal(e.target.value)} aria-label="Penalty override" />
                    <Input value={overrideReason} onChange={(e) => setOverrideReason(e.target.value)} placeholder="Reason (required, student sees it)" aria-label="Override reason" />
                  </div>
                )}
              </div>
            )}
          </Panel>

          <Panel className="p-4">
            <Field label="Feedback for the student">
              <Textarea rows={4} value={feedback} onChange={(e) => setFeedback(e.target.value)} placeholder="What went well, and what to improve" />
            </Field>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {QUICK.map((qk) => <button key={qk} onClick={() => setFeedback((f: string) => (f ? f.trim() + " " : "") + qk)} className="rounded-full border border-line px-2.5 py-1 text-xs text-muted hover:border-ink-300 hover:text-slate-ink">{qk}</button>)}
            </div>
          </Panel>

          <PrivateComments assignmentId={a.id} studentId={d.student.id} studentName={d.student.name} />

          <div className="sticky bottom-[calc(max(env(safe-area-inset-bottom),12px)+80px)] lg:bottom-3 z-10 flex gap-2 rounded-xl border border-line bg-surface/95 p-2 shadow-lg backdrop-blur">
            <Button variant="secondary" className="flex-1" disabled={!complete || overLimit || (override && !overrideReason.trim())} loading={save.isPending && !save.variables?.release} onClick={() => save.mutate({ release: false, next: true })}>
              Save{d.next_student ? " and next" : ""}
            </Button>
            <Button className="flex-1" disabled={!complete || overLimit || (override && !overrideReason.trim())} loading={save.isPending && save.variables?.release} onClick={() => save.mutate({ release: true, next: false })}>
              {r.grade?.status === "released" ? "Update released marks" : "Save and release"}
            </Button>
          </div>
          <p className="text-center text-xs text-muted">Ctrl + Enter saves and moves to the next student.</p>
        </div>
      </div>
    </div>
  );
}
