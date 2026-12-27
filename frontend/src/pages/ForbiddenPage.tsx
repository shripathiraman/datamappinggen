import { Link } from "react-router";
import { usePageTitle } from "../components/usePageTitle";

export function ForbiddenPage() {
  usePageTitle("No access");
  return (
    <div className="page">
      <header className="page__head">
        <h1>You don't have access to this page</h1>
        <p className="page__lede">Only admins can manage users. Ask an admin if you need a different role.</p>
      </header>
      <Link to="/" className="btn btn--secondary">
        Back to workspace
      </Link>
    </div>
  );
}
