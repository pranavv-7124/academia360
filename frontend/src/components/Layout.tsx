import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, m as motion } from "framer-motion";
import { BadgeCheck, Bell, BookOpen, Building2, CalendarDays, Flame, ListTodo, Timer, ClipboardCheck, Home, Inbox, LayoutDashboard, Loader2, LogOut, MessageCircleQuestion, ScanFace, ScrollText, Settings, UserPlus, Users, X } from "lucide-react";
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
      { to: "/", label: "Overview", icon: LayoutDashboard, end: true },
      { to: "/admin/verifications", label: "Verify", icon: ScanFace, badge: admin?.pending || 0 },
      { to: "/admin/people", label: "People", icon: Users },
      { to: "/admin/invites", label: "Staff", icon: UserPlus },
      { to: "/audit", label: "Ledger", icon: ScrollText },
      { to: "/settings", label: "Settings", icon: Settings },
    ];
  }
  const staff = role === "teacher";
  if (staff) {
    return [
      { to: "/", label: "Home", icon: Home, end: true },
      { to: "/classes", label: "Classes", icon: BookOpen },
      { to: "/calendar", label: "Calendar", icon: CalendarDays },
      { to: "/requests", label: "Requests", icon: Inbox, badge: (dash?.teacher?.stats?.pending_requests || 0) + (review?.length || 0) },
      { to: "/audit", label: "Ledger", icon: ScrollText },
      { to: "/settings", label: "Settings", icon: Settings },
    ];
  }
  return [
    { to: "/", label: "Home", icon: Home, end: true },
    { to: "/classes", label: "Classes", icon: BookOpen },
    { to: "/todo", label: "To-do", icon: ListTodo, badge: todo?.missing?.length || 0 },
    { to: "/calendar", label: "Calendar", icon: CalendarDays },
    { to: "/focus", label: "Focus", icon: Timer },
    { to: "/settings", label: "Settings", icon: Settings },
  ];
}

