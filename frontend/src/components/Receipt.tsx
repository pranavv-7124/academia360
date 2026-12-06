import { m as motion } from "framer-motion";
import { Check, Copy, Download } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { download } from "../lib/api";
import { bytes, fmtExact, STATE_LABEL } from "../lib/format";
import { Button, cx } from "./ui";

export type Sub = {
  id: string; version: number; filename: string; size_bytes: number; sha256: string; received_at: string;
  receipt_id: string; status_at_receipt: string; current_status?: string | null; page_count?: number | null; word_count?: number | null;
};

/** The ticket-style receipt: the product's proof-of-submission moment. */
export function Receipt({ sub, tz, title, animate = false }: { sub: Sub; tz: string; title: string; animate?: boolean }) {
  const [copied, setCopied] = useState(false);
  const status = sub.current_status || sub.status_at_receipt;
  const tone = status === "late" ? "late" : status === "rejected" ? "missing" : "ontime";
  return (
    <motion.div
      initial={animate ? { y: -40, opacity: 0, clipPath: "inset(0 0 100% 0)" } : false}
      animate={{ y: 0, opacity: 1, clipPath: "inset(0 0 0% 0)" }}
      transition={{ duration: 0.7, ease: [0.2, 0.8, 0.2, 1] }}
      className="relative overflow-hidden rounded-xl border border-line bg-surface">
      <div className={cx("h-1", tone === "late" ? "bg-late" : tone === "missing" ? "bg-missing" : "bg-ontime")} />
      <div className="p-5">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-[13px] text-muted">Submission receipt</p>
            <p className="mt-0.5 font-mono text-[15px] font-semibold tracking-tight">{sub.receipt_id}</p>
          </div>
          <motion.span initial={animate ? { scale: 1.6, rotate: -14, opacity: 0 } : false} animate={{ scale: 1, rotate: -6, opacity: 1 }}
            transition={{ delay: animate ? 0.55 : 0, type: "spring", stiffness: 260, damping: 14 }}
            className={cx("rounded-md border-2 px-2.5 py-1 text-xs font-bold",
              tone === "late" ? "border-late text-late" : tone === "missing" ? "border-missing text-missing" : "border-ontime text-ontime")}>
            {STATE_LABEL[status] || status}
          </motion.span>
        </div>
        <dl className="mt-4 grid grid-cols-[110px_1fr] gap-y-2 text-sm">
          <dt className="text-muted">Assignment</dt><dd className="font-medium">{title}</dd>
          <dt className="text-muted">File</dt><dd className="truncate">{sub.filename} <span className="text-muted">({bytes(sub.size_bytes)}{sub.page_count ? `, ${sub.page_count} page${sub.page_count > 1 ? "s" : ""}` : ""})</span></dd>
          <dt className="text-muted">Version</dt><dd>{sub.version}</dd>
          <dt className="text-muted">Received</dt><dd>{fmtExact(sub.received_at, tz)} <span className="text-muted">(server time)</span></dd>
        </dl>
      </div>
      <div className="relative border-t border-dashed border-line bg-paper/60 px-5 py-4">
        <span className="absolute -left-2 -top-2 size-4 rounded-full border border-line bg-paper" aria-hidden />
        <span className="absolute -right-2 -top-2 size-4 rounded-full border border-line bg-paper" aria-hidden />
        <p className="text-[13px] text-muted">File fingerprint (SHA-256)</p>
        <div className="mt-1 flex items-center gap-2">
          <code className="min-w-0 flex-1 break-all font-mono text-[12px] leading-5 text-slate-ink">{sub.sha256}</code>
          <button className="shrink-0 rounded-md p-1.5 text-muted hover:bg-surface hover:text-slate-ink" aria-label="Copy fingerprint"
            onClick={() => { navigator.clipboard?.writeText(sub.sha256); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>
            {copied ? <Check className="size-4 text-ontime" /> : <Copy className="size-4" />}
          </button>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" icon={<Download className="size-3.5" />}
            onClick={() => download(`/api/submissions/${sub.id}/receipt.pdf`, `receipt-${sub.receipt_id}.pdf`).catch((e) => toast.error(e.message))}>
            Download receipt
          </Button>
          <Button size="sm" variant="ghost" onClick={() => download(`/api/submissions/${sub.id}/download`, sub.filename).catch((e) => toast.error(e.message))}>
            Download file
          </Button>
        </div>
      </div>
    </motion.div>
  );
}
