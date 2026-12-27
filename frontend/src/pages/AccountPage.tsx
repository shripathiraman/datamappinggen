import { useState } from "react";
import { ROLE_HELP, ROLE_LABEL } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { ChangePasswordForm } from "../components/ChangePasswordForm";
import { usePageTitle } from "../components/usePageTitle";

/** US-905: who you are signed in as, and your own password. */
export function AccountPage() {
  usePageTitle("My account");
  const user = useAuth().user!; // RequireAuth never renders this page signed out
  const [changed, setChanged] = useState(false);
  return (
    <div className="page">
      <header className="page__head">
        <h1>My account</h1>
        <p className="page__lede">
          {user.display_name}, signed in as <code>{user.username}</code>
        </p>
      </header>
      <p>
        <span className={`role role--${user.role}`}>{ROLE_LABEL[user.role]}</span> <span className="muted">{ROLE_HELP[user.role]}. Only an admin can change your name or role.</span>
      </p>
      <section className="stack account__password" aria-labelledby="password-heading">
        <h2 id="password-heading" className="section-title">
          Password
        </h2>
        <div role="status" aria-live="polite">
          {changed && <p className="alert alert--ok">Password changed. You were signed out everywhere else.</p>}
        </div>
        <ChangePasswordForm onChanged={() => setChanged(true)} />
      </section>
    </div>
  );
}
