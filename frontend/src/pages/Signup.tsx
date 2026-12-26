import { useQuery } from "@tanstack/react-query";
import { AnimatePresence, m as motion } from "framer-motion";
import { ArrowLeft, Camera, CheckCircle2, Clock3, CreditCard, ImageUp, Lock, RefreshCw, ScanFace, ShieldCheck, UserRound, XCircle } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ChecksList, type Report } from "../components/Verification";
import { Logo } from "../components/Layout";
import { ThemeButton } from "../components/ThemePicker";
import { Button, Field, Input, Select, cx } from "../components/ui";
import { api, ApiError, DEMO } from "../lib/api";
import { useAuth } from "../lib/auth";

type Kind = "student" | "teacher-request" | "teacher-invite";
type Shot = { blob: Blob; url: string };

const STEPS = [
  { key: "details", label: "Your details", icon: UserRound },
  { key: "card", label: "College ID card", icon: CreditCard },
  { key: "face", label: "Live photo", icon: ScanFace },
  { key: "result", label: "Verification", icon: ShieldCheck },
] as const;

const PROMPTS = [
  { text: "Look straight at the camera", hint: "Keep your whole face inside the oval." },
  { text: "Now turn your head slightly to the left", hint: "Just a little, like glancing at a shoulder." },
];

function Stepper({ step }: { step: number }) {
  return (
    <ol className="flex items-center gap-2" aria-label="Sign-up progress">
      {STEPS.map((s, i) => (
        <li key={s.key} className="flex flex-1 items-center gap-2">
          <span className={cx("flex size-8 shrink-0 items-center justify-center rounded-full border text-xs font-semibold transition-colors",
            i < step ? "border-ink-600 bg-ink-600 text-white" : i === step ? "border-ink-600 text-ink-600" : "border-line text-muted")}
            aria-current={i === step ? "step" : undefined}>
            {i < step ? <CheckCircle2 className="size-4" /> : <s.icon className="size-4" />}
          </span>
          <span className={cx("hidden text-xs font-medium sm:block", i === step ? "text-slate-ink" : "text-muted")}>{s.label}</span>
          {i < STEPS.length - 1 && <span className={cx("h-px flex-1", i < step ? "bg-ink-600" : "bg-line")} />}
        </li>
      ))}
    </ol>
  );
}

async function toJpeg(file: Blob, max = 1400): Promise<Blob> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * scale);
  c.height = Math.round(bmp.height * scale);
  c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("Could not read the photo"))), "image/jpeg", 0.9));
}

