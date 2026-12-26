/**
 * In-browser port of the ACADEMIA 360 FastAPI backend, used only by the demo build.
 * Same endpoints, rules and messages; data lives in this browser (localStorage).
 */
import seed from "./seed.json";
import { evaluate, finalMarks, fmtLocal, q2, validate, type Evaluation, type Policy } from "./engine";
import { hmac, sha256 } from "./sha256";
import { pdfDocument, xlsxWorkbook, zipFiles } from "./writers";

type Row = Record<string, any>;
type State = { v: number; tables: Record<string, Row[]>; files: Record<string, string>; secret: string };
const KEY = "a360.demo.v1";
const DEMO_PASSWORD = "demo1234";
let S: State;

class Http extends Error { constructor(public status: number, msg: string, public data?: unknown) { super(msg); } }
const err = (status: number, msg: string, data?: unknown): never => { throw new Http(status, msg, data); };

/* ---------------- storage ---------------- */
const b64 = {
  enc(u: Uint8Array) { let s = ""; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); },
  dec(s: string) { const bin = atob(s); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; },
};
const uid = () => crypto.randomUUID().replace(/-/g, "");
const now = () => new Date();
const iso = (d: Date) => d.toISOString();
const D = (s: string | null | undefined) => (s ? new Date(s) : null) as Date;
const T = (name: string) => S.tables[name];
const get = (name: string, id: string | null | undefined) => (id ? T(name).find((r) => r.id === id) : undefined);

function fresh(): State {
  const data = JSON.parse(JSON.stringify(seed)) as { seeded_at: string; tables: Record<string, Row[]>; files: Record<string, string> };
  // Shift every timestamp so the demo is always "today": upcoming deadlines stay upcoming.
  // whole days, so an 11:59 PM deadline stays 11:59 PM
  const shift = Math.round((Date.now() - new Date(data.seeded_at).getTime()) / 86400000) * 86400000;
  const dt = /^(created_at|updated_at|deadline|opens_at|hard_cutoff|received_at|requested_deadline|granted_deadline|decided_at|released_at|resolved_at|at|verified_at|cgpa_updated_at|expires_at|used_at|ended_at|read_at)$/;
  for (const rows of Object.values(data.tables)) for (const r of rows) for (const k of Object.keys(r))
    if (dt.test(k) && typeof r[k] === "string") r[k] = new Date(new Date(r[k]).getTime() + shift).toISOString();
  const st: State = { v: 7, tables: data.tables, files: data.files, secret: uid() + uid() };
  S = st;
  for (const s of T("submissions")) s.signature = sign(s);
  // rebuild the hash chain over the shifted timestamps
  let prev = GENESIS;
  for (const e of T("audit_log").sort((a, b) => a.seq - b.seq)) { e.prev_hash = prev; e.hash = digestEntry(prev, e); prev = e.hash; }
  return st;
}

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) { const st = JSON.parse(raw); if (st.v === 7) { S = st; return; } }
  } catch { /* storage unavailable or corrupt */ }
  S = fresh();
  persist();
}
let warned = false;
function persist() {
  try { localStorage.setItem(KEY, JSON.stringify(S)); }
  catch { if (!warned) { warned = true; console.warn("Demo storage is full or unavailable; changes stay until you reload."); } }
}
export function resetDemo() { try { localStorage.removeItem(KEY); } catch { /* ignore */ } S = fresh(); persist(); }

/* ---------------- audit ledger ---------------- */
const GENESIS = "0".repeat(64);
function stable(v: any): string {
  if (v === null || v === undefined) return "null";
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(",")}}`;
  return JSON.stringify(v);
}
function digestEntry(prev: string, e: Row) { return sha256(stable([prev, e.at, e.actor_id ?? null, e.action, e.entity, e.entity_id, e.data ?? {}])); }
function audit(action: string, entity: string, entity_id: string, actor_id: string | null, data: Row = {}, workspace_id: string | null = null) {
  const log = T("audit_log");
  const last = log.reduce((m, e) => (e.seq > (m?.seq ?? 0) ? e : m), null as Row | null);
  const e: Row = { seq: (last?.seq ?? 0) + 1, at: iso(now()), workspace_id, actor_id, action, entity, entity_id,
    data: JSON.parse(JSON.stringify(data, (_, v) => (v instanceof Date ? v.toISOString() : v === undefined ? null : v))) };
  e.prev_hash = last?.hash ?? GENESIS;
  e.hash = digestEntry(e.prev_hash, e);
  log.push(e);
}
function verifyChain() {
  let prev = GENESIS, n = 0;
  for (const e of [...T("audit_log")].sort((a, b) => a.seq - b.seq)) {
    if (e.prev_hash !== prev || e.hash !== digestEntry(prev, e)) return { valid: false, broken_at: e.seq, checked: n };
    prev = e.hash; n++;
  }
  return { valid: true, checked: n, head: prev };
}

function notify(ids: string[], kind: string, title: string, body = "", link: string | null = null) {
  for (const u of new Set(ids.filter(Boolean))) T("notifications").push({ id: uid(), user_id: u, kind, title, body, link, read: false, created_at: iso(now()) });
}

/* ---------------- auth & membership ---------------- */
function currentUser(headers: Headers): Row {
  const t = headers.get("Authorization")?.replace("Bearer ", "") || "";
  const u = t.startsWith("demo.") ? get("users", t.slice(5)) : undefined;
  if (!u) err(401, "Not signed in");
  if (!u!.is_active) err(401, "Account not found or suspended");
  return u!;
}
const UNVERIFIED_OK = ["/api/auth/me", "/api/auth/verification", "/api/users/"];
const classRole = (classId: string, userId: string) => T("class_members").find((m) => m.class_id === classId && m.user_id === userId)?.role ?? null;
function requireMember(classId: string, u: Row) { const r = classRole(classId, u.id); if (!r) err(404, "Class not found"); return r as string; }
function requireStaff(classId: string, u: Row) { const r = requireMember(classId, u); if (r !== "teacher" && r !== "ta") err(403, "Only class staff can do this"); return r; }
const studentsOf = (classId: string) => T("class_members").filter((m) => m.class_id === classId && m.role === "student")
  .map((m) => get("users", m.user_id)!).sort((a, b) => a.name.localeCompare(b.name));
const studentIds = (classId: string) => T("class_members").filter((m) => m.class_id === classId && m.role === "student").map((m) => m.user_id);
const staffIds = (classId: string) => T("class_members").filter((m) => m.class_id === classId && m.role !== "student").map((m) => m.user_id);

/* ---------------- assess ---------------- */
function policyFor(a: Row): Policy {
  const cls = get("classes", a.class_id)!;
  const ws = get("workspaces", cls.workspace_id)!;
  return {
    max_marks: a.max_marks, deadline: D(a.deadline), timezone: a.timezone, grace_minutes: a.grace_minutes, penalty_rate: a.penalty_rate,
    penalty_mode: a.penalty_mode, unit: a.penalty_unit, day_counting: a.day_counting, rounding: a.rounding, max_penalty: a.max_penalty ?? null,
    min_marks: a.min_marks, hard_cutoff: D(a.hard_cutoff), holidays: new Set(T("holidays").filter((h) => h.workspace_id === ws.id).map((h) => h.day)),
    weekend_days: new Set(ws.weekend_days || []),
  };
}
function adjustments(aid: string, sid: string) {
  const rows = T("extensions").filter((e) => e.assignment_id === aid && e.student_id === sid && e.status === "approved");
  const ds = rows.filter((r) => r.kind === "extension" && r.granted_deadline).map((r) => D(r.granted_deadline));
  return { ext: ds.length ? new Date(Math.max(...ds.map(Number))) : null, exemption: rows.find((r) => r.kind === "exemption") ?? null };
}
function evalSub(a: Row, receivedAt: Date, sid: string, pol = policyFor(a)) {
  const { ext, exemption } = adjustments(a.id, sid);
  return evaluate(pol, receivedAt, { extended: ext, exempt: !!exemption, exemptReason: exemption?.reason });
}
const subsFor = (aid: string, sid: string) => T("submissions").filter((s) => s.assignment_id === aid && s.student_id === sid).sort((x, y) => x.version - y.version);
const gradeFor = (aid: string, sid: string) => T("grades").find((g) => g.assignment_id === aid && g.student_id === sid);

type Assessment = { student: Row; state: string; submission: Row | null; versions: number; evaluation: Evaluation | null; grade: Row | null;
  penalty: number; final: number | null; explanation: string[]; effective_deadline: Date };

function assess(a: Row, student: Row, pol = policyFor(a)): Assessment {
  const subs = subsFor(a.id, student.id);
  const accepted = subs.map((s) => [s, evalSub(a, D(s.received_at), student.id, pol)] as const).filter(([, e]) => e.accepted);
  let pick: readonly [Row, Evaluation] | null = accepted.length ? accepted[accepted.length - 1] : null;
  if (pick && a.graded_version === "latest_on_time") {
    const ot = accepted.filter(([, e]) => e.status === "on_time" || e.status === "within_grace");
    if (ot.length) pick = ot[ot.length - 1];
  }
  const [sub, ev] = pick ?? [null, null];
  const grade = gradeFor(a.id, student.id) ?? null;
  const { ext } = adjustments(a.id, student.id);
  const eff = ext && ext > D(a.deadline) ? ext : D(a.deadline);
  const explanation = ev ? [...ev.explanation] : [];
  let penalty = ev ? ev.penalty : 0;
  let final: number | null = null;
  if (grade && ev) {
    let used = ev;
    if (grade.penalty_override !== null && grade.penalty_override !== undefined) {
      used = { ...ev, penalty: grade.penalty_override };
      explanation.push(`Teacher set the penalty to ${grade.penalty_override}: ${grade.override_reason}.`);
    }
    penalty = used.penalty;
    const [f, notes] = finalMarks(pol, grade.awarded, used);
    final = f; explanation.push(...notes);
  } else if (grade && !ev) { final = grade.awarded; explanation.push("Graded by your teacher without an online submission."); }
  let state: string;
  const t = now();
  if (!sub) {
    state = subs.length ? "rejected" : a.opens_at && t < D(a.opens_at) ? "not_open" : t > eff ? "missing" : "pending";
    if (grade) state = grade.status === "released" ? "released" : "graded";
  } else if (grade) state = grade.status === "released" ? "released" : "graded";
  else state = ev!.status === "late" ? "late" : "submitted";
  return { student, state, submission: sub, versions: subs.length, evaluation: ev, grade, penalty, final, explanation, effective_deadline: eff };
}

/* ---------------- serializers ---------------- */
const userOut = (u: Row) => ({ id: u.id, name: u.name, email: u.email, role: u.role, roll_number: u.roll_number, has_photo: !!u.photo_path });
const classOut = (c: Row, role: string | null, extra: Row = {}) => ({ id: c.id, name: c.name, subject_code: c.subject_code, section: c.section,
  term: c.term, description: c.description, join_code: role === "teacher" || role === "ta" ? c.join_code : null, color: c.color, archived: c.archived, role, ...extra });
const criteriaOf = (aid: string) => T("rubric_criteria").filter((c) => c.assignment_id === aid).sort((x, y) => x.position - y.position);
const assignmentOut = (a: Row, extra: Row = {}, staff = false) => ({
  id: a.id, class_id: a.class_id, title: a.title, description: a.description, kind: a.kind, max_marks: a.max_marks, opens_at: a.opens_at,
  deadline: a.deadline, timezone: a.timezone, status: a.status, topic: a.topic ?? null, created_at: a.created_at,
  policy: { grace_minutes: a.grace_minutes, penalty_rate: a.penalty_rate, penalty_mode: a.penalty_mode, penalty_unit: a.penalty_unit,
    day_counting: a.day_counting, rounding: a.rounding, max_penalty: a.max_penalty ?? null, min_marks: a.min_marks, hard_cutoff: a.hard_cutoff },
  allowed_types: a.allowed_types, max_file_mb: a.max_file_mb, max_versions: a.max_versions, graded_version: a.graded_version,
  marking_style: a.marking_style || "moderate",
  criteria: criteriaOf(a.id).map((c) => ({ id: c.id, title: c.title, description: c.description, max_marks: c.max_marks, ...(staff ? { model_answer: c.model_answer || "" } : {}) })), ...extra,
});
const submissionOut = (s: Row, ev?: Evaluation | null) => ({ id: s.id, version: s.version, filename: s.filename, size_bytes: s.size_bytes,
  content_type: s.content_type, sha256: s.sha256, received_at: s.received_at, receipt_id: s.receipt_id, status_at_receipt: s.status_at_receipt,
  note: s.note, page_count: s.page_count, word_count: s.word_count, current_status: ev ? ev.status : null });
function assessmentOut(r: Assessment, detail = true) {
  const g = r.grade, ev = r.evaluation;
  const hide = !!g && g.status !== "released" && !detail;
  return {
    student: userOut(r.student),
    state: hide && r.submission ? (ev?.status === "late" ? "late" : "submitted") : r.state,
    versions: r.versions, submission: r.submission ? submissionOut(r.submission, ev) : null,
    evaluation: ev ? { status: ev.status, late_seconds: ev.late_seconds, elapsed_units: ev.elapsed_units, counted_units: ev.counted_units, penalty: ev.penalty, exempt: ev.exempt } : null,
    effective_deadline: iso(r.effective_deadline), penalty: r.penalty,
    grade: !g || hide ? null : { awarded: g.awarded, feedback: g.feedback, criteria_scores: g.criteria_scores, status: g.status, released_at: g.released_at,
      penalty_override: g.penalty_override ?? null, override_reason: g.override_reason, ai_assisted: !!g.ai_assisted },
    final: hide ? null : r.final, explanation: hide ? (ev ? [...ev.explanation] : []) : r.explanation,
  };
}

/* ---------------- files ---------------- */
const DEFAULT_TYPES = ["pdf", "docx", "pptx", "xlsx", "zip", "txt", "md", "py", "java", "c", "cpp", "js", "ts", "sql", "ipynb", "png", "jpg", "jpeg", "mp4"];
const TEXT_TYPES = new Set(["txt", "md", "py", "java", "c", "cpp", "h", "js", "ts", "sql", "csv", "html", "css", "ipynb", "json", "r", "go", "rs"]);
const MIME: Row = { pdf: "application/pdf", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", zip: "application/zip",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", mp4: "video/mp4" };
const startsWith = (b: Uint8Array, sig: number[], at = 0) => sig.every((x, i) => b[at + i] === x);
function indexOfBytes(b: Uint8Array, sig: number[], from = 0) { outer: for (let i = from; i <= b.length - sig.length; i++) { for (let j = 0; j < sig.length; j++) if (b[i + j] !== sig[j]) continue outer; return i; } return -1; }
const ascii = (s: string) => Array.from(s, (ch) => ch.charCodeAt(0));
const includesAscii = (b: Uint8Array, needle: string) => indexOfBytes(b, ascii(needle)) >= 0;

function inspect(data: Uint8Array, filename: string, allowed: string[], maxMb: number) {
  const ext = (filename.split(".").pop() || "").toLowerCase();
  const ok = (allowed?.length ? allowed : DEFAULT_TYPES).map((x) => x.toLowerCase());
  if (!filename.includes(".")) err(422, "The file has no extension, so its type cannot be checked.");
  if (!ok.includes(ext)) err(422, `.${ext} files are not accepted for this assignment. Allowed: ${ok.map((x) => "." + x).join(", ")}.`);
  if (data.length === 0) err(422, "The file is empty (0 bytes).");
  if (data.length > maxMb * 1048576) err(422, `The file is ${(data.length / 1048576).toFixed(1)} MB; the limit is ${maxMb} MB.`);
  let pages: number | null = null, text: string | null = null;
  if (ext === "pdf") {
    if (!startsWith(data, ascii("%PDF"))) err(422, "This file is named .pdf but is not a PDF.");
    const body = new TextDecoder("latin1").decode(data);
    if (!body.trimEnd().endsWith("%%EOF") && !body.slice(-2048).includes("%%EOF")) err(422, "The PDF appears to be corrupted and cannot be opened.");
    if (/\/Encrypt\s/.test(body)) err(422, "The PDF is password-protected. Remove the password and upload again.");
    pages = (body.match(/\/Type\s*\/Page(?!s)/g) || []).length || null;
  } else if (["docx", "pptx", "xlsx", "zip"].includes(ext)) {
    if (!startsWith(data, [0x50, 0x4b, 0x03, 0x04])) err(422, `This file is named .${ext} but its contents do not match.`);
    if (indexOfBytes(data, [0x50, 0x4b, 0x05, 0x06], Math.max(0, data.length - 65557)) < 0) err(422, `The .${ext} file is corrupted and cannot be opened.`);
    const marker: Row = { docx: "word/document.xml", pptx: "ppt/presentation.xml", xlsx: "xl/workbook.xml" };
    if (marker[ext] && !includesAscii(data, marker[ext])) err(422, `This is not a valid .${ext} file.`);
  } else if (ext === "png") { if (!startsWith(data, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) err(422, "This file is named .png but is not a PNG image."); }
  else if (ext === "jpg" || ext === "jpeg") { if (!startsWith(data, [0xff, 0xd8, 0xff])) err(422, "This file is named .jpg but is not a JPEG image."); }
  else if (ext === "mp4") { if (!startsWith(data, ascii("ftyp"), 4)) err(422, "This file is named .mp4 but is not an MP4 video."); }
  else if (TEXT_TYPES.has(ext)) {
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(data); } catch { err(422, "The file is not valid UTF-8 text."); }
    if (!text!.trim()) err(422, "The file contains only whitespace.");
  }
  const words = text ? (text.match(/\w+/g) || []).length : ext === "pdf" || ext === "docx" ? 0 : null;
  return { ext, content_type: MIME[ext] || (TEXT_TYPES.has(ext) ? "text/plain" : "application/octet-stream"), sha: sha256(data), size: data.length,
    pages, text: text ? text.slice(0, 500000) : null, words };
}
const safeName = (n: string) => (n.split(/[\\/]/).pop() || "file").replace(/[^A-Za-z0-9._ -]+/g, "_").replace(/^[ .]+|[ .]+$/g, "").slice(0, 150) || "file";
const ALPH = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const rand = (n: number) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (x) => ALPH[x % ALPH.length]).join("");
const newReceipt = () => { const r = rand(12); return `A360-${r.slice(0, 4)}-${r.slice(4, 8)}-${r.slice(8)}`; };
const sign = (s: Row) => hmac(S.secret, [s.receipt_id, s.sha256, s.received_at, s.student_id, s.assignment_id, String(s.version)].join("|"));

/* ---------------- analytics / similarity / copilot ---------------- */
function riskFor(recs: [Row, Assessment][], t: Date) {
  const due = recs.filter(([, r]) => r.effective_deadline <= t || r.submission);
  const reasons: string[] = []; let score = 0;
  if (!due.length) return { level: "none", score: 0, reasons };
  const missing = due.filter(([, r]) => r.state === "missing").map(([a]) => a);
  const late = due.filter(([, r]) => r.evaluation?.status === "late");
  const pcts = due.filter(([, r]) => r.final !== null && r.grade?.status === "released").map(([a, r]) => (r.final! / a.max_marks) * 100);
  if (missing.length) { score += 25 * missing.length; reasons.push(`${missing.length} missing assignment(s): ${missing.slice(0, 3).map((a) => a.title).join(", ")}`); }
  const recent = due.slice(-3);
  if (recent.length >= 2 && recent.filter(([, r]) => r.state === "missing" || r.evaluation?.status === "late").length >= 2) { score += 15; reasons.push("2 or more of the last 3 assignments were late or missing"); }
  if (late.length && late.length / due.length >= 0.5) { score += 20; reasons.push(`Late on ${late.length} of ${due.length} assignments`); }
  if (pcts.length) {
    const avg = pcts.reduce((s, x) => s + x, 0) / pcts.length;
    if (avg < 40) { score += 45; reasons.push(`Average score ${avg.toFixed(0)}% is below 40%`); }
    else if (avg < 55) { score += 20; reasons.push(`Average score ${avg.toFixed(0)}% is below 55%`); }
    if (pcts.length >= 3 && pcts[pcts.length - 1] < pcts[pcts.length - 3] - 15) { score += 20; reasons.push(`Scores dropped from ${pcts[pcts.length - 3].toFixed(0)}% to ${pcts[pcts.length - 1].toFixed(0)}% over the last three`); }
  }
  return { level: score >= 45 ? "high" : score >= 20 ? "medium" : "low", score: Math.min(score, 100), reasons };
}
function classAnalytics(classId: string) {
  const t = now();
  const as = T("assignments").filter((a) => a.class_id === classId && a.status !== "draft").sort((x, y) => +D(x.deadline) - +D(y.deadline));
  const st = studentsOf(classId);
  const m = new Map<string, Assessment>();
  for (const a of as) { const p = policyFor(a); for (const s of st) m.set(a.id + s.id, assess(a, s, p)); }
  const per = as.map((a) => {
    const rows = st.map((s) => m.get(a.id + s.id)!);
    const sub = rows.filter((r) => r.submission); const ot = sub.filter((r) => r.evaluation!.status !== "late");
    const graded = rows.filter((r) => r.final !== null);
    const avg = graded.length ? (graded.reduce((s, r) => s + r.final!, 0) / graded.length / a.max_marks) * 100 : null;
    const dist = [0, 0, 0, 0, 0];
    for (const r of graded) dist[Math.min(Math.floor(((r.final! / a.max_marks) * 100) / 20), 4)]++;
    return { id: a.id, title: a.title, deadline: a.deadline, max_marks: a.max_marks, students: rows.length, submitted: sub.length, on_time: ot.length,
      late: sub.length - ot.length, missing: rows.filter((r) => r.state === "missing").length, graded: graded.length,
      avg_pct: avg === null ? null : Math.round(avg * 10) / 10, distribution: dist, past_deadline: D(a.deadline) <= t };
  });
  const students = st.map((s) => {
    const recs = as.map((a) => [a, m.get(a.id + s.id)!] as [Row, Assessment]);
    const due = recs.filter(([a, r]) => D(a.deadline) <= t || r.submission);
    const sub = due.filter(([, r]) => r.submission); const ot = sub.filter(([, r]) => r.evaluation!.status !== "late");
    const gr = recs.filter(([, r]) => r.final !== null);
    const avg = gr.length ? (gr.reduce((x, [a, r]) => x + r.final! / a.max_marks, 0) / gr.length) * 100 : null;
    return { student: { id: s.id, name: s.name, roll_number: s.roll_number, email: s.email },
      completion_pct: due.length ? Math.round((sub.length / due.length) * 100) : null, on_time_pct: sub.length ? Math.round((ot.length / sub.length) * 100) : null,
      avg_pct: avg === null ? null : Math.round(avg * 10) / 10, missing: due.filter(([, r]) => r.state === "missing").length, risk: riskFor(recs, t) };
  });
  const past = per.filter((p) => p.past_deadline);
  const tdue = past.reduce((s, p) => s + p.students, 0), tsub = past.reduce((s, p) => s + p.submitted, 0);
  const allSub = per.reduce((s, p) => s + p.submitted, 0);
  return { assignments: per, students, summary: { students: st.length, assignments: as.length,
    submission_rate: tdue ? Math.round((tsub / tdue) * 1000) / 10 : null,
    on_time_rate: allSub ? Math.round((per.reduce((s, p) => s + p.on_time, 0) / allSub) * 1000) / 10 : null,
    at_risk: students.filter((p) => p.risk.level === "high" || p.risk.level === "medium").length,
    to_grade: per.reduce((s, p) => s + Math.max(0, p.submitted - p.graded), 0) } };
}
const norm = (t: string) => t.toLowerCase().replace(/#.*|\/\/.*/g, " ").match(/[a-z0-9_]+/g) || [];
const shingles = (w: string[], k = 5) => w.length < k ? new Set(w.length ? [w.join(" ")] : []) : new Set(w.slice(0, w.length - k + 1).map((_, i) => w.slice(i, i + k).join(" ")));
function similarity(items: Row[], th: number) {
  const prep: Row[] = items.map((it) => { const w = norm(it.text || ""); return { ...it, w, sh: shingles(w) }; });
  const pairs: Row[] = [];
  for (let i = 0; i < prep.length; i++) for (let j = i + 1; j < prep.length; j++) {
    const a = prep[i], b = prep[j];
    const identical = a.sha256 === b.sha256;
    let inter = 0; for (const x of a.sh) if (b.sh.has(x)) inter++;
    const uni = a.sh.size + b.sh.size - inter;
    const score = identical ? 1 : a.sh.size && b.sh.size ? inter / uni : 0;
    if (score < th) continue;
    const runs: string[][] = []; let start = -1, last = -1;
    for (let k = 0; k <= a.w.length - 5; k++) {
      if (b.sh.has(a.w.slice(k, k + 5).join(" "))) { if (start < 0) start = k; last = k; }
      else if (start >= 0) { runs.push(a.w.slice(start, last + 5)); start = -1; }
    }
    if (start >= 0) runs.push(a.w.slice(start, last + 5));
    runs.sort((x, y) => y.length - x.length);
    pairs.push({ a: { student_id: a.student_id, name: a.name }, b: { student_id: b.student_id, name: b.name }, score: Math.round(score * 1000) / 1000,
      identical_file: identical, evidence: identical ? [] : runs.slice(0, 3).map((r) => r.slice(0, 40).join(" ") + (r.length > 40 ? " …" : "")),
      note: identical ? "Byte-for-byte identical files." : score >= 0.95 ? "Near-identical text; check for a shared template or starter code." : "Substantial overlapping passages." });
  }
  return pairs.sort((x, y) => y.score - x.score);
}
const fmtShort = (d: Date, tz: string) => new Intl.DateTimeFormat("en-IN", { timeZone: tz, weekday: "short", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: true }).format(d);
function copilot(u: Row, question: string) {
  const q = question.toLowerCase().trim();
  const mem = T("class_members").filter((m) => m.user_id === u.id);
  const cids = mem.map((m) => m.class_id), staff = mem.filter((m) => m.role !== "student").map((m) => m.class_id);
  const as = T("assignments").filter((a) => cids.includes(a.class_id) && a.status !== "draft").sort((x, y) => +D(x.deadline) - +D(y.deadline));
  const t = now();
  let target: Row | null = null, best = 0;
  for (const a of as) { const sc = (a.title.toLowerCase().match(/[a-z0-9]+/g) || []).filter((w: string) => w.length > 2 && q.includes(w)).length; if (sc > best) { best = sc; target = a; } }
  const studs = (a: Row) => studentsOf(a.class_id);
  if (staff.length && /(haven'?t|not|missing|who).*(submit)/.test(q)) {
    const pool = as.filter((a) => staff.includes(a.class_id));
    const a = target && staff.includes(target.class_id) ? target : [...pool].reverse().find((x) => D(x.deadline) < t) ?? pool[pool.length - 1];
    if (!a) return { answer: "You have no assignments yet.", items: [] };
    const p = policyFor(a); const st = studs(a); const miss = st.filter((s) => !assess(a, s, p).submission);
    return { answer: `${miss.length} of ${st.length} students have not submitted "${a.title}".`, items: miss.map((s) => s.name + (s.roll_number ? ` (${s.roll_number})` : "")), link: `/assignments/${a.id}` };
  }
  if (staff.length && /(awaiting|need|pending|left).*(grad|evaluat|mark)|ungraded/.test(q)) {
    const items = as.filter((a) => staff.includes(a.class_id)).map((a) => { const p = policyFor(a); const n = studs(a).filter((s) => { const r = assess(a, s, p); return r.submission && !r.grade; }).length; return n ? `${a.title}: ${n} to grade` : ""; }).filter(Boolean);
    return { answer: items.length ? "Here is what is waiting for evaluation." : "Nothing is waiting for evaluation.", items };
  }
  if (staff.length && /late/.test(q) && /report|list|who/.test(q)) {
    const pool = target && staff.includes(target.class_id) ? [target] : as.filter((a) => staff.includes(a.class_id));
    const items: string[] = [];
    for (const a of pool) { const p = policyFor(a); for (const s of studs(a)) { const r = assess(a, s, p); if (r.evaluation?.status === "late") items.push(`${s.name} — ${a.title}: penalty ${r.penalty}`); } }
    return { answer: `${items.length} late submission(s).`, items };
  }
  if (/next|upcoming|due|deadline/.test(q)) {
    const up = as.filter((a) => !staff.includes(a.class_id)).map((a) => [assess(a, u), a] as const).filter(([r]) => r.state === "pending" && r.effective_deadline > t)
      .sort(([x], [y]) => +x.effective_deadline - +y.effective_deadline);
    if (!up.length) return { answer: "You have no pending deadlines. Nice.", items: [] };
    const [r, a] = up[0];
    return { answer: `Your next deadline is "${a.title}" on ${fmtShort(r.effective_deadline, a.timezone)}.`, items: up.slice(0, 5).map(([rr, x]) => `${x.title} — ${fmtShort(rr.effective_deadline, x.timezone)}`), link: `/assignments/${a.id}` };
  }
  const pool = as.filter((a) => !staff.includes(a.class_id));
  const marksQ = /why|deduct|penalt|lost|marks|grade|score|feedback|got/.test(q);
  if (!target && pool.length) {
    if (marksQ) { const rel = pool.filter((a) => gradeFor(a.id, u.id)?.status === "released"); if (rel.length) target = rel[rel.length - 1]; }
    if (!target) { const past = pool.filter((a) => D(a.deadline) <= t); target = past.length ? past[past.length - 1] : pool[0]; }
  }
  if (target && !staff.includes(target.class_id)) {
    const r = assess(target, u);
    if (/submit|upload|receiv/.test(q)) {
      if (r.submission) { const s = r.submission; return { answer: `Yes. "${target.title}" was received on ${fmtShort(D(s.received_at), target.timezone)} (version ${s.version}, receipt ${s.receipt_id}).`, items: [`File: ${s.filename}`, `SHA-256: ${s.sha256.slice(0, 16)}…`], link: `/assignments/${target.id}` }; }
      return { answer: `No submission found for "${target.title}" yet.`, items: [], link: `/assignments/${target.id}` };
    }
    if (marksQ) {
      if (!r.grade || r.grade.status !== "released") return { answer: `"${target.title}" has not been graded and released yet.`, items: [...(r.evaluation ? [`Penalty if graded now: ${r.penalty}`] : []), ...r.explanation.slice(0, 3)], link: `/assignments/${target.id}` };
      return { answer: `You received ${r.final} / ${target.max_marks} for "${target.title}" (awarded ${r.grade.awarded}, penalty ${r.penalty}).`, items: [...r.explanation, ...(r.grade.feedback ? [`Teacher feedback: ${r.grade.feedback}`] : [])], link: `/assignments/${target.id}` };
    }
  }
  return { answer: "I can answer questions about your submissions, deadlines, penalties and marks.",
    items: ["Did my assignment get submitted?", "What is my next deadline?", "Why did I lose marks?", ...(staff.length ? ["Who hasn't submitted?", "What is awaiting grading?", "Late submission report"] : [])] };
}

/* ---------------- GradeSense via the viewer's Claude ---------------- */
let samplerP: Promise<any> | null = null;
function sampler(): Promise<any> {
  const host = (window as any).claude;
  if (!host?.use) return Promise.resolve(null);
  samplerP ??= host.use("sample").catch(() => null);
  return samplerP!;
}
function aiCriteria(a: Row) {
  const crit = criteriaOf(a.id);
  return crit.length ? crit.map((c) => ({ id: c.id, title: c.title, description: c.description || "", max_marks: c.max_marks, model_answer: c.model_answer || "" }))
    : [{ id: "overall", title: "Overall quality", description: "Correctness, completeness, reasoning and presentation as asked in the instructions.", max_marks: a.max_marks }];
}
const STYLES: Row = {
  lenient: "Mark generously but honestly, like a supportive examiner. Give credit for every correct idea, even when it is informal, brief or only partly developed. When an answer can be read two ways, take the reading that favours the student. Never deduct for spelling, grammar, handwriting or presentation unless the rubric asks for it.",
  moderate: "Mark like a fair, moderate examiner: neither harsh nor inflated. Give partial credit for correct ideas even when they are expressed informally or incompletely, and accept correct answers that differ from the model answer. When an answer can be read two ways, take the reading that favours the student. Deduct only for content that is missing or wrong, not for spelling, grammar or handwriting. Do not reward length or confident tone.",
  strict: "Mark like a strict but fair examiner. Award marks only for points that are clearly and correctly made. Do not reward length or confident tone. Do not deduct for spelling or handwriting.",
};
function aiPrompt(a: Row, crit: Row[], text: string, hasImages: boolean, query?: Row) {
  const rubric = crit.map((c) => `- id=${c.id} | "${c.title}" (max ${c.max_marks}): ${c.description || "no extra guidance"}` + (c.model_answer ? `\n  Model answer from the teacher: ${c.model_answer}` : "")).join("\n");
  const recheck = query ? `\nThis is a RE-CHECK. The student asked for a re-check of: ${query.criteria_titles?.length ? query.criteria_titles.join(", ") : "the whole mark"}. Their reason, in their words: "${String(query.message).slice(0, 1500)}"\nRead the relevant parts again carefully. Change a score only where the work supports it, and say in the reasoning whether the student's point holds.\n` : "";
  const source = hasImages ? "The attached images are the student's pages (possibly scanned or handwritten). Read every page carefully. Any extracted text follows and may be empty." : "The student's answer follows.";
  return `You are an experienced university examiner helping a teacher mark one student's submission.
Mark ONLY against the rubric, and be consistent. ${STYLES[a.marking_style] || STYLES.moderate}
If part of a page is unreadable, say so and do not deduct for what you couldn't read; the teacher will check it.
${recheck}
Assignment: ${a.title}
Instructions given to students: ${a.description || "(none)"}

Rubric:
${rubric}

For each criterion give: score between 0 and its max in steps of 0.5; evidence = 1-2 short phrases copied EXACTLY from the submission (under 20 words each); reasoning in one or two sentences; missing = concepts or steps the answer should have had.
Then give strengths (2-3), improvements (2-3), and feedback (3-5 sentences addressed to the student, specific and kind).
Also report legibility ("typed", "clear handwriting", "hard to read" or "unreadable") and confidence ("high", "medium" or "low").

Reply with only JSON:
{"criteria":[{"id":"...","score":0,"evidence":["..."],"reasoning":"...","missing":["..."]}],"strengths":["..."],"improvements":["..."],"feedback":"...","legibility":"typed","confidence":"high"}

${source}
"""
${text.slice(0, 60000)}
"""`;
}
const squash = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
function aiNormalise(data: Row, crit: Row[], text: string, fromImages: boolean, style = "moderate"): Row {
  const hay = squash(text || "");
  const out = (Array.isArray(data?.criteria) ? data.criteria : []).map((it: Row) => {
    const c = crit.find((x) => x.id === String(it.id)); if (!c) return null;
    const halves = num(it.score) * 2;
    const score = Math.min(Math.max((style === "strict" ? Math.round(halves) : Math.ceil(halves - 1e-9)) / 2, 0), c.max_marks);
    const quotes = (Array.isArray(it.evidence) ? it.evidence : []).filter((e: any) => typeof e === "string" && e.trim()).slice(0, 3);
    const found = quotes.filter((e: string) => hay && hay.includes(squash(e)));
    return { id: c.id, title: c.title, max: c.max_marks, score, evidence: quotes, verified: found.length > 0 || (fromImages && quotes.length > 0),
      read_from_image: fromImages && !found.length && quotes.length > 0, reasoning: String(it.reasoning || "").slice(0, 1000),
      missing: (Array.isArray(it.missing) ? it.missing : []).map(String).slice(0, 6) };
  }).filter(Boolean) as Row[];
  if (crit.some((c) => !out.find((o) => o.id === c.id))) err(502, "Claude's answer skipped some rubric criteria. Try again.");
  return { model: "Claude (your account)", criteria: out, strengths: (data.strengths || []).slice(0, 4), improvements: (data.improvements || []).slice(0, 4),
    feedback: String(data.feedback || "").slice(0, 3000), legibility: data.legibility ?? null, confidence: data.confidence ?? null,
    total: q2(out.reduce((s, c) => s + c.score, 0)), style, needs_check: ["hard to read", "unreadable"].includes(data.legibility) || undefined };
}

