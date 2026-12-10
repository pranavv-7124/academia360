import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Component, lazy, StrictMode, Suspense, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, MemoryRouter, Navigate, Route, Routes } from "react-router-dom";
import { DEMO } from "./lib/api";
import { Toaster } from "sonner";
import { LazyMotion } from "framer-motion";

// Animation features load in their own chunk after first paint.
const motionFeatures = () => import("./lib/motion-features").then((m) => m.default);
import { AppLayout } from "./components/Layout";
import { FocusProvider } from "./lib/focus";
import { VerificationStatusPage } from "./components/Verification";
import { PageLoader } from "./components/ui";
import "./index.css";
import { AuthProvider, useAuth } from "./lib/auth";
import { ThemeProvider, useTheme } from "./lib/theme";
import { FirstRunTheme } from "./components/ThemePicker";
import { AuthPage, AboutPage, PrivacyPage, Landing, VerifyPage } from "./pages/Public";

// Route-level code splitting keeps the first load small on slow connections.
const AssignmentPage = lazy(() => import("./pages/Assignment"));
const AssignmentForm = lazy(() => import("./pages/AssignmentForm"));
const Classes = lazy(() => import("./pages/Classes"));
const ClassDetail = lazy(() => import("./pages/Classes").then((m) => ({ default: m.ClassDetail })));
const Dashboard = lazy(() => import("./pages/Dashboard"));
const Grading = lazy(() => import("./pages/Grading"));
const AuditPage = lazy(() => import("./pages/Other").then((m) => ({ default: m.AuditPage })));
const Requests = lazy(() => import("./pages/Other").then((m) => ({ default: m.Requests })));
const SettingsPage = lazy(() => import("./pages/Other").then((m) => ({ default: m.SettingsPage })));
const SignupPage = lazy(() => import("./pages/Signup"));
const TodoPage = lazy(() => import("./pages/Study").then((m) => ({ default: m.TodoPage })));
const CalendarPage = lazy(() => import("./pages/Study").then((m) => ({ default: m.CalendarPage })));
const FocusPage = lazy(() => import("./pages/Study").then((m) => ({ default: m.FocusPage })));
const AdminHome = lazy(() => import("./pages/Admin").then((m) => ({ default: m.AdminHome })));
const AdminVerifications = lazy(() => import("./pages/Admin").then((m) => ({ default: m.Verifications })));
const AdminPeople = lazy(() => import("./pages/Admin").then((m) => ({ default: m.People })));
const AdminInvites = lazy(() => import("./pages/Admin").then((m) => ({ default: m.Invites })));
const AdminCollege = lazy(() => import("./pages/Admin").then((m) => ({ default: m.College })));

const qc = new QueryClient({
  defaultOptions: { queries: { retry: (n, e: any) => n < 2 && (e?.status === 0 || e?.status >= 500), refetchOnWindowFocus: true, staleTime: 5000 } },
});

class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error) { console.error("UI error", error); }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="flex min-h-screen items-center justify-center p-6">
        <div className="max-w-md text-center">
          <p className="text-lg font-semibold">This page hit a problem</p>
          <p className="mt-2 text-sm text-muted">Your data is safe. Reload to continue. If it keeps happening, tell us what you clicked.</p>
          <button className="mt-5 rounded-lg bg-ink-600 px-4 py-2 text-sm font-medium text-white" onClick={() => location.reload()}>Reload</button>
        </div>
      </div>
    );
  }
}

function Guard({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) return <div className="min-h-screen"><PageLoader /></div>;
  if (!user) return <Navigate to="/welcome" replace />;
  if (user.status && user.status !== "verified") return <VerificationStatusPage />;
  return <>{children}</>;
}

function Home() {
  const { user } = useAuth();
  return user?.role === "admin" ? <AdminHome /> : <Dashboard />;
}

function PublicOnly({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) return <div className="min-h-screen"><PageLoader /></div>;
  return user ? <Navigate to="/" replace /> : <>{children}</>;
}

