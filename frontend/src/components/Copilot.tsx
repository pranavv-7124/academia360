import { AnimatePresence, m as motion } from "framer-motion";
import { ArrowUp, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { Spinner, cx } from "./ui";

type Msg = { role: "user" | "bot"; text: string; items?: string[]; link?: string };

export function Copilot({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { user } = useAuth();
  const staff = user?.role !== "student";
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const suggestions = staff
    ? ["Who hasn't submitted the latest assignment?", "What is awaiting grading?", "Late submission report"]
    : ["What is my next deadline?", "Did my assignment get submitted?", "Why did I lose marks?"];

  useEffect(() => { end.current?.scrollIntoView({ behavior: "smooth" }); }, [msgs, busy]);

  async function ask(text: string) {
    if (!text.trim() || busy) return;
    setMsgs((m) => [...m, { role: "user", text }]);
    setQ("");
    setBusy(true);
    try {
      const r = await api("/api/copilot", { body: { question: text } });
      setMsgs((m) => [...m, { role: "bot", text: r.answer, items: r.items, link: r.link }]);
    } catch (e) {
      setMsgs((m) => [...m, { role: "bot", text: (e as Error).message }]);
    }
    setBusy(false);
  }

  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div className="fixed inset-0 z-40 bg-ink-900/20" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose} />
          <motion.aside className="fixed bottom-0 right-0 top-0 z-50 flex w-full max-w-md flex-col bg-surface shadow-2xl"
            initial={{ x: "100%" }} animate={{ x: 0 }} exit={{ x: "100%" }} transition={{ type: "spring", damping: 32, stiffness: 320 }}
            role="dialog" aria-label="Assignment Copilot">
            <div className="flex items-start justify-between border-b border-line px-5 py-4">
              <div>
                <h2 className="font-semibold">Assignment Copilot</h2>
                <p className="text-xs text-muted">Answers come straight from your records.</p>
              </div>
              <button onClick={onClose} className="rounded-md p-1 text-muted hover:bg-paper" aria-label="Close"><X className="size-4" /></button>
            </div>
            <div className="flex-1 space-y-4 overflow-y-auto px-5 py-5">
              {!msgs.length && (
                <div className="space-y-2">
                  <p className="text-sm text-muted">Try asking:</p>
                  {suggestions.map((s) => (
                    <button key={s} onClick={() => ask(s)} className="block w-full rounded-lg border border-line px-3 py-2.5 text-left text-sm hover:border-ink-300 hover:bg-ink-50">{s}</button>
                  ))}
                </div>
              )}
              {msgs.map((m, i) => (
                <motion.div key={i} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} className={cx("flex", m.role === "user" && "justify-end")}>
                  <div className={cx("max-w-[88%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed",
                    m.role === "user" ? "bg-ink-600 text-white rounded-br-md" : "bg-paper text-slate-ink rounded-bl-md")}>
                    <p>{m.text}</p>
                    {!!m.items?.length && (
                      <ul className="mt-2 space-y-1 border-t border-line pt-2 text-[13px] text-muted">
                        {m.items.map((it, j) => <li key={j}>{it}</li>)}
                      </ul>
                    )}
                    {m.link && <Link to={m.link} onClick={onClose} className="mt-2 inline-block text-[13px] font-medium text-ink-600 hover:underline">Open assignment</Link>}
                  </div>
                </motion.div>
              ))}
              {busy && <Spinner className="size-4" />}
              <div ref={end} />
            </div>
            <form className="border-t border-line p-3" onSubmit={(e) => { e.preventDefault(); ask(q); }}>
              <div className="flex items-center gap-2 rounded-xl border border-line px-3 focus-within:border-ink-400">
                <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ask a question" className="h-11 flex-1 bg-transparent text-sm outline-none" aria-label="Question" />
                <button type="submit" disabled={!q.trim() || busy} className="rounded-lg bg-ink-600 p-1.5 text-white disabled:opacity-40" aria-label="Send"><ArrowUp className="size-4" /></button>
              </div>
            </form>
          </motion.aside>
        </>
      )}
    </AnimatePresence>
  );
}
