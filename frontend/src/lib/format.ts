export function fmtDate(iso: string | null | undefined, tz = "Asia/Kolkata", withYear = false) {
  if (!iso) return "";
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: tz, weekday: "short", day: "numeric", month: "short", ...(withYear ? { year: "numeric" } : {}),
    hour: "numeric", minute: "2-digit",
  }).format(new Date(iso));
}

export function fmtDay(iso: string | null | undefined, tz = "Asia/Kolkata") {
  if (!iso) return "";
  return new Intl.DateTimeFormat("en-IN", { timeZone: tz, day: "numeric", month: "short" }).format(new Date(iso));
}

export function fmtExact(iso: string | null | undefined, tz = "Asia/Kolkata") {
  if (!iso) return "";
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: tz, day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit",
  }).format(new Date(iso));
}

export function relative(iso: string, now = Date.now()) {
  const diff = new Date(iso).getTime() - now;
  const abs = Math.abs(diff);
  const m = Math.round(abs / 60000);
  const h = Math.round(abs / 3600000);
  const d = Math.round(abs / 86400000);
  const s = m < 1 ? "less than a minute" : m < 60 ? `${m} min` : h < 48 ? `${h} hour${h === 1 ? "" : "s"}` : `${d} days`;
  return diff >= 0 ? `in ${s}` : `${s} ago`;
}

export function duration(seconds: number) {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const parts = [];
  if (d) parts.push(`${d}d`);
  if (h) parts.push(`${h}h`);
  if (m || !parts.length) parts.push(`${m}m`);
  return parts.join(" ");
}

export function bytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}

export function marks(n: number | null | undefined) {
  if (n === null || n === undefined) return "–";
  return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0$/, "");
}

/** Convert an ISO instant to the value of a <input type="datetime-local"> in a zone. */
export function toLocalInput(iso: string, tz: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(new Date(iso));
  const g = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  return `${g("year")}-${g("month")}-${g("day")}T${g("hour") === "24" ? "00" : g("hour")}:${g("minute")}`;
}

/** Interpret a datetime-local value as wall time in `tz` and return an ISO string with offset. */
export function fromLocalInput(value: string, tz: string) {
  if (!value) return null;
  const [d, t] = value.split("T");
  const [y, mo, da] = d.split("-").map(Number);
  const [h, mi] = t.split(":").map(Number);
  // iterate to find the UTC instant whose wall time in tz equals the input
  let guess = Date.UTC(y, mo - 1, da, h, mi);
  for (let i = 0; i < 3; i++) {
    const wall = toLocalInput(new Date(guess).toISOString(), tz);
    const [wd, wt] = wall.split("T");
    const [wy, wmo, wda] = wd.split("-").map(Number);
    const [wh, wmi] = wt.split(":").map(Number);
    const diff = Date.UTC(y, mo - 1, da, h, mi) - Date.UTC(wy, wmo - 1, wda, wh, wmi);
    if (diff === 0) break;
    guess += diff;
  }
  return new Date(guess).toISOString();
}

export const STATE_LABEL: Record<string, string> = {
  pending: "Not submitted", missing: "Missing", submitted: "Submitted", late: "Submitted late", graded: "Graded",
  released: "Marks released", rejected: "Rejected", not_open: "Opens later", on_time: "On time",
  within_grace: "In grace period",
};

export const TIMEZONES = ["Asia/Kolkata", "Asia/Dubai", "Asia/Singapore", "Europe/London", "America/New_York", "UTC"];