/** Live camera with a two-pose prompt. Falls back to photo upload where the camera can't be used. */
function LiveCheck({ shots, setShots, onFallback }: { shots: Shot[]; setShots: (s: Shot[]) => void; onFallback: (live: boolean) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const [state, setState] = useState<"starting" | "ready" | "blocked">("starting");
  const [count, setCount] = useState<number | null>(null);
  const [uploadMode, setUploadMode] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (uploadMode) return;
    (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error("no camera api");
        const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: { ideal: 960 }, height: { ideal: 720 } }, audio: false });
        if (cancelled) { s.getTracks().forEach((t) => t.stop()); return; }
        stream.current = s;
        if (video.current) { video.current.srcObject = s; await video.current.play().catch(() => undefined); }
        setState("ready");
        onFallback(true);
      } catch {
        if (!cancelled) setState("blocked");
      }
    })();
    return () => { cancelled = true; stream.current?.getTracks().forEach((t) => t.stop()); stream.current = null; };
  }, [uploadMode, onFallback]);

  const capture = useCallback(async () => {
    const v = video.current;
    if (!v || !v.videoWidth) return;
    const c = document.createElement("canvas");
    c.width = v.videoWidth;
    c.height = v.videoHeight;
    const ctx = c.getContext("2d")!;
    ctx.translate(c.width, 0); // store the photo un-mirrored
    ctx.scale(-1, 1);
    ctx.drawImage(v, 0, 0);
    const blob: Blob = await new Promise((r) => c.toBlob((b) => r(b!), "image/jpeg", 0.9));
    setShots([...shots, { blob, url: URL.createObjectURL(blob) }]);
  }, [shots, setShots]);

  // three-second countdown, then capture
  useEffect(() => {
    if (count === null) return;
    if (count === 0) { setCount(null); capture(); return; }
    const t = setTimeout(() => setCount(count - 1), 1000);
    return () => clearTimeout(t);
  }, [count, capture]);

  const done = shots.length >= PROMPTS.length;
  const prompt = PROMPTS[Math.min(shots.length, PROMPTS.length - 1)];

  if (uploadMode || state === "blocked") {
    return (
      <div>
        {state === "blocked" && !uploadMode && (
          <p className="mb-4 rounded-xl border border-marigold-400/50 bg-marigold-100 px-4 py-3 text-sm text-marigold-700">
            {DEMO ? "The camera isn't available inside this demo window." : "We couldn't open your camera. Allow camera access in your browser and reload, or upload photos instead."}
            {" "}Uploaded photos skip the live check, so your college admin will compare them before you can use your account.
          </p>
        )}
        <label className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-line bg-surface px-6 py-10 text-center hover:border-ink-300">
          <ImageUp className="size-7 text-ink-500" />
          <span className="text-sm font-medium">Upload 1 or 2 clear photos of your face</span>
          <span className="text-xs text-muted">One looking straight, one with your head turned slightly. JPG or PNG.</span>
          <input type="file" accept="image/*" capture="user" multiple className="sr-only" onChange={async (e) => {
            const files = Array.from(e.target.files || []).slice(0, 2);
            const next = await Promise.all(files.map(async (f) => { const blob = await toJpeg(f); return { blob, url: URL.createObjectURL(blob) }; }));
            setShots(next);
            onFallback(false);
          }} />
        </label>
        {shots.length > 0 && <Thumbs shots={shots} />}
      </div>
    );
  }

  return (
    <div>
      <div className="relative mx-auto aspect-[4/3] w-full max-w-md overflow-hidden rounded-2xl bg-ink-900">
        <video ref={video} playsInline muted className="size-full -scale-x-100 object-cover" />
        <svg viewBox="0 0 400 300" className="pointer-events-none absolute inset-0 size-full" aria-hidden>
          <defs><mask id="oval"><rect width="400" height="300" fill="white" /><ellipse cx="200" cy="148" rx="88" ry="112" fill="black" /></mask></defs>
          <rect width="400" height="300" fill="rgba(10,15,30,.55)" mask="url(#oval)" />
          <ellipse cx="200" cy="148" rx="88" ry="112" fill="none" stroke={done ? "#2dd4bf" : "white"} strokeWidth="2.5" strokeDasharray={done ? "0" : "6 6"} />
        </svg>
        {state === "starting" && <p className="absolute inset-0 flex items-center justify-center text-sm text-white/80">Starting camera…</p>}
        <AnimatePresence>
          {count !== null && (
            <motion.span key={count} initial={{ scale: 1.6, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ opacity: 0 }}
              className="absolute inset-0 flex items-center justify-center text-6xl font-bold text-white drop-shadow-lg num">{count}</motion.span>
          )}
        </AnimatePresence>
      </div>
      <div className="mx-auto mt-4 max-w-md text-center" aria-live="polite">
        {done ? <p className="font-semibold text-ontime">Both photos taken</p> : (
          <>
            <p className="font-semibold">{prompt.text}</p>
            <p className="text-sm text-muted">{prompt.hint}</p>
          </>
        )}
        <div className="mt-4 flex justify-center gap-2">
          {!done && <Button type="button" onClick={() => setCount(3)} disabled={state !== "ready" || count !== null} icon={<Camera className="size-4" />}>
            {shots.length ? "Take second photo" : "Take photo"}</Button>}
          {shots.length > 0 && <Button type="button" variant="secondary" onClick={() => setShots([])} icon={<RefreshCw className="size-4" />}>Retake</Button>}
        </div>
        <button type="button" className="mt-3 text-xs text-muted underline underline-offset-2" onClick={() => { setShots([]); setUploadMode(true); }}>Can't use the camera? Upload photos</button>
      </div>
      {shots.length > 0 && <Thumbs shots={shots} />}
    </div>
  );
}

