import { AppWindow, Database, FileText, Plus, Plug, Warehouse, type LucideIcon } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router";
import { api, errorText } from "../api/client";
import { editableProjects } from "../api/projects";
import { SYSTEM_KIND_LABEL, SYSTEM_KINDS, type Project, type System, type SystemKind } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { CanWrite } from "../auth/guards";
import { AuditStamp } from "../components/AuditStamp";
import { DeleteSection, KindBadge } from "../components/Catalogue";
import { HiddenProjects } from "../components/HiddenProjects";
import { buildDrawerPagination, Dialog, isInteractiveTarget, useScrollSelectedIntoView } from "../components/Dialog";
import { SelectField, TextArea, TextField } from "../components/Field";
import { usePageTitle } from "../components/usePageTitle";

export const SYSTEM_KIND_ICON: Record<SystemKind, LucideIcon> = {
  application: AppWindow,
  database: Database,
  dwh: Warehouse,
  api: Plug,
  file: FileText,
};

const fmt = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const byName = (a: System, b: System) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" });

export function SystemKindBadge({ kind }: { kind: SystemKind }) {
  return <KindBadge icon={SYSTEM_KIND_ICON[kind]} label={SYSTEM_KIND_LABEL[kind]} />;
}

/** US-201: the shared list of systems every flow points at. */
export function SystemsPage() {
  usePageTitle("Systems");
  const { canWrite } = useAuth();
  const [systems, setSystems] = useState<System[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState<System | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(() => {
    api<System[]>("/systems").then(setSystems, (e) => setLoadError(errorText(e)));
  }, []);
  useEffect(load, [load]);

  /** US-903: where the user may add a system. */
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [projectsError, setProjectsError] = useState<string | null>(null);
  useEffect(() => {
    if (canWrite) editableProjects().then(setProjects, (e) => setProjectsError(errorText(e)));
  }, [canWrite]);

  function saved(system: System, message: string) {
    setSystems((list) => [...(list ?? []).filter((s) => s.id !== system.id), system].sort(byName));
    setSelected((s) => (s && s.id === system.id ? system : s));
    setNotice(message);
  }

  function deleted(system: System) {
    setSystems((list) => (list ?? []).filter((s) => s.id !== system.id));
    setSelected(null);
    setNotice(`Deleted ${system.name}.`);
  }

  const tbodyRef = useScrollSelectedIntoView(selected?.id);

  return (
    <div className="page">
      <header className="page__head page__head--row">
        <div>
          <h1>Systems</h1>
          <p className="page__lede">Applications, databases, warehouses, APIs and files that flows read from and write to. You see those that belong to your projects.</p>
        </div>
        <CanWrite>
          <button type="button" className="btn btn--primary" onClick={() => setCreating(true)}>
            <Plus aria-hidden size={18} />
            Add system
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

      {systems && systems.length === 0 && (
        <div className="empty">
          <p>No systems yet.{canWrite ? " Add the first application, database or API your flows touch." : " An editor needs to add them."}</p>
        </div>
      )}

      {systems && systems.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <caption className="sr-only">Systems</caption>
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Kind</th>
                <th scope="col">Owner</th>
                <th scope="col">Last changed</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody ref={tbodyRef}>
              {systems.map((s) => (
                <tr
                  key={s.id}
                  className={selected?.id === s.id ? "is-clickable is-selected" : "is-clickable"}
                  onClick={(e) => {
                    if (!isInteractiveTarget(e.target)) setSelected(s);
                  }}
                >
                  <td>
                    <Link to={`/systems/${s.id}`} className="table__link">
                      {s.name}
                    </Link>
                  </td>
                  <td>
                    <SystemKindBadge kind={s.kind} />
                  </td>
                  <td>{s.owner ?? <span className="muted">Not set</span>}</td>
                  <td className="muted">
                    {fmt.format(new Date(s.audit.updated_at))}
                    {s.audit.updated_by && (
                      <>
                        {" "}
                        by <code>{s.audit.updated_by.username}</code>
                      </>
                    )}
                  </td>
                  <td className="table__action">
                    <button type="button" className="btn btn--secondary btn--sm" onClick={() => setSelected(s)} aria-label={`${s.can_edit ? "Edit" : "View"} ${s.name}`}>
                      {s.can_edit ? "Edit" : "View"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Dialog open={creating} variant="drawer" title="Add system" recordKey={String(projects !== null)} onClose={() => setCreating(false)}>
        <NewSystem
          projects={projects}
          error={projectsError}
          onDone={(s) => {
            setCreating(false);
            saved(s, `Added ${s.name}.`);
          }}
        />
      </Dialog>
      <Dialog
        open={selected !== null}
        variant="drawer"
        title={selected ? selected.name : ""}
        onClose={() => setSelected(null)}
        pagination={buildDrawerPagination(systems, selected, setSelected)}
        recordKey={selected ? `${selected.id}:${selected.audit.updated_at}` : null}
      >
        {selected && (selected.can_edit ? <EditSystem system={selected} onSaved={saved} onDeleted={deleted} /> : <SystemDetails system={selected} />)}
      </Dialog>
    </div>
  );
}

/** US-903: a system belongs to a project. Only an admin may add one without. */
function NewSystem({ projects, error, onDone }: { projects: Project[] | null; error: string | null; onDone: (s: System) => void }) {
  const { isAdmin } = useAuth();
  if (error)
    return (
      <p className="alert alert--error" role="alert">
        {error}
      </p>
    );
  if (!projects) return null;
  if (!isAdmin && projects.length === 0)
    return (
      <p>
        A system belongs to a project. <Link to="/projects">Add a project</Link> first, or ask an Owner to make you an Editor of theirs.
      </p>
    );
  const only = projects.length === 1 ? projects[0] : undefined;
  return (
    <SystemForm submitLabel="Add system" busyLabel="Adding…" onSubmit={(body) => api<System>("/systems", { method: "POST", body })} onDone={onDone}>
      <SelectField label="Project" name="project_id" required={!isAdmin} defaultValue={only?.id ?? ""} hint={`Its members see the system. ${isAdmin ? "With none, only admins and people with access to all projects do." : "An admin can share it with more projects."}`}>
        <option value="">{isAdmin ? "None yet" : "Choose a project"}</option>
        {projects.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </SelectField>
    </SystemForm>
  );
}

interface SystemBody {
  name: string;
  kind: SystemKind;
  owner: string | null;
  description: string | null;
  /** Only for a new system. */
  project_id?: string | null;
}

function SystemForm({
  system,
  submitLabel,
  busyLabel,
  onSubmit,
  onDone,
  children,
}: {
  system?: System;
  submitLabel: string;
  busyLabel: string;
  onSubmit: (body: SystemBody) => Promise<System>;
  onDone: (s: System) => void;
  /** More fields, after the name. */
  children?: ReactNode;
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
      onDone(await onSubmit({ name: text("name") ?? "", kind: f.get("kind") as SystemKind, owner: text("owner"), description: text("description"), ...(f.has("project_id") && { project_id: text("project_id") }) }));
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
      <TextField label="Name" name="name" required maxLength={128} defaultValue={system?.name} hint="Unique across the catalogue. Not case-sensitive." autoComplete="off" />
      {children}
      <SelectField label="Kind" name="kind" required defaultValue={system?.kind ?? "application"}>
        {SYSTEM_KINDS.map((k) => (
          <option key={k} value={k}>
            {SYSTEM_KIND_LABEL[k]}
          </option>
        ))}
      </SelectField>
      <TextField label="Owner" name="owner" maxLength={128} defaultValue={system?.owner ?? ""} hint="Optional. The team or person who looks after it." autoComplete="off" />
      <TextArea label="Description" name="description" maxLength={4000} defaultValue={system?.description ?? ""} />
      <div className="actions">
        <button type="submit" className="btn btn--primary" disabled={busy}>
          {busy ? busyLabel : submitLabel}
        </button>
      </div>
    </form>
  );
}

function SystemDetails({ system }: { system: System }) {
  return (
    <div className="stack">
      <dl className="audit">
        <div>
          <dt>Kind</dt>
          <dd>
            <SystemKindBadge kind={system.kind} />
          </dd>
        </div>
        <div>
          <dt>Owner</dt>
          <dd>{system.owner ?? "Not set"}</dd>
        </div>
        <div>
          <dt>Description</dt>
          <dd>{system.description ?? "None"}</dd>
        </div>
      </dl>
      <AuditStamp audit={system.audit} />
    </div>
  );
}

function EditSystem({ system, onSaved, onDeleted }: { system: System; onSaved: (s: System, msg: string) => void; onDeleted: (s: System) => void }) {
  return (
    <div className="stack">
      <HiddenProjects system={system} />
      <AuditStamp audit={system.audit} />
      <SystemForm
        key={system.audit.updated_at}
        system={system}
        submitLabel="Save changes"
        busyLabel="Saving…"
        onSubmit={(body) => api<System>(`/systems/${system.id}`, { method: "PATCH", body })}
        onDone={(s) => onSaved(s, `Saved ${s.name}.`)}
      />
      <DeleteSection path={`/systems/${system.id}`} noun="system" name={system.name} onDeleted={() => onDeleted(system)} />
    </div>
  );
}
