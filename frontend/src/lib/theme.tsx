import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

export type ThemeId = "classic" | "midnight" | "aurora" | "graphite";
export const THEMES: { id: ThemeId; name: string; blurb: string; dark: boolean; c: { bg: string; panel: string; side: string; accent: string; hi: string; ink: string; line: string } }[] = [
  { id: "classic", name: "Classic", blurb: "Bright paper and fountain-pen blue", dark: false, c: { bg: "#f5f6f8", panel: "#ffffff", side: "#1b2236", accent: "#2639a8", hi: "#e8a317", ink: "#1b2236", line: "#e3e6ec" } },
  { id: "midnight", name: "Midnight", blurb: "Deep navy with electric blue", dark: true, c: { bg: "#0b1020", panel: "#121933", side: "#070b18", accent: "#4f6bff", hi: "#f0b93c", ink: "#e7ebf7", line: "#232c4d" } },
  { id: "aurora", name: "Aurora", blurb: "Night violet with a cyan glow", dark: true, c: { bg: "#0d0b17", panel: "#16132a", side: "#08060f", accent: "#7c5cff", hi: "#22d3ee", ink: "#ece9fb", line: "#2a2545" } },
  { id: "graphite", name: "Graphite", blurb: "Neutral dark with sky blue", dark: true, c: { bg: "#101113", panel: "#18191c", side: "#0a0b0c", accent: "#0284c7", hi: "#f59e0b", ink: "#ececee", line: "#2a2c31" } },
];
const KEY = "a360.theme";
const read = (): ThemeId | null => { try { return (localStorage.getItem(KEY) as ThemeId) || null; } catch { return null; } };

type Ctx = { theme: ThemeId; chosen: boolean; setTheme: (t: ThemeId) => void; isDark: boolean };
const C = createContext<Ctx | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [stored, setStored] = useState<ThemeId | null>(read);
  const theme = stored ?? "classic";
  useEffect(() => { document.documentElement.setAttribute("data-a360-theme", theme); }, [theme]);
  const setTheme = (t: ThemeId) => { try { localStorage.setItem(KEY, t); } catch { /* storage unavailable */ } setStored(t); };
  return <C.Provider value={{ theme, chosen: stored !== null, setTheme, isDark: THEMES.find((x) => x.id === theme)!.dark }}>{children}</C.Provider>;
}

export function useTheme() {
  const v = useContext(C);
  if (!v) throw new Error("useTheme outside provider");
  return v;
}
