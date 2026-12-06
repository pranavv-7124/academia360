import { useEffect, useState } from "react";
import { cx } from "./ui";

function useNow(intervalMs = 1000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

/** Large live countdown; turns marigold in the last 24 hours and shows overdue time after the deadline. */
export function Countdown({ deadline, graceMinutes = 0, size = "lg" }: { deadline: string; graceMinutes?: number; size?: "lg" | "sm" }) {
  const now = useNow(1000);
  const end = new Date(deadline).getTime();
  const diff = end - now;
  const abs = Math.abs(diff);
  const d = Math.floor(abs / 86400000);
  const h = Math.floor((abs % 86400000) / 3600000);
  const m = Math.floor((abs % 3600000) / 60000);
  const s = Math.floor((abs % 60000) / 1000);
  const inGrace = diff < 0 && -diff <= graceMinutes * 60000;
  const urgent = diff > 0 && diff < 86400000;
  const over = diff < 0 && !inGrace;
  const units = d > 0 ? [[d, "d"], [h, "h"], [m, "m"]] : [[h, "h"], [m, "m"], [s, "s"]];

  if (size === "sm") {
    return (
      <span className={cx("num font-medium", over ? "text-missing" : urgent || inGrace ? "text-marigold-700" : "text-slate-ink")}>
        {over ? "Overdue " : ""}{units.map(([v, u]) => `${v}${u}`).join(" ")}{inGrace ? " (grace)" : ""}
      </span>
    );
  }
  return (
    <div aria-live="polite" aria-atomic>
      <div className="flex items-baseline gap-3">
        {units.map(([v, u]) => (
          <span key={u as string} className="flex items-baseline">
            <span className={cx("num text-5xl font-bold tracking-tighter sm:text-6xl",
              over ? "text-missing" : urgent || inGrace ? "text-marigold-500" : "text-white")}>{String(v).padStart(2, "0")}</span>
            <span className="ml-1 text-lg font-medium text-ink-300">{u}</span>
          </span>
        ))}
      </div>
      <p className="mt-1 text-sm text-ink-200">
        {over ? "past the deadline" : inGrace ? "past the deadline, still inside the grace period" : "left until the deadline"}
      </p>
    </div>
  );
}

export { useNow };
