import { ROLE_LABEL, type Flow, type Project } from "../api/types";
import { useAuth } from "../auth/AuthContext";

/** UX #330: what the reader may do in a project, and how to get more. Goes in the `page__meta` line. */
export function MyRole({ role }: { role: (Project | Flow)["my_role"] }) {
  const { canWrite, isAdmin } = useAuth();
  if (!role) return <span>{isAdmin ? "You see this project as an admin" : "You have access to all projects"}</span>;
  return (
    <>
      <span>Your role: {ROLE_LABEL[role]}</span>
      {/* A Viewer account can't be an Editor of a project: only an admin can change the account. */}
      {role === "viewer" && canWrite && <span>You can only read this project. Its Owner can make you an Editor.</span>}
    </>
  );
}
