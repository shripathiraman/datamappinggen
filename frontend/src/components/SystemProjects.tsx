import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { api, errorText } from "../api/client";
import type { Project, System } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { ConfirmButton } from "./ConfirmButton";
import { SelectField } from "./Field";
import { HiddenProjects } from "./HiddenProjects";

/** US-903: the projects whose members see this system. Admins share it with more, or stop. */
export function SystemProjects({ system, onChanged }: { system: System; onChanged: (s: System) => void }) {
  const { isAdmin } = useAuth();
  const [all, setAll] = useState<Project[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!isAdmin) return;
    let current = true;
    api<Project[]>("/projects").then(
      (p) => current && setAll(p),
      (e) => current && setError(errorText(e)),
    );
    return () => {
      current = false;
    };
  }, [isAdmin]);

  async function change(project: { id: string; name: string }, method: "PUT" | "DELETE") {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api(`/systems/${system.id}/projects/${project.id}`, { method });
      onChanged(await api<System>(`/systems/${system.id}`));
      setNotice(method === "PUT" ? `Shared with ${project.name}.` : `No longer shared with ${project.name}.`);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const others = all.filter((p) => !system.projects.some((s) => s.id === p.id));

  async function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const id = new FormData(e.currentTarget).get("project");
    const project = others.find((p) => p.id === id);
    if (project) await change(project, "PUT");
  }

  return (
    <section aria-labelledby="system-projects-heading" className="stack stack--tight">
      <h2 id="system-projects-heading" className="section-title">
        Projects
      </h2>
      <p className="muted">
        {system.projects.length === 0
          ? "Only admins and people with access to all projects see this system. Share it with a project so that its members can use it."
          : "Members of these projects see this system and can use it in flows."}
      </p>
      <HiddenProjects system={system} />
      <div role="status" aria-live="polite">
        {notice && <p className="alert alert--ok">{notice}</p>}
      </div>
      {error && (
        <p className="alert alert--error" role="alert">
          {error}
        </p>
      )}
      <ul className="link-list" aria-label={`Projects of ${system.name}`}>
        {system.projects.map((p) => (
          <li key={p.id}>
            <Link to={`/projects/${p.id}`}>{p.name}</Link>
            {isAdmin && (
              <ConfirmButton
                label="Stop sharing"
                ariaLabel={`Stop sharing with ${p.name}`}
                question={`Stop sharing ${system.name} with ${p.name}? Its members no longer see the system, unless another project of theirs has it.`}
                confirmLabel="Yes, stop sharing"
                disabled={busy}
                onConfirm={() => change(p, "DELETE")}
              />
            )}
          </li>
        ))}
      </ul>
      {isAdmin && others.length > 0 && (
        <form className="add-row" onSubmit={(e) => void add(e)}>
          <SelectField label="Share with a project" name="project" required defaultValue="" key={system.projects.length}>
            <option value="">Choose a project</option>
            {others.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </SelectField>
          <button type="submit" className="btn btn--primary" disabled={busy}>
            Share
          </button>
        </form>
      )}
    </section>
  );
}
