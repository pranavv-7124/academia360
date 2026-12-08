import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api, tokenStore } from "./api";

export type User = {
  id: string; name: string; email: string; role: "student" | "teacher" | "admin"; roll_number: string | null;
  has_photo?: boolean; status?: "verified" | "pending" | "rejected"; status_reason?: string | null; verified_at?: string | null;
  programme?: string | null; department?: string | null; year_of_study?: number | null; semester?: number | null;
  division?: string | null; designation?: string | null; cgpa?: number | null; cgpa_updated_at?: string | null;
  institution?: { id: string; name: string; short_name?: string | null } | null;
};

type AuthCtx = {
  user: User | null;
  loading: boolean;
  signIn: (email: string, password: string) => Promise<User>;
  /** Store a session returned by a sign-up endpoint. */
  accept: (res: { token: string; user: User }) => User;
  signOut: () => void;
  refresh: () => Promise<void>;
};

const Ctx = createContext<AuthCtx | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const qc = useQueryClient();

  const refresh = useCallback(async () => {
    if (!tokenStore.get()) { setUser(null); setLoading(false); return; }
    try { setUser(await api<User>("/api/auth/me")); } catch { setUser(null); }
    setLoading(false);
  }, []);

  useEffect(() => {
    refresh();
    const onLogout = () => { setUser(null); qc.clear(); };
    window.addEventListener("a360:logout", onLogout);
    return () => window.removeEventListener("a360:logout", onLogout);
  }, [refresh, qc]);

  const accept = (res: { token: string; user: User }) => {
    tokenStore.set(res.token);
    qc.clear();
    setUser(res.user);
    // load the full profile (institution and so on) in the background
    api<User>("/api/auth/me").then(setUser).catch(() => undefined);
    return res.user;
  };

  return (
    <Ctx.Provider value={{
      user, loading, refresh,
      signIn: async (email, password) => accept(await api("/api/auth/login", { body: { email, password } })),
      accept,
      signOut: () => { tokenStore.set(null); qc.clear(); setUser(null); },
    }}>
      {children}
    </Ctx.Provider>
  );
}

export function useAuth() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAuth outside provider");
  return v;
}
