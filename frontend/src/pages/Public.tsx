import { m as motion } from "framer-motion";
import { FileCheck2, GraduationCap, School, ShieldCheck, Upload } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { Logo } from "../components/Layout";
import { ThemeButton } from "../components/ThemePicker";
import { Button, Field, Input, Panel, cx } from "../components/ui";
import { api, DEMO } from "../lib/api";
import { useAuth } from "../lib/auth";
import { fmtExact } from "../lib/format";

/** Mini live demo of the penalty rule, used on the landing page. */
function PenaltyDemo() {
  const [hours, setHours] = useState(29);
  const grace = 15 / 60;
  const days = hours <= grace ? 0 : Math.ceil(hours / 24);
  const penalty = Math.min(days * 1, 10);
  const status = hours <= 0 ? "On time" : hours <= grace ? "In grace period" : "Late";
  return (
    <div className="rounded-2xl bg-ink-900 p-6 text-white shadow-2xl sm:p-7">
      <p className="text-sm text-ink-200">ER Diagram: Library System, 20 marks</p>
      <p className="mt-0.5 text-sm text-ink-300">1 mark per late day, 15 min grace, at most 10 marks</p>
      <label className="mt-6 block text-sm text-ink-100" htmlFor="hrs">
        Submitted <span className="font-semibold text-marigold-400 num">{hours <= 0 ? `${Math.abs(hours)} h early` : `${hours} h late`}</span>
      </label>
      <input id="hrs" type="range" min={-12} max={300} value={hours} onChange={(e) => setHours(Number(e.target.value))}
        className="mt-3 w-full accent-(--color-marigold-500)" />
      <div className="mt-6 grid grid-cols-3 gap-4 border-t border-white/10 pt-5">
        <div><p className="text-xs text-ink-300">Status</p><p className={cx("mt-1 font-semibold", status === "Late" ? "text-marigold-400" : "text-[#5eead4]")}>{status}</p></div>
        <div><p className="text-xs text-ink-300">Late days</p><p className="mt-1 text-2xl font-bold num">{days}</p></div>
        <div><p className="text-xs text-ink-300">Deduction</p><p className="mt-1 text-2xl font-bold num">−{penalty}</p></div>
      </div>
      <p className="mt-5 rounded-lg bg-white/6 px-3 py-2.5 text-[13px] leading-relaxed text-ink-100">
        {status === "Late"
          ? `Submitted ${hours} hours after the deadline. Partial days count as full days: ${days} late day${days > 1 ? "s" : ""} × 1 mark = ${days}${days * 1 > 10 ? ", capped at 10" : ""}. 17 awarded becomes ${Math.max(0, 17 - penalty)}.`
          : status === "In grace period" ? "Inside the 15-minute grace period. Flagged, but no marks are deducted." : "On time. Nothing is deducted."}
      </p>
    </div>
  );
}

