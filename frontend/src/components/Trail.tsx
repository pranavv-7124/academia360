/**
 * The trail: Academia 360's signature. Every piece of work leaves one — set, submitted, received,
 * marked, queried, final — and the interface draws it as a line with stations instead of a feed of posts.
 */
import { m as motion, useReducedMotion } from "framer-motion";
import { Check, Flag } from "lucide-react";
import { Link } from "react-router-dom";
import { cx } from "./ui";

export type Tone = "done" | "now" | "next" | "late" | "missing" | "good";

export type Station = {
  key: string;
  label: string;
  when?: string | null;
  detail?: React.ReactNode;
  tone: Tone;
  children?: React.ReactNode;
};

const DOT: Record<Tone, string> = {
  done: "bg-ink-600 border-ink-600 text-white",
  good: "bg-ontime border-ontime text-white",
  now: "bg-marigold-400 border-marigold-500 text-ink-900",
  next: "bg-surface border-line text-muted",
  late: "bg-late border-late text-white",
  missing: "bg-missing border-missing text-white",
};

/** A vertical trail of stations; the line is drawn solid through what has happened and dotted after. */
export function WorkTrail({ stations, className }: { stations: Station[]; className?: string }) {
  const reduce = useReducedMotion();
  const lastDone = stations.reduce((n, s, i) => (s.tone !== "next" ? i : n), -1);
  return (
    <ol className={cx("relative", className)}>
      {stations.map((s, i) => {
        const solid = i < lastDone;
        return (
          <li key={s.key} className="relative grid grid-cols-[28px_1fr] gap-x-4 pb-6 last:pb-0">
            {i < stations.length - 1 && (
              <motion.span aria-hidden
                className={cx("absolute left-[13px] top-7 bottom-0 w-0.5 origin-top", solid ? "bg-ink-600" : "trail-dotted")}
                initial={reduce ? false : { scaleY: 0 }} animate={{ scaleY: 1 }}
                transition={{ duration: 0.35, delay: 0.12 + i * 0.12, ease: "easeOut" }} />
            )}
            <motion.span
              className={cx("relative z-[1] mt-0.5 flex size-7 items-center justify-center rounded-full border-2 text-[11px] font-bold", DOT[s.tone])}
              initial={reduce ? false : { scale: 0.4, opacity: 0 }} animate={{ scale: 1, opacity: 1 }}
              transition={{ type: "spring", stiffness: 520, damping: 26, delay: i * 0.12 }}>
              {s.tone === "done" || s.tone === "good" ? <Check className="size-3.5" strokeWidth={3} /> : s.tone === "now" ? <span className="size-2 rounded-full bg-ink-900" /> : i + 1}
              {s.tone === "now" && !reduce && <span className="absolute inset-0 animate-ping rounded-full bg-marigold-400/60" />}
            </motion.span>
            <motion.div className="min-w-0" initial={reduce ? false : { opacity: 0, x: -6 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.3, delay: 0.05 + i * 0.12 }}>
              <p className={cx("text-[15px] font-semibold leading-7", s.tone === "next" && "text-muted")}>{s.label}</p>
              {s.when && <p className="text-[13px] text-muted num">{s.when}</p>}
              {s.detail && <div className="mt-1 text-sm text-slate-ink/85">{s.detail}</div>}
              {s.children && <div className="mt-3">{s.children}</div>}
            </motion.div>
          </li>
        );
      })}
    </ol>
  );
}

/* ------------------------------ The week line ------------------------------ */

export type WeekItem = {
  id: string;
  title: string;
  course: string;
  color: string;
  at: string; // deadline, or received time for submitted work
  graceMinutes?: number;
  kind: "due" | "submitted" | "late" | "overdue" | "marked";
  note?: string;
  href: string;
};

const DAY = 86400000;

/** Fourteen days on one line: three behind you, eleven ahead, "now" marked, every deadline a station. */
const FLIP_AT = 0.82; // past this point a label would run off the right end of the line, so it opens leftwards

