import { useQueryClient } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { api } from "./api";
import { useAuth } from "./auth";

export const PRESETS = [
  { id: "classic", label: "25 / 5", focus: 25, rest: 5, blurb: "The classic Pomodoro" },
  { id: "deep", label: "50 / 10", focus: 50, rest: 10, blurb: "Deep work on a big task" },
  { id: "quick", label: "15 / 3", focus: 15, rest: 3, blurb: "When starting feels hard" },
] as const;
type PresetId = (typeof PRESETS)[number]["id"];

type Saved = { preset: PresetId; phase: "focus" | "break"; endsAt: number | null; left: number; assignmentId: string | null };
type Ctx = Saved & {
  running: boolean; remaining: number; total: number;
  start: () => void; pause: () => void; reset: () => void; skip: () => void;
  setPreset: (p: PresetId) => void; setAssignment: (id: string | null) => void;
};

const KEY = "a360.focus";
const C = createContext<Ctx | null>(null);
const preset = (id: PresetId) => PRESETS.find((p) => p.id === id) || PRESETS[0];
const lengthOf = (s: Pick<Saved, "preset" | "phase">) => (s.phase === "focus" ? preset(s.preset).focus : preset(s.preset).rest) * 60;

function load(): Saved {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || "null");
    if (v && PRESETS.some((p) => p.id === v.preset)) return v;
  } catch { /* storage unavailable */ }
  return { preset: "classic", phase: "focus", endsAt: null, left: 25 * 60, assignmentId: null };
}

function chime() {
  try {
    const ctx = new AudioContext();
    [0, 0.22, 0.44].forEach((t, i) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = [660, 880, 990][i];
      g.gain.setValueAtTime(0.0001, ctx.currentTime + t);
      g.gain.exponentialRampToValueAtTime(0.18, ctx.currentTime + t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + t + 0.5);
      o.connect(g).connect(ctx.destination);
      o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.55);
    });
  } catch { /* audio unavailable */ }
}

/** A focus timer that keeps running while you move around the app, and survives a reload. */
export function FocusProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [s, setS] = useState<Saved>(load);
  const [now, setNow] = useState(Date.now());
  const finishing = useRef(false);
  useEffect(() => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* ignore */ } }, [s]);
  useEffect(() => {
    if (!s.endsAt) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [s.endsAt]);

  const remaining = s.endsAt ? Math.max(0, Math.round((s.endsAt - now) / 1000)) : s.left;

  useEffect(() => {
    if (!s.endsAt || remaining > 0 || finishing.current) return;
    finishing.current = true;
    chime();
    if (s.phase === "focus") {
      const minutes = preset(s.preset).focus;
      if (user?.role === "student" || user?.role === "teacher") {
        api("/api/focus", { body: { minutes, assignment_id: s.assignmentId } })
          .then((summary) => { qc.setQueryData(["focus"], summary); toast.success(`${minutes} focused minutes logged`, { description: `Streak: ${summary.streak_days} day${summary.streak_days === 1 ? "" : "s"}. Take a ${preset(s.preset).rest}-minute break.` }); })
          .catch(() => toast.error("Couldn't save that session."));
      }
      setS((x) => ({ ...x, phase: "break", endsAt: null, left: preset(x.preset).rest * 60 }));
    } else {
      toast("Break's over. Ready for another round?");
      setS((x) => ({ ...x, phase: "focus", endsAt: null, left: preset(x.preset).focus * 60 }));
    }
    setTimeout(() => { finishing.current = false; }, 0);
  }, [remaining, s.endsAt, s.phase, s.preset, s.assignmentId, user?.role, qc]);

  const start = useCallback(() => setS((x) => ({ ...x, endsAt: Date.now() + x.left * 1000 })), []);
  const pause = useCallback(() => setS((x) => ({ ...x, left: x.endsAt ? Math.max(0, Math.round((x.endsAt - Date.now()) / 1000)) : x.left, endsAt: null })), []);
  const reset = useCallback(() => setS((x) => ({ ...x, phase: "focus", endsAt: null, left: preset(x.preset).focus * 60 })), []);
  const skip = useCallback(() => setS((x) => {
    const phase = x.phase === "focus" ? "break" : "focus";
    return { ...x, phase, endsAt: null, left: lengthOf({ preset: x.preset, phase }) };
  }), []);
  const setPreset = useCallback((p: PresetId) => setS((x) => (x.endsAt ? x : { ...x, preset: p, phase: "focus", left: preset(p).focus * 60 })), []);
  const setAssignment = useCallback((id: string | null) => setS((x) => ({ ...x, assignmentId: id })), []);

  return (
    <C.Provider value={{ ...s, running: !!s.endsAt, remaining, total: lengthOf(s), start, pause, reset, skip, setPreset, setAssignment }}>
      {children}
    </C.Provider>
  );
}

export function useFocus() {
  const v = useContext(C);
  if (!v) throw new Error("useFocus outside FocusProvider");
  return v;
}

export const clockText = (sec: number) => `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;
