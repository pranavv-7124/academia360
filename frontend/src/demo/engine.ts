/**
 * FairDeadline engine: a line-by-line TypeScript port of backend/app/services/fairdeadline.py
 * used by the in-browser demo. Same rules, same explanations.
 */

export type Policy = {
  max_marks: number; deadline: Date; timezone: string; grace_minutes: number; penalty_rate: number;
  penalty_mode: "absolute" | "percent"; unit: "day" | "hour"; day_counting: "calendar" | "working";
  rounding: "ceil" | "exact"; max_penalty: number | null; min_marks: number; hard_cutoff: Date | null;
  holidays: Set<string>; weekend_days: Set<number>; // 0=Mon … 6=Sun (Python weekday())
};

export type Evaluation = {
  status: "on_time" | "within_grace" | "late" | "rejected"; accepted: boolean; effective_deadline: Date;
  submitted_at: Date; late_seconds: number; elapsed_units: number; counted_units: number; penalty: number;
  exempt: boolean; explanation: string[];
};

export const q2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;
const fmtNum = (v: number) => { const x = q2(v); return Number.isInteger(x) ? String(x) : x.toFixed(2); };

function parts(d: Date, tz: string) {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit",
    minute: "2-digit", second: "2-digit", hour12: false }).formatToParts(d);
  const g = (t: string) => Number(p.find((x) => x.type === t)?.value);
  return { y: g("year"), mo: g("month"), d: g("day"), h: g("hour") % 24, mi: g("minute"), s: g("second") };
}

/** UTC instant whose wall-clock time in tz is the given fields. */
export function zoned(y: number, mo: number, d: number, h: number, mi: number, s: number, tz: string): Date {
  const target = Date.UTC(y, mo - 1, d, h, mi, s);
  let guess = target;
  for (let i = 0; i < 4; i++) {
    const w = parts(new Date(guess), tz);
    const diff = target - Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s);
    if (diff === 0) break;
    guess += diff;
  }
  return new Date(guess);
}