/* ---------------- request plumbing ---------------- */
type Ctx = { u: () => Row; json: Row; form: FormData | null; query: URLSearchParams; headers: Headers };
type Res = { status?: number; body?: any; blob?: Blob; filename?: string };
type Handler = (p: string[], c: Ctx) => Res | any;
const routes: [string, RegExp, Handler][] = [];
const on = (m: string, path: string, h: Handler) => routes.push([m, new RegExp("^" + path.replace(/:\w+/g, "([^/]+)") + "$"), h]);
const file = (data: Uint8Array | string, type: string, filename: string): Res => ({ blob: new Blob([data as BlobPart], { type }), filename });
const num = (v: any, d = 0) => (v === null || v === undefined || v === "" ? d : Number(v));
const reqd = (cond: any, msg: string, status = 422) => { if (!cond) err(status, msg); };
const assignmentFor = (id: string, u: Row) => {
  const a = get("assignments", id); if (!a) err(404, "Assignment not found");
  const role = requireMember(a!.class_id, u); if (role === "student" && a!.status === "draft") err(404, "Assignment not found");
  return [a!, role] as const;
};
const isDate = (s: any) => typeof s === "string" && /\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:\d{2})$/.test(s);
function attachInvites(u: Row) {
  for (const inv of T("class_invites").filter((i) => i.email === u.email)) {
    if (!classRole(inv.class_id, u.id)) { T("class_members").push({ id: uid(), class_id: inv.class_id, user_id: u.id, role: "student", created_at: iso(now()) }); if (inv.roll_number && !u.roll_number) u.roll_number = inv.roll_number; }
    S.tables.class_invites = T("class_invites").filter((x) => x !== inv);
  }
}

/* --- auth --- */
on("POST", "/api/auth/login", (_, c) => {
  const u = T("users").find((x) => x.email === String(c.json.email || "").toLowerCase());
  const ok = u && (u.password_hash ? u.password_hash === sha256(c.json.password || "") : c.json.password === DEMO_PASSWORD);
  if (!ok) err(401, "Incorrect email or password");
  if (!u!.is_active) err(403, "This account has been suspended by your college. Contact your college admin.");
  if (u!.status === "verified") attachInvites(u!);
  return { token: "demo." + u!.id, user: profileOut(u!) };
});
on("GET", "/api/auth/me", (_, c) => { const u = c.u(); const ws = get("workspaces", u.workspace_id);
  return { ...profileOut(u), institution: ws ? { id: ws.id, name: ws.name, short_name: ws.short_name } : null }; });
on("PATCH", "/api/auth/me", (_, c) => { const u = c.u(); if (typeof c.json.notify_email === "boolean") u.notify_email = c.json.notify_email; return profileOut(u); });
on("POST", "/api/auth/password", (_, c) => {
  const u = c.u(); const cur = String(c.json.current_password || "");
  const ok = u.password_hash ? u.password_hash === sha256(cur) : cur === DEMO_PASSWORD;
  if (!ok) err(422, "Your current password is wrong.");
  reqd(String(c.json.new_password || "").length >= 8, "new password: String should have at least 8 characters");
  u.password_hash = sha256(c.json.new_password); return { ok: true };
});