function Thumbs({ shots }: { shots: Shot[] }) {
  return (
    <div className="mt-4 flex justify-center gap-3">
      {shots.map((s, i) => <img key={s.url} src={s.url} alt={`Camera photo ${i + 1}`} className="h-20 w-16 rounded-lg object-cover ring-1 ring-line" />)}
    </div>
  );
}

function Tip({ children }: { children: ReactNode }) {
  return <li className="flex gap-2 text-[13px] text-muted"><CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-ontime" />{children}</li>;
}

export default function SignupPage({ kind: initialKind }: { kind?: Kind }) {
  const { accept } = useAuth();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const token = params.get("token");
  const kind: Kind = token ? "teacher-invite" : initialKind || "student";
  const teacher = kind !== "student";

  const { data: colleges = [] } = useQuery({ queryKey: ["institutions"], queryFn: () => api<any[]>("/api/institutions"), enabled: !token });
  const invite = useQuery({ queryKey: ["invite", token], queryFn: () => api(`/api/auth/invite/${token}`), enabled: !!token, retry: false });

  const [step, setStep] = useState(0);
  const [f, setF] = useState({ institution_id: "", institution_name: "", name: "", email: "", password: "", roll_number: "", programme: "", department: "",
    year_of_study: "1", division: "", designation: "" });
  const [card, setCard] = useState<Shot | null>(null);
  const [shots, setShots] = useState<Shot[]>([]);
  const [live, setLive] = useState(false);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState(0);
  const [result, setResult] = useState<{ status: "approved" | "pending" | "failed" | "retake"; report: Report; message?: string } | null>(null);
  const [error, setError] = useState("");
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });

  useEffect(() => {
    if (colleges.length === 1 && !f.institution_id && !f.institution_name) setF((x) => ({ ...x, institution_id: colleges[0].id, institution_name: colleges[0].name }));
  }, [colleges, f.institution_id]);
  useEffect(() => {
    const i = invite.data;
    if (i) setF((x) => ({ ...x, name: i.name, email: i.email, roll_number: i.employee_id || "", department: i.department || "", designation: i.designation || "", institution_id: i.institution.id }));
  }, [invite.data]);

  const college = colleges.find((c) => c.id === f.institution_id) || invite.data?.institution;
  const domains: string[] = college?.email_domains || [];
  const onFallback = useCallback((l: boolean) => setLive(l), []);

  function nextFromDetails(e: FormEvent) {
    e.preventDefault();
    setError("");
    if (college?.require_college_email && domains.length && !domains.includes(f.email.split("@")[1]?.toLowerCase())) {
      setError(`Use your college email (${domains.map((d) => "@" + d).join(", ")}).`);
      return;
    }
    setStep(1);
  }

  async function submit() {
    if (!card || !shots.length) return;
    setBusy(true);
    setError("");
    setStep(3);
    setPhase(0);
    const timer = setInterval(() => setPhase((p) => Math.min(p + 1, 3)), 1400);
    const fd = new FormData();
    const fields: Record<string, string> = teacher
      ? { name: f.name, email: f.email, password: f.password, employee_id: f.roll_number, department: f.department, designation: f.designation }
      : { institution_id: f.institution_id, institution_name: f.institution_id ? "" : f.institution_name, name: f.name, email: f.email, password: f.password, roll_number: f.roll_number, programme: f.programme,
          department: f.department, year_of_study: f.year_of_study, division: f.division };
    if (kind === "teacher-request") { fields.institution_id = f.institution_id; if (!f.institution_id) fields.institution_name = f.institution_name; }
    if (token) fields.invite_token = token;
    Object.entries(fields).forEach(([k, v]) => v && fd.append(k, v));
    fd.append("consent", String(consent));
    fd.append("live", String(live));
    fd.append("id_card", card.blob, "id_card.jpg");
    shots.forEach((s, i) => fd.append("frames", s.blob, `camera_${i}.jpg`));
    try {
      const res = await api(teacher ? "/api/auth/signup/teacher" : "/api/auth/signup/student", { form: fd });
      clearInterval(timer);
      setPhase(4);
      setResult({ status: res.verification.status, report: res.verification.report });
      accept(res);
    } catch (err) {
      clearInterval(timer);
      const e = err as ApiError;
      if (e.data?.report) setResult({ status: e.data.retake ? "retake" : "failed", report: e.data.report, message: e.message });
      else { setError(e.message); setStep(e.status === 409 || e.status === 422 ? 0 : 2); }
    }
    setBusy(false);
  }

  const title = kind === "student" ? "Create your student account" : kind === "teacher-invite" ? "Accept your staff invite" : "Request teacher access";
  const idLabel = teacher ? "Employee ID" : "PRN / roll number";
  const phases = ["Reading your ID card", "Comparing it with your details", "Matching your face", "Checking for duplicate accounts"];

  if (token && invite.isError) {
    return <Shell><div className="py-16 text-center"><XCircle className="mx-auto size-10 text-missing" /><p className="mt-3 text-lg font-semibold">{(invite.error as Error).message}</p>
      <Link to="/login" className="mt-4 inline-block text-sm font-medium text-ink-600 hover:underline">Go to sign in</Link></div></Shell>;
  }

  return (
    <Shell>
      <h1 className="text-[28px] font-extrabold leading-tight tracking-[-0.025em] sm:text-[36px]">{title}</h1>
      <p className="mt-1 text-sm text-muted">
        {kind === "student" && <>Every account is checked against a college ID card, so only real students get in. <Link to="/login" className="font-medium text-ink-600 hover:underline">Sign in</Link> if you already have one.</>}
        {kind === "teacher-request" && <>Teacher accounts are approved by your college admin. Got an invite email? Use the link in it instead.</>}
        {kind === "teacher-invite" && <>{invite.data?.institution?.name} invited you to join as staff. Confirm it's you to finish.</>}
      </p>
      <div className="mt-6"><Stepper step={step} /></div>

      {/* each step slides in as it arrives; no exit animation, which could stall and leave the wizard blank */}
      <motion.div key={step} initial={{ opacity: 0, x: 12 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.18 }} className="mt-7">
          {step === 0 && (
            <form onSubmit={nextFromDetails} className="space-y-4">
              {!token && (
                <Field label="College" hint="Start typing and pick it from the list, or type it exactly as your ID card shows it.">
                  <Input required list="colleges" value={f.institution_name} autoComplete="organization" placeholder="MIT Art, Design and Technology University"
                    onChange={(e) => {
                      const typed = e.target.value;
                      const hit = colleges.find((c) => [c.name, c.short_name].filter(Boolean).some((n: string) => n.toLowerCase() === typed.trim().toLowerCase()));
                      setF({ ...f, institution_name: typed, institution_id: hit?.id || "" });
                    }} />
                  <datalist id="colleges">{colleges.map((c) => <option key={c.id} value={c.name} />)}</datalist>
                </Field>
              )}
              <Field label="Full name" hint="Exactly as printed on your ID card."><Input required minLength={2} value={f.name} onChange={set("name")} autoComplete="name" /></Field>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label={college?.require_college_email ? "College email" : "Email"} hint={domains.length ? `Your @${domains[0]} address works best.` : undefined}>
                  <Input type="email" required value={f.email} onChange={set("email")} autoComplete="email" readOnly={!!token} />
                </Field>
                <Field label={idLabel} hint="As printed on the card."><Input required minLength={3} value={f.roll_number} onChange={(e) => setF({ ...f, roll_number: e.target.value.toUpperCase() })} className="font-mono" readOnly={!!token && !!invite.data?.employee_id} /></Field>
              </div>
              {teacher ? (
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Department"><Input required value={f.department} onChange={set("department")} /></Field>
                  <Field label="Designation"><Input required value={f.designation} onChange={set("designation")} placeholder="Assistant Professor" /></Field>
                </div>
              ) : (
                <>
                  <Field label="Programme"><Input required value={f.programme} onChange={set("programme")} placeholder="B.Tech Computer Engineering" /></Field>
                  <div className="grid gap-4 sm:grid-cols-3">
                    <Field label="Year">
                      <Select value={f.year_of_study} onChange={set("year_of_study")}>{[1, 2, 3, 4, 5].map((y) => <option key={y} value={y}>Year {y}</option>)}</Select>
                    </Field>
                    <Field label="Division (optional)"><Input value={f.division} onChange={set("division")} maxLength={10} /></Field>
                    <Field label="Department (optional)"><Input value={f.department} onChange={set("department")} /></Field>
                  </div>
                </>
              )}
              <Field label="Password" hint="At least 8 characters."><Input type="password" required minLength={8} value={f.password} onChange={set("password")} autoComplete="new-password" /></Field>
              {error && <p className="rounded-lg bg-missing-soft px-3 py-2 text-sm text-missing" role="alert">{error}</p>}
              <Button type="submit" size="lg" className="w-full">Continue</Button>
            </form>
          )}

          {step === 1 && (
            <div>
              <label className={cx("relative flex cursor-pointer flex-col items-center justify-center overflow-hidden rounded-2xl border-2 border-dashed bg-surface text-center transition-colors hover:border-ink-300",
                card ? "border-ink-300 p-2" : "border-line px-6 py-12")}>
                {card ? <img src={card.url} alt="Your ID card" className="max-h-72 rounded-xl object-contain" /> : (
                  <>
                    <CreditCard className="size-8 text-ink-500" />
                    <span className="mt-2 text-sm font-medium">Take or upload a photo of the front of your college ID card</span>
                    <span className="mt-1 text-xs text-muted">JPG or PNG, under 8 MB</span>
                  </>
                )}
                <input type="file" accept="image/*" capture="environment" className="sr-only" onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  try { const blob = await toJpeg(file); setCard({ blob, url: URL.createObjectURL(blob) }); setError(""); }
                  catch { setError("That file couldn't be read as a photo."); }
                }} />
              </label>
              <ul className="mt-4 space-y-1.5">
                <Tip>Lay the card flat in good light, with all four corners in the photo.</Tip>
                <Tip>Your photo, name and {teacher ? "employee ID" : "PRN"} must be readable. No glare across the text.</Tip>
                <Tip>Use the real card, not a screenshot or a photo of a screen.</Tip>
              </ul>
              {error && <p className="mt-4 rounded-lg bg-missing-soft px-3 py-2 text-sm text-missing" role="alert">{error}</p>}
              <div className="mt-6 flex gap-2">
                <Button variant="secondary" onClick={() => setStep(0)} icon={<ArrowLeft className="size-4" />}>Back</Button>
                <Button className="flex-1" disabled={!card} onClick={() => setStep(2)}>{card ? "Use this photo" : "Add your ID card"}</Button>
              </div>
            </div>
          )}

          {step === 2 && (
            <div>
              <LiveCheck shots={shots} setShots={setShots} onFallback={onFallback} />
              <label className="mt-6 flex items-start gap-3 rounded-xl border border-line bg-surface p-4 text-[13px] leading-relaxed text-muted">
                <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-0.5 size-4 accent-(--color-ink-600)" />
                <span>I agree that {college?.name || "my college"} can check my ID card and photos to confirm who I am and to stop duplicate accounts.
                  The card and photos are seen only by college admins and deleted once a decision is made; a face template and a small profile photo are kept with my account.
                  {" "}<Link to="/privacy" target="_blank" className="font-medium text-ink-600 underline underline-offset-2">How my data is used</Link></span>
              </label>
              {error && <p className="mt-4 rounded-lg bg-missing-soft px-3 py-2 text-sm text-missing" role="alert">{error}</p>}
              <div className="mt-6 flex gap-2">
                <Button variant="secondary" onClick={() => setStep(1)} icon={<ArrowLeft className="size-4" />}>Back</Button>
                <Button className="flex-1" disabled={!consent || shots.length < (live ? 2 : 1)} loading={busy} onClick={submit} icon={<Lock className="size-4" />}>Verify and create account</Button>
              </div>
            </div>
          )}

          {step === 3 && (
            <div>
              {!result ? (
                <ul className="space-y-3 rounded-2xl border border-line bg-surface p-6" aria-live="polite">
                  {phases.map((p, i) => (
                    <li key={p} className={cx("flex items-center gap-3 text-sm", i > phase && "text-muted")}>
                      {i < phase ? <CheckCircle2 className="size-5 text-ontime" /> : i === phase ? <span className="size-5 animate-spin rounded-full border-2 border-ink-200 border-t-ink-600" /> : <span className="size-5 rounded-full border-2 border-line" />}
                      {p}
                    </li>
                  ))}
                </ul>
              ) : (
                <ResultView result={result} teacher={teacher} onRetry={(to) => { setResult(null); setStep(to); setShots([]); }} onContinue={() => nav("/")} />
              )}
            </div>
          )}
        </motion.div>
    </Shell>
  );
}

