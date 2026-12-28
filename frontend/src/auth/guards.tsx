import type { ReactNode } from "react";
import { Navigate, useLocation } from "react-router";
import { ChooseNewPasswordPage } from "../pages/ChooseNewPasswordPage";
import { ForbiddenPage } from "../pages/ForbiddenPage";
import { useAuth } from "./AuthContext";

export function RequireAuth({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <div className="boot" aria-busy="true" aria-label="Loading" />;
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname + location.search + location.hash }} />;
  if (user.must_change_password) return <ChooseNewPasswordPage />;
  return children;
}

export function RequireAdmin({ children }: { children: ReactNode }) {
  const { isAdmin } = useAuth();
  if (!isAdmin) return <ForbiddenPage />;
  return children;
}

/** Renders children only for admins and editors. Viewers never see edit controls (US-103). */
export function CanWrite({ children }: { children: ReactNode }) {
  return useAuth().canWrite ? children : null;
}