/* --- identity: verified sign-up, mirrors app/modules/auth.py and app/services/identity.py --- */
const profileOut = (u: Row, priv = true) => ({
  ...userOut(u), status: u.status ?? "verified", status_reason: u.status_reason ?? null, verified_at: u.verified_at ?? null,
  programme: u.programme ?? null, department: u.department ?? null, year_of_study: u.year_of_study ?? null, semester: u.semester ?? null,
  division: u.division ?? null, designation: u.designation ?? null, workspace_id: u.workspace_id, notify_email: u.notify_email, is_active: u.is_active,
  ...(priv ? { cgpa: u.cgpa ?? null, cgpa_updated_at: u.cgpa_updated_at ?? null } : {}),
});
const institutionNames = (ws: Row) => [ws.name, ...(ws.name_aliases || []), ...(ws.short_name ? [ws.short_name] : [])];
const TITLES = new Set(["mr", "mrs", "ms", "miss", "dr", "prof", "sri", "shri", "smt", "kumari", "kum"]);
const normName = (s: any) => String(s || "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().match(/[a-z]+/g)?.filter((t) => !TITLES.has(t)) || [];
function ratio(a: string, b: string) { // similar to Python's SequenceMatcher ratio, good enough for names
  if (!a && !b) return 1; const m = a.length, n = b.length; const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
  return (2 * dp[m][n]) / (m + n || 1);
}
function nameSimilarity(entered: string, printed: any) {
  const a = normName(entered), b = normName(printed); if (!a.length || !b.length) return 0;
  const covered = (xs: string[], ys: string[]) => xs.filter((x) => ys.includes(x) || (x.length === 1 && ys.some((y) => y.startsWith(x))) || ys.some((y) => y.length === 1 && x.startsWith(y))).length / xs.length;
  const fa = a.filter((w) => w.length > 1), fb = b.filter((w) => w.length > 1);
  const sets = Math.min(covered(fa.length ? fa : a, b), covered(fb.length ? fb : b, a));
  return Math.max(sets, ratio([...a].sort().join(" "), [...b].sort().join(" ")));
}
const normId = (s: any) => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const institutionMatches = (printed: any, names: string[]) => { const p = normName(printed).join(" "); if (!p) return false;
  return names.some((n) => { const q = normName(n).join(" "); return q && (p.includes(q) || q.includes(p) || ratio(p, q) >= 0.8); }); };

// Same decision rules as backend/app/services/identity.py: "review" items are either fixed by the person ("retake")
// or need a college admin ("admin"); students are approved automatically when everything else passes.
type Chk = { key: string; label: string; result: "pass" | "review" | "fail"; detail: string; fix: "retake" | "admin" | null };
class Report {
  checks: Chk[] = []; extracted: Row = {}; face_score: number | null = null; face_tier: string | null = null; face_threshold = 0.45; liveness: number | null = null; duplicate_of: string | null = null;
  add(key: string, label: string, result: Chk["result"], detail: string, fix: Chk["fix"] = null) {
    this.checks = this.checks.filter((c) => c.key !== key); this.checks.push({ key, label, result, detail, fix: result === "review" ? fix : null }); }
  get(key: string) { return this.checks.find((c) => c.key === key); }
  get outcome() { const r = new Set(this.checks.map((c) => c.result)); return r.has("fail") ? "fail" : r.has("review") ? "review" : "pass"; }
  get decision() {
    if (this.checks.some((c) => c.result === "fail")) return "rejected";
    const reviews = this.checks.filter((c) => c.result === "review");
    return reviews.some((c) => c.fix === "retake") ? "retake" : reviews.length ? "review" : "approved";
  }
  finalise() {
    const ok = (k: string) => this.get(k)?.result === "pass"; const face = this.get("face"), name = this.get("name");
    if (name?.result === "review" && ok("id_number") && (ok("face") || this.face_tier === "with_evidence"))
      this.add("name", "Name", "pass", `${name.detail.split("”")[0]}” is a variant of your name, and the ID number and face match.`);
    if (face?.result === "review" && this.face_tier === "with_evidence" && ["card", "institution", "id_number", "name", "liveness"].every(ok) && !this.duplicate_of)
      this.add("face", "Face match", "pass", "Your face matches the card photo, allowing for the photo being a few years old. The ID number, name and college on the card also match.");
  }
  out() { return { outcome: this.outcome, decision: this.decision, checks: this.checks, extracted: this.extracted, face_score: this.face_score, face_tier: this.face_tier,
    face_threshold: this.face_threshold, liveness: this.liveness, duplicate_of: this.duplicate_of }; }
}

const ID_PROMPT = `You are checking a photo for a college identity verification system.
Read the card in the image and answer with ONLY a JSON object, no other text:
{"is_id_card": true or false (a real college/university ID card is clearly visible), "card_type": "student" | "staff" | "unknown",
 "institution": "college or university name exactly as printed, or null", "name": "card holder's full name exactly as printed, or null",
 "id_number": "PRN / enrolment / roll / employee number exactly as printed, or null", "programme": "course or programme, or null",
 "department": "department or school, or null", "valid_until": "YYYY-MM-DD if a validity or expiry date is printed, else null",
 "date_of_birth": "YYYY-MM-DD if printed, else null", "has_photo": true or false, "legibility": "clear" | "partly readable" | "unreadable",
 "looks_edited": true or false (signs of editing, a screen photo of a photo, or a printed copy), "notes": "one short sentence, or empty"}
Copy text exactly as printed. Never guess a value you cannot read: use null.`;

function checkCard(r: Report, card: Row, role: string, name: string, idNumber: string, names: string[]) {
  r.extracted = Object.fromEntries(["card_type", "institution", "name", "id_number", "programme", "department", "valid_until", "date_of_birth", "legibility", "notes"].map((k) => [k, card[k] ?? null]));
  if (!card.is_id_card) { r.add("card", "College ID card", "fail", "The photo doesn't look like a college ID card."); return; }
  if (card.legibility === "unreadable") { r.add("card", "College ID card", "fail", "The card is too blurry or dark to read. Retake it flat, in good light."); return; }
  r.add("card", "College ID card", card.looks_edited ? "review" : "pass", card.looks_edited ? "The card looks like a photo of a screen or a copy. Photograph the physical card itself." : "A college ID card was found.", "retake");
  const wanted = role === "teacher" ? "staff" : "student";
  if (card.card_type && card.card_type !== "unknown" && card.card_type !== wanted) r.add("card_type", "Card type", "fail", `This is a ${card.card_type} card, but you're registering as a ${role}.`);
  if (institutionMatches(card.institution, names)) r.add("institution", "College", "pass", `Card is from ${card.institution}.`);
  else if (card.institution) r.add("institution", "College", "fail", `The card says “${card.institution}”, which isn't ${names[0]}.`);
  else r.add("institution", "College", "review", "The college name on the card couldn't be read. Retake the card photo flat, in good light, without glare.", "retake");
  const printed = normId(card.id_number);
  if (!printed) r.add("id_number", "ID number", "review", "The ID number on the card couldn't be read. Retake the card photo closer, so the number is sharp.", "retake");
  else if (printed === normId(idNumber)) r.add("id_number", "ID number", "pass", `${card.id_number} matches what you entered.`);
  else r.add("id_number", "ID number", "fail", `The card shows ${card.id_number}, but you entered ${idNumber}.`);
  const score = nameSimilarity(name, card.name);
  if (score >= 0.85) r.add("name", "Name", "pass", `“${card.name}” matches.`);
  else if (score >= 0.6) r.add("name", "Name", "review", `The card says “${card.name}”, which only partly matches “${name}”. Enter your name as printed on the card.`, "retake");
  else r.add("name", "Name", "fail", `The card says “${card.name || "nothing readable"}”, which doesn't match “${name}”.`);
  if (card.valid_until && /^\d{4}-\d{2}-\d{2}/.test(String(card.valid_until)) && String(card.valid_until).slice(0, 10) < iso(now()).slice(0, 10))
    r.add("validity", "Card validity", "fail", `This card expired on ${card.valid_until}.`);
}

async function shrink(blob: Blob, max = 1000, q = 0.82): Promise<Blob> {
  try {
    const bmp = await createImageBitmap(blob); const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas"); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
    return await new Promise((res) => c.toBlob((b) => res(b || blob), "image/jpeg", q));
  } catch { return blob; }
}
const blobB64 = async (b: Blob) => b64.enc(new Uint8Array(await b.arrayBuffer()));

async function verifyAndCreate(c: Ctx, kind: string, role: string, ws: Row, f: Row, invite: Row | null) {
  const form = c.form!; const email = String(f.email || "").trim().toLowerCase(); const roll = String(f.roll || "").trim().toUpperCase();
  const name = String(f.name || "").trim();
  reqd(name.length >= 2, "name: String should have at least 2 characters");
  reqd(/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email), "email: value is not a valid email address");
  reqd(roll.length >= 2, "ID number: String should have at least 3 characters");
  if (form.get("consent") !== "true") err(422, "Please agree to the identity check before continuing.");
  reqd(String(form.get("password") || "").length >= 8, "Use a password of at least 8 characters.");
  if (ws.require_college_email && (ws.email_domains || []).length && !ws.email_domains.includes(email.split("@")[1])) err(422, `Use your college email (${ws.email_domains.map((d: string) => "@" + d).join(", ")}).`);
  const card = form.get("id_card") as Blob | null; const frames = form.getAll("frames").filter((x) => x instanceof Blob) as Blob[];
  reqd(card instanceof Blob && card.size > 0, "Add a photo of your ID card.");
  if (frames.length < 1 || frames.length > 3) err(422, "Add one to three camera photos.");
  const since = +now() - 3600_000;
  if (T("verification_attempts").filter((a) => a.email === email && +D(a.created_at) >= since).length >= 5) err(429, "Too many verification attempts. Wait an hour and try again, or contact your college admin.");
  const attempt = (outcome: string, summary: string) => T("verification_attempts").push({ id: uid(), workspace_id: ws.id, email, ip: null, roll_number: roll, outcome, summary: summary.slice(0, 2000), created_at: iso(now()) });
  if (T("users").some((u) => u.email === email)) { attempt("duplicate", "email already registered"); err(409, "An account with this email already exists. Sign in instead."); }
  if (T("users").some((u) => u.workspace_id === ws.id && String(u.roll_number || "").toUpperCase() === roll)) { attempt("duplicate", "college ID already registered"); err(409, `${roll} is already registered. If this is your ID, contact your college admin.`); }

  const r = new Report();
  // 1. read the card with Claude (the real server uses Gemini or Claude with an API key)
  const sample = await sampler();
  if (!sample) r.add("card", "College ID card", "review", "The card reader isn't available here, so your college admin will check it.", "admin");
  else {
    try { checkCard(r, await sample.json(ID_PROMPT, { images: [await shrink(card!, 1400, 0.9)], cache: false }), role, name, roll, institutionNames(ws)); }
    catch { r.add("card", "College ID card", "review", "The card reader isn't available right now, so your college admin will check it.", "admin"); }
  }
  // 2. faces
  let face: { descriptor: number[] } | null = null; let photo: Blob | null = null;
  const live = form.get("live") === "true";
  try {
    const F = await import("./faces");
    r.face_threshold = Math.round((1 - F.SAME_PERSON) * 100) / 100;
    let cardFace;
    try { cardFace = (await F.oneFace(card!, "ID card")).face; }
    catch (e) { if (e instanceof F.FaceError) r.add("card_photo", "Photo on card", "review", "No face photo could be found on the ID card. Retake the card photo flat and in good light, with the photo on the card free of glare.", "retake"); else throw e; }
    if (cardFace) {
      const shots = [];
      for (const fr of frames) {
        try { shots.push(await F.oneFace(fr, "camera photo")); }
        catch (e) { if (e instanceof F.FaceError) { r.add("selfie", "Live photo", "review", e.message, "retake"); break; } throw e; }
      }
      if (shots.length === frames.length) {
        const front = shots[0].face; const d = F.distance(front.descriptor, cardFace.descriptor);
        r.face_score = Math.round((1 - d) * 1000) / 1000;
        if (d <= F.SAME_PERSON) { r.face_tier = "strong"; r.add("face", "Face match", "pass", "Your face matches the photo on the card."); }
        else if (d <= F.WITH_EVIDENCE) { r.face_tier = "with_evidence"; r.add("face", "Face match", "review", "Your face matches the card photo less closely, as older ID photos often do. Retake the selfie facing the camera in good light, without glasses or a mask.", "retake"); }
        else if (d <= F.CLEAR_MISMATCH) { r.face_tier = "weak"; r.add("face", "Face match", "review", "Your face only weakly matches the card photo. Retake the selfie facing the camera in good, even light, without glasses, a cap or a mask, and make sure the card photo is sharp.", "retake"); }
        else { r.face_tier = "mismatch"; r.add("face", "Face match", "fail", "Your face doesn't match the photo on the ID card."); }
        if (live && shots.length >= 2) {
          const same = Math.max(...shots.slice(1).map((s) => F.distance(front.descriptor, s.face.descriptor)));
          const turn = Math.max(...shots.slice(1).map((s) => Math.abs(s.face.yaw - front.yaw))); r.liveness = Math.round(turn * 1000) / 1000;
          if (same > F.WITH_EVIDENCE) r.add("liveness", "Liveness", "fail", "The camera photos show different people.");
          else if (turn >= 0.12) r.add("liveness", "Liveness", "pass", "You followed the head-turn prompt.");
          else r.add("liveness", "Liveness", "review", "We couldn't see you turn your head. Try again and turn when asked.", "retake");
        } else if (live) r.add("liveness", "Liveness", "review", "Only one camera photo was taken. Try again and follow the head-turn prompt.", "retake");
        else r.add("liveness", "Liveness", "review", "Photos were uploaded instead of taken live (no camera), so your college admin will compare them.", "admin");
        face = front; photo = await F.cropJpeg(shots[0].canvas, front);
        // 3. one account per person
        let best: Row | null = null, bestD = 9;
        for (const u of T("users")) if (u.workspace_id === ws.id && Array.isArray(u.face_embedding) && u.face_embedding.length === front.descriptor.length) {
          const dd = F.distance(front.descriptor, u.face_embedding); if (dd < bestD) { bestD = dd; best = u; } }
        if (best && bestD <= F.DUPLICATE) { r.duplicate_of = best.id; r.add("duplicate", "One account per person", "review", "This face is very similar to an existing account. Your college admin will check it isn't a second account.", "admin"); }
        else r.add("duplicate", "One account per person", "pass", "No other account has this face.");
      }
    }
  } catch (e) {
    console.warn("face check unavailable", e);
    r.add("face", "Face match", "review", "Face matching couldn't run in this browser, so your college admin will compare the photos.", "admin");
  }

  r.finalise();
  let decision = r.decision;
  if (decision === "retake") {  // after two retakes in a day, a person decides instead of locking a real student out
    const earlier = T("verification_attempts").filter((a) => a.workspace_id === ws.id && String(a.roll_number || "").toUpperCase() === roll && a.outcome === "retake" && +D(a.created_at) >= +now() - 86400_000).length;
    if (earlier >= 2 && r.checks.filter((c) => c.result === "review").every((c) => ["face", "card_photo"].includes(c.key))) {
      for (const c of r.checks) if (c.result === "review") { c.fix = "admin"; c.detail = "Your face couldn't be matched to the card photo automatically after three tries, so your college admin will compare them."; }
      decision = r.decision;
    }
  }
  if (decision === "rejected" || decision === "retake") {
    attempt(decision === "rejected" ? "failed" : "retake", r.checks.filter((x) => x.result !== "pass").map((x) => x.detail).join("; "));
    const message = decision === "rejected" ? "We couldn't verify your identity." : "Almost there. Fix the items below and try again.";
    err(422, message, { message, retake: decision === "retake", report: r.out() });
  }
  const auto = decision === "approved" && ((kind === "student_signup" && ws.auto_approve) || kind === "teacher_invite");
  const u: Row = { id: uid(), email, name, password_hash: sha256(String(form.get("password"))), role, roll_number: roll, workspace_id: ws.id, is_active: true, notify_email: true,
    status: auto ? "verified" : "pending", status_reason: null, verified_at: auto ? iso(now()) : null, ...f.fields, cgpa: null, cgpa_updated_at: null,
    photo_path: null, face_embedding: face ? face.descriptor.map((x) => Math.round(x * 1e5) / 1e5) : null, created_at: iso(now()) };
  T("users").push(u);
  if (photo) { S.files["photo:" + u.id] = await blobB64(photo); u.photo_path = "photo:" + u.id; }
  const req: Row = { id: uid(), workspace_id: ws.id, user_id: u.id, kind, report: r.out(), status: auto ? "approved" : "pending", auto, reviewer_id: null,
    decision_reason: null, decided_at: auto ? iso(now()) : null, created_at: iso(now()),
    entered: { name, email, roll_number: roll, ...f.fields, live_camera: live }, files: {} };
  if (!(auto && ws.delete_id_images)) {
    S.files[`vr:${req.id}:id_card`] = await blobB64(await shrink(card!)); const fr: string[] = [];
    for (let i = 0; i < frames.length; i++) { S.files[`vr:${req.id}:camera_${i}`] = await blobB64(await shrink(frames[i], 640, 0.75)); fr.push(`vr:${req.id}:camera_${i}`); }
    req.files = { id_card: `vr:${req.id}:id_card`, frames: fr };
  } else req.files = { deleted_at: iso(now()) };
  T("verification_requests").push(req);
  if (invite) invite.used_at = iso(now());
  attempt(auto ? "verified" : "pending", decision);
  audit(auto ? "user.verified" : "user.verification_requested", "user", u.id, u.id, { role, kind, outcome: r.outcome, decision, face_score: r.face_score, face_tier: r.face_tier }, ws.id);
  if (!auto) notify(T("users").filter((a) => a.workspace_id === ws.id && a.role === "admin").map((a) => a.id), "verification",
    `${role === "teacher" ? "Teacher access request" : "Student verification"}: ${name}`, "Needs review before the account can be used.", "/admin/verifications");
  if (auto) attachInvites(u);
  return { token: "demo." + u.id, user: profileOut(u), verification: { status: req.status, report: req.report } };
}

const institution = (id?: string | null) => T("workspaces").find((w) => w.kind === "institution" && (!id || w.id === id));
/** By id, or by the name the person typed (matched against the college's name and other spellings). */
function collegeFrom(fm: FormData) {
  const id = String(fm.get("institution_id") || ""); const typed = String(fm.get("institution_name") || "").trim();
  if (id) { const ws = institution(id); if (ws) return ws; }
  if (!typed) err(422, "Enter your college name.");
  const ws = T("workspaces").find((w) => w.kind === "institution" && institutionMatches(typed, institutionNames(w)));
  if (!ws) err(404, `“${typed}” isn't on Academia 360 yet. Ask your college office to set it up, or check the spelling.`);
  return ws!;
}
on("GET", "/api/institutions", () => T("workspaces").filter((w) => w.kind === "institution").map((w) => ({ id: w.id, name: w.name, short_name: w.short_name, email_domains: w.email_domains || [], require_college_email: !!w.require_college_email })));
on("POST", "/api/auth/signup/student", async (_, c) => {
  const fm = c.form; if (!fm) err(422, "Send the form as multipart data.");
  const ws = collegeFrom(fm!);
  const year = num(fm!.get("year_of_study"), 1); reqd(year >= 1 && year <= 6, "year: must be 1 to 6");
  reqd(String(fm!.get("programme") || "").trim(), "programme: Field required");
  const fields = { programme: String(fm!.get("programme")).trim(), department: String(fm!.get("department") || "").trim() || null, year_of_study: year, semester: year * 2 - 1,
    division: String(fm!.get("division") || "").trim().toUpperCase() || null, designation: null };
  return verifyAndCreate(c, "student_signup", "student", ws!, { name: fm!.get("name"), email: fm!.get("email"), roll: fm!.get("roll_number"), fields }, null);
});
const validInvite = (token: string) => {
  const inv = T("staff_invites").find((i) => i.token_hash === sha256(token));
  if (!inv || inv.revoked) err(404, "This invite link isn't valid. Ask your college admin for a new one.");
  if (inv!.used_at) err(410, "This invite has already been used.");
  if (D(inv!.expires_at) < now()) err(410, "This invite has expired. Ask your college admin for a new one.");
  return inv!;
};
on("GET", "/api/auth/invite/:token", ([token]) => { const i = validInvite(token); const ws = get("workspaces", i.workspace_id)!;
  return { email: i.email, name: i.name, employee_id: i.employee_id, department: i.department, designation: i.designation, role: i.role, institution: { id: ws.id, name: ws.name } }; });
on("POST", "/api/auth/signup/teacher", async (_, c) => {
  const fm = c.form; if (!fm) err(422, "Send the form as multipart data.");
  const token = String(fm!.get("invite_token") || ""); let inv: Row | null = null; let ws: Row | undefined;
  const email = String(fm!.get("email") || "").trim().toLowerCase(); const emp = String(fm!.get("employee_id") || "").trim().toUpperCase();
  if (token) {
    inv = validInvite(token); ws = get("workspaces", inv.workspace_id);
    if (email !== inv.email) err(422, `This invite is for ${inv.email}. Use that email address.`);
    if (inv.employee_id && emp !== String(inv.employee_id).toUpperCase()) err(422, "The employee ID doesn't match the one on your invite.");
  } else ws = collegeFrom(fm!);
  const fields = { department: String(fm!.get("department") || "").trim(), designation: String(fm!.get("designation") || "").trim(), programme: null, year_of_study: null, semester: null, division: null };
  return verifyAndCreate(c, inv ? "teacher_invite" : "teacher_request", inv?.role || "teacher", ws!, { name: fm!.get("name"), email, roll: emp, fields }, inv);
});
on("GET", "/api/auth/verification", (_, c) => {
  const u = c.u(); const req = T("verification_requests").filter((r) => r.user_id === u.id).sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
  return req ? { status: u.status, reason: u.status_reason, request: { kind: req.kind, status: req.status, created_at: req.created_at, decided_at: req.decided_at, report: req.report, decision_reason: req.decision_reason } }
    : { status: u.status, request: null };
});
on("GET", "/api/users/:id/photo", ([id], c) => {
  const viewer = c.u(); const t = get("users", id);
  if (!t || !t.photo_path || !S.files[t.photo_path]) err(404, "No photo");
  let ok = viewer.id === t!.id || (viewer.role === "admin" && viewer.workspace_id === t!.workspace_id);
  if (!ok) { const mine = new Set(T("class_members").filter((m) => m.user_id === viewer.id && (m.role === "teacher" || m.role === "ta")).map((m) => m.class_id));
    ok = T("class_members").some((m) => m.user_id === t!.id && mine.has(m.class_id)); }
  if (!ok) err(404, "No photo");
  return file(b64.dec(S.files[t!.photo_path]), "image/jpeg", "photo.jpg");
});

/* --- college admin --- */
const requireAdmin = (u: Row) => { if (u.role !== "admin") err(403, "College admins only"); return u; };
const reqOut = (r: Row, detail = false) => {
  const checks: Chk[] = r.report?.checks || []; const user = get("users", r.user_id)!;
  const out: Row = { id: r.id, kind: r.kind, status: r.status, auto: r.auto, created_at: r.created_at, decided_at: r.decided_at, decision_reason: r.decision_reason,
    user: profileOut(user), outcome: r.report?.outcome, flags: checks.filter((x) => x.result !== "pass").map((x) => x.label), face_score: r.report?.face_score ?? null, duplicate_of: r.report?.duplicate_of ?? null };
  if (detail) { const f = r.files || {}; Object.assign(out, { entered: r.entered, report: r.report,
    files: [...(f.id_card ? ["id_card"] : []), ...(f.frames || []).map((_: string, i: number) => `camera_${i}`)], files_deleted: !!f.deleted_at }); }
  return out;
};
const myReq = (u: Row, id: string) => { const r = get("verification_requests", id); if (!r || r.workspace_id !== u.workspace_id) err(404, "Verification not found"); return r!; };
on("GET", "/api/admin/overview", (_, c) => {
  const a = requireAdmin(c.u()); const ws = get("workspaces", a.workspace_id)!; const users = T("users").filter((u) => u.workspace_id === ws.id); const day = +now() - 86400_000;
  return { institution: { id: ws.id, name: ws.name }, pending: T("verification_requests").filter((r) => r.workspace_id === ws.id && r.status === "pending").length,
    students: users.filter((u) => u.role === "student" && u.status === "verified").length, teachers: users.filter((u) => u.role === "teacher" && u.status === "verified").length,
    open_invites: T("staff_invites").filter((i) => i.workspace_id === ws.id && !i.used_at && !i.revoked && D(i.expires_at) > now()).length,
    failed_24h: T("verification_attempts").filter((x) => x.workspace_id === ws.id && ["failed", "duplicate"].includes(x.outcome) && +D(x.created_at) >= day).length,
    gate: (() => {  // the last 30 days at the door, as in backend/app/modules/admin.py
      const month = T("verification_attempts").filter((x) => x.workspace_id === ws.id && +D(x.created_at) >= +now() - 30 * 86400_000);
      const n = (o: string) => month.filter((x) => x.outcome === o).length;
      return { days: 30, attempts: month.length, let_in: n("verified"), retake: n("retake"), to_admin: n("pending"), blocked: n("failed") + n("duplicate") };
    })() };
});
on("GET", "/api/admin/verifications", (_, c) => { const a = requireAdmin(c.u()); const st = c.query.get("status") || "pending";
  return T("verification_requests").filter((r) => r.workspace_id === a.workspace_id && (st === "all" || r.status === st)).sort((x, y) => y.created_at.localeCompare(x.created_at)).map((r) => reqOut(r)); });
on("GET", "/api/admin/verifications/:id", ([id], c) => { const a = requireAdmin(c.u()); const r = myReq(a, id); const out = reqOut(r, true);
  if (r.report?.duplicate_of) { const o = get("users", r.report.duplicate_of); out.duplicate_user = o ? profileOut(o, false) : null; } return out; });