export function WeekLine({ items, now = Date.now() }: { items: WeekItem[]; now?: number }) {
  const reduce = useReducedMotion();
  const start = new Date(now - 3 * DAY); start.setHours(0, 0, 0, 0);
  const span = 14 * DAY;
  const pos = (t: number) => Math.max(0, Math.min(1, (t - start.getTime()) / span));
  const days = Array.from({ length: 14 }, (_, i) => new Date(start.getTime() + i * DAY));

  // stations in time order, each in the first lane where it doesn't collide with the previous label
  // overdue work never falls off the line: anything older than the window is pinned to its left edge
  const visible = items
    .map((it) => {
      const t = new Date(it.at).getTime();
      return it.kind === "overdue" && t < start.getTime()
        ? { ...it, t: start.getTime(), note: `overdue since ${new Date(t).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}` }
        : { ...it, t };
    })
    .filter((it) => it.t >= start.getTime() && it.t <= start.getTime() + span)
    .sort((a, b) => a.t - b.t);
  // Lanes are worked out from the stretch of line each label really covers. Measured at the line's narrowest
  // (880px, where a label takes the largest share), with labels near the right edge opening leftwards.
  const MIN_W = 880, LABEL = 156, NUDGE = 12, GAP = 8;
  const laneEnds = [-Infinity, -Infinity, -Infinity];
  const placed = visible.map((it) => {
    const p = pos(it.t);
    const flip = p > FLIP_AT, edge = p < 0.02;
    const from = edge ? p : flip ? p - (LABEL - NUDGE) / MIN_W : p - NUDGE / MIN_W;
    const to = from + LABEL / MIN_W;
    let lane = laneEnds.findIndex((end) => from > end);
    if (lane === -1) lane = laneEnds.indexOf(Math.min(...laneEnds));
    laneEnds[lane] = to + GAP / MIN_W;
    return { ...it, p, lane, flip, edge };
  });
  const nowP = pos(now);
  const lanes = Math.max(1, ...placed.map((x) => x.lane + 1));
  const height = 104 + lanes * 58;

  return (
    <div className="-mx-4 overflow-x-auto px-4 pb-2 sm:mx-0 sm:px-0" role="region" aria-label="Your next two weeks">
      <div className="relative min-w-[880px]" style={{ height }}>
        {/* days */}
        <div className="absolute inset-x-0 bottom-0 flex">
          {days.map((d) => {
            const weekend = d.getDay() === 0 || d.getDay() === 6;
            const today = d.toDateString() === new Date(now).toDateString();
            return (
              <div key={d.toISOString()} className={cx("flex-1 border-l border-line/70 pt-2 text-center text-[11px] leading-tight", weekend ? "text-muted/60" : "text-muted", today && "font-semibold text-slate-ink")}>
                <span className="block">{d.toLocaleDateString("en-IN", { weekday: "short" })}</span>
                <span className="block num">{d.getDate()}</span>
              </div>
            );
          })}
        </div>
        {/* the past is inked in, the future is dotted */}
        <div className="absolute inset-x-0" style={{ bottom: 40 }}>
          <motion.div aria-hidden className="absolute left-0 h-[3px] origin-left rounded-full bg-ink-600" style={{ width: `${nowP * 100}%` }}
            initial={reduce ? false : { scaleX: 0 }} animate={{ scaleX: 1 }} transition={{ duration: 0.7, ease: [0.3, 0.7, 0.2, 1] }} />
          <motion.div aria-hidden className="trail-dotted-x absolute h-[3px] origin-left" style={{ left: `${nowP * 100}%`, right: 0 }}
            initial={reduce ? false : { opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.6, duration: 0.4 }} />
        </div>
        {/* now */}
        <div className="absolute top-2 z-[2] -translate-x-1/2" style={{ left: `${nowP * 100}%`, bottom: 40 }}>
          <span className="absolute left-1/2 top-0 bottom-0 w-px -translate-x-1/2 bg-marigold-500/70" aria-hidden />
          <span className="relative -top-1 block rounded-full bg-marigold-500 px-2 py-0.5 text-[11px] font-bold text-ink-900 shadow-sm">now</span>
        </div>
        {/* stations */}
        {placed.map((it, i) => {
          const tone = it.kind === "overdue" ? "bg-missing border-missing" : it.kind === "late" ? "bg-late border-late"
            : it.kind === "marked" ? "bg-ontime border-ontime" : it.kind === "submitted" ? "bg-ink-600 border-ink-600" : "bg-surface border-ink-600";
          const graceW = it.graceMinutes ? (it.graceMinutes * 60000) / span : 0;
          const lift = 22 + it.lane * 58; // label's distance above the line
          const { flip, edge } = it; // near the right edge the label opens leftwards; pinned at the left edge it starts flush
          return (
            <div key={it.id} className="absolute z-[1]" style={{ left: `${it.p * 100}%`, bottom: 40, height: lift + 44 }}>
              <span aria-hidden className="absolute left-0 top-[44px] bottom-0 w-px bg-line" />
              {graceW > 0 && it.kind === "due" && (
                <span aria-hidden title={`${it.graceMinutes}-minute grace period`} className="absolute bottom-[-4px] h-[11px] rounded-r-full bg-marigold-400/50" style={{ left: 0, width: `max(6px, ${graceW * 880}px)` }} />
              )}
              <motion.span aria-hidden className={cx("absolute bottom-[-6px] left-0 flex size-[15px] -translate-x-1/2 items-center justify-center rounded-full border-[3px]", tone)}
                initial={reduce ? false : { scale: 0 }} animate={{ scale: 1 }} transition={{ type: "spring", stiffness: 500, damping: 22, delay: 0.5 + i * 0.06 }} />
              <motion.div className={cx("absolute top-0", flip ? "right-[-12px]" : edge ? "left-0" : "left-[-12px]")} initial={reduce ? false : { opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.55 + i * 0.06, duration: 0.3 }}>
                <Link to={it.href} className="group block w-[156px] rounded-lg border border-line bg-surface px-2.5 py-1.5 shadow-[0_1px_0_var(--color-line)] transition-colors hover:border-ink-400 focus-visible:outline-2 focus-visible:outline-ink-500">
                  <span className="flex items-center gap-1.5">
                    <span className="size-2 shrink-0 rounded-full" style={{ background: it.color }} />
                    <span className="truncate text-[12.5px] font-semibold group-hover:text-ink-600">{it.title}</span>
                  </span>
                  <span className={cx("mt-0.5 flex items-center gap-1 truncate text-[11px]",
                    it.kind === "overdue" ? "text-missing" : it.kind === "late" ? "text-late" : it.kind === "marked" ? "text-ontime" : "text-muted")}>
                    {(it.kind === "submitted" || it.kind === "marked") && <Check className="size-3" strokeWidth={3} />}
                    {it.kind === "overdue" && <Flag className="size-3" />}
                    {it.note}
                  </span>
                </Link>
              </motion.div>
            </div>
          );
        })}
        {placed.length === 0 && (
          <p className="absolute inset-x-0 top-20 text-center text-sm text-muted">Nothing due in these two weeks. New deadlines appear on this line as soon as they're set.</p>
        )}
      </div>
    </div>
  );
}