export function localDate(d: Date, tz: string) {
  const w = parts(d, tz);
  return `${w.y}-${String(w.mo).padStart(2, "0")}-${String(w.d).padStart(2, "0")}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function fmtLocal(d: Date, tz: string) {
  const w = parts(d, tz);
  const name = tz === "Asia/Kolkata" ? "IST" : new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "short" })
    .formatToParts(d).find((x) => x.type === "timeZoneName")?.value ?? tz;
  const h12 = w.h % 12 === 0 ? 12 : w.h % 12;
  return `${String(w.d).padStart(2, "0")} ${MONTHS[w.mo - 1]} ${w.y}, ${String(h12).padStart(2, "0")}:${String(w.mi).padStart(2, "0")} ${w.h < 12 ? "AM" : "PM"} ${name}`;
}

function fmtDuration(seconds: number) {
  const d = Math.floor(seconds / 86400); let rem = seconds % 86400;
  const h = Math.floor(rem / 3600); rem %= 3600;
  const m = Math.floor(rem / 60); const s = rem % 60;
  const out: string[] = [];
  if (d) out.push(`${d} day${d !== 1 ? "s" : ""}`);
  if (h) out.push(`${h} hour${h !== 1 ? "s" : ""}`);
  if (m) out.push(`${m} minute${m !== 1 ? "s" : ""}`);
  if (!out.length) out.push(`${s} second${s !== 1 ? "s" : ""}`);
  return out.join(" ");
}

export function validate(p: Policy) {
  if (p.max_marks <= 0) throw new Error("max_marks must be positive");
  if (p.grace_minutes < 0) throw new Error("grace_minutes cannot be negative");
  if (p.penalty_rate < 0) throw new Error("penalty_rate cannot be negative");
  if (p.penalty_mode === "percent" && p.penalty_rate > 100) throw new Error("percentage rate cannot exceed 100");
  if (p.max_penalty !== null && p.max_penalty < 0) throw new Error("max_penalty cannot be negative");
  if (!(p.min_marks >= 0 && p.min_marks <= p.max_marks)) throw new Error("min_marks must be between 0 and max_marks");
  if (p.unit === "hour" && p.day_counting === "working") throw new Error("working-day counting requires day units");
  if (p.rounding === "exact" && p.day_counting === "working") throw new Error("exact rounding is not available with working days");
  try { new Intl.DateTimeFormat("en", { timeZone: p.timezone }); } catch { throw new Error(`unknown timezone ${p.timezone}`); }
  if (p.hard_cutoff && p.hard_cutoff < p.deadline) throw new Error("hard cutoff must be at or after the deadline");
}

function dayUnits(p: Policy, deadline: Date, submitted: Date): [number, number] {
  const w = parts(deadline, p.timezone);
  let elapsed = 0, counted = 0;
  for (let k = 1; k <= 3660; k++) {
    const base = new Date(Date.UTC(w.y, w.mo - 1, w.d + k)); // calendar-safe day addition
    const end = zoned(base.getUTCFullYear(), base.getUTCMonth() + 1, base.getUTCDate(), w.h, w.mi, w.s, p.timezone);
    elapsed = k;
    const iso = base.toISOString().slice(0, 10);
    const weekday = (base.getUTCDay() + 6) % 7; // JS Sun=0 -> Python Mon=0
    const working = !p.weekend_days.has(weekday) && !p.holidays.has(iso);
    if (p.day_counting === "calendar" || working) counted++;
    if (submitted <= end) break;
  }
  return [elapsed, counted];
}

export function evaluate(p: Policy, submittedAt: Date, opts: { extended?: Date | null; exempt?: boolean; exemptReason?: string | null } = {}): Evaluation {
  validate(p);
  const submitted = submittedAt;
  let deadline = p.deadline;
  const notes: string[] = [];
  if (opts.extended && opts.extended > p.deadline) {
    deadline = opts.extended;
    notes.push(`An approved extension moved your deadline to ${fmtLocal(deadline, p.timezone)}.`);
  }
  let cutoff = p.hard_cutoff;
  if (cutoff && deadline > cutoff) cutoff = deadline;
  const exempt = !!opts.exempt;
  if (cutoff && submitted > cutoff) {
    notes.push(`Submissions closed at ${fmtLocal(cutoff, p.timezone)}; this one arrived after that.`);
    return { status: "rejected", accepted: false, effective_deadline: deadline, submitted_at: submitted,
      late_seconds: Math.floor((+submitted - +deadline) / 1000), elapsed_units: 0, counted_units: 0, penalty: 0, exempt, explanation: notes };
  }
  const late = Math.max(0, Math.ceil((+submitted - +deadline) / 1000));
  if (late === 0) {
    notes.push(`Submitted on time, before the deadline of ${fmtLocal(deadline, p.timezone)}.`);
    return { status: "on_time", accepted: true, effective_deadline: deadline, submitted_at: submitted, late_seconds: 0,
      elapsed_units: 0, counted_units: 0, penalty: 0, exempt, explanation: notes };
  }
  if (+submitted <= +deadline + p.grace_minutes * 60000) {
    notes.push(`Submitted ${fmtDuration(late)} after the deadline, inside the ${p.grace_minutes}-minute grace period. No penalty.`);
    return { status: "within_grace", accepted: true, effective_deadline: deadline, submitted_at: submitted, late_seconds: late,
      elapsed_units: 0, counted_units: 0, penalty: 0, exempt, explanation: notes };
  }
  notes.push(`Submitted ${fmtDuration(late)} after the deadline of ${fmtLocal(deadline, p.timezone)}.`);
  if (p.grace_minutes) notes.push(`That is beyond the ${p.grace_minutes}-minute grace period, so lateness counts from the deadline.`);
  let elapsed: number, counted: number, unitWord: string;
  if (p.unit === "hour") {
    elapsed = p.rounding === "exact" ? late / 3600 : Math.ceil(late / 3600);
    counted = elapsed; unitWord = "hour";
  } else {
    if (p.rounding === "exact") { elapsed = late / 86400; counted = elapsed; }
    else [elapsed, counted] = dayUnits(p, deadline, submitted);
    unitWord = p.day_counting === "working" ? "working day" : "day";
  }
  if (p.rounding === "ceil") notes.push(`Partial ${p.unit}s count as a full ${p.unit}: ${fmtNum(elapsed)} late ${p.unit}(s).`);
  else notes.push(`Lateness is prorated: ${fmtNum(elapsed)} ${p.unit}(s).`);
  if (p.day_counting === "working" && counted !== elapsed) notes.push(`Weekends and holidays are excluded: ${fmtNum(counted)} ${unitWord}(s) count.`);
  const perUnit = p.penalty_mode === "absolute" ? p.penalty_rate : (p.max_marks * p.penalty_rate) / 100;
  const raw = counted * perUnit;
  let penalty = raw;
  const rateText = p.penalty_mode === "absolute" ? `${fmtNum(p.penalty_rate)} mark(s)` : `${fmtNum(p.penalty_rate)}% of ${fmtNum(p.max_marks)} = ${fmtNum(perUnit)} mark(s)`;
  notes.push(`Penalty rate: ${rateText} per ${unitWord}. ${fmtNum(counted)} x ${fmtNum(perUnit)} = ${fmtNum(raw)}.`);
  if (p.max_penalty !== null && raw > p.max_penalty) { penalty = p.max_penalty; notes.push(`Capped at the maximum penalty of ${fmtNum(p.max_penalty)} mark(s).`); }
  penalty = q2(penalty);
  if (exempt) { notes.push(`Penalty waived by exemption${opts.exemptReason ? ": " + opts.exemptReason : ""}.`); penalty = 0; }
  return { status: "late", accepted: true, effective_deadline: deadline, submitted_at: submitted, late_seconds: late,
    elapsed_units: q2(elapsed), counted_units: q2(counted), penalty, exempt, explanation: notes };
}

export function finalMarks(p: Policy, awarded: number, ev: Evaluation): [number, string[]] {
  if (awarded < 0 || awarded > p.max_marks) throw new Error("awarded marks must be between 0 and max_marks");
  if (!ev.accepted) return [0, ["Submission was not accepted, so no marks are awarded."]];
  const notes: string[] = [];
  const floor = Math.min(awarded, p.min_marks);
  const result = Math.max(floor, awarded - ev.penalty);
  const applied = awarded - result;
  if (ev.penalty > 0) {
    notes.push(`Awarded ${fmtNum(awarded)} - penalty ${fmtNum(ev.penalty)}.`);
    if (applied < ev.penalty) notes.push(`Marks cannot drop below the floor of ${fmtNum(floor)}, so only ${fmtNum(applied)} was deducted.`);
  }
  notes.push(`Final: ${fmtNum(result)} / ${fmtNum(p.max_marks)}.`);
  return [q2(result), notes];
}