on("GET", "/api/admin/verifications/:id/files/:name", ([id, name], c) => {
  const a = requireAdmin(c.u()); const r = myReq(a, id); const f = r.files || {};
  const key = name === "id_card" ? f.id_card : /^camera_\d+$/.test(name) ? (f.frames || [])[Number(name.slice(7))] : null;
  if (!key || !S.files[key]) err(404, "File not available (it may have been deleted after review)");
  const bytes = b64.dec(S.files[key]); const png = bytes[0] === 0x89;
  return file(bytes, png ? "image/png" : "image/jpeg", name + (png ? ".png" : ".jpg"));
});
on("POST", "/api/admin/verifications/:id/decision", ([id], c) => {
  const a = requireAdmin(c.u()); const r = myReq(a, id); if (r.status !== "pending") err(409, "This verification has already been decided.");
  const approve = !!c.json.approve; const reason = String(c.json.reason || "").trim();
  if (!approve && !reason) err(422, "Give a reason so the person knows what to fix.");
  const u = get("users", r.user_id)!;
  Object.assign(r, { status: approve ? "approved" : "rejected", reviewer_id: a.id, decided_at: iso(now()), decision_reason: reason || null });
  Object.assign(u, { status: approve ? "verified" : "rejected", status_reason: reason || null, verified_at: approve ? iso(now()) : null });
  if (!approve) { u.face_embedding = null; u.roll_number = null; }
  const ws = get("workspaces", r.workspace_id);
  if (ws?.delete_id_images) { for (const k of [r.files?.id_card, ...(r.files?.frames || [])]) if (k) delete S.files[k]; r.files = { deleted_at: iso(now()) }; }
  if (approve) attachInvites(u);
  audit(approve ? "user.verification_approved" : "user.verification_rejected", "user", u.id, a.id, { kind: r.kind, reason: reason || null }, r.workspace_id);
  notify([u.id], "verification", approve ? "Your account is verified" : "Your verification was not approved", reason, "/");
  return reqOut(r, true);
});
on("GET", "/api/admin/users", (_, c) => { const a = requireAdmin(c.u()); const role = c.query.get("role"); const q = (c.query.get("q") || "").toLowerCase();
  return T("users").filter((u) => u.workspace_id === a.workspace_id && (!role || u.role === role) && (!q || `${u.name} ${u.email} ${u.roll_number}`.toLowerCase().includes(q)))
    .sort((x, y) => x.name.localeCompare(y.name)).map((u) => profileOut(u)); });
on("PATCH", "/api/admin/users/:id", ([id], c) => {
  const a = requireAdmin(c.u()); const u = get("users", id); if (!u || u.workspace_id !== a.workspace_id) err(404, "Person not found");
  if (u!.id === a.id && c.json.is_active === false) err(422, "You can't suspend your own account.");
  for (const k of ["programme", "department", "year_of_study", "semester", "division", "designation", "is_active"]) if (k in c.json) u![k] = c.json[k];
  if ("cgpa" in c.json) { const g = c.json.cgpa; if (g !== null && (isNaN(Number(g)) || Number(g) < 0 || Number(g) > 10)) err(422, "cgpa: must be between 0 and 10");
    u!.cgpa = g === null ? null : q2(Number(g)); u!.cgpa_updated_at = iso(now()); }
  audit("user.record_updated", "user", u!.id, a.id, c.json, a.workspace_id); return profileOut(u!);
});
on("POST", "/api/admin/records/import", async (_, c) => {
  const a = requireAdmin(c.u()); const f = c.form?.get("file") as Blob | null; if (!f) err(422, "Upload a CSV file.");
  const lines = (await f!.text()).replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim());
  const head = (lines.shift() || "").split(",").map((h) => h.trim().toLowerCase()); if (!head.includes("roll_number")) err(422, "The CSV needs a roll_number column.");
  const byRoll = new Map(T("users").filter((u) => u.workspace_id === a.workspace_id && u.role === "student").map((u) => [String(u.roll_number || "").toUpperCase(), u]));
  let updated = 0; const unknown: string[] = []; const errors: string[] = [];
  lines.forEach((line, i) => {
    const cells = line.split(",").map((x) => x.trim()); const row = Object.fromEntries(head.map((h, j) => [h, cells[j] || ""]));
    const u = byRoll.get(row.roll_number.toUpperCase()); if (!u) { unknown.push(row.roll_number); return; }
    if (row.cgpa) { const g = Number(row.cgpa); if (isNaN(g) || g < 0 || g > 10) { errors.push(`Row ${i + 2}: invalid number`); return; } u.cgpa = q2(g); u.cgpa_updated_at = iso(now()); }
    for (const k of ["semester", "year_of_study"]) if (row[k]) u[k] = Number(row[k]);
    for (const k of ["programme", "department", "division"]) if (row[k]) u[k] = row[k];
    updated++;
  });
  audit("records.imported", "workspace", a.workspace_id, a.id, { updated, unknown: unknown.length }, a.workspace_id);
  return { updated, unknown: unknown.slice(0, 50), errors: errors.slice(0, 50) };
});
const inviteOut = (i: Row) => ({ id: i.id, email: i.email, name: i.name, employee_id: i.employee_id, department: i.department, designation: i.designation, role: i.role,
  expires_at: i.expires_at, used_at: i.used_at, created_at: i.created_at, state: i.revoked ? "revoked" : i.used_at ? "used" : D(i.expires_at) < now() ? "expired" : "open" });
on("GET", "/api/admin/invites", (_, c) => { const a = requireAdmin(c.u()); return T("staff_invites").filter((i) => i.workspace_id === a.workspace_id).sort((x, y) => y.created_at.localeCompare(x.created_at)).map(inviteOut); });
on("POST", "/api/admin/invites", (_, c) => {
  const a = requireAdmin(c.u()); const b = c.json; const email = String(b.email || "").trim().toLowerCase();
  reqd(/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email), "email: value is not a valid email address"); reqd(String(b.name || "").trim().length >= 2, "name: String should have at least 2 characters");
  if (T("users").some((u) => u.email === email)) err(409, "Someone already has an account with this email.");
  const token = rand(32); const days = Math.min(30, Math.max(1, num(b.days_valid, 7)));
  const inv: Row = { id: uid(), workspace_id: a.workspace_id, email, name: String(b.name).trim(), employee_id: String(b.employee_id || "").trim().toUpperCase() || null, department: b.department || null,
    designation: b.designation || null, role: b.role === "admin" ? "admin" : "teacher", token_hash: sha256(token), expires_at: iso(new Date(+now() + days * 86400_000)), used_at: null, revoked: false, created_by: a.id, created_at: iso(now()) };
  T("staff_invites").push(inv); audit("staff.invited", "invite", inv.id, a.id, { email, role: inv.role }, a.workspace_id);
  return { ...inviteOut(inv), token, link: `/join/staff?token=${token}` };
});
on("DELETE", "/api/admin/invites/:id", ([id], c) => { const a = requireAdmin(c.u()); const i = get("staff_invites", id); if (!i || i.workspace_id !== a.workspace_id) err(404, "Invite not found");
  i!.revoked = true; audit("staff.invite_revoked", "invite", i!.id, a.id, { email: i!.email }, a.workspace_id); return inviteOut(i!); });
on("GET", "/api/admin/attempts", (_, c) => { const a = requireAdmin(c.u());
  return T("verification_attempts").filter((x) => x.workspace_id === a.workspace_id).sort((x, y) => y.created_at.localeCompare(x.created_at)).slice(0, 100)
    .map((x) => ({ id: x.id, email: x.email, roll_number: x.roll_number, outcome: x.outcome, summary: x.summary, created_at: x.created_at })); });
const wsAdminOut = (w: Row) => ({ id: w.id, name: w.name, short_name: w.short_name ?? null, name_aliases: w.name_aliases || [], email_domains: w.email_domains || [],
  require_college_email: !!w.require_college_email, auto_approve: w.auto_approve !== false, delete_id_images: w.delete_id_images !== false });
on("GET", "/api/admin/institution", (_, c) => wsAdminOut(get("workspaces", requireAdmin(c.u()).workspace_id)!));
on("PATCH", "/api/admin/institution", (_, c) => {
  const a = requireAdmin(c.u()); const w = get("workspaces", a.workspace_id)!; const b = { ...c.json };
  if (Array.isArray(b.email_domains)) b.email_domains = [...new Set(b.email_domains.map((d: string) => d.trim().toLowerCase().replace(/^@/, "")).filter(Boolean))].sort();
  if (Array.isArray(b.name_aliases)) b.name_aliases = b.name_aliases.map((x: string) => x.trim()).filter(Boolean);
  for (const k of ["name", "short_name", "name_aliases", "email_domains", "require_college_email", "auto_approve", "delete_id_images"]) if (k in b) w[k] = b[k];
  audit("institution.updated", "workspace", w.id, a.id, b, w.id); return wsAdminOut(w);
});