/** The bottom dock: the main navigation for every role. */
function Dock() {
  const items = useNavItems();
  const loc = useLocation();
  const active = (i: NavItem) => (i.end ? loc.pathname === i.to : loc.pathname === i.to || loc.pathname.startsWith(i.to + "/"))
    || (i.to === "/classes" && loc.pathname.startsWith("/assignments"));
  return (
    <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-30 flex justify-center px-3 pb-[max(env(safe-area-inset-bottom),12px)] lg:left-[300px]">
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

function ProfilePhoto({ size = 104 }: { size?: number }) {
  const { user } = useAuth();
  const src = useAuthedImage(user?.has_photo ? `/api/users/${user.id}/photo` : null);
  const initials = (user?.name || "?").replace(/^(Dr|Prof|Mr|Ms|Mrs)\.?\s+/i, "").split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase();
  return src
    ? <img src={src} alt={`${user?.name}'s verified photo`} style={{ width: size, height: size }} className="rounded-[28%] object-cover ring-4 ring-white/10" />
    : <span style={{ width: size, height: size, fontSize: size * 0.36 }} className="flex items-center justify-center rounded-[28%] bg-gradient-to-br from-ink-500 to-ink-700 font-bold tracking-tight text-white ring-4 ring-white/10" aria-hidden>{initials}</span>;
}

function CgpaGauge({ value }: { value: number | null | undefined }) {
  const pct = value == null ? 0 : Math.max(0, Math.min(1, value / 10));
  const r = 30, c = 2 * Math.PI * r * 0.75;
  return (
    <div className="relative size-[84px] shrink-0">
      <svg viewBox="0 0 80 80" className="size-full -rotate-[225deg]" aria-hidden>
        <circle cx="40" cy="40" r={r} fill="none" stroke="rgba(255,255,255,.12)" strokeWidth="7" strokeDasharray={`${c} 999`} strokeLinecap="round" />
        <motion.circle cx="40" cy="40" r={r} fill="none" stroke="var(--color-marigold-500)" strokeWidth="7" strokeLinecap="round"
          initial={{ strokeDasharray: `0 999` }} animate={{ strokeDasharray: `${c * pct} 999` }} transition={{ duration: 0.9, ease: "easeOut" }} />
      </svg>
      <span className="absolute inset-0 flex flex-col items-center justify-center pt-1">
        <span className="text-[22px] font-bold leading-none text-white num">{value == null ? "–" : value.toFixed(2)}</span>
        <span className="mt-0.5 text-[10px] text-ink-300">of 10</span>
      </span>
    </div>
  );
}

function RailStat({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="rounded-xl bg-white/6 px-2.5 py-2">
      <p className="text-[17px] font-semibold leading-tight text-white num">{value ?? "–"}</p>
      <p className="mt-0.5 text-[11px] leading-tight text-ink-300">{label}</p>
    </div>
  );
}

/** Left rail: who you are, as your college records it. */
function IdentityRail({ onNavigate }: { onNavigate?: () => void }) {
  const { user, signOut } = useAuth();
  const role = user?.role;
  const { data: dash } = useQuery({ queryKey: ["dashboard"], queryFn: () => api("/api/dashboard"), enabled: role !== "admin", staleTime: 15000 });
  const { data: admin } = useQuery({ queryKey: ["admin-overview"], queryFn: () => api("/api/admin/overview"), enabled: role === "admin", staleTime: 15000 });
  const st = dash?.student?.stats;
  const ts = dash?.teacher?.stats;
  const roleLabel = role === "admin" ? "College admin" : role === "teacher" ? "Teaching staff" : "Student";
  const rows: [string, React.ReactNode][] = role === "student"
    ? [["PRN", <span className="font-mono text-[13px]">{user?.roll_number || "–"}</span>],
       ["Programme", user?.programme],
       ["Year", [user?.year_of_study && `Year ${user.year_of_study}`, user?.semester && `Sem ${user.semester}`, user?.division && `Div ${user.division}`].filter(Boolean).join(", ")],
       ["Department", user?.department]]
    : [[role === "admin" ? "Staff ID" : "Employee ID", <span className="font-mono text-[13px]">{user?.roll_number || "–"}</span>],
       ["Role", user?.designation], ["Department", user?.department]];

  return (
    <div className="flex h-full flex-col overflow-y-auto px-5 pb-5 pt-5 text-ink-100">
      <div className="flex items-center justify-between">
        <Link to="/" onClick={onNavigate}><Logo light /></Link>
      </div>
      <div className="mt-7 flex flex-col items-center text-center">
        <ProfilePhoto />
        <p className="mt-4 text-[19px] font-semibold leading-tight text-white">{user?.name}</p>
        <p className="mt-1 truncate text-xs text-ink-300">{user?.email}</p>
        <span className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-[#2dd4bf]/12 px-2.5 py-1 text-[11px] font-semibold text-[#5eead4]">
          <BadgeCheck className="size-3.5" />Verified {roleLabel.toLowerCase()}
        </span>
      </div>

      <dl className="mt-6 space-y-2.5 rounded-2xl bg-white/5 p-4 text-[13px]">
        {rows.filter(([, v]) => v).map(([k, v]) => (
          <div key={k} className="flex items-baseline justify-between gap-3">
            <dt className="shrink-0 text-ink-300">{k}</dt>
            <dd className="min-w-0 text-right font-medium text-white">{v}</dd>
          </div>
        ))}
      </dl>

      {role === "student" && (
        <div className="mt-3 flex items-center gap-4 rounded-2xl bg-white/5 p-4">
          <CgpaGauge value={user?.cgpa} />
          <div className="min-w-0">
            <p className="text-sm font-semibold text-white">CGPA</p>
            <p className="mt-0.5 text-[11px] leading-snug text-ink-300">{user?.cgpa == null ? "Not published by your college yet" : "From your college record"}</p>
          </div>
        </div>
      )}

      <div className="mt-3 grid grid-cols-3 gap-2 text-center">
        {role === "student" && <>
          <RailStat label="On time" value={st?.on_time_pct != null ? `${st.on_time_pct}%` : null} />
          <RailStat label="Avg score" value={st?.avg_pct != null ? `${Math.round(st.avg_pct)}%` : null} />
          <RailStat label="Due now" value={st?.pending} />
        </>}
        {role === "teacher" && <>
          <RailStat label="Classes" value={ts?.classes} />
          <RailStat label="To grade" value={ts?.to_grade} />
          <RailStat label="Requests" value={ts?.pending_requests} />
        </>}
        {role === "admin" && <>
          <RailStat label="To verify" value={admin?.pending} />
          <RailStat label="Students" value={admin?.students} />
          <RailStat label="Teachers" value={admin?.teachers} />
        </>}
      </div>

      {role === "student" && <FocusLine />}

      <div className="mt-auto pt-6">
        <p className="flex items-center gap-2 text-xs text-ink-300"><Building2 className="size-3.5 shrink-0" /><span className="truncate">{user?.institution?.name}</span></p>
        <button onClick={signOut} className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl border border-white/10 py-2 text-sm text-ink-200 hover:bg-white/6 hover:text-white">
          <LogOut className="size-4" />Sign out
        </button>
      </div>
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

function FocusLine() {
  const { data } = useQuery({ queryKey: ["focus"], queryFn: () => api("/api/focus/summary"), staleTime: 60000 });
  if (!data) return null;
  const h = Math.floor(data.week_minutes / 60), m = data.week_minutes % 60;
  return (
    <Link to="/focus" className="mt-3 flex items-center gap-3 rounded-2xl bg-white/5 px-4 py-3 text-[13px] hover:bg-white/8">
      <Flame className={cx("size-5 shrink-0", data.streak_days ? "text-marigold-400" : "text-ink-300")} />
      <span className="min-w-0 leading-snug text-ink-200">
        <b className="text-white">{h ? `${h}h ${m}m` : `${m}m`}</b> focused this week
        <span className="block text-[11px] text-ink-300">{data.streak_days ? `${data.streak_days}-day streak, keep it going` : "Start a focus block to begin a streak"}</span>
      </span>
    </Link>
  );
}

export function AppLayout() {
  const { user, signOut } = useAuth();
  const [profile, setProfile] = useState(false);
  const [copilot, setCopilot] = useState(false);
  const loc = useLocation();
  useEffect(() => { setProfile(false); }, [loc.pathname]);
  const isStaff = user?.role !== "student";

  return (
    <div className="min-h-screen lg:pl-[300px]">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[300px] bg-ink-900 lg:block">
        <IdentityRail />
      </aside>
      <AnimatePresence>
        {profile && (
          <>
            <motion.div className="fixed inset-0 z-40 bg-ink-900/50 lg:hidden" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setProfile(false)} />
            <motion.aside className="fixed inset-x-0 bottom-0 z-50 max-h-[88vh] overflow-hidden rounded-t-3xl bg-ink-900 lg:hidden" role="dialog" aria-label="Your profile"
              initial={{ y: "100%" }} animate={{ y: 0 }} exit={{ y: "100%" }} transition={{ type: "spring", damping: 32, stiffness: 320 }}>
              <button className="absolute right-4 top-4 z-10 rounded-lg p-1.5 text-ink-200 hover:bg-white/10" onClick={() => setProfile(false)} aria-label="Close profile"><X className="size-5" /></button>
              <div className="max-h-[88vh] overflow-y-auto"><IdentityRail onNavigate={() => setProfile(false)} /></div>
            </motion.aside>
          </>
        )}
      </AnimatePresence>
      {DEMO && (
        <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 bg-marigold-100 px-4 py-2 text-center text-[13px] text-marigold-700">
          <span>Browser demo: everything runs and is saved in this browser only. AI features use your own Claude account.</span>
          <button className="font-semibold underline underline-offset-2" onClick={async () => {
            if (!confirm("Reset all demo data to the starting state? Your changes in this browser will be lost.")) return;
            (await import("../demo/server")).resetDemo(); signOut(); location.reload();
          }}>Reset demo data</button>
        </div>
      )}
      <header className="sticky top-0 z-20 flex h-14 items-center gap-2 border-b border-line bg-paper/85 px-4 backdrop-blur lg:px-8">
        <button className="flex items-center gap-2 rounded-xl p-1 pr-2 hover:bg-ink-50 lg:hidden" onClick={() => setProfile(true)} aria-label="Open your profile">
          <span className="overflow-hidden rounded-[30%]"><ProfilePhoto size={34} /></span>
          <span className="text-left"><span className="block text-sm font-semibold leading-tight">{user?.name?.split(" ")[0]}</span>
            <span className="block text-[11px] leading-tight text-muted">{user?.roll_number}</span></span>
        </button>
        <div className="flex-1" />
        <FocusChip />
        {user?.role !== "admin" && (
          <button onClick={() => setCopilot(true)} className="flex h-9 items-center gap-2 rounded-lg border border-line bg-surface px-3 text-sm text-muted hover:border-ink-300 hover:text-slate-ink">
            <MessageCircleQuestion className="size-4 text-ink-500" />
            <span className="hidden sm:inline">Ask about your {isStaff ? "classes" : "assignments"}</span>
          </button>
        )}
        <ThemeButton />
        <Notifications />
      </header>
      <main className="mx-auto max-w-[1180px] px-4 pb-32 pt-6 lg:px-8 lg:pt-8">
        <motion.div key={loc.pathname.split("/").slice(0, 3).join("/")} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.18 }}>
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
