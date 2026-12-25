import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, onUnauthorized } from "../api/client";
import type { Principal } from "../api/types";

interface AuthState {
  user: Principal | null;
  loading: boolean;
  signIn: (username: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  changePassword: (current: string, next: string) => Promise<void>;
  canWrite: boolean;
  isAdmin: boolean;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<Principal | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api<Principal>("/auth/me")
      .then(setUser)
      .catch(() => setUser(null))
      .finally(() => setLoading(false));
    return onUnauthorized(() => setUser(null));
  }, []);

  const signIn = useCallback(async (username: string, password: string) => {
    setUser(await api<Principal>("/auth/login", { method: "POST", body: { username, password } }));
  }, []);

  const signOut = useCallback(async () => {
    // A full page load drops all in-memory data and the "return to" deep link, so the next person
    // to sign in on this browser starts clean at the workspace. A failed call (expired session,
    // server down) still leaves for the login page.
    await api("/auth/logout", { method: "POST" }).catch(() => undefined);
    window.location.assign("/login");
  }, []);

  const changePassword = useCallback(async (current: string, next: string) => {
    const body = { current_password: current, new_password: next };
    setUser(await api<Principal>("/auth/change-password", { method: "POST", body }));
  }, []);

  const value = useMemo<AuthState>(
    () => ({
      user,
      loading,
      signIn,
      signOut,
      changePassword,
      canWrite: user?.role === "admin" || user?.role === "editor",
      isAdmin: user?.role === "admin",
    }),
    [user, loading, signIn, signOut, changePassword],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