/* --- study tools: mirrors app/modules/study.py --- */
const wsTz = (u: Row) => get("workspaces", u.workspace_id)?.timezone || "Asia/Kolkata";
const localDay = (d: Date, tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
const MATERIAL_TYPES = [".pdf", ".doc", ".docx", ".ppt", ".pptx", ".xls", ".xlsx", ".txt", ".md", ".csv", ".zip", ".png", ".jpg", ".jpeg", ".ipynb", ".py"];
const materialOut = (m: Row) => ({ id: m.id, class_id: m.class_id, topic: m.topic, title: m.title, body: m.body, links: m.links || [],
  files: (m.files || []).map((f: Row) => ({ id: f.id, name: f.name, size: f.size, content_type: f.content_type })), author: get("users", m.created_by)?.name ?? null, created_at: m.created_at });
on("GET", "/api/classes/:id/topics", ([id], c) => { requireMember(id, c.u());
  const s = new Set([...T("assignments"), ...T("materials")].filter((x) => x.class_id === id && x.topic).map((x) => x.topic as string)); return [...s].sort(); });
on("GET", "/api/classes/:id/materials", ([id], c) => { requireMember(id, c.u());
  return T("materials").filter((m) => m.class_id === id).sort((x, y) => y.created_at.localeCompare(x.created_at)).map(materialOut); });
on("POST", "/api/classes/:id/materials", async ([id], c) => {
  const u = c.u(); requireStaff(id, u); const fm = c.form; if (!fm) err(422, "Send the form as multipart data.");
  const title = String(fm!.get("title") || "").trim(); reqd(title.length >= 2, "title: String should have at least 2 characters");
  const urls = String(fm!.get("links") || "").split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);
  for (const x of urls) if (!/^https?:\/\//.test(x)) err(422, `Links must start with http:// or https:// (${x.slice(0, 60)})`);
  const files = fm!.getAll("files").filter((x) => x instanceof File && (x as File).name) as File[];
  if (files.length > 10) err(422, "Attach up to 10 files.");
  const m: Row = { id: uid(), class_id: id, title, body: String(fm!.get("body") || "").trim(), topic: String(fm!.get("topic") || "").trim() || null,
    links: urls.slice(0, 20), files: [], created_by: u.id, created_at: iso(now()) };
  for (const f of files) {
    const ext = (f.name.match(/\.[^.]+$/)?.[0] || "").toLowerCase();
    if (!MATERIAL_TYPES.includes(ext)) err(422, `${f.name}: this file type can't be shared. Use PDF, Office, images, text, notebooks or ZIP.`);
    if (f.size > 5 * 1024 * 1024) err(422, `${f.name} is larger than 5 MB (the browser demo's limit).`);
    const fid = uid(); S.files[`mat:${m.id}:${fid}`] = b64.enc(new Uint8Array(await f.arrayBuffer()));
    m.files.push({ id: fid, name: f.name.slice(0, 150), size: f.size, content_type: f.type || "application/octet-stream", path: `mat:${m.id}:${fid}` });
  }
  T("materials").push(m);
  const cl = get("classes", id)!;
  notify(studentIds(id), "material.new", `New material in ${cl.name}: ${title}`, m.topic || "", `/classes/${id}?tab=classwork`);
  audit("material.posted", "material", m.id, u.id, { class_id: id, title, files: m.files.length }); return materialOut(m);
});
on("DELETE", "/api/materials/:id", ([id], c) => { const u = c.u(); const m = get("materials", id); if (!m) err(404, "Material not found"); requireStaff(m!.class_id, u);
  for (const f of m!.files || []) delete S.files[f.path]; S.tables.materials = T("materials").filter((x) => x.id !== id);
  audit("material.deleted", "material", id, u.id, { title: m!.title }); return { ok: true }; });
on("GET", "/api/materials/:id/files/:fid", ([id, fid], c) => { const m = get("materials", id); if (!m) err(404, "Material not found"); requireMember(m!.class_id, c.u());
  const f = (m!.files || []).find((x: Row) => x.id === fid); if (!f || !S.files[f.path]) err(404, "File not found");
  return file(b64.dec(S.files[f.path]), f.content_type, f.name); });

/* private comments */
const privateThread = (a: Row, role: string, u: Row, sid: string | null) => {
  if (role === "student") return u.id as string;
  if (!sid || !T("class_members").some((m) => m.class_id === a.class_id && m.user_id === sid && m.role === "student")) err(422, "Choose a student in this class.");
  return sid as string;
};
on("GET", "/api/assignments/:id/private", ([id], c) => { const u = c.u(); const [a, role] = assignmentFor(id, u); const sid = privateThread(a, role, u, c.query.get("student_id"));
  return T("comments").filter((x) => x.assignment_id === id && x.private_student_id === sid).sort((x, y) => x.created_at.localeCompare(y.created_at))
    .map((r) => ({ id: r.id, body: r.body, created_at: r.created_at, author: get("users", r.author_id)?.name, author_id: r.author_id, is_staff: r.author_id !== sid })); });
on("POST", "/api/assignments/:id/private", ([id], c) => { const u = c.u(); const [a, role] = assignmentFor(id, u); const sid = privateThread(a, role, u, c.query.get("student_id"));
  reqd(String(c.json.body || "").trim(), "body: Field required");
  const r = { id: uid(), class_id: a.class_id, assignment_id: id, author_id: u.id, body: c.json.body, is_announcement: false, private_student_id: sid, created_at: iso(now()) }; T("comments").push(r);
  if (role === "student") notify(staffIds(a.class_id), "comment.private", `Private comment from ${u.name} on ${a.title}`, String(c.json.body).slice(0, 140), `/assignments/${id}/grade/${u.id}`);
  else notify([sid], "comment.private", `${u.name} replied privately on ${a.title}`, String(c.json.body).slice(0, 140), `/assignments/${id}`);
  return { id: r.id }; });

/* To-do and calendar */
function studentItems(u: Row) {
  const sc = T("class_members").filter((m) => m.user_id === u.id && m.role === "student").map((m) => m.class_id);
  return T("assignments").filter((a) => sc.includes(a.class_id) && a.status !== "draft").map((a) => {
    const r = assess(a, u); const cl = get("classes", a.class_id)!; const rel = r.grade?.status === "released";
    return { assignment: { id: a.id, title: a.title, topic: a.topic ?? null, max_marks: a.max_marks, deadline: a.deadline, class_id: cl.id, class_name: cl.name, class_color: cl.color, timezone: a.timezone },
      state: r.state, effective_deadline: iso(r.effective_deadline), received_at: r.submission?.received_at ?? null, final: rel ? r.final : null };
  });
}
on("GET", "/api/todo", (_, c) => { const items = studentItems(c.u()); const by = (st: string[]) => items.filter((i) => st.includes(i.state)).sort((x, y) => x.effective_deadline.localeCompare(y.effective_deadline));
  return { assigned: by(["pending", "not_open"]), missing: by(["missing"]), done: items.filter((i) => i.received_at).sort((x, y) => y.received_at!.localeCompare(x.received_at!)) }; });
function calEvents(u: Row, s: Date, e: Date) {
  const ev: Row[] = []; const staff = new Set(T("class_members").filter((m) => m.user_id === u.id && m.role !== "student").map((m) => m.class_id));
  for (const a of T("assignments")) if (staff.has(a.class_id) && D(a.deadline) >= s && D(a.deadline) < e) { const cl = get("classes", a.class_id)!;
    ev.push({ type: "deadline", id: a.id, title: a.title, at: a.deadline, class_name: cl.name, class_color: cl.color, topic: a.topic ?? null, state: a.status, link: `/assignments/${a.id}` }); }
  for (const i of studentItems(u)) { const at = D(i.effective_deadline); if (at >= s && at < e)
    ev.push({ type: "deadline", id: i.assignment.id, title: i.assignment.title, at: i.effective_deadline, class_name: i.assignment.class_name, class_color: i.assignment.class_color,
      topic: i.assignment.topic, state: i.state, extended: i.effective_deadline !== iso(D(i.assignment.deadline)), link: `/assignments/${i.assignment.id}` }); }
  const sd = iso(s).slice(0, 10), ed = iso(e).slice(0, 10);
  for (const h of T("holidays")) if (h.workspace_id === u.workspace_id && h.day >= sd && h.day < ed) ev.push({ type: "holiday", id: h.id, title: h.name, at: h.day + "T00:00:00Z", all_day: true, date: h.day });
  return ev.sort((x, y) => x.at.localeCompare(y.at));
}
on("GET", "/api/calendar", (_, c) => { const u = c.u(); const s = c.query.get("start") || "", e = c.query.get("end") || "";
  reqd(/^\d{4}-\d{2}-\d{2}$/.test(s) && /^\d{4}-\d{2}-\d{2}$/.test(e) && e > s, "start and end must be dates");
  if ((+new Date(e) - +new Date(s)) / 86400000 > 100) err(422, "Ask for up to 100 days at a time.");
  return { timezone: wsTz(u), events: calEvents(u, new Date(s + "T00:00:00+05:30"), new Date(e + "T00:00:00+05:30")) }; });
on("GET", "/api/calendar/download.ics", (_, c) => {
  const u = c.u(); const t = now(); const evs = calEvents(u, new Date(+t - 60 * 86400000), new Date(+t + 240 * 86400000));
  const esc = (x: string) => (x || "").replace(/\\/g, "\\\\").replace(/;/g, "\;").replace(/,/g, "\\,").replace(/\n/g, "\\n");
  const z = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const L = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Academia 360//Deadlines//EN", "CALSCALE:GREGORIAN", `X-WR-CALNAME:${esc("Academia 360 · " + u.name)}`];
  for (const e of evs) {
    L.push("BEGIN:VEVENT", `UID:${e.type}-${e.id}@academia360`, `DTSTAMP:${z(t)}`);
    if (e.all_day) L.push(`DTSTART;VALUE=DATE:${e.date.replace(/-/g, "")}`, `SUMMARY:${esc(e.title)} (holiday)`);
    else L.push(`DTSTART:${z(D(e.at))}`, `DTEND:${z(D(e.at))}`, `SUMMARY:${esc("Due: " + e.title)}`, `DESCRIPTION:${esc(e.class_name + (e.extended ? " · extended deadline" : ""))}`,
      "BEGIN:VALARM", "TRIGGER:-PT24H", "ACTION:DISPLAY", `DESCRIPTION:${esc(e.title)} is due tomorrow`, "END:VALARM");
    L.push("END:VEVENT");
  }
  L.push("END:VCALENDAR"); return file(L.join("\r\n") + "\r\n", "text/calendar", "academia360-deadlines.ics");
});

/* focus sessions */
function focusSummary(u: Row) {
  const tz = wsTz(u); const today = localDay(now(), tz); const per = new Map<string, number>(); const perA = new Map<string, number>();
  const dayStr = (n: number) => localDay(new Date(+now() - n * 86400000), tz);
  const week = new Set(Array.from({ length: 7 }, (_, i) => dayStr(i)));
  const rows = T("focus_sessions").filter((r) => r.user_id === u.id);
  for (const r of rows) { const d = localDay(D(r.ended_at), tz); per.set(d, (per.get(d) || 0) + r.minutes); if (r.assignment_id && week.has(d)) perA.set(r.assignment_id, (perA.get(r.assignment_id) || 0) + r.minutes); }
  let streak = 0; let i = per.get(today) ? 0 : 1; while (per.get(dayStr(i))) { streak++; i++; }
  return { today_minutes: per.get(today) || 0, week_minutes: [...week].reduce((s, d) => s + (per.get(d) || 0), 0), streak_days: streak,
    sessions_today: rows.filter((r) => localDay(D(r.ended_at), tz) === today).length,
    days: Array.from({ length: 7 }, (_, k) => { const d = dayStr(6 - k); return { date: d, minutes: per.get(d) || 0 }; }),
    by_assignment: [...perA.entries()].sort((x, y) => y[1] - x[1]).slice(0, 5).map(([aid, minutes]) => ({ assignment_id: aid, title: get("assignments", aid)?.title, minutes })).filter((x) => x.title) };
}
on("POST", "/api/focus", (_, c) => { const u = c.u(); const m = num(c.json.minutes); if (!(m >= 1 && m <= 180)) err(422, "minutes: must be between 1 and 180");
  const aid = c.json.assignment_id || null; if (aid) { const a = get("assignments", aid); if (!a) err(404, "Assignment not found"); requireMember(a!.class_id, u); }
  T("focus_sessions").push({ id: uid(), user_id: u.id, assignment_id: aid, minutes: m, ended_at: iso(now()) }); return focusSummary(u); });
on("GET", "/api/focus/summary", (_, c) => focusSummary(c.u()));

/* your data */
on("GET", "/api/auth/export", (_, c) => {
  const u = c.u(); const strip = (r: Row) => { const o = { ...r }; for (const k of ["password_hash", "stored_path", "path", "face_embedding", "calendar_token", "token_hash"]) delete o[k]; return o; };
  const mine = (t: string, k: string) => T(t).filter((r) => r[k] === u.id).map(strip);
  const data = { exported_at: iso(now()), profile: profileOut(u), face_template_stored: !!u.face_embedding, profile_photo_stored: !!u.photo_path,
    class_memberships: mine("class_members", "user_id"), submissions: mine("submissions", "student_id"), grades: mine("grades", "student_id"),
    extension_requests: mine("extensions", "student_id"), re_evaluation_requests: mine("appeals", "student_id"), comments: mine("comments", "author_id"),
    focus_sessions: mine("focus_sessions", "user_id"), notifications: mine("notifications", "user_id") };
  return file(JSON.stringify(data, null, 2), "application/json", "academia360-my-data.json");
});

/* --- classes --- */
const COLORS = ["indigo", "emerald", "amber", "rose", "sky", "violet", "teal", "orange"];
on("GET", "/api/classes", (_, c) => {
  const u = c.u(); const t = now();
  return T("class_members").filter((m) => m.user_id === u.id).map((m) => get("classes", m.class_id)!).sort((a, b) => a.created_at.localeCompare(b.created_at)).map((cl) => {
    const as = T("assignments").filter((a) => a.class_id === cl.id && a.status !== "draft");
    const up = as.filter((a) => D(a.deadline) > t).sort((x, y) => +D(x.deadline) - +D(y.deadline));
    return classOut(cl, classRole(cl.id, u.id), { students: studentIds(cl.id).length, assignments: as.length, teacher: get("users", cl.owner_id)?.name, next_deadline: up[0]?.deadline ?? null, next_title: up[0]?.title ?? null });
  });
});
on("POST", "/api/classes", (_, c) => {
  const u = c.u(); if (u.role === "student") err(403, "Teachers only");
  reqd(String(c.json.name || "").trim().length >= 2, "name: String should have at least 2 characters");
  const count = T("classes").filter((x) => x.owner_id === u.id).length;
  const cl: Row = { id: uid(), workspace_id: u.workspace_id, owner_id: u.id, join_code: rand(6), color: COLORS.includes(c.json.color) ? c.json.color : COLORS[count % 8], archived: false, created_at: iso(now()),
    name: c.json.name.trim(), subject_code: c.json.subject_code || null, section: c.json.section || null, term: c.json.term || null, description: c.json.description || null };
  T("classes").push(cl); T("class_members").push({ id: uid(), class_id: cl.id, user_id: u.id, role: "teacher", created_at: iso(now()) });
  audit("class.created", "class", cl.id, u.id, { name: cl.name }, cl.workspace_id);
  return classOut(cl, "teacher", { students: 0, assignments: 0 });
});
on("POST", "/api/classes/join", (_, c) => {
  const u = c.u(); const cl = T("classes").find((x) => x.join_code === String(c.json.code || "").trim().toUpperCase());
  if (!cl || cl.archived) err(404, "No active class with that code");
  if (classRole(cl!.id, u.id)) err(409, "You are already in this class");
  if (u.role !== "student") err(403, "Only student accounts can join with a code. Ask the owner to add you as a TA.");
  if (cl!.workspace_id !== u.workspace_id) err(404, "No active class with that code");
  T("class_members").push({ id: uid(), class_id: cl!.id, user_id: u.id, role: "student", created_at: iso(now()) });
  audit("class.joined", "class", cl!.id, u.id); notify([cl!.owner_id], "class.joined", `${u.name} joined ${cl!.name}`, "", `/classes/${cl!.id}`);
  return classOut(cl!, "student");
});
on("GET", "/api/classes/:id", ([id], c) => {
  const u = c.u(); const role = requireMember(id, u); const cl = get("classes", id)!;
  const mem = T("class_members").filter((m) => m.class_id === id);
  const staff = mem.filter((m) => m.role !== "student").map((m) => ({ ...userOut(get("users", m.user_id)!), class_role: m.role }));
  const studs = mem.filter((m) => m.role === "student").map((m) => ({ ...userOut(get("users", m.user_id)!), class_role: "student", joined_at: m.created_at })).sort((a, b) => a.name.localeCompare(b.name));
  return classOut(cl, role, { staff, students: role !== "student" ? studs : [], student_count: studs.length,
    invites: role !== "student" ? T("class_invites").filter((i) => i.class_id === id).map((i) => ({ id: i.id, email: i.email, name: i.name, roll_number: i.roll_number })) : [] });
});
on("POST", "/api/classes/:id/regenerate-code", ([id], c) => { requireStaff(id, c.u()); const cl = get("classes", id)!; cl.join_code = rand(6); return { join_code: cl.join_code }; });
on("POST", "/api/classes/:id/roster/import", async ([id], c) => {
  const u = c.u(); requireStaff(id, u);
  const f = c.form?.get("file") as File | null; reqd(f, "Choose a CSV file");
  const raw = (await f!.text()).replace(/^﻿/, "");
  const lines = raw.split(/\r?\n/).filter((l) => l.trim());
  const head = (lines.shift() || "").split(",").map((h) => h.trim().toLowerCase());
  reqd(head.includes("email"), "The CSV needs a header row with at least an 'email' column (optionally name, roll_number).");
  let added = 0, invited = 0, skipped = 0; const errors: string[] = [];
  lines.forEach((line, i) => {
    const cells = line.split(","); const row: Row = {}; head.forEach((h, j) => (row[h] = (cells[j] || "").trim()));
    const email = (row.email || "").toLowerCase();
    if (!email.includes("@")) { errors.push(`Row ${i + 2}: invalid email '${email}'`); return; }
    const ex = T("users").find((x) => x.email === email);
    if (ex) {
      if (ex.role !== "student") { errors.push(`Row ${i + 2}: ${email} is not a student account`); return; }
      if (classRole(id, ex.id)) { skipped++; return; }
      T("class_members").push({ id: uid(), class_id: id, user_id: ex.id, role: "student", created_at: iso(now()) }); added++;
    } else if (T("class_invites").some((x) => x.class_id === id && x.email === email)) skipped++;
    else { T("class_invites").push({ id: uid(), class_id: id, email, name: row.name || null, roll_number: row.roll_number || null, created_at: iso(now()) }); invited++; }
  });
  audit("roster.imported", "class", id, u.id, { added, invited, skipped, errors: errors.length });
  return { added, invited, skipped, errors: errors.slice(0, 50) };
});
on("DELETE", "/api/classes/:id/members/:uid", ([id, mid], c) => {
  const u = c.u(); if (requireStaff(id, u) !== "teacher") err(403, "Only the class teacher can remove members");
  const m = T("class_members").find((x) => x.class_id === id && x.user_id === mid); if (!m || m.role === "teacher") err(404, "Member not found");
  S.tables.class_members = T("class_members").filter((x) => x !== m); audit("class.member_removed", "class", id, u.id, { user_id: mid }); return { ok: true };
});
on("POST", "/api/classes/:id/members/:uid/role", ([id, mid], c) => {
  const u = c.u(); if (requireStaff(id, u) !== "teacher") err(403, "Only the class teacher can change roles");
  const m = T("class_members").find((x) => x.class_id === id && x.user_id === mid); if (!m || m.role === "teacher") err(404, "Member not found");
  m!.role = c.json.role; audit("class.role_changed", "class", id, u.id, { user_id: mid, role: c.json.role }); return { ok: true };
});
on("GET", "/api/classes/:id/announcements", ([id], c) => {
  requireMember(id, c.u());
  return T("comments").filter((x) => x.class_id === id && x.is_announcement).sort((a, b) => b.created_at.localeCompare(a.created_at)).map((r) => ({ id: r.id, body: r.body, created_at: r.created_at, author: get("users", r.author_id)?.name }));
});
on("POST", "/api/classes/:id/announcements", ([id], c) => {
  const u = c.u(); requireStaff(id, u); const cl = get("classes", id)!;
  const r = { id: uid(), class_id: id, assignment_id: null, author_id: u.id, body: c.json.body, is_announcement: true, created_at: iso(now()) };
  T("comments").push(r); notify(studentIds(id), "announcement", `New announcement in ${cl.name}`, String(c.json.body).slice(0, 140), `/classes/${id}`); return { id: r.id };
});
/* --- notes exchange and notices: mirrors app/modules/community.py and services/moderation.py --- */
const NOTE_TYPES = ["pdf", "docx", "pptx", "txt", "md", "png", "jpg", "jpeg"];
const EXPLICIT = ["porn", "porno", "pornography", "nude", "nudes", "nsfw", "xxx", "sex video", "sexting", "onlyfans", "blowjob", "handjob", "hentai", "camgirl", "escort service"];
const ABUSIVE = ["kill yourself", "kys", "go die"];
const PROFANITY = ["fuck", "fucking", "motherfucker", "bitch", "bastard", "slut", "whore", "dickhead", "asshole"];
const PHONE = /(?<!\d)(?:\+?91[\s-]?)?[6-9]\d{9}(?!\d)/;
const SCREEN_PROMPT = `You are screening a file that a college student wants to share with classmates as study notes.
Classmates of all backgrounds will see it, and teachers will review it.
Answer with ONLY a JSON object:
{"verdict": "block" | "flag" | "ok",
 "categories": [zero or more of "sexual", "nudity", "hate", "harassment", "violence", "self_harm", "drugs", "personal_data", "not_study_material", "spam", "cheating"],
 "reason": "one short sentence a teacher can act on"}
Use "block" only for clearly sexual or nude content, hate, harassment, threats, or self-harm content.
Use "flag" for borderline content, someone's personal data (phone numbers, addresses, ID numbers),
leaked exam papers or answer keys, advertising, or a file that isn't study material.
Use "ok" for normal notes, slides, diagrams, handwritten pages, solved examples and summaries.`;
type Screen = { result: string; reasons: string[]; categories: string[]; checked_by: string[] };
const ORDER: Row = { clean: 0, flagged: 1, blocked: 2 };
const newScreen = (): Screen => ({ result: "clean", reasons: [], categories: [], checked_by: [] });
function raiseTo(s: Screen, level: string, reason: string, ...cats: string[]) {
  if (ORDER[level] > ORDER[s.result]) s.result = level;
  if (!s.reasons.includes(reason)) s.reasons.push(reason);
  for (const c of cats) if (!s.categories.includes(c)) s.categories.push(c);
}
const hits = (text: string, terms: string[]) => { const low = text.toLowerCase(); return terms.filter((t) => new RegExp(`(?<![a-z])${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z])`).test(low)); };
function keywordScreen(s: Screen, text: string) {
  if (!s.checked_by.includes("keywords")) s.checked_by.push("keywords");
  let h = hits(text, EXPLICIT); if (h.length) raiseTo(s, "blocked", `Contains sexual or explicit terms (${h.slice(0, 3).join(", ")}).`, "sexual");
  if (hits(text, ABUSIVE).length) raiseTo(s, "blocked", "Contains abusive language aimed at someone.", "harassment");
  h = hits(text, PROFANITY); if (h.length) raiseTo(s, "flagged", `Contains profanity (${h.slice(0, 3).join(", ")}).`, "harassment");
  if (PHONE.test(text)) raiseTo(s, "flagged", "Contains what looks like a phone number.", "personal_data");
}
async function screenFile(name: string, text: string, data: Uint8Array, ctype: string): Promise<Screen> {
  const s = newScreen(); keywordScreen(s, `${name}\n${text}`);
  const sample = await sampler(); if (!sample) return s;
  let images: Blob[] = [];
  const scanned = (text.match(/\w+/g) || []).length < 20;
  if (scanned && (ctype.startsWith("image/") || ctype === "application/pdf")) {
    const lim = await sample.limits().catch(() => null);
    if (lim?.images) images = ctype === "application/pdf" ? await (await import("./extract")).pdfPageImages(data, Math.min(lim.images.maxCount, 3)).catch(() => []) : [await shrink(new Blob([data as BlobPart], { type: ctype }), 1200, 0.85)];
  }
  try {
    const out = await sample.json(`${SCREEN_PROMPT}\n\nFile name: ${name}\nText from the file (may be empty for images or scans):\n"""\n${text.slice(0, 8000)}\n"""`, { images: images.length ? images : undefined, cache: false });
    s.checked_by.push("ai");
    const cats = (Array.isArray(out?.categories) ? out.categories : []).filter((c: any) => typeof c === "string");
    const reason = String(out?.reason || "").trim().slice(0, 300) || "Flagged by the automatic check.";
    if (out?.verdict === "block") raiseTo(s, "blocked", reason, ...cats); else if (out?.verdict === "flag") raiseTo(s, "flagged", reason, ...cats);
  } catch { raiseTo(s, "flagged", "The automatic content check couldn't run; check this file by hand."); }
  return s;
}
function mergeScreens(list: Screen[], extra: string): Screen {
  const t = newScreen(); keywordScreen(t, extra);
  for (const s of list) { for (const r of s.reasons) raiseTo(t, s.result, r, ...s.categories); t.checked_by = [...new Set([...t.checked_by, ...s.checked_by])].sort(); }
  return t;
}
const isStaffIn = (cid: string, uid_: string) => ["teacher", "ta"].includes(classRole(cid, uid_) || "");
function noteOut(n: Row, viewer: Row, staff: boolean): Row {
  const votes = T("note_votes").filter((v) => v.note_id === n.id); const mine = n.uploader_id === viewer.id; const up = get("users", n.uploader_id)!;
  const o: Row = { id: n.id, class_id: n.class_id, title: n.title, description: n.description, topic: n.topic, status: n.status,
    files: (n.files || []).map((f: Row) => ({ id: f.id, name: f.name, size: f.size, content_type: f.content_type })),
    uploader: { id: up.id, name: up.name, is_staff: isStaffIn(n.class_id, up.id) }, created_at: n.created_at, downloads: n.downloads || 0, mine,
    helpful: votes.filter((v) => v.kind === "helpful").length, i_found_helpful: votes.some((v) => v.kind === "helpful" && v.user_id === viewer.id),
    i_reported: votes.some((v) => v.kind === "report" && v.user_id === viewer.id) };
  if (staff || mine) { o.decision_reason = n.decision_reason ?? null; o.decided_at = n.decided_at ?? null; }
  if (staff) { o.screen = n.screen; o.reports = votes.filter((v) => v.kind === "report").map((v) => ({ reason: v.reason, at: v.created_at })); }
  else if (mine && n.status === "rejected") o.screen = n.screen?.result === "blocked" ? { result: "blocked", reasons: n.screen.reasons || [] } : null;
  return o;
}
function noteFor(id: string, u: Row): [Row, boolean] {
  const n = get("notes", id); if (!n) err(404, "Notes not found");
  const staff = ["teacher", "ta"].includes(requireMember(n!.class_id, u));
  if (!staff && n!.status !== "published" && n!.uploader_id !== u.id) err(404, "Notes not found");
  return [n!, staff];
}
on("GET", "/api/classes/:id/notes", ([id], c) => { const u = c.u(); const staff = ["teacher", "ta"].includes(requireMember(id, u)); const st = c.query.get("status");
  return T("notes").filter((n) => n.class_id === id && (staff ? !st || n.status === st : n.status === "published" || n.uploader_id === u.id))
    .sort((a, b) => b.created_at.localeCompare(a.created_at)).map((n) => noteOut(n, u, staff)); });
on("POST", "/api/classes/:id/notes", async ([id], c) => {
  const u = c.u(); const staff = ["teacher", "ta"].includes(requireMember(id, u)); const fm = c.form; if (!fm) err(422, "Send the form as multipart data.");
  const title = String(fm!.get("title") || "").trim(); reqd(title.length >= 3, "Give the notes a title of at least 3 characters.");
  const description = String(fm!.get("description") || "").trim().slice(0, 2000); const topic = String(fm!.get("topic") || "").trim().slice(0, 80) || null;
  const files = fm!.getAll("files").filter((x) => x instanceof File && (x as File).name) as File[];
  if (files.length < 1 || files.length > 5) err(422, "Attach one to five files.");
  const checked: [File, Uint8Array, Row][] = [];
  for (const f of files) {
    const data = new Uint8Array(await f.arrayBuffer()); const info: Row = inspect(data, f.name, NOTE_TYPES, 5);
    if (["pdf", "docx", "pptx"].includes(info.ext)) {
      const ex = await import("./extract");
      try { info.text = info.ext === "pdf" ? (await ex.pdfText(data)).text : info.ext === "docx" ? await ex.docxText(data) : (await ex.pptxText(data)).text; }
      catch { err(422, `${f.name}: the file could not be opened.`); }
    }
    checked.push([f, data, info]);
  }
  const cl = get("classes", id)!; const nid = uid();
  const n: Row = { id: nid, class_id: id, uploader_id: u.id, title: title.slice(0, 200), description, topic, files: [], status: "pending", screen: {},
    reviewer_id: null, decision_reason: null, decided_at: null, downloads: 0, created_at: iso(now()), updated_at: iso(now()) };
  const screens: Screen[] = [];
  for (const [f, data, info] of checked) {
    if (!staff) screens.push(await screenFile(f.name, info.text || "", data, info.content_type));
    const fid = uid(); S.files[`note:${nid}:${fid}`] = b64.enc(data);
    n.files.push({ id: fid, name: safeName(f.name), size: info.size, content_type: info.content_type, path: `note:${nid}:${fid}`, sha256: info.sha });
  }
  if (staff) {
    Object.assign(n, { status: "published", reviewer_id: u.id, decided_at: iso(now()), screen: { result: "clean", reasons: [], categories: [], checked_by: ["staff upload"] } });
    notify(studentIds(id), "note.new", `${u.name} shared notes in ${cl.name}: ${n.title}`, n.topic || "", `/classes/${id}?tab=notes`);
  } else {
    const r = mergeScreens(screens, `${title}\n${description}`); n.screen = r;
    if (r.result === "blocked") {
      Object.assign(n, { status: "rejected", decided_at: iso(now()), decision_reason: "Blocked by the automatic content check: " + r.reasons.join(" ") });
      for (const f of n.files) delete S.files[f.path];
      notify(staffIds(id), "note.blocked", `Blocked upload from ${u.name} in ${cl.name}`, r.reasons.join("; ").slice(0, 140), `/classes/${id}?tab=notes`);
    } else notify(staffIds(id), "note.review", `${r.result === "flagged" ? "Flagged notes" : "Notes"} to review from ${u.name}: ${n.title}`, cl.name, `/classes/${id}?tab=notes`);
  }
  T("notes").push(n);
  audit("note.shared", "note", nid, u.id, { class_id: id, status: n.status, screen: n.screen.result, files: n.files.length });
  return noteOut(n, u, staff);
});
on("GET", "/api/notes/review", (_, c) => { const u = c.u();
  const cids = new Set(T("class_members").filter((m) => m.user_id === u.id && ["teacher", "ta"].includes(m.role)).map((m) => m.class_id));
  return T("notes").filter((n) => cids.has(n.class_id) && ["pending", "hidden"].includes(n.status)).sort((a, b) => a.created_at.localeCompare(b.created_at))
    .map((n) => ({ ...noteOut(n, u, true), class_name: get("classes", n.class_id)?.name })); });
on("GET", "/api/notes/:id/files/:fid", ([id, fid], c) => { const u = c.u(); const [n, staff] = noteFor(id, u);
  const f = (n.files || []).find((x: Row) => x.id === fid); if (!f || !S.files[f.path]) err(404, "File not found");
  if (n.status === "published" && n.uploader_id !== u.id && !staff) n.downloads = (n.downloads || 0) + 1;
  return file(b64.dec(S.files[f.path]), f.content_type, f.name); });
on("POST", "/api/notes/:id/helpful", ([id], c) => { const u = c.u(); const [n, staff] = noteFor(id, u);
  if (n.status !== "published") err(409, "Only published notes can be marked helpful.");
  const i = T("note_votes").findIndex((v) => v.note_id === id && v.user_id === u.id && v.kind === "helpful");
  if (i >= 0) T("note_votes").splice(i, 1); else T("note_votes").push({ id: uid(), note_id: id, user_id: u.id, kind: "helpful", reason: null, created_at: iso(now()) });
  return noteOut(n, u, staff); });
on("POST", "/api/notes/:id/report", ([id], c) => { const u = c.u(); const [n] = noteFor(id, u); const reason = String(c.json.reason || "").trim();
  reqd(reason.length >= 3, "Say briefly what's wrong (at least 3 characters).");
  if (n.uploader_id === u.id) err(422, "You can't report your own notes. Delete them instead.");
  if (T("note_votes").some((v) => v.note_id === id && v.user_id === u.id && v.kind === "report")) err(409, "You've already reported these notes.");
  T("note_votes").push({ id: uid(), note_id: id, user_id: u.id, kind: "report", reason: reason.slice(0, 500), created_at: iso(now()) });
  const reports = T("note_votes").filter((v) => v.note_id === id && v.kind === "report").length;
  const hidden = n.status === "published" && reports >= 3; if (hidden) n.status = "hidden";
  notify(staffIds(n.class_id), "note.reported", `Notes reported${hidden ? " and hidden" : ""}: ${n.title}`, reason.slice(0, 140), `/classes/${n.class_id}?tab=notes`);
  audit("note.reported", "note", id, u.id, { reports, hidden }); return { ok: true, hidden }; });
on("POST", "/api/notes/:id/decision", ([id], c) => { const u = c.u(); const [n, staff] = noteFor(id, u); if (!staff) err(403, "Only class staff can approve notes");
  const approve = !!c.json.approve; const reason = String(c.json.reason || "").trim();
  if (!approve && !reason) err(422, "Give a reason so the student knows what to change.");
  if (approve && n.status === "rejected" && n.screen?.result === "blocked") err(409, "Blocked uploads can't be published; their files were not kept.");
  Object.assign(n, { status: approve ? "published" : "rejected", reviewer_id: u.id, decided_at: iso(now()), decision_reason: reason || null });
  if (approve) S.tables.note_votes = T("note_votes").filter((v) => !(v.note_id === id && v.kind === "report"));
  const cl = get("classes", n.class_id)!;
  if (n.uploader_id !== u.id) notify([n.uploader_id], "note.decided", `Your notes “${n.title}” were ${approve ? "published" : "not approved"}`, reason, `/classes/${n.class_id}?tab=notes`);
  if (approve) notify(studentIds(n.class_id).filter((s) => s !== n.uploader_id), "note.new", `New notes in ${cl.name}: ${n.title}`, `Shared by ${get("users", n.uploader_id)?.name}`, `/classes/${n.class_id}?tab=notes`);
  audit(approve ? "note.approved" : "note.rejected", "note", id, u.id, { reason: reason || null }); return noteOut(n, u, staff); });
on("DELETE", "/api/notes/:id", ([id], c) => { const u = c.u(); const [n, staff] = noteFor(id, u);
  if (!staff && n.uploader_id !== u.id) err(403, "You can only delete your own notes");
  for (const f of n.files || []) delete S.files[f.path];
  S.tables.notes = T("notes").filter((x) => x.id !== id); S.tables.note_votes = T("note_votes").filter((v) => v.note_id !== id);
  audit("note.deleted", "note", id, u.id, { title: n.title }); return { ok: true }; });

const ALERT_KINDS = ["general", "practical", "test", "bring", "cancelled", "room", "deadline"];
function alertOut(a: Row, viewer: Row, staff: boolean, className?: string): Row {
  const o: Row = { id: a.id, class_id: a.class_id, kind: a.kind, priority: a.priority, title: a.title, body: a.body, expires_at: a.expires_at ?? null,
    created_at: a.created_at, author: get("users", a.author_id)?.name, active: !a.expires_at || D(a.expires_at) > now() };
  if (className) o.class_name = className;
  const reads = T("alert_reads").filter((r) => r.alert_id === a.id);
  if (staff) { const st = new Set(studentIds(a.class_id)); o.seen = reads.filter((r) => st.has(r.user_id)).length; o.students = st.size; }
  else o.seen_by_me = reads.some((r) => r.user_id === viewer.id);
  return o;
}
on("GET", "/api/classes/:id/alerts", ([id], c) => { const u = c.u(); const staff = ["teacher", "ta"].includes(requireMember(id, u));
  return T("alerts").filter((a) => a.class_id === id).sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 100).map((a) => alertOut(a, u, staff)); });
