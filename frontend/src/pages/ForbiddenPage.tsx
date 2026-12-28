import type { ReactNode } from "react";
import { Link } from "react-router";
import { usePageTitle } from "../components/usePageTitle";

function DeadEnd({ title, heading, children }: { title: string; heading: string; children: ReactNode }) {
  usePageTitle(title);
  return (
    <div className="page">
      <header className="page__head">
        <h1>{heading}</h1>
        <p className="page__lede" role="alert">
          {children}
        </p>
      </header>
      <Link to="/" className="btn btn--secondary">
        Back to workspace
      </Link>
    </div>
  );
}

export function ForbiddenPage() {
  return (
    <DeadEnd title="No access" heading="You don't have access to this page">
      Only admins can manage users. Ask an admin if you need a different role.
    </DeadEnd>
  );
}

/** UX #330: for a project, flow, system, dataset or field. The same words for a hidden one as for one that doesn't exist. */
export function MissingPage() {
  return (
    <DeadEnd title="Page not found" heading="You can't open this page">
      It doesn't exist, or you don't have access to it. If you need it, ask an Owner of its project or an admin to add you.
    </DeadEnd>
  );
}
