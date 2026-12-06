import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import { AnimatePresence, m as motion } from "framer-motion";
import { Loader2, X } from "lucide-react";
import { forwardRef, useEffect, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode,
  type SelectHTMLAttributes, type TextareaHTMLAttributes } from "react";
import { STATE_LABEL } from "../lib/format";

export const cx = (...a: ClassValue[]) => twMerge(clsx(a));

type Variant = "primary" | "secondary" | "ghost" | "danger" | "quiet";
export const Button = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: Variant; size?: "sm" | "md" | "lg"; loading?: boolean; icon?: ReactNode;
}>(function Button({ variant = "primary", size = "md", loading, icon, className, children, disabled, ...rest }, ref) {
  return (
    <button ref={ref} disabled={disabled || loading} {...rest}
      className={cx(
        "inline-flex items-center justify-center gap-2 rounded-lg font-medium whitespace-nowrap transition-colors disabled:opacity-50 disabled:cursor-not-allowed",
        size === "sm" && "h-8 px-3 text-[13px]", size === "md" && "h-10 px-4 text-sm", size === "lg" && "h-12 px-6 text-[15px]",
        variant === "primary" && "bg-ink-600 text-white hover:bg-ink-700 shadow-[inset_0_-1px_0_rgba(0,0,0,.2)]",
        variant === "secondary" && "bg-surface text-slate-ink border border-line hover:border-ink-300 hover:bg-ink-50",
        variant === "ghost" && "text-muted hover:text-slate-ink hover:bg-ink-50",
        variant === "quiet" && "text-ink-600 hover:bg-ink-50",
        variant === "danger" && "bg-missing text-white hover:bg-[#931c13]",
        className)}>
      {loading ? <Loader2 className="size-4 animate-spin" /> : icon}
      {children}
    </button>
  );
});

export function Field({ label, hint, error, children, className }: { label: string; hint?: ReactNode; error?: string; children: ReactNode; className?: string }) {
  return (
    <label className={cx("block", className)}>
      <span className="block text-[13px] font-medium text-slate-ink mb-1.5">{label}</span>
      {children}
      {error ? <span className="block text-xs text-missing mt-1">{error}</span> : hint ? <span className="block text-xs text-muted mt-1">{hint}</span> : null}
    </label>
  );
}

const inputBase = "w-full rounded-lg border border-line bg-surface px-3 text-sm text-slate-ink placeholder:text-[#9aa1b2] transition-colors focus:border-ink-400 focus:outline-none focus:ring-3 focus:ring-ink-100";

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...p }, ref) {
  return <input ref={ref} {...p} className={cx(inputBase, "h-10", className)} />;
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea({ className, ...p }, ref) {
  return <textarea ref={ref} {...p} className={cx(inputBase, "py-2.5 leading-relaxed", className)} />;
});

export function Select({ className, children, ...p }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...p} className={cx(inputBase, "h-10 pr-8 appearance-none bg-[url('data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%2212%22 height=%2212%22 viewBox=%220 0 24 24%22 fill=%22none%22 stroke=%22%235d6578%22 stroke-width=%222.5%22><path d=%22m6 9 6 6 6-6%22/></svg>')] bg-no-repeat bg-[right_10px_center]", className)}>{children}</select>;
}

const STATE_STYLE: Record<string, string> = {
  pending: "bg-ink-50 text-ink-700", not_open: "bg-ink-50 text-muted",
  submitted: "bg-ontime-soft text-ontime", on_time: "bg-ontime-soft text-ontime", within_grace: "bg-ontime-soft text-ontime",
  late: "bg-late-soft text-late", missing: "bg-missing-soft text-missing", rejected: "bg-missing-soft text-missing",
  graded: "bg-ink-100 text-ink-800", released: "bg-ink-600 text-white",
  approved: "bg-ontime-soft text-ontime", open: "bg-marigold-100 text-marigold-700",
  resolved: "bg-ontime-soft text-ontime", cancelled: "bg-paper text-muted", draft: "bg-paper text-muted border border-line",
  published: "bg-ontime-soft text-ontime", closed: "bg-paper text-muted",
  high: "bg-missing-soft text-missing", medium: "bg-late-soft text-late", low: "bg-paper text-muted", none: "bg-paper text-muted",
};
const EXTRA_LABEL: Record<string, string> = { approved: "Approved", open: "Open", resolved: "Resolved", cancelled: "Cancelled",
  draft: "Draft", published: "Published", closed: "Closed", high: "Needs support", medium: "Watch", low: "On track", none: "No data" };

export function StatePill({ state, label, className }: { state: string; label?: string; className?: string }) {
  const s = state === "pending" && label === "Pending" ? "open" : state;
  return (
    <span className={cx("inline-flex items-center gap-1.5 rounded-full px-2.5 h-6 text-xs font-medium whitespace-nowrap", STATE_STYLE[s] || "bg-paper text-muted", className)}>
      {label || STATE_LABEL[state] || EXTRA_LABEL[state] || state}
    </span>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cx("size-5 animate-spin text-ink-400", className)} />;
}