on("POST", "/api/classes/:id/alerts", ([id], c) => { const u = c.u(); requireStaff(id, u); const b = c.json; const cl = get("classes", id)!;
  const title = String(b.title || "").trim(); reqd(title.length >= 3 && title.length <= 160, "title: give the notice a title of 3 to 160 characters");
  const kind = b.kind || "general"; if (!ALERT_KINDS.includes(kind)) err(422, `kind must be one of ${ALERT_KINDS.join(", ")}`);
  const priority = b.priority || "normal"; if (!["normal", "important", "urgent"].includes(priority)) err(422, "priority must be normal, important or urgent");
  if (b.expires_at && D(b.expires_at) <= now()) err(422, "Pick a time in the future for the notice to end.");
  const a = { id: uid(), class_id: id, author_id: u.id, kind, priority, title, body: String(b.body || "").trim().slice(0, 2000),
    expires_at: b.expires_at ? iso(D(b.expires_at)) : null, created_at: iso(now()), updated_at: iso(now()) };
  T("alerts").push(a);
  notify(studentIds(id), "alert", `${priority === "urgent" ? "Urgent: " : priority === "important" ? "Important: " : ""}${title}`, `${cl.name} · ${a.body.slice(0, 120)}`, "/");
  audit("alert.posted", "alert", a.id, u.id, { class_id: id, priority, kind }); return alertOut(a, u, true); });
on("DELETE", "/api/alerts/:id", ([id], c) => { const u = c.u(); const a = get("alerts", id); if (!a) err(404, "Notice not found"); requireStaff(a!.class_id, u);
  S.tables.alerts = T("alerts").filter((x) => x.id !== id); S.tables.alert_reads = T("alert_reads").filter((r) => r.alert_id !== id); return { ok: true }; });
on("POST", "/api/alerts/:id/seen", ([id], c) => { const u = c.u(); const a = get("alerts", id); if (!a) err(404, "Notice not found"); requireMember(a!.class_id, u);
  if (!T("alert_reads").some((r) => r.alert_id === id && r.user_id === u.id)) T("alert_reads").push({ id: uid(), alert_id: id, user_id: u.id, read_at: iso(now()) });
  return { ok: true }; });
on("GET", "/api/alerts/:id/seen", ([id], c) => { const u = c.u(); const a = get("alerts", id); if (!a) err(404, "Notice not found"); requireStaff(a!.class_id, u);
  const reads = new Map(T("alert_reads").filter((r) => r.alert_id === id).map((r) => [r.user_id, r.read_at]));
  return studentIds(a!.class_id).map((s) => get("users", s)!).sort((x, y) => x.name.localeCompare(y.name))
    .map((p) => ({ id: p.id, name: p.name, roll_number: p.roll_number, seen_at: reads.get(p.id) ?? null })); });
on("GET", "/api/alerts/active", (_, c) => { const u = c.u();
  const cids = new Set(T("class_members").filter((m) => m.user_id === u.id && m.role === "student").map((m) => m.class_id));
  const n = now(); const rank: Row = { urgent: 0, important: 1, normal: 2 };
  return T("alerts").filter((a) => cids.has(a.class_id) && (a.expires_at ? D(a.expires_at) > n : +n - +D(a.created_at) < 7 * 86400000))
    .sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 30).map((a) => alertOut(a, u, false, get("classes", a.class_id)?.name))
    .sort((a, b) => Number(a.seen_by_me) - Number(b.seen_by_me) || rank[a.priority] - rank[b.priority]); });

on("GET", "/api/classes/:id/analytics", ([id], c) => { requireStaff(id, c.u()); return classAnalytics(id); });

/* --- assignments --- */
const POLICY_FIELDS = ["deadline", "timezone", "grace_minutes", "penalty_rate", "penalty_mode", "penalty_unit", "day_counting", "rounding", "max_penalty", "min_marks", "hard_cutoff", "max_marks"];
function checkAssignment(b: Row) {
  reqd(String(b.title || "").trim().length >= 2, "title: String should have at least 2 characters");
  reqd(num(b.max_marks) > 0, "max_marks: Input should be greater than 0");
  for (const k of ["deadline", "opens_at", "hard_cutoff"]) if (b[k] && !isDate(b[k])) err(422, `${k}: datetime must include a timezone offset`);
  reqd(b.deadline, "deadline: Field required");
  const crit = b.criteria || [];
  const sum = q2(crit.reduce((s: number, x: Row) => s + num(x.max_marks), 0));
  if (crit.length && sum !== q2(num(b.max_marks))) err(422, `Rubric criteria add up to ${sum}, but maximum marks is ${b.max_marks}`);
  try {
    validate({ max_marks: num(b.max_marks), deadline: D(b.deadline), timezone: b.timezone || "Asia/Kolkata", grace_minutes: num(b.grace_minutes), penalty_rate: num(b.penalty_rate),
      penalty_mode: b.penalty_mode || "absolute", unit: b.penalty_unit || "day", day_counting: b.day_counting || "calendar", rounding: b.rounding || "ceil",
      max_penalty: b.max_penalty ?? null, min_marks: num(b.min_marks), hard_cutoff: D(b.hard_cutoff), holidays: new Set(), weekend_days: new Set() });
  } catch (e) { err(422, `Invalid policy: ${(e as Error).message}`); }
  if (b.opens_at && D(b.opens_at) >= D(b.deadline)) err(422, "The opening time must be before the deadline");
}
function applyAssignment(a: Row, b: Row) {
  const f = ["title", "description", "kind", "topic", "max_marks", "opens_at", "deadline", "timezone", "grace_minutes", "penalty_rate", "penalty_mode", "penalty_unit", "day_counting", "rounding", "max_penalty", "min_marks", "hard_cutoff", "allowed_types", "max_file_mb", "max_versions", "graded_version", "status", "marking_style"];
  const defaults: Row = { description: "", kind: "document", topic: null, timezone: "Asia/Kolkata", grace_minutes: 0, penalty_rate: 0, penalty_mode: "absolute", penalty_unit: "day", day_counting: "calendar", rounding: "ceil", max_penalty: null, min_marks: 0, opens_at: null, hard_cutoff: null, allowed_types: DEFAULT_TYPES, max_file_mb: 25, max_versions: 10, graded_version: "latest", status: "published", marking_style: "moderate" };
  for (const k of f) a[k] = b[k] !== undefined ? b[k] : a[k] ?? defaults[k];
  for (const k of ["deadline", "opens_at", "hard_cutoff"]) if (a[k]) a[k] = iso(D(a[k]));
  a.topic = String(a.topic || "").trim().slice(0, 80) || null;
  if (!a.allowed_types?.length) a.allowed_types = DEFAULT_TYPES;
  if (!["lenient", "moderate", "strict"].includes(a.marking_style)) a.marking_style = "moderate";
}
function syncCriteria(aid: string, crit: Row[]) {
  const keep: Row[] = [];
  crit.forEach((x, i) => {
    let row = x.id ? T("rubric_criteria").find((r) => r.id === x.id && r.assignment_id === aid) : undefined;
    if (!row) { row = { id: uid(), assignment_id: aid }; T("rubric_criteria").push(row); }
    Object.assign(row, { title: x.title, description: x.description || "", max_marks: num(x.max_marks), position: i,
      model_answer: String(x.model_answer || "").trim().slice(0, 10000) || null }); keep.push(row);
  });
  S.tables.rubric_criteria = T("rubric_criteria").filter((r) => r.assignment_id !== aid || keep.includes(r));
}
on("GET", "/api/classes/:id/assignments", ([id], c) => {
  const u = c.u(); const role = requireMember(id, u);
  const rows = T("assignments").filter((a) => a.class_id === id && (role !== "student" || a.status !== "draft")).sort((x, y) => y.deadline.localeCompare(x.deadline));
  const st = role !== "student" ? studentsOf(id) : [];
  return rows.map((a) => {
    const p = policyFor(a);
    if (role === "student") return assignmentOut(a, { me: assessmentOut(assess(a, u, p), false) });
    const r = st.map((s) => assess(a, s, p));
    return assignmentOut(a, { stats: { students: r.length, submitted: r.filter((x) => x.submission).length, late: r.filter((x) => x.evaluation?.status === "late").length,
      missing: r.filter((x) => x.state === "missing").length, graded: r.filter((x) => x.grade).length, released: r.filter((x) => x.grade?.status === "released").length } }, true);
  });
});
on("POST", "/api/classes/:id/assignments", ([id], c) => {
  const u = c.u(); requireStaff(id, u); checkAssignment(c.json);
  const a: Row = { id: uid(), class_id: id, created_by: u.id, created_at: iso(now()) }; applyAssignment(a, c.json); T("assignments").push(a); syncCriteria(a.id, c.json.criteria || []);
  const cl = get("classes", id)!;
  audit("assignment.created", "assignment", a.id, u.id, { ...Object.fromEntries(POLICY_FIELDS.map((k) => [k, a[k]])), title: a.title }, cl.workspace_id);
  if (a.status === "published") notify(studentIds(id), "assignment.new", `New assignment: ${a.title}`, `${cl.name} · due ${a.deadline}`, `/assignments/${a.id}`);
  return assignmentOut(a, {}, true);
});
on("GET", "/api/assignments/:id", ([id], c) => {
  const u = c.u(); const [a, role] = assignmentFor(id, u);
  return assignmentOut(a, { class_name: get("classes", a.class_id)!.name, role, ...(role === "student" ? { me: assessmentOut(assess(a, u), false) } : {}) }, role !== "student");
});
on("PUT", "/api/assignments/:id", ([id], c) => {
  const u = c.u(); const [a] = assignmentFor(id, u); requireStaff(a.class_id, u); checkAssignment(c.json);
  const before = Object.fromEntries(POLICY_FIELDS.map((k) => [k, a[k]])); const wasDraft = a.status === "draft";
  const copy = { ...a }; applyAssignment(copy, c.json);
  const changed: Row = {};
  for (const k of POLICY_FIELDS) { const x = before[k], y = copy[k]; const same = x && y && typeof x === "string" && isDate(x) ? +D(x) === +D(y) : String(x ?? null) === String(y ?? null); if (!same) changed[k] = { from: x, to: y }; }
  if (Object.keys(changed).length && !wasDraft && !c.json.change_reason) err(422, "Changing the deadline or penalty policy of a published assignment needs a reason (students will see it).");
  Object.assign(a, copy); syncCriteria(a.id, c.json.criteria || []);
  audit("assignment.updated", "assignment", a.id, u.id, { policy_changes: changed, reason: c.json.change_reason ?? null });
  if (wasDraft && a.status === "published") notify(studentIds(a.class_id), "assignment.new", `New assignment: ${a.title}`, "", `/assignments/${a.id}`);
  else if (Object.keys(changed).length && a.status === "published") notify(studentIds(a.class_id), "assignment.policy_changed", `Deadline or policy updated: ${a.title}`, `Reason: ${c.json.change_reason}. Penalties are recalculated automatically.`, `/assignments/${a.id}`);
  return assignmentOut(a, {}, true);
});
on("DELETE", "/api/assignments/:id", ([id], c) => {
  const u = c.u(); const [a] = assignmentFor(id, u); if (requireStaff(a.class_id, u) !== "teacher") err(403, "Only the class teacher can delete assignments");
  if (T("submissions").some((s) => s.assignment_id === id)) err(409, "This assignment has submissions and cannot be deleted. Close it instead.");
  audit("assignment.deleted", "assignment", id, u.id, { title: a.title });
  S.tables.assignments = T("assignments").filter((x) => x.id !== id); S.tables.rubric_criteria = T("rubric_criteria").filter((x) => x.assignment_id !== id); return { ok: true };
});
on("POST", "/api/assignments/:id/duplicate", ([id], c) => {
  const u = c.u(); const [a] = assignmentFor(id, u); requireStaff(a.class_id, u);
  const shift = num(c.json.shift_days, 7) * 86400000; const sh = (s: string | null) => (s ? iso(new Date(+D(s) + shift)) : null);
  const b: Row = { ...a, id: uid(), created_by: u.id, created_at: iso(now()), title: c.json.title || `${a.title} (copy)`, deadline: sh(a.deadline), opens_at: sh(a.opens_at), hard_cutoff: sh(a.hard_cutoff), status: "draft" };
  T("assignments").push(b); criteriaOf(a.id).forEach((x) => T("rubric_criteria").push({ ...x, id: uid(), assignment_id: b.id }));
  audit("assignment.duplicated", "assignment", b.id, u.id, { from: a.id }); return assignmentOut(b, {}, true);
});
on("POST", "/api/policy/preview", (_, c) => {
  const u = c.u(); const b = c.json;
  const ws = get("workspaces", u.workspace_id);
  const p: Policy = { max_marks: num(b.max_marks), deadline: D(b.deadline), timezone: b.timezone || "Asia/Kolkata", grace_minutes: num(b.grace_minutes), penalty_rate: num(b.penalty_rate),
    penalty_mode: b.penalty_mode || "absolute", unit: b.penalty_unit || "day", day_counting: b.day_counting || "calendar", rounding: b.rounding || "ceil", max_penalty: b.max_penalty ?? null,
    min_marks: num(b.min_marks), hard_cutoff: D(b.hard_cutoff), holidays: new Set(ws ? T("holidays").filter((h) => h.workspace_id === ws.id).map((h) => h.day) : []), weekend_days: new Set(ws?.weekend_days ?? [6]) };
  try { validate(p); } catch (e) { err(422, (e as Error).message); }
  const awarded = b.awarded ?? p.max_marks;
  const times = b.submitted_at ? [D(b.submitted_at)] : (b.offsets_minutes || [0, 10, 180, 1441, 2881, 7200, 20160]).map((m: number) => new Date(+p.deadline + m * 60000));
  return { awarded, rows: times.map((t: Date) => { const ev = evaluate(p, t); const [f, n] = finalMarks(p, Math.min(awarded, p.max_marks), ev);
    return { submitted_at: iso(t), status: ev.status, late_seconds: ev.late_seconds, counted_units: ev.counted_units, penalty: ev.penalty, final: f, explanation: [...ev.explanation, ...n] }; }) };
});
on("GET", "/api/assignments/:id/roster", ([id], c) => {
  const u = c.u(); const [a] = assignmentFor(id, u); requireStaff(a.class_id, u); const p = policyFor(a);
  const rows = studentsOf(a.class_id).map((s) => assessmentOut(assess(a, s, p)));
  const counts: Row = {}; for (const r of rows) counts[r.state] = (counts[r.state] || 0) + 1;
  return { assignment: assignmentOut(a, { class_name: get("classes", a.class_id)!.name }, true), rows, counts, server_time: iso(now()) };
});
on("POST", "/api/assignments/:id/remind", ([id], c) => {
  const u = c.u(); const [a] = assignmentFor(id, u); requireStaff(a.class_id, u); const p = policyFor(a);
  const pending = studentsOf(a.class_id).filter((s) => !assess(a, s, p).submission).map((s) => s.id);
  notify(pending, "assignment.reminder", `Reminder: ${a.title} is not submitted yet`, "", `/assignments/${a.id}`);
  audit("assignment.reminder_sent", "assignment", a.id, u.id, { count: pending.length }); return { reminded: pending.length };
});
on("GET", "/api/assignments/:id/comments", ([id], c) => {
  const u = c.u(); const [a] = assignmentFor(id, u); const staff = new Set(staffIds(a.class_id));
  return T("comments").filter((x) => x.assignment_id === id && !x.private_student_id).sort((x, y) => x.created_at.localeCompare(y.created_at))
    .map((r) => ({ id: r.id, body: r.body, created_at: r.created_at, author: get("users", r.author_id)?.name, author_id: r.author_id, is_staff: staff.has(r.author_id) }));
});
on("POST", "/api/assignments/:id/comments", ([id], c) => {
  const u = c.u(); const [a, role] = assignmentFor(id, u); reqd(String(c.json.body || "").trim(), "body: Field required");
  const r = { id: uid(), class_id: a.class_id, assignment_id: id, author_id: u.id, body: c.json.body, is_announcement: false, created_at: iso(now()) }; T("comments").push(r);
  if (role === "student") notify(staffIds(a.class_id), "comment.new", `${u.name} asked about ${a.title}`, String(c.json.body).slice(0, 140), `/assignments/${id}`);
  else notify(studentIds(a.class_id), "comment.new", `Teacher replied on ${a.title}`, String(c.json.body).slice(0, 140), `/assignments/${id}`);
  return { id: r.id };
});
on("GET", "/api/assignments/:id/simulate", ([id], c) => {
  const u = c.u(); const [a, role] = assignmentFor(id, u);
  const at = c.query.get("at"); reqd(at && isDate(at), "Time must include a timezone offset");
  const p = policyFor(a); const { ext, exemption } = role === "student" ? adjustments(a.id, u.id) : { ext: null, exemption: null };
  const ev = evaluate(p, D(at), { extended: ext, exempt: !!exemption, exemptReason: exemption?.reason });
  const aw = Math.min(c.query.get("awarded") !== null ? num(c.query.get("awarded")) : p.max_marks, p.max_marks);
  const [f, n] = finalMarks(p, Math.max(0, aw), ev);
  return { status: ev.status, accepted: ev.accepted, penalty: ev.penalty, final: f, awarded: aw, explanation: [...ev.explanation, ...n] };
});