function ResultView({ result, teacher, onRetry, onContinue }: { result: { status: string; report: Report; message?: string }; teacher: boolean;
  onRetry: (step: number) => void; onContinue: () => void }) {
  const retake = result.status === "retake";
  const failed = result.status === "failed" || retake;
  const approved = result.status === "approved";
  // what to redo: anything that failed, or that the person can fix themselves
  const failedKeys = result.report.checks.filter((c) => c.result === "fail" || (c.result === "review" && c.fix === "retake")).map((c) => c.key);
  const backTo = failedKeys.some((k) => ["face", "selfie", "liveness"].includes(k)) && !failedKeys.some((k) => ["card", "card_photo", "institution", "validity", "card_type"].includes(k)) ? 2
    : failedKeys.some((k) => ["id_number", "name"].includes(k)) ? 0 : 1;
  return (
    <div>
      <div className={cx("flex items-start gap-4 rounded-2xl p-5", approved ? "bg-ontime-soft" : failed && !retake ? "bg-missing-soft" : "bg-marigold-100")}>
        {approved ? <ShieldCheck className="size-8 shrink-0 text-ontime" /> : retake ? <RefreshCw className="size-8 shrink-0 text-marigold-700" />
          : failed ? <XCircle className="size-8 shrink-0 text-missing" /> : <Clock3 className="size-8 shrink-0 text-marigold-700" />}
        <div>
          <p className="text-lg font-semibold">{approved ? "You're verified" : retake ? "Almost there" : failed ? "We couldn't verify you" : "Sent to your college for review"}</p>
          <p className="mt-0.5 text-sm text-muted">
            {approved ? "Your ID card and face matched. Welcome aboard."
              : retake ? "A photo wasn't clear enough to be sure. Follow the tips below and retake it; nothing else needs to change."
              : failed ? "No account was created. Fix the items marked below and try again."
              : teacher ? "Teacher accounts are always approved by a college admin. You'll get a notification when it's done."
              : "Everything we could check passed. One item below needs a person at your college to confirm it. You can sign in to see progress."}
          </p>
        </div>
      </div>
      <div className="mt-5"><ChecksList checks={result.report.checks} /></div>
      <div className="mt-6 flex gap-2">
        {failed ? <Button className="w-full" onClick={() => onRetry(backTo)} icon={<RefreshCw className="size-4" />}>{retake ? "Retake photos" : "Fix and try again"}</Button>
          : <Button className="w-full" size="lg" onClick={onContinue}>{approved ? "Go to my dashboard" : "See my status"}</Button>}
      </div>
    </div>
  );
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-screen bg-paper">
      <header className="flex items-center justify-between px-5 py-4 sm:px-8">
        <Link to="/welcome"><Logo /></Link>
        <div className="flex items-center gap-2"><ThemeButton /><Link to="/login" className="text-sm font-medium text-ink-600 hover:underline">Sign in</Link></div>
      </header>
      <main className="mx-auto max-w-2xl px-5 pb-20 pt-4">{children}</main>
    </div>
  );
}