function ThemedToaster() {
  const { isDark } = useTheme();
  return <Toaster position="bottom-right" offset={{ bottom: 96 }} mobileOffset={{ bottom: 96 }} theme={isDark ? "dark" : "light"} toastOptions={{ style: { fontFamily: "inherit", borderRadius: 12 } }} />;
}

/** Pages for some roles only: anyone else is sent home rather than shown a page they can't use. */
function Only({ roles, children }: { roles: string[]; children: ReactNode }) {
  const { user } = useAuth();
  return user && roles.includes(user.role) ? <>{children}</> : <Navigate to="/" replace />;
}

function VerifyRoute() {
  const { user } = useAuth();
  return user ? <VerifyPage embedded /> : <VerifyPage />;
}

function App() {
  const { user } = useAuth();
  return (
    <Suspense fallback={<div className="min-h-screen"><PageLoader /></div>}>
    <Routes>
      <Route path="/welcome" element={<PublicOnly><Landing /></PublicOnly>} />
      <Route path="/login" element={<PublicOnly><AuthPage /></PublicOnly>} />
      <Route path="/register" element={<Navigate to="/signup" replace />} />
      <Route path="/privacy" element={<PrivacyPage />} />
      <Route path="/about" element={<AboutPage />} />
      <Route path="/signup" element={<Suspense fallback={<PageLoader />}><SignupPage kind="student" /></Suspense>} />
      <Route path="/signup/teacher" element={<Suspense fallback={<PageLoader />}><SignupPage kind="teacher-request" /></Suspense>} />
      <Route path="/join/staff" element={<Suspense fallback={<PageLoader />}><SignupPage kind="teacher-invite" /></Suspense>} />
      {!user && <Route path="/verify/:receiptId?" element={<VerifyRoute />} />}
      <Route element={<Guard><FocusProvider><AppLayout /></FocusProvider></Guard>}>
        <Route index element={<Home />} />
        <Route path="todo" element={<TodoPage />} />
        <Route path="calendar" element={<CalendarPage />} />
        <Route path="focus" element={<FocusPage />} />
        <Route path="admin/verifications" element={<Only roles={["admin"]}><AdminVerifications /></Only>} />
        <Route path="admin/people" element={<Only roles={["admin"]}><AdminPeople /></Only>} />
        <Route path="admin/invites" element={<Only roles={["admin"]}><AdminInvites /></Only>} />
        <Route path="admin/college" element={<Only roles={["admin"]}><AdminCollege /></Only>} />
        <Route path="classes" element={<Classes />} />
        <Route path="classes/:classId" element={<ClassDetail />} />
        <Route path="classes/:classId/assignments/new" element={<AssignmentForm />} />
        <Route path="assignments/:assignmentId" element={<AssignmentPage />} />
        <Route path="assignments/:assignmentId/edit" element={<AssignmentForm />} />
        <Route path="assignments/:assignmentId/grade/:studentId" element={<Grading />} />
        <Route path="requests" element={<Requests />} />
        <Route path="audit" element={<Only roles={["admin", "teacher"]}><AuditPage /></Only>} />
        <Route path="settings" element={<SettingsPage />} />
        <Route path="verify/:receiptId?" element={<VerifyRoute />} />
        <Route path="*" element={<div className="py-20 text-center"><p className="text-lg font-semibold">Page not found</p><a href="/" className="text-sm text-ink-600 hover:underline">Go home</a></div>} />
      </Route>
    </Routes>
    </Suspense>
  );
}

if (DEMO) (await import("./demo/server")).installDemo();
const Router = DEMO ? MemoryRouter : BrowserRouter;

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
    <LazyMotion features={motionFeatures} strict>
    <QueryClientProvider client={qc}>
      <Router>
        <ThemeProvider>
        <AuthProvider>
          <App />
          <FirstRunTheme />
          <ThemedToaster />
        </AuthProvider>
        </ThemeProvider>
      </Router>
    </QueryClientProvider>
    </LazyMotion>
    </ErrorBoundary>
  </StrictMode>,
);
