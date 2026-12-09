import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Clock3, LogOut, ShieldCheck, XCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { api, tokenStore } from "../lib/api";
import { useAuth } from "../lib/auth";
import { relative } from "../lib/format";
import { Logo } from "./Layout";
import { Button, cx, Spinner } from "./ui";

export type Check = { key: string; label: string; result: "pass" | "review" | "fail"; detail: string; fix?: "retake" | "admin" | null };
export type Report = { outcome: "pass" | "review" | "fail"; decision?: "approved" | "retake" | "rejected" | "review"; checks: Check[];
  extracted?: Record<string, any>; face_score?: number | null; face_tier?: string | null; duplicate_of?: string | null };

const ICON = {
  pass: <CheckCircle2 className="size-[18px] text-ontime" aria-label="Passed" />,
  review: <AlertTriangle className="size-[18px] text-marigold-700" aria-label="Needs review" />,
  fail: <XCircle className="size-[18px] text-missing" aria-label="Failed" />,
};

export function ChecksList({ checks, compact = false }: { checks: Check[]; compact?: boolean }) {
  return (
    <ul className="divide-y divide-line/70 rounded-xl border border-line bg-surface">
      {checks.map((c) => (
        <li key={c.key} className={cx("flex gap-3 px-4", compact ? "py-2.5" : "py-3")}>
          <span className="mt-0.5 shrink-0">{ICON[c.result]}</span>
          <span className="min-w-0">
            <span className="block text-sm font-medium">{c.label}</span>
            <span className="block text-[13px] leading-snug text-muted">{c.detail}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Authenticated image (img tags can't send the bearer token). */
export function useAuthedImage(url: string | null | undefined) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    if (!url) { setSrc(null); return; }
    let revoke: string | null = null;
    let live = true;
    fetch(url, { headers: tokenStore.get() ? { Authorization: `Bearer ${tokenStore.get()}` } : {} })
      .then((r) => (r.ok ? r.blob() : null))
      .then((b) => { if (b && live) { revoke = URL.createObjectURL(b); setSrc(revoke); } })
      .catch(() => undefined);
    return () => { live = false; if (revoke) URL.revokeObjectURL(revoke); };
  }, [url]);
  return src;
}

/** What someone sees while their account is waiting for, or was refused, verification. */
export function VerificationStatusPage() {
  const { user, signOut } = useAuth();
  const { data, isLoading } = useQuery({ queryKey: ["my-verification"], queryFn: () => api("/api/auth/verification"), refetchInterval: 20000 });
  const rejected = user?.status === "rejected";
  const checks: Check[] = data?.request?.report?.checks || [];
  return (
    <div className="min-h-screen bg-paper">
      <header className="flex items-center justify-between px-5 py-4 sm:px-8">
        <Logo />
        <Button variant="ghost" size="sm" icon={<LogOut className="size-4" />} onClick={signOut}>Sign out</Button>
      </header>
      <main className="mx-auto max-w-xl px-5 pb-16 pt-6">
        <div className={cx("flex size-14 items-center justify-center rounded-2xl", rejected ? "bg-missing-soft text-missing" : "bg-marigold-100 text-marigold-700")}>
          {rejected ? <XCircle className="size-7" /> : <Clock3 className="size-7" />}
        </div>
        <h1 className="mt-5 text-2xl font-bold tracking-tight">{rejected ? "Your verification wasn't approved" : "Your college is checking your details"}</h1>
        <p className="mt-2 text-muted">
          {rejected
            ? "Your account can't be used. Read the reason below, then contact your college admin if you think this is a mistake."
            : `Some checks need a person to look at them. An admin at ${user?.institution?.name || "your college"} will review your ID card and photos. This page updates by itself.`}
        </p>
        {(data?.reason || data?.request?.decision_reason) && (
          <div className="mt-5 rounded-xl border border-missing/30 bg-missing-soft px-4 py-3 text-sm text-missing">
            <p className="font-semibold">Reason from your college</p>
            <p className="mt-0.5">{data.reason || data.request.decision_reason}</p>
          </div>
        )}
        <div className="mt-8">
          <p className="mb-2 text-sm font-semibold">What we checked{data?.request?.created_at ? `, ${relative(data.request.created_at)}` : ""}</p>
          {isLoading ? <Spinner /> : checks.length ? <ChecksList checks={checks} /> : <p className="text-sm text-muted">No checks recorded.</p>}
        </div>
        <p className="mt-6 flex items-start gap-2 text-xs text-muted"><ShieldCheck className="mt-0.5 size-4 shrink-0" />
          Your ID card and camera photos are only visible to your college's admins, and are deleted once a decision is made.</p>
      </main>
    </div>
  );
}
