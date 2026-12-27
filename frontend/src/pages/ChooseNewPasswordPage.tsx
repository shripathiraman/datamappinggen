import { useAuth } from "../auth/AuthContext";
import { ChangePasswordForm } from "../components/ChangePasswordForm";
import { usePageTitle } from "../components/usePageTitle";

/** US-905: shown instead of the app while someone still has the password an admin gave them. */
export function ChooseNewPasswordPage() {
  usePageTitle("Choose a new password");
  const { user, signOut } = useAuth();
  return (
    <main className="login__panel">
      <div className="login__form">
        <h1>Choose a new password</h1>
        <p>
          You're signed in as <strong>{user?.username}</strong> with a temporary password. Replace it with one only you know.
        </p>
        <ChangePasswordForm currentLabel="Temporary password" />
        <button type="button" className="btn btn--ghost" onClick={() => void signOut()}>
          Sign out
        </button>
      </div>
    </main>
  );
}