export function Landing() {
  return (
    <div className="min-h-screen bg-paper">
      <header className="mx-auto flex max-w-6xl items-center justify-between px-5 py-5">
        <Logo />
        <div className="flex items-center gap-2">
          <ThemeButton />
          <Link to="/verify"><Button variant="ghost" size="sm">Verify a receipt</Button></Link>
          <Link to="/login"><Button variant="secondary" size="sm">Sign in</Button></Link>
        </div>
      </header>
      <section className="mx-auto grid max-w-6xl items-center gap-12 px-5 pb-20 pt-10 lg:grid-cols-[1.1fr_1fr] lg:pt-16">
        <div>
          <h1 className="text-[2.6rem] font-bold leading-[1.05] tracking-tight text-slate-ink sm:text-6xl">
            Every submission proven. Every deduction explained.
          </h1>
          <p className="mt-6 max-w-xl text-lg leading-relaxed text-muted">
            Academia 360 collects assignments, stamps each one with a server receipt and file fingerprint, and works out late
            penalties by your exact rules, so nobody argues about what was submitted or why marks were cut.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link to="/register?role=teacher"><Button size="lg" icon={<School className="size-4" />}>Start as a teacher</Button></Link>
            <Link to="/register?role=student"><Button size="lg" variant="secondary" icon={<GraduationCap className="size-4" />}>I'm a student</Button></Link>
          </div>
          <p className="mt-4 text-sm text-muted">Free for individual teachers. Students join with a class code.</p>
        </div>
        <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6, delay: 0.1 }}>
          <PenaltyDemo />
        </motion.div>
      </section>
      <section className="border-t border-line bg-surface">
        <div className="mx-auto grid max-w-6xl gap-10 px-5 py-16 md:grid-cols-3">
          {[
            { icon: Upload, t: "Receipts students can show", d: "Each upload gets a receipt ID, the server's receive time and a SHA-256 fingerprint. Anyone can check a receipt online." },
            { icon: FileCheck2, t: "Penalties by your rules", d: "Grace periods, per-day or per-hour rates, working days, holidays, caps, minimum marks and hard cutoffs. Extensions recalculate instantly." },
            { icon: ShieldCheck, t: "A record that can't be quietly edited", d: "Grades, overrides and policy changes go into a hash-chained log. Changing any past entry breaks the chain." },
          ].map((f) => (
            <div key={f.t}>
              <f.icon className="size-6 text-ink-600" />
              <h3 className="mt-4 font-semibold">{f.t}</h3>
              <p className="mt-2 text-sm leading-relaxed text-muted">{f.d}</p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

export function AuthPage({ mode }: { mode: "login" | "register" }) {
  const { signIn, signUp } = useAuth();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const [role, setRole] = useState<"student" | "teacher">((params.get("role") as "student" | "teacher") || "student");
  const [form, setForm] = useState({ name: "", email: "", password: "", roll_number: "", institution: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      if (mode === "login") await signIn(form.email, form.password);
      else await signUp({ ...form, role, roll_number: form.roll_number || null, institution: form.institution || null });
      nav("/");
    } catch (err) {
      setError((err as Error).message);
    }
    setBusy(false);
  }

  return (
    <div className="grid min-h-screen lg:grid-cols-2">
      <div className="hidden flex-col justify-between bg-ink-900 p-10 lg:flex">
        <Link to="/"><Logo light /></Link>
        <div className="max-w-md">
          <p className="text-3xl font-semibold leading-snug text-white">"Did my file upload?" now has an answer with a receipt number.</p>
          <p className="mt-4 text-ink-200">Students get proof. Teachers get the missing list, the late list and the marks sheet without building them by hand.</p>
        </div>
        <p className="text-sm text-ink-300">Demo logins: meera@demo.edu or arjun@demo.edu, password demo1234</p>
      </div>
      <div className="flex items-center justify-center px-5 py-12">
        <form onSubmit={submit} className="w-full max-w-sm">
          <div className="mb-8 lg:hidden"><Logo /></div>
          <h1 className="text-2xl font-bold tracking-tight">{mode === "login" ? "Sign in" : "Create your account"}</h1>
          <p className="mt-1 text-sm text-muted">
            {mode === "login" ? <>New here? <Link className="font-medium text-ink-600 hover:underline" to="/register">Create an account</Link></>
              : <>Already have one? <Link className="font-medium text-ink-600 hover:underline" to="/login">Sign in</Link></>}
          </p>
          {mode === "register" && (
            <div className="mt-6 grid grid-cols-2 gap-2 rounded-xl bg-surface p-1 border border-line" role="radiogroup" aria-label="Account type">
              {(["student", "teacher"] as const).map((r) => (
                <button type="button" key={r} role="radio" aria-checked={role === r} onClick={() => setRole(r)}
                  className={cx("flex items-center justify-center gap-2 rounded-lg py-2 text-sm font-medium capitalize transition-colors",
                    role === r ? "bg-ink-600 text-white" : "text-muted hover:text-slate-ink")}>
                  {r === "student" ? <GraduationCap className="size-4" /> : <School className="size-4" />}{r}
                </button>
              ))}
            </div>
          )}
          <div className="mt-6 space-y-4">
            {mode === "register" && <Field label="Full name"><Input required minLength={2} value={form.name} onChange={set("name")} autoComplete="name" /></Field>}
            <Field label="Email"><Input type="email" required value={form.email} onChange={set("email")} autoComplete="email" /></Field>
            <Field label="Password" hint={mode === "register" ? "At least 8 characters." : undefined}>
              <Input type="password" required minLength={mode === "register" ? 8 : 1} value={form.password} onChange={set("password")} autoComplete={mode === "login" ? "current-password" : "new-password"} />
            </Field>
            {mode === "register" && role === "student" && <Field label="Roll number (optional)"><Input value={form.roll_number} onChange={set("roll_number")} /></Field>}
            {mode === "register" && role === "teacher" && <Field label="College or institution (optional)"><Input value={form.institution} onChange={set("institution")} /></Field>}
          </div>
          {DEMO && mode === "login" && (
            <div className="mt-6 rounded-xl border border-marigold-400/50 bg-marigold-100 p-4">
              <p className="text-sm font-medium text-marigold-700">Try the demo in one click</p>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <Button type="button" variant="secondary" loading={busy} onClick={async () => { setBusy(true); try { await signIn("meera@demo.edu", "demo1234"); nav("/"); } catch (e) { setError((e as Error).message); } setBusy(false); }} icon={<School className="size-4" />}>As teacher</Button>
                <Button type="button" variant="secondary" loading={busy} onClick={async () => { setBusy(true); try { await signIn("arjun@demo.edu", "demo1234"); nav("/"); } catch (e) { setError((e as Error).message); } setBusy(false); }} icon={<GraduationCap className="size-4" />}>As student</Button>
              </div>
              <p className="mt-2 text-xs text-marigold-700">Other students: diya@, kabir@, sara@demo.edu and more, password demo1234.</p>
            </div>
          )}
          {error && <p className="mt-4 rounded-lg bg-missing-soft px-3 py-2 text-sm text-missing" role="alert">{error}</p>}
          <Button type="submit" className="mt-6 w-full" size="lg" loading={busy}>{mode === "login" ? "Sign in" : "Create account"}</Button>
        </form>
      </div>
    </div>
  );
}

export function VerifyPage({ embedded = false }: { embedded?: boolean }) {
  const params = useParams();
  const [id, setId] = useState(params.receiptId || "");
  const [res, setRes] = useState<any>(null);
  const [fileRes, setFileRes] = useState<any>(null);
  const [busy, setBusy] = useState(false);

  async function check(e?: FormEvent) {
    e?.preventDefault();
    if (!id.trim()) return;
    setBusy(true);
    setFileRes(null);
    try { setRes(await api(`/api/verify/${encodeURIComponent(id.trim())}`)); } catch (err) { toast.error((err as Error).message); }
    setBusy(false);
  }
  async function checkFile(f: File) {
    const fd = new FormData();
    fd.append("file", f);
    try { setFileRes(await api(`/api/verify/${encodeURIComponent(id.trim())}/file`, { form: fd })); } catch (err) { toast.error((err as Error).message); }
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (params.receiptId) check(); }, [params.receiptId]);

  const body = (
    <div className="mx-auto max-w-xl">
      <h1 className="text-2xl font-bold tracking-tight">Verify a submission receipt</h1>
      <p className="mt-1 text-sm text-muted">Enter the receipt ID printed on a receipt. You can also check whether a file is exactly the one that was submitted.</p>
      <form onSubmit={check} className="mt-6 flex gap-2">
        <Input value={id} onChange={(e) => setId(e.target.value.toUpperCase())} placeholder="A360-XXXX-XXXX-XXXX" className="font-mono" aria-label="Receipt ID" />
        <Button type="submit" loading={busy}>Verify</Button>
      </form>
      {res && (
        <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="mt-6">
          <Panel className={cx("overflow-hidden", res.valid ? "" : "border-missing/40")}>
            <div className={cx("px-5 py-4", res.valid ? "bg-ontime-soft" : "bg-missing-soft")}>
              <p className={cx("font-semibold", res.valid ? "text-ontime" : "text-missing")}>{res.valid ? "Genuine receipt" : "Not verified"}</p>
              <p className="text-sm text-slate-ink/80">{res.message}</p>
            </div>
            {res.receipt_id && (
              <dl className="grid grid-cols-[130px_1fr] gap-y-2 px-5 py-4 text-sm">
                <dt className="text-muted">Student</dt><dd>{res.student}</dd>
                <dt className="text-muted">Class</dt><dd>{res.class_name}</dd>
                <dt className="text-muted">Assignment</dt><dd>{res.assignment}</dd>
                <dt className="text-muted">File</dt><dd>{res.filename} (version {res.version})</dd>
                <dt className="text-muted">Received</dt><dd>{fmtExact(res.received_at)}</dd>
                <dt className="text-muted">Fingerprint</dt><dd className="break-all font-mono text-xs">{res.sha256}</dd>
              </dl>
            )}
            {res.receipt_id && (
              <div className="border-t border-line px-5 py-4">
                <label className="text-sm font-medium">Check a file against this receipt
                  <input type="file" className="mt-2 block w-full text-sm file:mr-3 file:rounded-md file:border-0 file:bg-ink-50 file:px-3 file:py-1.5 file:text-ink-700"
                    onChange={(e) => e.target.files?.[0] && checkFile(e.target.files[0])} />
                </label>
                {fileRes && <p className={cx("mt-3 text-sm font-medium", fileRes.match ? "text-ontime" : "text-missing")}>{fileRes.message}</p>}
              </div>
            )}
          </Panel>
        </motion.div>
      )}
    </div>
  );
  if (embedded) return body;
  return (
    <div className="min-h-screen bg-paper">
      <header className="mx-auto flex max-w-6xl items-center justify-between px-5 py-5">
        <Link to="/"><Logo /></Link>
        <Link to="/login"><Button variant="secondary" size="sm">Sign in</Button></Link>
      </header>
      <div className="px-5 py-10">{body}</div>
    </div>
  );
}
