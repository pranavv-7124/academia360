import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

export type ThemeId = "notebook" | "library" | "chalkboard" | "lofi";
export const THEMES: { id: ThemeId; name: string; blurb: string; dark: boolean; c: { bg: string; panel: string; side: string; accent: string; hi: string; ink: string; line: string } }[] = [
  { id: "notebook", name: "Notebook", blurb: "Ruled paper, ballpoint blue, a highlighter for deadlines", dark: false, c: { bg: "#f6f7fb", panel: "#ffffff", side: "#1c2340", accent: "#2b48b8", hi: "#f4c430", ink: "#1d2433", line: "#dfe3ee" } },
  { id: "library", name: "Library", blurb: "Warm reading room, green lamp, walnut shelves", dark: false, c: { bg: "#f3ede1", panel: "#fbf7ef", side: "#2b201a", accent: "#2f6b4f", hi: "#c98a1b", ink: "#2a211b", line: "#e2d8c6" } },
  { id: "chalkboard", name: "Chalkboard", blurb: "Classroom green with chalk blue and yellow", dark: true, c: { bg: "#1f2b26", panel: "#26352f", side: "#2a1f17", accent: "#2f7fb5", hi: "#f2d16b", ink: "#eef1e8", line: "#36483f" } },
  { id: "lofi", name: "Lo-fi night", blurb: "Late-night desk lamp, dusk purple, soft peach", dark: true, c: { bg: "#1b1a2e", panel: "#24223b", side: "#12111f", accent: "#c95441", hi: "#ffcf70", ink: "#efeaf7", line: "#36334f" } },
];
const LEGACY: Record<string, ThemeId> = { classic: "notebook", midnight: "chalkboard", aurora: "lofi", graphite: "chalkboard" };
const KEY = "a360.theme";
const read = (): ThemeId | null => {
  try {
    const v = localStorage.getItem(KEY);
    if (!v) return null;
    return (THEMES.some((t) => t.id === v) ? v : LEGACY[v] || null) as ThemeId | null;
  } catch { return null; }
};

type Ctx = { theme: ThemeId; chosen: boolean; setTheme: (t: ThemeId) => void; isDark: boolean };
const C = createContext<Ctx | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [stored, setStored] = useState<ThemeId | null>(read);
  const theme = stored ?? "notebook";
  useEffect(() => { document.documentElement.setAttribute("data-a360-theme", theme); }, [theme]);
  const setTheme = (t: ThemeId) => { try { localStorage.setItem(KEY, t); } catch { /* storage unavailable */ } setStored(t); };
  return <C.Provider value={{ theme, chosen: stored !== null, setTheme, isDark: THEMES.find((x) => x.id === theme)!.dark }}>{children}</C.Provider>;
}

export function useTheme() {
  const v = useContext(C);
  if (!v) throw new Error("useTheme outside provider");
  return v;
}
