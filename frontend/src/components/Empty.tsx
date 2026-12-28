import { useEffect, useState, type ReactNode } from "react";
import { api, errorText } from "../api/client";
import type { Project } from "../api/types";
import { useAuth } from "../auth/AuthContext";

/** UX #330: what to do without any project depends on what the account may do. */
export function NoProjects() {
  const { user, canWrite, isAdmin } = useAuth();
  // They see every project, so there is none to be added to.
  if (isAdmin || user?.all_projects) return <p>No projects yet. {canWrite ? "Add one for the initiative you're mapping." : "An Editor needs to add one."}</p>;
  return (
    <p>
      You aren't in a project yet. {canWrite ? "Create one, or ask an Owner or an admin to add you to theirs." : "Ask an Owner or an admin to add you to one."}
    </p>
  );
}

/** Shows `children` once it is known that the reader has a project. */
export function IfInProject({ children }: { children: (projects: Project[]) => ReactNode }) {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { isAdmin } = useAuth();
  useEffect(() => {
    let current = true;
    api<Project[]>("/projects").then(
      (list) => current && setProjects(list),
      (e) => current && setError(errorText(e)),
    );
    return () => {
      current = false;
    };
  }, []);
  if (error) return <p role="alert">{error}</p>;
  if (!projects) return null;
  return projects.length === 0 && !isAdmin ? <NoProjects /> : children(projects);
}

/** No systems, on Systems and in the Catalogue. `action` is for those who can add one. */
export function NoSystems({ action }: { action?: ReactNode }) {
  const { isAdmin } = useAuth();
  return (
    <div className="empty">
      <IfInProject>
        {(projects) =>
          isAdmin || projects.some((p) => p.can_edit) ? (
            <>
              <p>No systems yet. Add the first application, database or API your flows touch.</p>
              {action}
            </>
          ) : (
            <p>No systems yet. An Editor needs to add them.</p>
          )
        }
      </IfInProject>
    </div>
  );
}