/* --- submissions --- */
on("POST", "/api/assignments/:id/submit", async ([id], c) => {
  const u = c.u(); const a = get("assignments", id); if (!a || a.status === "draft") err(404, "Assignment not found");
  if (requireMember(a!.class_id, u) !== "student") err(403, "Only students in this class can submit");
  if (a!.status === "closed") err(403, "This assignment is closed for submissions");
  const f = c.form?.get("file") as File | null; reqd(f, "file: Field required");
  const data = new Uint8Array(await f!.arrayBuffer());
  const received = now();
  let info: ReturnType<typeof inspect>;
  try { info = inspect(data, f!.name || "file", a!.allowed_types, Math.min(a!.max_file_mb, 8)); }
  catch (e) { if (e instanceof Http) audit("submission.rejected_file", "assignment", a!.id, u.id, { filename: f!.name, reason: e.message }); throw e; }
  if (["pdf", "docx", "pptx"].includes(info.ext)) {
    const ex = await import("./extract");
    try {
      if (info.ext === "pdf") { const r = await ex.pdfText(data); info.text = r.text || null; info.pages = r.pages; }
      else if (info.ext === "docx") info.text = (await ex.docxText(data)) || null;
      else { const r = await ex.pptxText(data); info.text = r.text || null; info.pages = r.slides; }
      info.words = info.text ? (info.text.match(/\w+/g) || []).length : 0;
    } catch (e) {
      const msg = e instanceof ex.Unreadable ? e.message : `The .${info.ext} file could not be read.`;
      audit("submission.rejected_file", "assignment", a!.id, u.id, { filename: f!.name, reason: msg }); err(422, msg);
    }
  }
  if (a!.opens_at && received < D(a!.opens_at)) err(403, "Submissions for this assignment have not opened yet");
  if (gradeFor(a!.id, u.id)?.status === "released") err(409, "Your marks for this assignment are already released, so new versions are locked. Ask your teacher if you need to resubmit.");
  const prev = subsFor(a!.id, u.id).reverse();
  if (prev[0] && prev[0].sha256 === info.sha) return { duplicate: true, message: `This exact file is already your version ${prev[0].version}. No new version was created.`, submission: submissionOut(prev[0]) };
  if (prev.length >= a!.max_versions) err(409, `You have reached the limit of ${a!.max_versions} versions for this assignment.`);
  const ev = evalSub(a!, received, u.id);
  if (!ev.accepted) { audit("submission.rejected_cutoff", "assignment", a!.id, u.id, { received_at: iso(received), sha256: info.sha }); err(403, ev.explanation[ev.explanation.length - 1]); }
  const version = (prev[0]?.version ?? 0) + 1;
  const s: Row = { id: uid(), assignment_id: a!.id, student_id: u.id, version, filename: safeName(f!.name), stored_path: null, size_bytes: info.size, content_type: info.content_type,
    sha256: info.sha, received_at: iso(received), receipt_id: newReceipt(), status_at_receipt: ev.status, note: (c.form?.get("note") as string) || null,
    page_count: info.pages, word_count: info.words, extracted_text: info.text, ai_suggestion: null };
  s.signature = sign(s);
  S.files[s.id] = b64.enc(data); T("submissions").push(s);
  audit("submission.received", "submission", s.id, u.id, { assignment_id: a!.id, version, sha256: info.sha, received_at: s.received_at, receipt_id: s.receipt_id, status: ev.status, size: info.size });
  notify([u.id], "submission.receipt", `Received: ${a!.title} (v${version})`, `Receipt ${s.receipt_id} · ${ev.status.replace("_", " ")}`, `/assignments/${a!.id}`);
  return { duplicate: false, submission: submissionOut(s, ev), evaluation: { status: ev.status, penalty: ev.penalty, explanation: ev.explanation } };
});
on("GET", "/api/assignments/:id/my-submissions", ([id], c) => {
  const u = c.u(); const [a] = assignmentFor(id, u); const p = policyFor(a);
  return subsFor(id, u.id).reverse().map((s) => submissionOut(s, evalSub(a, D(s.received_at), u.id, p)));
});
function authorisedSub(id: string, u: Row) {
  const s = get("submissions", id); if (!s) err(404, "Submission not found");
  const a = get("assignments", s!.assignment_id)!; const role = classRole(a.class_id, u.id);
  if (!(s!.student_id === u.id || role === "teacher" || role === "ta")) err(404, "Submission not found");
  return [s!, a] as const;
}
on("GET", "/api/submissions/:id/download", ([id], c) => {
  const u = c.u(); const [s] = authorisedSub(id, u); const data = b64.dec(S.files[s.id] || "");
  if (sha256(data) !== s.sha256) { audit("integrity.mismatch", "submission", s.id, null); err(500, "Integrity check failed for this file. It has been reported."); }
  audit("submission.downloaded", "submission", s.id, u.id); return file(data, s.content_type, s.filename);
});
on("GET", "/api/submissions/:id/receipt.pdf", ([id], c) => {
  const u = c.u(); const [s, a] = authorisedSub(id, u); const st = get("users", s.student_id)!; const cl = get("classes", a.class_id)!;
  const pdf = pdfDocument("Verified Submission Receipt  " + s.receipt_id, [
    ["Student", `${st.name} (${st.email})${st.roll_number ? "  Roll " + st.roll_number : ""}`], ["Class", cl.name], ["Assignment", a.title], ["File", s.filename],
    ["Size", `${s.size_bytes.toLocaleString()} bytes`], ["Version", String(s.version)], ["Received (server time)", fmtLocal(D(s.received_at), a.timezone)],
    ["Received (UTC)", s.received_at], ["Status at receipt", s.status_at_receipt.replace("_", " ")], ["SHA-256", s.sha256], ["Server signature", s.signature]],
    ["The receipt time is the moment the server finished receiving the file. It is set by the server, not the student's device.",
      "The SHA-256 fingerprint identifies the exact file. The signature proves this receipt was issued by ACADEMIA 360.",
      "Demo receipt: issued by the in-browser demo and verifiable only in this browser."]);
  return file(pdf, "application/pdf", `receipt-${s.receipt_id}.pdf`);
});
const mask = (n: string) => n.split(" ").map((p) => p[0] + "*".repeat(Math.max(1, p.length - 1))).join(" ");
on("GET", "/api/verify/:rid", ([rid]) => {
  const s = T("submissions").find((x) => x.receipt_id === decodeURIComponent(rid).trim().toUpperCase());
  if (!s) return { valid: false, message: "No receipt with this ID exists." };
  const valid = sign(s) === s.signature; const a = get("assignments", s.assignment_id)!;
  return { valid, receipt_id: s.receipt_id, student: mask(get("users", s.student_id)!.name), class_name: get("classes", a.class_id)!.name, assignment: a.title, version: s.version,
    filename: s.filename, sha256: s.sha256, received_at: s.received_at, status_at_receipt: s.status_at_receipt,
    message: valid ? "This receipt is genuine and the record is unaltered." : "Signature mismatch: this record may have been altered." };
});
on("POST", "/api/verify/:rid/file", async ([rid], c) => {
  const s = T("submissions").find((x) => x.receipt_id === decodeURIComponent(rid).trim().toUpperCase()); if (!s) err(404, "No receipt with this ID exists.");
  const f = c.form?.get("file") as File; const h = sha256(new Uint8Array(await f.arrayBuffer()));
  return { match: h === s!.sha256, uploaded_sha256: h, receipt_sha256: s!.sha256, message: h === s!.sha256 ? "This is exactly the file that was submitted." : "This file is different from the one that was submitted." };
});

/* --- grading --- */
function staffAssignment(id: string, u: Row) { const a = get("assignments", id); if (!a) err(404, "Assignment not found"); requireStaff(a!.class_id, u); return a!; }
function studentIn(classId: string, sid: string) { if (classRole(classId, sid) !== "student") err(404, "Student not found in this class"); return get("users", sid)!; }
on("GET", "/api/assignments/:id/grade/:sid", async ([id, sid], c) => {
  const u = c.u(); const a = staffAssignment(id, u); const st = studentIn(a.class_id, sid); const p = policyFor(a); const r = assess(a, st, p);
  const order = studentsOf(a.class_id).map((s) => s.id); const i = order.indexOf(st.id);
  return { assignment: assignmentOut(a, {}, true), student: userOut(st), assessment: assessmentOut(r),
    versions: subsFor(id, sid).reverse().map((s) => submissionOut(s, evalSub(a, D(s.received_at), sid, p))),
    text: r.submission?.extracted_text?.slice(0, 200000) ?? "", ai_suggestion: r.submission?.ai_suggestion ?? null, ai_configured: !!(await sampler()),
    prev_student: i > 0 ? order[i - 1] : null, next_student: i + 1 < order.length ? order[i + 1] : null, position: i + 1, total: order.length,
    appeals: T("appeals").filter((x) => x.assignment_id === id && x.student_id === sid).map((x) => ({ id: x.id, message: x.message, status: x.status, response: x.response, created_at: x.created_at })) };
});
on("PUT", "/api/assignments/:id/grade/:sid", ([id, sid], c) => {
  const u = c.u(); const a = staffAssignment(id, u); const st = studentIn(a.class_id, sid); const b = c.json;
  const crit = criteriaOf(id); let scores: Row = b.criteria_scores || {};
  if (!crit.length && scores.overall && (b.awarded === null || b.awarded === undefined)) { b.awarded = num(scores.overall.score); scores = {}; }
  let awarded: number;
  if (crit.length) {
    for (const [k, v] of Object.entries(scores)) { const cr = crit.find((x) => x.id === k); if (!cr) err(422, "Unknown rubric criteria in request"); if (num((v as Row).score) > cr!.max_marks) err(422, `'${cr!.title}' cannot exceed ${cr!.max_marks}`); if (num((v as Row).score) < 0) err(422, "Scores cannot be negative"); }
    awarded = q2(Object.values(scores).reduce((s: number, v: any) => s + num(v.score), 0));
  } else { if (b.awarded === null || b.awarded === undefined) err(422, "Enter the awarded marks"); awarded = num(b.awarded); }
  if (awarded > a.max_marks) err(422, `Awarded marks cannot exceed ${a.max_marks}`);
  if (b.penalty_override !== null && b.penalty_override !== undefined && !String(b.override_reason || "").trim()) err(422, "Overriding the calculated penalty requires a reason");
  const p = policyFor(a); const r = assess(a, st, p);
  let g = r.grade; const created = !g;
  if (!g) { g = { id: uid(), assignment_id: id, student_id: sid, status: "draft", released_at: null, created_at: iso(now()) }; T("grades").push(g); }
  const previous = created ? null : { awarded: String(g.awarded), penalty_override: String(g.penalty_override ?? "None"), status: g.status };
  Object.assign(g, { submission_id: r.submission?.id ?? null, criteria_scores: Object.fromEntries(Object.entries(scores).map(([k, v]: [string, any]) => [k, { score: num(v.score), comment: v.comment || "" }])),
    awarded, feedback: b.feedback || "", penalty_override: b.penalty_override ?? null, override_reason: b.penalty_override != null ? b.override_reason : null, graded_by: u.id, updated_at: iso(now()),
    ai_assisted: !!g.ai_assisted || !!b.accepted_ai });
  if (b.release && g.status !== "released") { g.status = "released"; g.released_at = iso(now()); notify([sid], "grade.released", `Marks released: ${a.title}`, "", `/assignments/${id}`); }
  const after = assess(a, st, p);
  audit("grade.saved", "grade", g.id, u.id, { assignment_id: id, student_id: sid, awarded: String(awarded), final: String(after.final), penalty: String(after.penalty),
    override: String(b.penalty_override ?? "None"), override_reason: b.override_reason ?? null, previous, accepted_ai: !!b.accepted_ai, released: g.status === "released" });
  if (!created && g.status === "released" && previous && previous.awarded !== String(awarded)) notify([sid], "grade.updated", `Marks updated: ${a.title}`, "", `/assignments/${id}`);
  return assessmentOut(after);
});
on("POST", "/api/assignments/:id/release", ([id], c) => {
  const u = c.u(); const a = staffAssignment(id, u); const only: string[] | null = c.json.student_ids || null;
  const gs = T("grades").filter((g) => g.assignment_id === id && g.status === "draft" && (!only || only.includes(g.student_id)));
  for (const g of gs) { g.status = "released"; g.released_at = iso(now()); }
  notify(gs.map((g) => g.student_id), "grade.released", `Marks released: ${a.title}`, "", `/assignments/${id}`);
  audit("grades.released", "assignment", id, u.id, { count: gs.length }); return { released: gs.length };
});
on("GET", "/api/ai/status", async () => ({ configured: !!(await sampler()), cloud: "claude", local: null }));
async function runAi(a: Row, s: Row, query?: Row): Promise<Row> {
  const sample = await sampler();
  if (!sample) err(503, "AI marking works when this demo is opened inside Claude: it uses your own Claude account.");
  const crit = aiCriteria(a);
  const text: string = s.extracted_text || "";
  const scanned = (text.match(/\w+/g) || []).length < 40;
  let images: Blob[] = [];
  const bytes = b64.dec(S.files[s.id] || "");
  if (scanned && (s.content_type === "application/pdf" || s.content_type.startsWith("image/"))) {
    const lim = await sample.limits().catch(() => null);
    if (!lim?.images) err(503, "This file looks scanned or handwritten, and reading images isn't available in this view.");
    const max = Math.min(lim.images.maxCount, 5);
    images = s.content_type === "application/pdf" ? await (await import("./extract")).pdfPageImages(bytes, max) : [new Blob([bytes], { type: s.content_type })];
  } else if (!text.trim()) err(422, "There is nothing readable to mark in this file type.");
  let data: Row;
  try {
    data = await sample.json(aiPrompt(a, crit, text, images.length > 0, query), { images: images.length ? images : undefined, cache: false });
  } catch (e: any) {
    const code = e?.code;
    if (code === "not_granted" || code === "sampling_disabled") err(403, "Claude access wasn't allowed for this demo, so AI marking is off. Reload the page to be asked again.");
    if (code === "rate_limited") err(429, "Claude is busy or your usage limit was reached. Try again in a little while.");
    if (code === "image_rejected" || code === "images_unavailable") err(422, "The scanned pages couldn't be sent to Claude.");
    if (code === "cancelled") err(499, "Stopped.");
    err(502, "Claude didn't return usable marks this time. Try again.");
  }
  const sug = aiNormalise(data!, crit, text, images.length > 0, a.marking_style || "moderate");
  sug.generated_at = iso(now()); sug.submission_id = s.id; sug.pages_read = images.length || null;
  return sug;
}
on("POST", "/api/assignments/:id/grade/:sid/ai-suggest", async ([id, sid], c) => {
  const u = c.u(); const a = staffAssignment(id, u); const st = studentIn(a.class_id, sid);
  const r = assess(a, st); const s = r.submission; if (!s) err(422, "There is no submission to analyse");
  const sug = await runAi(a, s!);
  s!.ai_suggestion = sug;
  audit("ai.suggestion_generated", "assignment", id, u.id, { student_id: sid, model: sug.model, total: sug.total, style: a.marking_style });
  return sug;
});
on("POST", "/api/assignments/:id/appeals", ([id], c) => {
  const u = c.u(); const a = get("assignments", id); if (!a || requireMember(a.class_id, u) !== "student") err(404, "Assignment not found");
  reqd(String(c.json.message || "").trim().length >= 10, "message: String should have at least 10 characters");
  if (gradeFor(id, u.id)?.status !== "released") err(422, "You can raise a query after marks are released");
  if (T("appeals").some((x) => x.assignment_id === id && x.student_id === u.id && x.status === "open")) err(409, "You already have an open query for this assignment");
  const valid = criteriaOf(id).map((x) => x.id); const picked: string[] = [...new Set((c.json.criteria || []) as string[])];
  if (picked.some((x) => !valid.includes(x))) err(422, "Unknown rubric criteria in the query");
  const p = { id: uid(), assignment_id: id, student_id: u.id, message: String(c.json.message).trim(), criteria: picked, status: "open", response: null, resolved_by: null, resolved_at: null,
    ai_recheck: null, outcome: null, created_at: iso(now()) };
  T("appeals").push(p);
  const names = criteriaOf(id).filter((x) => picked.includes(x.id)).map((x) => x.title);
  notify(staffIds(a!.class_id), "appeal.new", `Mark query: ${a!.title}`, `${u.name}${names.length ? " on " + names.join(", ") : ""}: ${p.message.slice(0, 110)}`, `/requests?tab=queries&id=${p.id}`);
  audit("appeal.created", "appeal", p.id, u.id, { assignment_id: id, criteria: picked }); return { id: p.id, status: p.status };
});
function appealSummary(p: Row) {
  const a = get("assignments", p.assignment_id)!; const g = gradeFor(a.id, p.student_id); const titles = Object.fromEntries(criteriaOf(a.id).map((x) => [x.id, x.title]));
  return { id: p.id, assignment_id: a.id, assignment: a.title, class_id: a.class_id, class_name: get("classes", a.class_id)?.name, student: userOut(get("users", p.student_id)!),
    message: p.message, criteria: (p.criteria || []).map((x: string) => ({ id: x, title: titles[x] || "Removed criterion" })), status: p.status, response: p.response,
    created_at: p.created_at, resolved_at: p.resolved_at, awarded: g ? num(g.awarded) : null, max_marks: num(a.max_marks), outcome: p.outcome ?? null, rechecked: !!p.ai_recheck };
}
on("GET", "/api/appeals", (_, c) => {
  const u = c.u(); const staff = T("class_members").filter((m) => m.user_id === u.id && m.role !== "student").map((m) => m.class_id);
  const st = c.query.get("status");
  return T("appeals").filter((p) => { const a = get("assignments", p.assignment_id); return a && (staff.includes(a.class_id) || p.student_id === u.id) && (!st || p.status === st); })
    .sort((x, y) => y.created_at.localeCompare(x.created_at)).map(appealSummary).sort((x, y) => Number(x.status !== "open") - Number(y.status !== "open"));
});
function staffAppeal(id: string, u: Row): [Row, Row] {
  const p = get("appeals", id); if (!p) err(404, "Query not found"); const a = get("assignments", p!.assignment_id)!;
  if (!["teacher", "ta"].includes(classRole(a.class_id, u.id) || "")) err(404, "Query not found");
  return [p!, a];
}
function appealDetail(p: Row, a: Row) {
  const st = get("users", p.student_id)!; const r = assess(a, st); const g = r.grade; const scores = g?.criteria_scores || {};
  const ai = r.submission?.ai_suggestion || {}; const aiBy = Object.fromEntries((ai.criteria || []).map((x: Row) => [x.id, x]));
  const reBy = Object.fromEntries(((p.ai_recheck || {}).criteria || []).map((x: Row) => [x.id, x]));
  const pick = (o: Row | undefined) => o ? { score: o.score, reasoning: o.reasoning, evidence: o.evidence, missing: o.missing, needs_check: o.needs_check } : null;
  return { ...appealSummary(p), marking_style: a.marking_style || "moderate", assessment: assessmentOut(r), feedback: g?.feedback || "",
    rubric: aiCriteria(a).map((x) => ({ id: x.id, title: x.title, description: x.description, max: x.max_marks, questioned: !(p.criteria || []).length || p.criteria.includes(x.id),
      current: scores[x.id]?.score ?? (g && x.id === "overall" ? num(g.awarded) : null), comment: scores[x.id]?.comment ?? null, ai: pick(aiBy[x.id]), recheck: pick(reBy[x.id]) })),
    ai_model: ai.model ?? null, recheck_model: p.ai_recheck?.model ?? null,
    submission: r.submission ? { id: r.submission.id, filename: r.submission.filename, content_type: r.submission.content_type, page_count: r.submission.page_count ?? null,
      word_count: r.submission.word_count ?? null, text: String(r.submission.extracted_text || "").slice(0, 20000) } : null,
    earlier: T("appeals").filter((h) => h.assignment_id === a.id && h.student_id === p.student_id && h.id !== p.id).map((h) => ({ id: h.id, message: h.message, status: h.status, response: h.response, created_at: h.created_at })),
    ai_configured: true };
}
on("GET", "/api/appeals/:id", ([id], c) => { const [p, a] = staffAppeal(id, c.u()); return appealDetail(p, a); });
on("POST", "/api/appeals/:id/recheck", async ([id], c) => {
  const u = c.u(); const [p, a] = staffAppeal(id, u); const r = assess(a, get("users", p.student_id)!);
  if (!r.submission) err(422, "There is no submission to re-check");
  const titles = criteriaOf(a.id).filter((x) => (p.criteria || []).includes(x.id)).map((x) => x.title);
  p.ai_recheck = await runAi(a, r.submission!, { message: p.message, criteria_titles: titles });
  audit("appeal.rechecked", "appeal", id, u.id, { model: p.ai_recheck.model, total: p.ai_recheck.total });
  return appealDetail(p, a);
});
on("POST", "/api/appeals/:id/resolve", ([id], c) => {
  const u = c.u(); const [p, a] = staffAppeal(id, u);
  if (p.status !== "open") err(409, "This query has already been answered");
  const b = c.json; reqd(["resolved", "rejected"].includes(b.status), "status must be resolved or rejected"); reqd(String(b.response || "").trim().length >= 2, "response: write a reply");
  const g = gradeFor(a.id, p.student_id); let changed: Row | null = null;
  if (g && (b.criteria_scores || b.awarded != null)) {
    const crit = criteriaOf(a.id); const snap = () => ({ awarded: num(g.awarded), criteria: Object.fromEntries(Object.entries(g.criteria_scores || {}).map(([k, v]: any) => [k, v?.score])) });
    const before = snap();
    if (crit.length && b.criteria_scores) {
      const scores = { ...(g.criteria_scores || {}) };
      for (const [cid, val] of Object.entries(b.criteria_scores)) {
        const cr = crit.find((x) => x.id === cid); if (!cr) err(422, "Unknown rubric criteria in request");
        if (num(val) < 0 || num(val) > cr!.max_marks) err(422, `'${cr!.title}' must be between 0 and ${cr!.max_marks}`);
        scores[cid] = { ...(scores[cid] || {}), score: num(val) };
      }
      g.criteria_scores = scores; g.awarded = q2(crit.reduce((s, x) => s + num(scores[x.id]?.score), 0));
    } else if (b.awarded != null) {
      if (num(b.awarded) > a.max_marks) err(422, `Awarded marks cannot exceed ${a.max_marks}`);
      g.awarded = num(b.awarded);
    }
    g.updated_at = iso(now()); g.graded_by = u.id;
    const after = snap();
    if (JSON.stringify(after) !== JSON.stringify(before)) { changed = { before, after }; p.outcome = changed; }
  }
  Object.assign(p, { status: b.status, response: String(b.response).trim(), resolved_by: u.id, resolved_at: iso(now()) });
  const msg = changed ? `Marks changed from ${changed.before.awarded} to ${changed.after.awarded}. ${String(b.response).slice(0, 100)}` : String(b.response).slice(0, 140);
  notify([p.student_id], "appeal.resolved", `Your mark query was answered: ${a.title}`, msg, `/assignments/${a.id}`);
  audit("appeal.resolved", "appeal", id, u.id, { assignment_id: a.id, status: b.status, marks_changed: changed });
  return appealDetail(p, a);
});

/* --- extensions --- */
const extOut = (e: Row) => { const a = get("assignments", e.assignment_id)!; return { id: e.id, assignment_id: a.id, assignment: a.title, class_id: a.class_id, deadline: a.deadline, timezone: a.timezone,
  student: userOut(get("users", e.student_id)!), kind: e.kind, reason: e.reason, requested_deadline: e.requested_deadline, status: e.status, granted_deadline: e.granted_deadline,
  teacher_note: e.teacher_note, created_at: e.created_at, decided_at: e.decided_at, initiated_by_teacher: e.initiated_by_teacher }; };
