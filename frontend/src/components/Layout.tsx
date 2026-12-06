import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, m as motion } from "framer-motion";
import { Bell, BookOpen, Loader2, ClipboardCheck, Home, Inbox, LogOut, Menu, MessageCircleQuestion, ScrollText, Settings, ShieldCheck, X } from "lucide-react";
import { Suspense, useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { api, DEMO } from "../lib/api";
import { useAuth } from "../lib/auth";
import { relative } from "../lib/format";
import { Copilot } from "./Copilot";
import { ThemeButton } from "./ThemePicker";
import { Avatar, cx } from "./ui";

export function Logo({ light = false }: { light?: boolean }) {
  return (
    <span className="flex items-center gap-2.5">
      <svg viewBox="0 0 32 32" className="size-8" aria-hidden>
        <rect width="32" height="32" rx="8" fill={light ? "#fff" : "var(--color-ink-600)"} />
        <path d="M9 22 16 9l7 13" fill="none" stroke={light ? "var(--color-ink-600)" : "#fff"} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="16" cy="19" r="2.2" fill="#E8A317" />
      </svg>
      <span className={cx("text-[15px] font-bold tracking-tight", light ? "text-white" : "text-slate-ink")}>Academia 360</span>
    </span>
  );
}

function Notifications() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const qc = useQueryClient();
  const nav = useNavigate();
  const { data } = useQuery({ queryKey: ["notifications"], queryFn: () => api("/api/notifications"), refetchInterval: 30000 });
  const readAll = useMutation({ mutationFn: () => api("/api/notifications/read-all", { method: "POST" }), onSuccess: () => qc.invalidateQueries({ queryKey: ["notifications"] }) });
  useEffect(() => {
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);
  const unread = data?.unread || 0;
  return (
    <div className="relative" ref={ref}>
      <button onClick={() => setOpen(!open)} className="relative rounded-lg p-2 text-muted hover:bg-ink-50 hover:text-slate-ink" aria-label={`Notifications, ${unread} unread`}>
        <Bell className="size-5" />
        {unread > 0 && <span className="absolute right-1 top-1 flex size-4 items-center justify-center rounded-full bg-marigold-500 text-[10px] font-bold text-ink-900 num">{unread > 9 ? "9+" : unread}</span>}
      </button>
      <AnimatePresence>
        {open && (
          <motion.div initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.15 }}
            className="absolute right-0 top-12 z-40 w-[min(92vw,380px)] overflow-hidden rounded-xl border border-line bg-surface shadow-xl">
            <div className="flex items-center justify-between border-b border-line px-4 py-3">
              <p className="text-sm font-semibold">Notifications</p>
              {unread > 0 && <button className="text-xs font-medium text-ink-600 hover:underline" onClick={() => readAll.mutate()}>Mark all read</button>}
            </div>
            <div className="max-h-[420px] overflow-y-auto">
              {!data?.items?.length && <p className="px-4 py-10 text-center text-sm text-muted">You're all caught up.</p>}
              {data?.items?.map((n: any) => (
                <button key={n.id} onClick={() => { setOpen(false); api(`/api/notifications/${n.id}/read`, { method: "POST" }).then(() => qc.invalidateQueries({ queryKey: ["notifications"] })); n.link && nav(n.link); }}
                  className={cx("flex w-full gap-3 border-b border-line/70 px-4 py-3 text-left hover:bg-paper", !n.read && "bg-ink-50/60")}>
                  <span className={cx("mt-1.5 size-2 shrink-0 rounded-full", n.read ? "bg-transparent" : "bg-ink-500")} />
                  <span className="min-w-0">
                    <span className="block text-sm font-medium leading-snug">{n.title}</span>
                    {n.body && <span className="mt-0.5 block truncate text-xs text-muted">{n.body}</span>}
                    <span className="mt-1 block text-[11px] text-muted">{relative(n.created_at)}</span>
                  </span>
                </button>
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export function AppLayout() {
  const { user, signOut } = useAuth();
  const [mobile, setMobile] = useState(false);
  const [copilot, setCopilot] = useState(false);
  const loc = useLocation();
  useEffect(() => { setMobile(false); }, [loc.pathname]);
  const isStaff = user?.role !== "student";
  const { data: counts } = useQuery({ queryKey: ["dashboard"], queryFn: () => api("/api/dashboard"), enabled: isStaff, staleTime: 15000 });
  const pending = counts?.teacher?.stats?.pending_requests || 0;

  const links = [
    { to: "/", label: "Home", icon: Home, end: true },
    { to: "/classes", label: "Classes", icon: BookOpen },
    { to: "/requests", label: isStaff ? "Requests" : "My requests", icon: Inbox, badge: isStaff ? pending : 0 },
    ...(isStaff ? [{ to: "/audit", label: "Trust ledger", icon: ScrollText }] : []),
    { to: "/verify", label: "Verify a receipt", icon: ShieldCheck },
    { to: "/settings", label: "Settings", icon: Settings },
  ];

  const nav = (
    <nav className="flex h-full flex-col">
      <div className="px-5 pb-6 pt-5"><Link to="/"><Logo light /></Link></div>
      <div className="flex-1 space-y-0.5 px-3">
        {links.map((l) => (
          <NavLink key={l.to} to={l.to} end={l.end}
            className={({ isActive }) => cx("flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors",
              isActive ? "bg-white/12 text-white" : "text-ink-200 hover:bg-white/6 hover:text-white")}>
            <l.icon className="size-[18px]" />
            <span className="flex-1">{l.label}</span>
            {!!l.badge && <span className="rounded-full bg-marigold-500 px-1.5 text-[11px] font-bold text-ink-900 num">{l.badge}</span>}
          </NavLink>
        ))}
      </div>
      <div className="m-3 rounded-xl bg-white/6 p-3">
        <div className="flex items-center gap-3">
          <Avatar name={user?.name || "?"} size={34} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-white">{user?.name}</p>
            <p className="truncate text-xs text-ink-300 capitalize">{user?.role}{user?.roll_number ? `, ${user.roll_number}` : ""}</p>
          </div>
          <button onClick={signOut} className="rounded-md p-1.5 text-ink-300 hover:bg-white/10 hover:text-white" aria-label="Sign out" title="Sign out"><LogOut className="size-4" /></button>
        </div>
      </div>
    </nav>
  );

  return (
    <div className="min-h-screen lg:pl-64">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 bg-ink-900 lg:block">{nav}</aside>
      <AnimatePresence>
        {mobile && (
          <>
            <motion.div className="fixed inset-0 z-40 bg-ink-900/50 lg:hidden" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setMobile(false)} />
            <motion.aside className="fixed inset-y-0 left-0 z-50 w-72 bg-ink-900 lg:hidden" initial={{ x: -300 }} animate={{ x: 0 }} exit={{ x: -300 }} transition={{ type: "spring", damping: 30, stiffness: 300 }}>
              <button className="absolute right-3 top-5 p-1 text-ink-200" onClick={() => setMobile(false)} aria-label="Close menu"><X className="size-5" /></button>
              {nav}
            </motion.aside>
          </>
        )}
      </AnimatePresence>
      {DEMO && (
        <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 bg-marigold-100 px-4 py-2 text-center text-[13px] text-marigold-700">
          <span>Browser demo: everything runs and is saved in this browser only. AI marking uses your own Claude account.</span>
          <button className="font-semibold underline underline-offset-2" onClick={async () => {
            if (!confirm("Reset all demo data to the starting state? Your changes in this browser will be lost.")) return;
            (await import("../demo/server")).resetDemo(); signOut(); location.reload();
          }}>Reset demo data</button>
        </div>
      )}
      <header className="sticky top-0 z-20 flex h-14 items-center gap-2 border-b border-line bg-paper/85 px-4 backdrop-blur lg:px-8">
        <button className="rounded-lg p-2 text-muted hover:bg-ink-50 lg:hidden" onClick={() => setMobile(true)} aria-label="Open menu"><Menu className="size-5" /></button>
        <div className="lg:hidden"><Logo /></div>
        <div className="flex-1" />
        <button onClick={() => setCopilot(true)} className="flex items-center gap-2 rounded-lg border border-line bg-surface px-3 h-9 text-sm text-muted hover:border-ink-300 hover:text-slate-ink">
          <MessageCircleQuestion className="size-4 text-ink-500" />
          <span className="hidden sm:inline">Ask about your {isStaff ? "classes" : "assignments"}</span>
        </button>
        <ThemeButton />
        <Notifications />
      </header>
      <main className="mx-auto max-w-[1180px] px-4 py-6 lg:px-8 lg:py-8">
        <motion.div key={loc.pathname.split("/").slice(0, 3).join("/")} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.18 }}>
          <Suspense fallback={<div className="flex h-64 items-center justify-center"><Loader2 className="size-5 animate-spin text-ink-400" /></div>}><Outlet /></Suspense>
        </motion.div>
      </main>
      <Copilot open={copilot} onClose={() => setCopilot(false)} />
    </div>
  );
}

export function GradeIcon() {
  return <ClipboardCheck className="size-4" />;
}
