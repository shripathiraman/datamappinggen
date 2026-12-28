import type { System } from "../api/types";

/** BUG-234: a system, its datasets and its fields are shared, so a change also reaches projects the user can't see. */
export function HiddenProjects({ system }: { system: System }) {
  const n = system.hidden_projects;
  if (n === 0) return null;
  return (
    <p className="alert alert--info">
      Also used by {n} {n === 1 ? "project" : "projects"} you can't see. A change here also changes it there.
    </p>
  );
}