export function PageLoader() {
  return <div className="flex h-64 items-center justify-center"><Spinner /></div>;
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  return (
    <div className="rounded-xl border border-missing/20 bg-missing-soft/50 p-6 text-sm">
      <p className="font-medium text-missing">{(error as Error)?.message || "Couldn't load this page."}</p>
      {onRetry && <Button variant="secondary" size="sm" className="mt-3" onClick={onRetry}>Try again</Button>}
    </div>
  );
}

export function Empty({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-line bg-surface/60 px-6 py-12 text-center">
      {icon && <div className="mb-3 text-ink-300">{icon}</div>}
      <p className="font-semibold">{title}</p>
      {children && <p className="mt-1 max-w-sm text-sm text-muted">{children}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Modal({ open, onClose, title, children, width = "max-w-lg", footer }: {
  open: boolean; onClose: () => void; title: string; children: ReactNode; width?: string; footer?: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  return (
    <AnimatePresence>
      {open && (
        <motion.div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
          <div className="absolute inset-0 bg-ink-900/40 backdrop-blur-[2px]" onClick={onClose} />
          <motion.div role="dialog" aria-modal="true" aria-label={title}
            className={cx("relative w-full rounded-t-2xl sm:rounded-2xl bg-surface shadow-2xl max-h-[92vh] flex flex-col", width)}
            initial={{ y: 24, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 16, opacity: 0 }} transition={{ type: "spring", damping: 28, stiffness: 340 }}>
            <div className="flex items-center justify-between border-b border-line px-5 py-4">
              <h2 className="text-base font-semibold">{title}</h2>
              <button onClick={onClose} className="rounded-md p-1 text-muted hover:bg-paper" aria-label="Close"><X className="size-4" /></button>
            </div>
            <div className="overflow-y-auto px-5 py-5">{children}</div>
            {footer && <div className="flex justify-end gap-2 border-t border-line px-5 py-3.5">{footer}</div>}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export function Tabs<T extends string>({ value, onChange, items }: { value: T; onChange: (v: T) => void; items: { value: T; label: string; count?: number }[] }) {
  return (
    <div className="flex gap-1 overflow-x-auto overflow-y-hidden [scrollbar-width:none] shadow-[inset_0_-1px_0_var(--color-line)]" role="tablist">
      {items.map((it) => (
        <button key={it.value} role="tab" aria-selected={value === it.value} onClick={() => onChange(it.value)}
          className={cx("relative flex items-center gap-2 px-3 py-2.5 text-sm font-medium whitespace-nowrap transition-colors",
            value === it.value ? "text-ink-700" : "text-muted hover:text-slate-ink")}>
          {it.label}
          {it.count !== undefined && <span className={cx("rounded-full px-1.5 text-[11px] num", value === it.value ? "bg-ink-100 text-ink-700" : "bg-paper text-muted")}>{it.count}</span>}
          {value === it.value && <motion.span layoutId={`tab-${items.map((i) => i.value).join("")}`} className="absolute inset-x-2 bottom-0 h-0.5 rounded bg-ink-600" />}
        </button>
      ))}
    </div>
  );
}

export function Section({ title, action, children, className }: { title: string; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={className}>
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="text-[15px] font-semibold">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export function Panel({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx("rounded-xl border border-line bg-surface", className)}>{children}</div>;
}

export function Stat({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: "late" | "missing" | "ontime" }) {
  return (
    <div className="min-w-0">
      <p className="text-[13px] text-muted">{label}</p>
      <p className={cx("mt-0.5 text-2xl font-semibold num tracking-tight", tone === "late" && "text-late", tone === "missing" && "text-missing", tone === "ontime" && "text-ontime")}>{value}</p>
      {sub && <p className="text-xs text-muted mt-0.5">{sub}</p>}
    </div>
  );
}

export function Avatar({ name, size = 32 }: { name: string; size?: number }) {
  const initials = name.replace(/^(Dr|Prof)\.?\s+/i, "").split(" ").map((p) => p[0]).slice(0, 2).join("").toUpperCase();
  const hue = [...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 0);
  return (
    <span className="inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white"
      style={{ width: size, height: size, fontSize: size * 0.38, background: `oklch(0.52 0.11 ${hue})` }} aria-hidden>
      {initials}
    </span>
  );
}

export function ProgressBar({ value, tone = "ink" }: { value: number; tone?: "ink" | "ontime" | "late" }) {
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-paper">
      <motion.div className={cx("h-full rounded-full", tone === "ink" && "bg-ink-500", tone === "ontime" && "bg-ontime", tone === "late" && "bg-late")}
        initial={{ width: 0 }} animate={{ width: `${Math.max(0, Math.min(100, value))}%` }} transition={{ duration: 0.6, ease: "easeOut" }} />
    </div>
  );
}