on("POST", "/api/assignments/:id/extensions", ([id], c) => {
  const u = c.u(); const a = get("assignments", id); if (!a || requireMember(a.class_id, u) !== "student") err(404, "Assignment not found"); const b = c.json;
  reqd(String(b.reason || "").length >= 10, "reason: String should have at least 10 characters");
  if (b.kind !== "exemption") { reqd(b.requested_deadline, "Choose the new deadline you are requesting"); if (D(b.requested_deadline) <= D(a!.deadline)) err(422, "The requested deadline must be after the current deadline"); }
  if (T("extensions").some((e) => e.assignment_id === id && e.student_id === u.id && e.status === "pending")) err(409, "You already have a pending request for this assignment");
  const e = { id: uid(), assignment_id: id, student_id: u.id, kind: b.kind || "extension", reason: b.reason, requested_deadline: b.requested_deadline ? iso(D(b.requested_deadline)) : null,
    status: "pending", granted_deadline: null, teacher_note: null, decided_by: null, decided_at: null, initiated_by_teacher: false, created_at: iso(now()) };
  T("extensions").push(e); notify(staffIds(a!.class_id), "extension.requested", `${u.name} requested ${e.kind === "extension" ? "an extension" : "an exemption"}`, `${a!.title}: ${String(b.reason).slice(0, 120)}`, "/requests");
  audit("extension.requested", "extension", e.id, u.id, { assignment_id: id, kind: e.kind, requested_deadline: e.requested_deadline }); return extOut(e);
});
on("POST", "/api/assignments/:id/extensions/grant", ([id], c) => {
  const u = c.u(); const a = staffAssignment(id, u); const b = c.json; const st = studentIn(a.class_id, b.student_id);
  reqd(String(b.reason || "").length >= 3, "reason: String should have at least 3 characters");
  if (b.kind !== "exemption" && (!b.deadline || D(b.deadline) <= D(a.deadline))) err(422, "An extension needs a new deadline after the current one");
  const before = assess(a, st);
  const e = { id: uid(), assignment_id: id, student_id: st.id, kind: b.kind || "extension", reason: b.reason, requested_deadline: b.deadline ? iso(D(b.deadline)) : null, status: "approved",
    granted_deadline: b.deadline ? iso(D(b.deadline)) : null, teacher_note: null, decided_by: u.id, decided_at: iso(now()), initiated_by_teacher: true, created_at: iso(now()) };
  T("extensions").push(e); const after = assess(a, st);
  audit("extension.granted", "extension", e.id, u.id, { assignment_id: id, student_id: st.id, kind: e.kind, deadline: e.granted_deadline, penalty_before: String(before.penalty), penalty_after: String(after.penalty) });
  notify([st.id], "extension.decided", `${e.kind === "extension" ? "Extension" : "Exemption"} granted: ${a.title}`, String(b.reason).slice(0, 140), `/assignments/${id}`); return extOut(e);
});
on("GET", "/api/extensions", (_, c) => {
  const u = c.u(); const staff = T("class_members").filter((m) => m.user_id === u.id && m.role !== "student").map((m) => m.class_id); const st = c.query.get("status");
  return T("extensions").filter((e) => (staff.length ? staff.includes(get("assignments", e.assignment_id)!.class_id) : e.student_id === u.id) && (!st || e.status === st))
    .sort((x, y) => y.created_at.localeCompare(x.created_at)).map(extOut);
});
on("POST", "/api/extensions/:id/decide", ([id], c) => {
  const u = c.u(); const e = get("extensions", id); if (!e) err(404, "Request not found"); const a = get("assignments", e!.assignment_id)!;
  if (!["teacher", "ta"].includes(classRole(a.class_id, u.id) || "")) err(404, "Request not found");
  if (e!.status !== "pending") err(409, `This request was already ${e!.status}`);
  const st = get("users", e!.student_id)!; const before = assess(a, st); const b = c.json;
  if (b.approve) {
    if (e!.kind === "extension") { const g = b.granted_deadline || e!.requested_deadline; if (!g || D(g) <= D(a.deadline)) err(422, "The granted deadline must be after the original deadline"); e!.granted_deadline = iso(D(g)); }
    e!.status = "approved";
  } else { if (!b.note) err(422, "Give the student a short reason when declining"); e!.status = "rejected"; }
  Object.assign(e!, { teacher_note: b.note || null, decided_by: u.id, decided_at: iso(now()) }); const after = assess(a, st);
  audit(`extension.${e!.status}`, "extension", e!.id, u.id, { assignment_id: a.id, student_id: e!.student_id, granted_deadline: e!.granted_deadline, note: b.note ?? null, penalty_before: String(before.penalty), penalty_after: String(after.penalty) });
  notify([e!.student_id], "extension.decided", `Request ${e!.status}: ${a.title}`, e!.status === "approved" ? `New deadline applies; penalty is now ${after.penalty}.` : b.note || "", `/assignments/${a.id}`);
  return extOut(e!);
});

/* --- reports --- */
const localStr = (s: string | null, tz: string) => (s ? new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).format(D(s)).replace(",", "") : "");
const HEAD = ["Roll", "Name", "Email", "State", "Received (local)", "Graded version", "Versions", "Timing", "Hours late", "Late units", "Awarded", "Penalty", "Final", "Override reason", "Receipt ID", "SHA-256", "Feedback"];
function reportRows(a: Row) { const p = policyFor(a); return studentsOf(a.class_id).map((s) => assess(a, s, p)); }
const rowOf = (a: Row, r: Assessment) => { const s = r.submission, ev = r.evaluation;
  return [r.student.roll_number || "", r.student.name, r.student.email, r.state, s ? localStr(s.received_at, a.timezone) : "", s ? s.version : "", r.versions, ev ? ev.status : "",
    ev ? Math.round((ev.late_seconds / 3600) * 100) / 100 : "", ev ? ev.counted_units : "", r.grade ? r.grade.awarded : "", ev ? r.penalty : "", r.final ?? "",
    r.grade?.override_reason || "", s ? s.receipt_id : "", s ? s.sha256 : "", r.grade?.feedback || ""]; };
on("GET", "/api/assignments/:id/report.xlsx", ([id], c) => {
  const u = c.u(); const a = staffAssignment(id, u); const cl = get("classes", a.class_id)!; const rows = reportRows(a);
  const sub = rows.filter((r) => r.submission); const late = sub.filter((r) => r.evaluation!.status === "late"); const fin = rows.filter((r) => r.final !== null).map((r) => r.final!);
  const crit = criteriaOf(id);
  const sheets = [
    { name: "Summary", header: false, rows: [["ACADEMIA 360 · Class Closure Report"], [], ["Class", cl.name], ["Assignment", a.title], ["Maximum marks", a.max_marks], ["Deadline", `${localStr(a.deadline, a.timezone)} (${a.timezone})`],
      ["Students", rows.length], ["Submitted", sub.length], ["On time / within grace", sub.length - late.length], ["Late", late.length], ["Missing", rows.filter((r) => r.state === "missing").length],
      ["Graded", fin.length], ["Average final", fin.length ? q2(fin.reduce((s, x) => s + x, 0) / fin.length) : ""], ["Highest", fin.length ? Math.max(...fin) : ""], ["Lowest", fin.length ? Math.min(...fin) : ""]] },
    { name: "Marks & penalties", rows: [HEAD, ...rows.map((r) => rowOf(a, r))] },
    { name: "Missing", rows: [["Roll", "Name", "Email"], ...rows.filter((r) => r.state === "missing").map((r) => [r.student.roll_number || "", r.student.name, r.student.email])] },
    { name: "Late", rows: [["Roll", "Name", "Received (local)", "Hours late", "Penalty"], ...late.map((r) => [r.student.roll_number || "", r.student.name, localStr(r.submission!.received_at, a.timezone), Math.round((r.evaluation!.late_seconds / 3600) * 100) / 100, r.penalty])] },
    ...(crit.length ? [{ name: "Rubric breakdown", rows: [["Roll", "Name", ...crit.map((x) => `${x.title} (/${x.max_marks})`), "Feedback"], ...rows.filter((r) => r.grade).map((r) => [r.student.roll_number || "", r.student.name, ...crit.map((x) => r.grade!.criteria_scores?.[x.id]?.score ?? ""), r.grade!.feedback])] }] : []),
  ];
  audit("report.exported", "assignment", id, u.id, { format: "xlsx" });
  return file(xlsxWorkbook(sheets as any), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", safeName(`${cl.name} - ${a.title} - closure.xlsx`));
});
on("GET", "/api/assignments/:id/report.csv", ([id], c) => {
  const u = c.u(); const a = staffAssignment(id, u); const cl = get("classes", a.class_id)!;
  const esc = (v: any) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const csv = [HEAD, ...reportRows(a).map((r) => rowOf(a, r))].map((r) => r.map(esc).join(",")).join("\r\n");
  return file("﻿" + csv, "text/csv", safeName(`${cl.name} - ${a.title}.csv`));
});
on("GET", "/api/assignments/:id/submissions.zip", ([id], c) => {
  const u = c.u(); const a = staffAssignment(id, u); const files: { name: string; data: Uint8Array }[] = []; const man = ["roll,name,version,filename,sha256,received_utc,receipt_id"];
  for (const r of reportRows(a)) { const s = r.submission; if (!s || !S.files[s.id]) continue;
    const label = safeName(`${r.student.roll_number || ""} ${r.student.name}`.trim()); files.push({ name: `${label}/v${s.version}_${s.filename}`, data: b64.dec(S.files[s.id]) });
    man.push(`${r.student.roll_number || ""},${r.student.name},${s.version},${s.filename},${s.sha256},${s.received_at},${s.receipt_id}`); }
  files.push({ name: "MANIFEST.csv", data: new TextEncoder().encode(man.join("\n")) });
  audit("report.exported", "assignment", id, u.id, { format: "zip" }); return file(zipFiles(files), "application/zip", safeName(`${a.title} submissions.zip`));
});
on("GET", "/api/assignments/:id/similarity", ([id], c) => {
  const u = c.u(); const a = staffAssignment(id, u); const rows = reportRows(a).filter((r) => r.submission);
  const items = rows.map((r) => ({ student_id: r.student.id, name: r.student.name, sha256: r.submission!.sha256, text: r.submission!.extracted_text || "" }));
  const th = Math.max(0.05, Math.min(num(c.query.get("threshold"), 0.45), 1));
  return { threshold: th, analysed: items.length, pairs: similarity(items, th), no_text: items.filter((i) => !i.text.trim()).map((i) => i.name),
    disclaimer: "Similarity is a signal for human review, not proof of misconduct. Shared templates, starter code and quoted questions also produce overlap. Give students a chance to explain." };
});

/* --- misc --- */
on("GET", "/api/notifications", (_, c) => {
  const u = c.u(); const rows = T("notifications").filter((n) => n.user_id === u.id).sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 60);
  return { unread: rows.filter((n) => !n.read).length, items: rows.map((n) => ({ id: n.id, kind: n.kind, title: n.title, body: n.body, link: n.link, read: n.read, created_at: n.created_at })) };
});
on("POST", "/api/notifications/read-all", (_, c) => { const u = c.u(); T("notifications").forEach((n) => { if (n.user_id === u.id) n.read = true; }); return { ok: true }; });
on("POST", "/api/notifications/:id/read", ([id], c) => { const u = c.u(); const n = get("notifications", id); if (n && n.user_id === u.id) n.read = true; return { ok: true }; });
on("POST", "/api/copilot", (_, c) => copilot(c.u(), String(c.json.question || "")));
on("GET", "/api/dashboard", (_, c) => {
  const u = c.u(); const t = now(); const mem = T("class_members").filter((m) => m.user_id === u.id);
  const sc = mem.filter((m) => m.role === "student").map((m) => m.class_id), tc = mem.filter((m) => m.role !== "student").map((m) => m.class_id);
  const out: Row = { server_time: iso(t) };
  if (sc.length) {
    const items = T("assignments").filter((a) => sc.includes(a.class_id) && a.status !== "draft").map((a) => {
      const r = assess(a, u); const cl = get("classes", a.class_id)!; const rel = r.grade?.status === "released";
      return { assignment: { id: a.id, title: a.title, deadline: a.deadline, max_marks: a.max_marks, class_name: cl.name, class_color: cl.color, timezone: a.timezone, grace_minutes: a.grace_minutes },
        state: rel || r.state !== "graded" ? r.state : r.evaluation?.status === "late" ? "late" : "submitted", effective_deadline: iso(r.effective_deadline), penalty: r.penalty,
        final: rel ? r.final : null, received_at: r.submission?.received_at ?? null };
    });
    const due = items.filter((i) => D(i.effective_deadline) <= t || i.received_at); const sub = due.filter((i) => i.received_at); const gr = items.filter((i) => i.final !== null);
    out.student = { upcoming: items.filter((i) => i.state === "pending" || i.state === "not_open").sort((x, y) => x.effective_deadline.localeCompare(y.effective_deadline)),
      overdue: items.filter((i) => i.state === "missing"), recent: items.filter((i) => i.received_at).sort((x, y) => y.received_at!.localeCompare(x.received_at!)).slice(0, 6),
      graded: gr.sort((x, y) => x.assignment.deadline.localeCompare(y.assignment.deadline)),
      stats: { completion_pct: due.length ? Math.round((sub.length / due.length) * 100) : null, on_time_pct: sub.length ? Math.round((sub.filter((i) => i.state !== "late").length / sub.length) * 100) : null,
        avg_pct: gr.length ? Math.round((gr.reduce((s, i) => s + i.final! / i.assignment.max_marks, 0) / gr.length) * 1000) / 10 : null,
        total_penalty: q2(items.reduce((s, i) => s + i.penalty, 0)), pending: items.filter((i) => i.state === "pending").length } };
  }
  if (tc.length) {
    const as = T("assignments").filter((a) => tc.includes(a.class_id)).sort((x, y) => x.deadline.localeCompare(y.deadline)); let toGrade = 0;
    const rows = as.map((a) => { const p = policyFor(a); const st = studentsOf(a.class_id).map((s) => assess(a, s, p)); const ug = st.filter((r) => r.submission && !r.grade).length; toGrade += ug; const cl = get("classes", a.class_id)!;
      return { ...assignmentOut(a), class_name: cl.name, class_color: cl.color, stats: { students: st.length, submitted: st.filter((r) => r.submission).length, late: st.filter((r) => r.evaluation?.status === "late").length,
        missing: st.filter((r) => r.state === "missing").length, to_grade: ug, released: st.filter((r) => r.grade?.status === "released").length } }; });
    const pend = T("extensions").filter((e) => e.status === "pending" && tc.includes(get("assignments", e.assignment_id)!.class_id)).length + T("appeals").filter((p) => p.status === "open" && tc.includes(get("assignments", p.assignment_id)!.class_id)).length;
    const recent = T("submissions").filter((s) => tc.includes(get("assignments", s.assignment_id)!.class_id)).sort((x, y) => y.received_at.localeCompare(x.received_at)).slice(0, 8);
    out.teacher = { active: rows.filter((r) => D(r.deadline) > t && r.status === "published"), needs_attention: rows.filter((r) => r.stats.to_grade || (D(r.deadline) <= t && r.stats.released < r.stats.submitted)).slice(-8),
      drafts: rows.filter((r) => r.status === "draft"),
      stats: { classes: tc.length, assignments: as.length, to_grade: toGrade, pending_requests: pend, students: new Set(T("class_members").filter((m) => tc.includes(m.class_id) && m.role === "student").map((m) => m.user_id)).size },
      activity: recent.map((s) => ({ student: get("users", s.student_id)!.name, assignment: get("assignments", s.assignment_id)!.title, assignment_id: s.assignment_id, received_at: s.received_at, version: s.version, status: s.status_at_receipt })) };
  }
  return out;
});
on("GET", "/api/audit", (_, c) => {
  const u = c.u();
  if (u.role === "admin") {  // a college admin sees the whole college's ledger
    const eid = c.query.get("entity_id"); const limit = Math.min(num(c.query.get("limit"), 100), 500);
    return [...T("audit_log")].filter((e) => (!e.workspace_id || e.workspace_id === u.workspace_id) && (!eid || e.entity_id === eid)).sort((a, b) => b.seq - a.seq).slice(0, limit)
      .map((e) => ({ seq: e.seq, at: e.at, action: e.action, entity: e.entity, entity_id: e.entity_id, actor: get("users", e.actor_id)?.name ?? "system", data: e.data, hash: e.hash }));
  }
  const staff = T("class_members").filter((m) => m.user_id === u.id && m.role !== "student").map((m) => m.class_id); if (!staff.length) err(403, "Staff only");
  const aids = T("assignments").filter((a) => staff.includes(a.class_id)).map((a) => a.id); const sids = T("submissions").filter((s) => aids.includes(s.assignment_id)).map((s) => s.id);
  const scope = new Set([...staff, ...aids, ...sids]); const eid = c.query.get("entity_id"); const limit = Math.min(num(c.query.get("limit"), 100), 500);
  if (eid && !scope.has(eid)) err(404, "Not found");
  const rows = [...T("audit_log")].sort((a, b) => b.seq - a.seq).filter((e) => { const l = e.data?.assignment_id; return eid ? e.entity_id === eid || l === eid : scope.has(e.entity_id) || scope.has(l); }).slice(0, limit);
  return rows.map((e) => ({ seq: e.seq, at: e.at, action: e.action, entity: e.entity, entity_id: e.entity_id, actor: get("users", e.actor_id)?.name ?? "system", data: e.data, hash: e.hash }));
});
on("GET", "/api/audit/verify", (_, c) => { c.u(); return verifyChain(); });
const wsOut = (ws: Row) => ({ id: ws.id, name: ws.name, timezone: ws.timezone, weekend_days: ws.weekend_days, holidays: T("holidays").filter((h) => h.workspace_id === ws.id).sort((a, b) => a.day.localeCompare(b.day)).map((h) => ({ id: h.id, day: h.day, name: h.name })) });
const myWs = (u: Row) => { if (u.role === "student") err(403, "Teachers only"); return get("workspaces", u.workspace_id)!; };
on("GET", "/api/workspace", (_, c) => wsOut(myWs(c.u())));
on("PATCH", "/api/workspace", (_, c) => { const u = requireAdmin(c.u()); const ws = myWs(u); for (const k of ["name", "timezone", "weekend_days"]) if (c.json[k] !== undefined && c.json[k] !== null) ws[k] = c.json[k];
  audit("workspace.updated", "workspace", ws.id, u.id, c.json, ws.id); return wsOut(ws); });
on("POST", "/api/workspace/holidays", (_, c) => { const u = requireAdmin(c.u()); const ws = myWs(u); reqd(/^\d{4}-\d{2}-\d{2}$/.test(c.json.day || ""), "day: invalid date");
  if (T("holidays").some((h) => h.workspace_id === ws.id && h.day === c.json.day)) err(409, "That date is already a holiday");
  const h = { id: uid(), workspace_id: ws.id, day: c.json.day, name: c.json.name }; T("holidays").push(h); audit("holiday.added", "workspace", ws.id, u.id, { day: h.day, name: h.name }, ws.id); return { id: h.id }; });
on("DELETE", "/api/workspace/holidays/:id", ([id], c) => { const u = requireAdmin(c.u()); const h = get("holidays", id); if (!h || h.workspace_id !== u.workspace_id) err(404, "Holiday not found");
  audit("holiday.removed", "workspace", h!.workspace_id, u.id, { day: h!.day }); S.tables.holidays = T("holidays").filter((x) => x !== h); return { ok: true }; });
on("GET", "/api/health", () => ({ status: "ok", server_time: iso(now()), demo: true }));

/* ---------------- fetch interception ---------------- */
export async function demoFetch(input: string, init: RequestInit = {}): Promise<Response> {
  if (!S) load();
  const url = new URL(input, location.origin);
  const method = (init.method || "GET").toUpperCase();
  const headers = new Headers(init.headers);
  let json: Row = {}; let form: FormData | null = null;
  if (init.body instanceof FormData) form = init.body;
  else if (typeof init.body === "string" && init.body) { try { json = JSON.parse(init.body); } catch { json = {}; } }
  await new Promise((r) => setTimeout(r, 60)); // feel like a network
  for (const [m, re, h] of routes) {
    const match = m === method && url.pathname.match(re);
    if (!match) continue;
    let cached: Row | null = null;
    const ctx: Ctx = { u: () => {
      cached ??= currentUser(headers);
      if (cached.status && cached.status !== "verified" && !UNVERIFIED_OK.some((p) => url.pathname.startsWith(p))) err(403, "Your account is waiting for verification by your college.");
      return cached;
    }, json, form, query: url.searchParams, headers };
    try {
      const out = await h(match.slice(1).map(decodeURIComponent), ctx);
      if (method !== "GET" || url.pathname.endsWith("download") || url.pathname.includes("report") || url.pathname.endsWith(".zip")) persist();
      if (out && (out as Res).blob) return new Response((out as Res).blob, { status: 200, headers: { "content-type": (out as Res).blob!.type, "content-disposition": `attachment; filename="${(out as Res).filename}"` } });
      return new Response(JSON.stringify(out ?? null), { status: 200, headers: { "content-type": "application/json" } });
    } catch (e) {
      if (e instanceof Http) { if (method !== "GET") persist(); return new Response(JSON.stringify({ detail: e.data ?? e.message }), { status: e.status, headers: { "content-type": "application/json" } }); }
      console.error("demo server error", e);
      return new Response(JSON.stringify({ detail: "Something went wrong in the demo server." }), { status: 500, headers: { "content-type": "application/json" } });
    }
  }
  return new Response(JSON.stringify({ detail: "Not found" }), { status: 404, headers: { "content-type": "application/json" } });
}

export function installDemo() {
  // The artifact frame ignores confirm(); in the demo, confirmations proceed.
  try { window.confirm = () => true; } catch { /* ignore */ }
  const real = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const u = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const full = u.startsWith("http") ? (() => { const x = new URL(u); return x.origin === location.origin ? x.pathname + x.search : u; })() : u;
    return full.startsWith("/api/") ? demoFetch(full, init) : real(input as any, init);
  };
}
