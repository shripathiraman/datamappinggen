import { useState, type FormEvent } from "react";
import { errorText } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { TextField } from "./Field";

/** US-905: change your own password. `currentLabel` names the one you signed in with. */
export function ChangePasswordForm({ currentLabel = "Current password", onChanged }: { currentLabel?: string; onChanged?: () => void }) {
  const { changePassword } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const values = new FormData(form);
    const next = String(values.get("new_password"));
    if (next !== values.get("repeat_password")) {
      setError("The new passwords don't match. Type the same one twice.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await changePassword(String(values.get("current_password")), next);
      form.reset();
      onChanged?.();
    } catch (err) {
      setError(errorText(err)); // what they typed stays, so they can correct it
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="stack" onSubmit={submit}>
      {error && (
        <p className="alert alert--error" role="alert">
          {error}
        </p>
      )}
      <TextField label={currentLabel} name="current_password" type="password" required maxLength={256} autoComplete="current-password" />
      <TextField label="New password" name="new_password" type="password" required minLength={12} maxLength={256} hint="At least 12 characters." autoComplete="new-password" />
      <TextField label="Repeat new password" name="repeat_password" type="password" required maxLength={256} autoComplete="new-password" />
      <div className="actions">
        <button type="submit" className="btn btn--primary" disabled={busy}>
          {busy ? "Saving…" : "Change password"}
        </button>
      </div>
    </form>
  );
}
