import { useAuth } from "../lib/auth";
import { Check, Palette } from "lucide-react";
import { useEffect, useState } from "react";
import { THEMES, useTheme, type ThemeId } from "../lib/theme";
import { Button, Modal, cx } from "./ui";

/** Four live mini-previews of the app in each theme. */
export function ThemeCards({ value, onPick }: { value: ThemeId; onPick: (t: ThemeId) => void }) {
  return (
    <div className="grid grid-cols-2 gap-3" role="radiogroup" aria-label="Theme">
      {THEMES.map((t) => (
        <button key={t.id} role="radio" aria-checked={value === t.id} onClick={() => onPick(t.id)}
          className={cx("group overflow-hidden rounded-xl border-2 text-left transition-colors", value === t.id ? "border-ink-500" : "border-line hover:border-ink-300")}>
          <div className="flex h-24" style={{ background: t.c.bg }} aria-hidden>
            <div className="w-8 shrink-0 p-1.5" style={{ background: t.c.side }}>
              <div className="size-5 rounded-md" style={{ background: t.c.accent }} />
              <div className="mt-2 h-1 rounded" style={{ background: t.c.ink, opacity: 0.25 }} />
              <div className="mt-1 h-1 rounded" style={{ background: t.c.ink, opacity: 0.15 }} />
            </div>
            <div className="flex-1 p-2">
              <div className="h-8 rounded-md px-2 py-1.5" style={{ background: t.c.side }}>
                <div className="flex items-baseline gap-1">
                  <span className="text-[13px] font-bold leading-none" style={{ color: t.c.hi }}>09</span>
                  <span className="text-[13px] font-bold leading-none" style={{ color: "#fff" }}>14</span>
                  <span className="text-[13px] font-bold leading-none" style={{ color: "#fff" }}>33</span>
                </div>
              </div>
              <div className="mt-1.5 flex items-center gap-1.5 rounded-md border p-1.5" style={{ background: t.c.panel, borderColor: t.c.line }}>
                <div className="h-1.5 flex-1 rounded" style={{ background: t.c.ink, opacity: 0.3 }} />
                <div className="h-3 w-7 rounded" style={{ background: t.c.accent }} />
              </div>
            </div>
          </div>
          <div className="flex items-center justify-between gap-2 bg-surface px-3 py-2">
            <span>
              <span className="block text-sm font-semibold">{t.name}</span>
              <span className="block text-xs text-muted">{t.blurb}</span>
            </span>
            {value === t.id && <Check className="size-4 shrink-0 text-ink-600" />}
          </div>
        </button>
      ))}
    </div>
  );
}

/** Shown once, on the first visit, and from the header's palette button. */
export function ThemeDialog({ open, onClose, first }: { open: boolean; onClose: () => void; first?: boolean }) {
  const { theme, setTheme } = useTheme();
  const [pending, setPending] = useState<ThemeId>(theme);
  useEffect(() => { if (open) setPending(theme); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (open) document.documentElement.setAttribute("data-a360-theme", pending); }, [pending, open]);
  const close = () => { document.documentElement.setAttribute("data-a360-theme", theme); onClose(); };
  const name = THEMES.find((t) => t.id === pending)!.name;
  return (
    <Modal open={open} onClose={first ? () => { setTheme(pending); onClose(); } : close} title={first ? "Pick your look" : "Theme"} width="max-w-xl"
      footer={<>{!first && <Button variant="ghost" onClick={close}>Cancel</Button>}<Button onClick={() => { setTheme(pending); onClose(); }}>Use {name}</Button></>}>
      {first && <p className="mb-4 text-sm text-muted">Choose how Academia 360 looks. The page previews each one as you pick, and you can change it any time.</p>}
      <ThemeCards value={pending} onPick={setPending} />
    </Modal>
  );
}

export function ThemeButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)} className="rounded-lg p-2 text-muted hover:bg-ink-50 hover:text-slate-ink" aria-label="Change theme" title="Theme"><Palette className="size-5" /></button>
      <ThemeDialog open={open} onClose={() => setOpen(false)} />
    </>
  );
}

export function FirstRunTheme() {
  // Only once someone is signed in: on the landing, sign-in and sign-up pages it would cover the form they came for.
  const { chosen } = useTheme();
  const { user } = useAuth();
  const [dismissed, setDismissed] = useState(false);
  return <ThemeDialog open={!!user && !chosen && !dismissed} first onClose={() => setDismissed(true)} />;
}
