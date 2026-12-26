import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, m as motion, useReducedMotion } from "framer-motion";
import { BadgeCheck, Bell, BookOpen, Building2, CalendarDays, ClipboardCheck, DoorOpen, Flame, Home, Inbox, Layers, ListTodo, Loader2, LogOut, MessageCircleQuestion, Route, ScanFace, ScrollText, Settings, Timer, UserPlus, Users } from "lucide-react";
import { Suspense, useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { api, DEMO } from "../lib/api";
import { useAuth } from "../lib/auth";
import { relative } from "../lib/format";
import { Copilot } from "./Copilot";
import { ThemeButton } from "./ThemePicker";
import { cx } from "./ui";
import { clockText, useFocus } from "../lib/focus";
import { useAuthedImage } from "./Verification";

export function Logo({ light = false }: { light?: boolean }) {
  // a trail rising through three stations; the last one, still to come, in highlighter yellow
  return (
    <span className="flex items-center gap-2.5">
      <svg viewBox="0 0 32 32" className="size-8" aria-hidden>
        <rect width="32" height="32" rx="9" fill={light ? "#fff" : "var(--color-ink-600)"} />
        <path d="M7.5 23.5 L14 16.5 L18.5 19.5 L24.5 9" fill="none" stroke={light ? "var(--color-ink-600)" : "#fff"} strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="7.5" cy="23.5" r="2.6" fill={light ? "var(--color-ink-600)" : "#fff"} />
        <circle cx="14" cy="16.5" r="2.6" fill={light ? "var(--color-ink-600)" : "#fff"} />
        <circle cx="24.5" cy="9" r="3.1" fill="#F4C430" />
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

type NavItem = { to: string; label: string; icon: typeof Home; end?: boolean; badge?: number };

function useNavItems(): NavItem[] {
  const { user } = useAuth();
  const role = user?.role;
  const { data: dash } = useQuery({ queryKey: ["dashboard"], queryFn: () => api("/api/dashboard"), enabled: role === "teacher", staleTime: 15000 });
  const { data: admin } = useQuery({ queryKey: ["admin-overview"], queryFn: () => api("/api/admin/overview"), enabled: role === "admin", staleTime: 15000 });
  const { data: review } = useQuery({ queryKey: ["notes-review"], queryFn: () => api<any[]>("/api/notes/review"), enabled: role === "teacher", staleTime: 15000 });
  const { data: todo } = useQuery({ queryKey: ["todo"], queryFn: () => api("/api/todo"), enabled: role === "student", staleTime: 30000 });
  if (role === "admin") {
    return [
      { to: "/", label: "Gate", icon: DoorOpen, end: true },
      { to: "/admin/verifications", label: "Verify", icon: ScanFace, badge: admin?.pending || 0 },
      { to: "/admin/people", label: "People", icon: Users },
      { to: "/admin/invites", label: "Staff", icon: UserPlus },
      { to: "/audit", label: "Ledger", icon: ScrollText },
      { to: "/settings", label: "Settings", icon: Settings },
    ];
  }
  if (role === "teacher") {
    return [
      { to: "/", label: "Desk", icon: Layers, end: true },
      { to: "/classes", label: "Courses", icon: BookOpen },
      { to: "/requests", label: "Requests", icon: Inbox, badge: (dash?.teacher?.stats?.pending_requests || 0) + (review?.length || 0) },
      { to: "/calendar", label: "Calendar", icon: CalendarDays },
      { to: "/audit", label: "Ledger", icon: ScrollText },
      { to: "/settings", label: "Settings", icon: Settings },
    ];
  }
  return [
    { to: "/", label: "Week", icon: Route, end: true },
    { to: "/classes", label: "Courses", icon: BookOpen },
    { to: "/todo", label: "To-do", icon: ListTodo, badge: todo?.missing?.length || 0 },
    { to: "/calendar", label: "Calendar", icon: CalendarDays },
    { to: "/focus", label: "Focus", icon: Timer },
    { to: "/settings", label: "Settings", icon: Settings },
  ];
}

function useActive() {
  const loc = useLocation();
  return (i: NavItem) => (i.end ? loc.pathname === i.to : loc.pathname === i.to || loc.pathname.startsWith(i.to + "/"))
    || (i.to === "/classes" && loc.pathname.startsWith("/assignments"));
}

/** Desktop: the main navigation sits in the top bar, the active tab underlined in ink. */
function TopNav() {
  const items = useNavItems();
  const active = useActive();
  return (
    <nav aria-label="Main" className="hidden h-full items-stretch lg:flex">
      {items.map((i) => {
        const on = active(i);
        return (
          <NavLink key={i.to} to={i.to} end={i.end} aria-current={on ? "page" : undefined}
            className={cx("nav-ink flex items-center gap-1.5 px-3 text-[14px] font-medium transition-colors", on ? "text-slate-ink" : "text-muted hover:text-slate-ink")}>
            {i.label}
            {!!i.badge && <span className="min-w-[18px] rounded-full bg-marigold-500 px-1.5 text-center text-[11px] font-bold leading-[18px] text-ink-900 num">{i.badge > 99 ? "99+" : i.badge}</span>}
          </NavLink>
        );
      })}
    </nav>
  );
}

/** Phones: the same navigation as a dock at the bottom of the screen. */
function Dock() {
  const items = useNavItems();
  const active = useActive();
  return (
    <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-30 flex justify-center px-3 pb-[max(env(safe-area-inset-bottom),12px)] lg:hidden">
      <div className="flex w-full max-w-xl items-stretch gap-1 rounded-2xl border border-line bg-surface/92 p-1.5 shadow-[0_12px_40px_-12px_rgba(15,23,42,.35)] backdrop-blur-md">
        {items.map((i) => {
          const on = active(i);
          return (
            <NavLink key={i.to} to={i.to} end={i.end} aria-current={on ? "page" : undefined}
              className={cx("relative flex flex-1 flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-2 text-[11px] font-medium transition-colors",
                on ? "text-white" : "text-muted hover:text-slate-ink")}>
              {on && <motion.span layoutId="dock-active" className="absolute inset-0 rounded-xl bg-ink-600" transition={{ type: "spring", stiffness: 420, damping: 34 }} />}
              <span className="relative">
                <i.icon className="size-[19px]" />
                {!!i.badge && <span className="absolute -right-2.5 -top-1.5 min-w-4 rounded-full bg-marigold-500 px-1 text-center text-[10px] font-bold leading-4 text-ink-900 num">{i.badge > 99 ? "99+" : i.badge}</span>}
              </span>
              <span className="relative">{i.label}</span>
            </NavLink>
          );
        })}
      </div>
    </nav>
  );
}

function ProfilePhoto({ size = 104, className }: { size?: number; className?: string }) {
  const { user } = useAuth();
  const src = useAuthedImage(user?.has_photo ? `/api/users/${user.id}/photo` : null);
  const initials = (user?.name || "?").replace(/^(Dr|Prof|Mr|Ms|Mrs)\.?\s+/i, "").split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase();
  return src
    ? <img src={src} alt={`${user?.name}'s verified photo`} style={{ width: size, height: size }} className={cx("rounded-[28%] object-cover", className)} />
    : <span style={{ width: size, height: size, fontSize: size * 0.36 }} className={cx("flex items-center justify-center rounded-[28%] bg-ink-600 font-bold tracking-tight text-white", className)} aria-hidden>{initials}</span>;
}

function CgpaGauge({ value }: { value: number | null | undefined }) {
  const pct = value == null ? 0 : Math.max(0, Math.min(1, value / 10));
  const r = 30, c = 2 * Math.PI * r * 0.75;
  return (
    <div className="relative size-[72px] shrink-0">
      <svg viewBox="0 0 80 80" className="size-full -rotate-[225deg]" aria-hidden>
        <circle cx="40" cy="40" r={r} fill="none" stroke="var(--color-line)" strokeWidth="7" strokeDasharray={`${c} 999`} strokeLinecap="round" />
        <motion.circle cx="40" cy="40" r={r} fill="none" stroke="var(--color-marigold-500)" strokeWidth="7" strokeLinecap="round"
          initial={{ strokeDasharray: `0 999` }} animate={{ strokeDasharray: `${c * pct} 999` }} transition={{ duration: 0.9, ease: "easeOut" }} />
      </svg>
      <span className="absolute inset-0 flex flex-col items-center justify-center pt-1">
        <span className="text-[18px] font-bold leading-none num">{value == null ? "–" : value.toFixed(2)}</span>
        <span className="mt-0.5 text-[10px] text-muted">of 10</span>
      </span>
    </div>
  );
}

/** Your college ID, as Academia 360 verified it: opened from the chip in the top bar. */
function IdCard({ onNavigate }: { onNavigate?: () => void }) {
  const { user, signOut } = useAuth();
  const role = user?.role;
  const roleLabel = role === "admin" ? "College admin" : role === "teacher" ? "Teaching staff" : "Student";
  const rows: [string, React.ReactNode][] = role === "student"
    ? [["PRN", <span className="font-mono text-[13px]">{user?.roll_number || "–"}</span>],
       ["Programme", user?.programme],
       ["Year", [user?.year_of_study && `Year ${user.year_of_study}`, user?.semester && `Sem ${user.semester}`, user?.division && `Div ${user.division}`].filter(Boolean).join(", ")],
       ["Department", user?.department]]
    : [[role === "admin" ? "Staff ID" : "Employee ID", <span className="font-mono text-[13px]">{user?.roll_number || "–"}</span>],
       ["Role", user?.designation], ["Department", user?.department]];
  return (
    <div className="w-full">
      <div className="relative overflow-hidden rounded-t-2xl bg-ink-600 px-5 pb-4 pt-4 text-white">
        <span aria-hidden className="absolute -right-8 -top-10 size-36 rounded-full border-[18px] border-white/10" />
        <p className="flex items-center gap-2 text-[12px] text-ink-100"><Building2 className="size-3.5" /><span className="truncate">{user?.institution?.name}</span></p>
        <div className="mt-3 flex items-center gap-4">
          <ProfilePhoto size={64} className="ring-4 ring-white/25" />
          <div className="min-w-0">
            <p className="truncate text-[17px] font-semibold leading-tight">{user?.name}</p>
            <p className="mt-0.5 truncate text-xs text-ink-100">{user?.email}</p>
            <span className="mt-2 inline-flex items-center gap-1 rounded-full bg-white/15 px-2 py-0.5 text-[11px] font-semibold"><BadgeCheck className="size-3.5" />Verified {roleLabel.toLowerCase()}</span>
          </div>
        </div>
      </div>
      <div className="space-y-4 p-5">
        <dl className="space-y-2 text-[13px]">
          {rows.filter(([, v]) => v).map(([k, v]) => (
            <div key={k} className="flex items-baseline justify-between gap-3 border-b border-dashed border-line pb-2 last:border-0 last:pb-0">
              <dt className="shrink-0 text-muted">{k}</dt><dd className="min-w-0 text-right font-medium">{v}</dd>
            </div>
          ))}
        </dl>
        {role === "student" && (
          <div className="flex items-center gap-3 rounded-xl bg-paper p-3">
            <CgpaGauge value={user?.cgpa} />
            <div className="min-w-0 text-[13px]"><p className="font-semibold">CGPA</p><p className="text-muted">{user?.cgpa == null ? "Not published by your college yet" : "From your college record"}</p></div>
          </div>
        )}
        {role === "student" && <FocusLine onNavigate={onNavigate} />}
        <div className="flex gap-2">
          <Link to="/settings" onClick={onNavigate} className="flex flex-1 items-center justify-center gap-2 rounded-xl border border-line py-2 text-sm hover:bg-paper"><Settings className="size-4" />Settings</Link>
          <button onClick={signOut} className="flex flex-1 items-center justify-center gap-2 rounded-xl border border-line py-2 text-sm hover:bg-paper"><LogOut className="size-4" />Sign out</button>
        </div>
      </div>
    </div>
  );
}

function IdChip() {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const loc = useLocation();
  useEffect(() => setOpen(false), [loc.pathname]);
  useEffect(() => {
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, []);
  return (
    <div className="relative" ref={ref}>
      <button onClick={() => setOpen(!open)} aria-expanded={open} aria-label="Your verified ID"
        className="flex items-center gap-2 rounded-xl border border-line bg-surface py-1 pl-1 pr-2.5 hover:border-ink-300">
        <span className="relative">
          <ProfilePhoto size={30} />
          <BadgeCheck aria-hidden className="absolute -bottom-1 -right-1 size-4 rounded-full bg-surface text-ontime" />
        </span>
        <span className="hidden text-left sm:block">
          <span className="block max-w-[120px] truncate text-[13px] font-semibold leading-tight">{user?.name?.replace(/^(Dr|Prof)\.?\s+/i, "").split(" ")[0]}</span>
          <span className="block font-mono text-[10.5px] leading-tight text-muted">{user?.roll_number}</span>
        </span>
      </button>
      <AnimatePresence>
        {open && (
          <motion.div role="dialog" aria-label="Your verified ID"
            initial={{ opacity: 0, y: -8, rotate: -1.5, scale: 0.97 }} animate={{ opacity: 1, y: 0, rotate: 0, scale: 1 }} exit={{ opacity: 0, y: -6, scale: 0.98 }}
            transition={{ type: "spring", stiffness: 420, damping: 30 }}
            className="absolute right-0 top-12 z-40 w-[min(92vw,340px)] origin-top-right overflow-hidden rounded-2xl border border-line bg-surface shadow-[0_24px_60px_-20px_rgba(15,23,42,.45)]">
            <IdCard onNavigate={() => setOpen(false)} />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/** While a focus timer runs, a small chip in the header shows the time left. */
function FocusChip() {
  const f = useFocus();
  const loc = useLocation();
  if (!f.running || loc.pathname === "/focus") return null;
  return (
    <Link to="/focus" className={cx("flex h-9 items-center gap-1.5 rounded-lg px-3 text-sm font-semibold num", f.phase === "focus" ? "bg-ink-50 text-ink-700" : "bg-ontime-soft text-ontime")} aria-label={`${f.phase === "focus" ? "Focus" : "Break"} timer: ${clockText(f.remaining)} left`}>
      <Timer className="size-4" />{clockText(f.remaining)}
    </Link>
  );
}

function FocusLine({ onNavigate }: { onNavigate?: () => void }) {
  const { data } = useQuery({ queryKey: ["focus"], queryFn: () => api("/api/focus/summary"), staleTime: 60000 });
  if (!data) return null;
  const h = Math.floor(data.week_minutes / 60), m = data.week_minutes % 60;
  return (
    <Link to="/focus" onClick={onNavigate} className="flex items-center gap-3 rounded-xl bg-paper px-3 py-2.5 text-[13px] hover:bg-ink-50">
      <Flame className={cx("size-5 shrink-0", data.streak_days ? "text-marigold-500" : "text-muted")} />
      <span className="min-w-0 leading-snug"><b>{h ? `${h}h ${m}m` : `${m}m`}</b> focused this week
        <span className="block text-[11px] text-muted">{data.streak_days ? `${data.streak_days}-day streak` : "Start a focus block to begin a streak"}</span>
      </span>
    </Link>
  );
}

export function AppLayout() {
  const { user, signOut } = useAuth();
  const [copilot, setCopilot] = useState(false);
  const loc = useLocation();
  const reduce = useReducedMotion();
  const isStaff = user?.role !== "student";

  return (
    <div className="min-h-screen">
      {DEMO && (
        <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 bg-marigold-100 px-4 py-2 text-center text-[13px] text-marigold-700">
          <span>Browser demo: everything runs and is saved in this browser only. AI features use your own Claude account.</span>
          <button className="font-semibold underline underline-offset-2" onClick={async () => {
            if (!confirm("Reset all demo data to the starting state? Your changes in this browser will be lost.")) return;
            (await import("../demo/server")).resetDemo(); signOut(); location.reload();
          }}>Reset demo data</button>
        </div>
      )}
      <header className="sticky top-0 z-30 border-b border-line bg-paper/88 backdrop-blur-md">
        <div className="mx-auto flex h-[60px] max-w-[1240px] items-stretch gap-4 px-4 lg:px-8">
          <Link to="/" className="flex items-center"><Logo /></Link>
          <div className="mx-2 hidden w-px self-center bg-line lg:block" style={{ height: 22 }} />
          <TopNav />
          <div className="flex flex-1 items-center justify-end gap-2">
            <FocusChip />
            {user?.role !== "admin" && (
              <button onClick={() => setCopilot(true)} className="flex h-9 items-center gap-2 rounded-lg border border-line bg-surface px-3 text-sm text-muted hover:border-ink-300 hover:text-slate-ink">
                <MessageCircleQuestion className="size-4 text-ink-500" />
                <span className="hidden xl:inline">Ask about your {isStaff ? "courses" : "work"}</span>
              </button>
            )}
            <ThemeButton />
            <Notifications />
            <IdChip />
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-[1240px] px-4 pb-32 pt-6 lg:px-8 lg:pb-16 lg:pt-9">
        {/* Each page fades in as it arrives. There is deliberately no exit animation: with <Outlet /> the leaving page
            already shows the next route, and an exit that stalls would leave the screen blank. */}
        <motion.div key={loc.pathname.split("/").slice(0, 3).join("/")}
          initial={reduce ? { opacity: 0 } : { opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.22, ease: [0.25, 0.8, 0.25, 1] }}>
          <Suspense fallback={<div className="flex h-64 items-center justify-center"><Loader2 className="size-5 animate-spin text-ink-400" /></div>}><Outlet /></Suspense>
        </motion.div>
      </main>
      <Dock />
      <Copilot open={copilot} onClose={() => setCopilot(false)} />
    </div>
  );
}

export function GradeIcon() {
  return <ClipboardCheck className="size-4" />;
}