/** The same trail laid out across the page: for the top of a piece of work. Scrolls sideways on a phone. */
export function WorkLine({ stations, label }: { stations: Station[]; label: string }) {
  const reduce = useReducedMotion();
  const lastDone = stations.reduce((n, s, i) => (s.tone !== "next" ? i : n), -1);
  return (
    <section aria-label={label} className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
      <ol className="relative flex min-w-[640px] pt-1">
        {stations.map((s, i) => {
          const solid = i < lastDone;
          return (
            <li key={s.key} className="relative flex-1 pr-4 last:pr-0">
              {i < stations.length - 1 && (
                <motion.span aria-hidden className={cx("absolute left-[30px] right-0 top-[13px] h-0.5 origin-left", solid ? "bg-ink-600" : "trail-dotted-x")}
                  initial={reduce ? false : { scaleX: 0 }} animate={{ scaleX: 1 }} transition={{ duration: 0.4, delay: 0.1 + i * 0.12, ease: "easeOut" }} />
              )}
              <motion.span className={cx("relative z-[1] flex size-7 items-center justify-center rounded-full border-2 text-[11px] font-bold", DOT[s.tone])}
                initial={reduce ? false : { scale: 0.4, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ type: "spring", stiffness: 520, damping: 26, delay: i * 0.12 }}>
                {s.tone === "done" || s.tone === "good" ? <Check className="size-3.5" strokeWidth={3} /> : s.tone === "now" ? <span className="size-2 rounded-full bg-ink-900" /> : i + 1}
                {s.tone === "now" && !reduce && <span className="absolute inset-0 animate-ping rounded-full bg-marigold-400/60" />}
              </motion.span>
              <motion.div className="mt-2.5 pr-2" initial={reduce ? false : { opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.08 + i * 0.12 }}>
                <p className={cx("text-[14px] font-semibold leading-snug", s.tone === "next" && "text-muted", s.tone === "late" && "text-late", s.tone === "missing" && "text-missing")}>{s.label}</p>
                {s.when && <p className="text-[12px] text-muted num">{s.when}</p>}
                {s.detail && <div className="mt-0.5 text-[12px] text-slate-ink/80">{s.detail}</div>}
              </motion.div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
