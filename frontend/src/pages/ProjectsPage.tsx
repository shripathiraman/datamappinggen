import { Plus } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { api, errorText } from "../api/client";
import type { Project } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { CanWrite } from "../auth/guards";
import { AuditStamp } from "../components/AuditStamp";
import { DeleteSection } from "../components/Catalogue";
import { buildDrawerPagination, Dialog, isInteractiveTarget, useScrollSelectedIntoView } from "../components/Dialog";
import { TextArea, TextField } from "../components/Field";
import { usePageTitle } from "../components/usePageTitle";

const fmt = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const byName = (a: Project, b: Project) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
const flows = (n: number) => `${n} flow${n === 1 ? "" : "s"}`;

/** US-301: projects group the flows of one initiative. */
export function ProjectsPage() {
  usePageTitle("Projects");
  const { canWrite } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [creating, setCreating] = useState(() => canWrite && searchParams.get("create") === "1");
  const [selected, setSelected] = useState<Project | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (searchParams.get("create") === "1") {
      const next = new URLSearchParams(searchParams);
      next.delete("create");
      setSearchParams(next, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  const load = useCallback(() => {
    api<Project[]>("/projects").then(
      (list) => {
        setLoadError(null);
        setProjects(list);
        // Keep an open dialog in step with fresh counts.
        setSelected((s) => (s ? (list.find((p) => p.id === s.id) ?? null) : s));
      },
      (e) => setLoadError(errorText(e)),
    );
  }, []);
  useEffect(load, [load]);

  function saved(project: Project, message: string) {
    setProjects((list) => [...(list ?? []).filter((p) => p.id !== project.id), project].sort(byName));
    setSelected((s) => (s && s.id === project.id ? project : s));
    setNotice(message);
  }

  function deleted(project: Project) {
    setProjects((list) => (list ?? []).filter((p) => p.id !== project.id));
    setSelected(null);
    setNotice(project.flow_count ? `Deleted ${project.name} and its ${flows(project.flow_count)}.` : `Deleted ${project.name}.`);
  }

  const tbodyRef = useScrollSelectedIntoView(selected?.id);

  return (
    <div className="page">
      <header className="page__head page__head--row">
        <div>
          <h1>Projects</h1>
          <p className="page__lede">Each project groups the flows of one initiative, such as a migration or a new integration. You see the projects that you are a member of.</p>
        </div>
        <CanWrite>
          <button type="button" className="btn btn--primary" onClick={() => setCreating(true)}>
            <Plus aria-hidden size={18} />
            Add project
          </button>
        </CanWrite>
      </header>

      <div role="status" aria-live="polite">
        {notice && <p className="alert alert--ok">{notice}</p>}
      </div>
      {loadError && (
        <p className="alert alert--error" role="alert">
          {loadError}
        </p>
      )}

      {projects && projects.length === 0 && (
        <div className="empty">
          <p>No projects yet.{canWrite ? " Add one for the initiative you're mapping." : " Ask an Owner or an admin to add you to one."}</p>
        </div>
      )}

      {projects && projects.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <caption className="sr-only">Projects</caption>
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Flows</th>
                <th scope="col">Description</th>
                <th scope="col">Last changed</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody ref={tbodyRef}>
              {projects.map((p) => (
                <tr
                  key={p.id}
                  className={selected?.id === p.id ? "is-clickable is-selected" : "is-clickable"}
                  onClick={(e) => {
                    if (!isInteractiveTarget(e.target)) setSelected(p);
                  }}
                >
                  <td>
                    <Link to={`/projects/${p.id}`} className="table__link">
                      {p.name}
                    </Link>
                  </td>
                  <td className="table__num">
                    {p.flow_count}
                  </td>
                  <td className="table__clip">{p.description ?? <span className="muted">None</span>}</td>
                  <td className="muted">
                    {fmt.format(new Date(p.audit.updated_at))}
                    {p.audit.updated_by && (
                      <>
                        {" "}
                        by <code>{p.audit.updated_by.username}</code>
                      </>
                    )}
                  </td>
                  <td className="table__action">
                    <button type="button" className="btn btn--secondary btn--sm" onClick={() => setSelected(p)} aria-label={`${p.can_manage ? "Edit" : "View"} ${p.name}`}>
                      {p.can_manage ? "Edit" : "View"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Dialog open={creating} variant="drawer" title="Add project" onClose={() => setCreating(false)}>
        <ProjectForm
          submitLabel="Add project"
          busyLabel="Adding…"
          onSubmit={(body) => api<Project>("/projects", { method: "POST", body })}
          onDone={(p) => {
            setCreating(false);
            saved(p, `Added ${p.name}.`);
          }}
        />
      </Dialog>
      <Dialog
        open={selected !== null}
        variant="drawer"
        title={selected ? selected.name : ""}
        onClose={() => setSelected(null)}
        pagination={buildDrawerPagination(projects, selected, setSelected)}
        recordKey={selected ? `${selected.id}:${selected.audit.updated_at}` : null}
      >
        {selected &&
          (selected.can_manage ? (
            <div className="stack">
              <AuditStamp audit={selected.audit} />
              <ProjectForm
                key={selected.audit.updated_at}
                project={selected}
                submitLabel="Save changes"
                busyLabel="Saving…"
                onSubmit={(body) => api<Project>(`/projects/${selected.id}`, { method: "PATCH", body })}
                onDone={(p) => saved(p, `Saved ${p.name}.`)}
              />
              <DeleteSection
                key={selected.id}
                // A project with flows is deleted only when the user confirms the count shown
                // in the confirm step (US-301). If flows were added meanwhile the API refuses
                // and the list reloads, so the next confirm shows the right count.
                path={`/projects/${selected.id}?confirm=${selected.flow_count}`}
                noun="project"
                name={selected.name}
                warning={`${selected.flow_count ? `Its ${flows(selected.flow_count)} and their mappings are deleted too. ` : ""}Systems stay in the catalogue. You lose sight of those that no other project of yours has, until an admin shares them again.`}
                onRefused={load}
                onDeleted={() => deleted(selected)}
              />
            </div>
          ) : (
            <div className="stack">
              <dl className="audit">
                <div>
                  <dt>Flows</dt>
                  <dd>{selected.flow_count}</dd>
                </div>
                <div>
                  <dt>Description</dt>
                  <dd>{selected.description ?? "None"}</dd>
                </div>
              </dl>
              <AuditStamp audit={selected.audit} />
            </div>
          ))}
      </Dialog>
    </div>
  );
}

interface ProjectBody {
  name: string;
  description: string | null;
}

function ProjectForm({
  project,
  submitLabel,
  busyLabel,
  onSubmit,
  onDone,
}: {
  project?: Project;
  submitLabel: string;
  busyLabel: string;
  onSubmit: (body: ProjectBody) => Promise<Project>;
  onDone: (p: Project) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const text = (k: string) => String(f.get(k) ?? "").trim() || null;
    setBusy(true);
    setError(null);
    try {
      onDone(await onSubmit({ name: text("name") ?? "", description: text("description") }));
    } catch (err) {
      setError(errorText(err));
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
      <TextField label="Name" name="name" required maxLength={128} defaultValue={project?.name} hint="Unique. Not case-sensitive." autoComplete="off" />
      <TextArea label="Description" name="description" maxLength={4000} defaultValue={project?.description ?? ""} />
      <div className="actions">
        <button type="submit" className="btn btn--primary" disabled={busy}>
          {busy ? busyLabel : submitLabel}
        </button>
      </div>
    </form>
  );
}
