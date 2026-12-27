import { useState, type FormEvent } from "react";
import { Navigate, useLocation } from "react-router";
import { ApiError } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { Mark } from "../components/AppShell";
import { TextField } from "../components/Field";
import { MappingSketch } from "../components/MappingSketch";
import { usePageTitle } from "../components/usePageTitle";

export function LoginPage() {
  usePageTitle("Sign in");
  const { user, loading, signIn } = useAuth();
  const location = useLocation();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const from = (location.state as { from?: string } | null)?.from;
  // Signing in sets the user, which re-renders into this redirect (back to the deep link if any).
  if (!loading && user) return <Navigate to={from && from !== "/login" ? from : "/"} replace />;

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      await signIn(String(form.get("username")), String(form.get("password")));
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.status === 401 ? "Invalid username or password" : err.message);
      } else {
        setError("Can't reach the server. Check that the app is running and try again.");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login">
      <section className="login__story" aria-hidden="false">
        <div className="login__brand">
          <Mark />
          <span>DataMappingGen</span>
        </div>
        <h1 className="login__headline">Every field, from where it starts to where it lands.</h1>
        <MappingSketch />
        <p className="login__caption">
          Record how data moves between screens, APIs, files and databases, and see what breaks when a field changes.
        </p>
      </section>
      <section className="login__panel">
        <form className="login__form" onSubmit={onSubmit} noValidate={false}>
          <h2>Sign in</h2>
          {error && (
            <p className="alert alert--error" role="alert">
              {error}
            </p>
          )}
          <TextField label="Username" name="username" autoComplete="username" required autoFocus />
          <TextField label="Password" name="password" type="password" autoComplete="current-password" required />
          <button type="submit" className="btn btn--primary btn--block" disabled={busy}>
            {busy ? "Signing in…" : "Sign in"}
          </button>
          <p className="login__help">Accounts are created by your admin. Ask them if you need access or a password reset.</p>
        </form>
      </section>
    </div>
  );
}
