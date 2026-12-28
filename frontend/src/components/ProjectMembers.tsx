import { useEffect, useRef, useState, type FormEvent, type SelectHTMLAttributes } from "react";
import { Link } from "react-router";
import { api, errorText } from "../api/client";
import { questionApi } from "../api/questions";
import { PROJECT_ROLE_HELP, PROJECT_ROLES, ROLE_LABEL, type Person, type Project, type ProjectMember, type ProjectRole } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { ConfirmButton } from "./ConfirmButton";
import { Dialog } from "./Dialog";
import { SelectField } from "./Field";

export const roleOptions = PROJECT_ROLES.map((r) => (
  <option key={r} value={r}>
    {ROLE_LABEL[r]}
  </option>
));

/** Someone's role in a project. `readOnly`: they have a Viewer account, which has no other role (BUG-232). */
export function ProjectRoleField({ readOnly, ...select }: { label: string; readOnly: boolean } & SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <SelectField
      name="role"
      defaultValue={select.value ? undefined : readOnly ? "viewer" : "editor"}
      {...select}
      key={String(readOnly)}
      hint={readOnly ? "This is a Viewer account, so it can only be a Viewer of a project." : PROJECT_ROLE_HELP}
    >
      {readOnly ? <option value="viewer">{ROLE_LABEL.viewer}</option> : roleOptions}
    </SelectField>
  );
}

interface Props {
  project: Project;
  onMyRoleChanged: () => void;
  /** The "Add member" button is in the page's header. */
  adding: boolean;
  onAddClosed: () => void;
}

/** US-903: who can open the project. Owners and admins add people, change roles and remove them. */
export function ProjectMembers({ project, onMyRoleChanged, adding, onAddClosed }: Props) {
  const { user, isAdmin } = useAuth();
  const [members, setMembers] = useState<ProjectMember[] | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<ProjectMember | null>(null);
  const [role, setRole] = useState<ProjectRole>("viewer");
  const [picked, setPicked] = useState("");
  const url = `/projects/${project.id}/members`;
  const canManage = project.can_manage;

  useEffect(() => {
    let current = true;
    const failed = (e: unknown) => current && setLoadError(errorText(e));
    api<ProjectMember[]>(url).then((m) => current && setMembers(m), failed);
    if (canManage) questionApi.owners().then((p) => current && setPeople(p), failed);
    return () => {
      current = false;
    };
  }, [url, canManage]);

  // The button that adds someone is at the top of the page, so show what it did.
  const status = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (notice) status.current?.scrollIntoView({ block: "nearest" });
  }, [notice]);

  function edit(member: ProjectMember) {
    setEditing(member);
    setRole(member.role);
  }

  function close() {
    setEditing(null);
    setPicked("");
    setError(null);
    onAddClosed();
  }

  /** `role` null removes the person. */
  async function change(person: { id: string; username: string }, role: ProjectRole | null) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (role) {
        setMembers(await api<ProjectMember[]>(`${url}/${person.id}`, { method: "PUT", body: { role } }));
      } else {
        await api(`${url}/${person.id}`, { method: "DELETE" });
        setMembers((list) => (list ?? []).filter((m) => m.user_id !== person.id));
      }
      close();
      setNotice(role ? `${person.username} is now ${ROLE_LABEL[role]} of this project.` : `Removed ${person.username} from this project.`);
      if (person.id === user?.id) onMyRoleChanged();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const outside = people.filter((p) => !members?.some((m) => m.user_id === p.id));
  const person = editing ? { id: editing.user_id, username: editing.username, read_only: editing.read_only } : outside.find((p) => p.id === picked);

  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const role = new FormData(e.currentTarget).get("role") as ProjectRole;
    if (person) void change(person, role);
  }

  const alert = (message: string | null) =>
    message && (
      <p className="alert alert--error" role="alert">
        {message}
      </p>
    );

  return (
    <section aria-labelledby="members-heading" className="stack stack--tight">
      <h2 id="members-heading" className="section-title">
        Members
      </h2>
      <p className="muted">Only members see this project. Admins and people with access to all projects see it too.</p>
      <div role="status" aria-live="polite" ref={status}>
        {notice && <p className="alert alert--ok">{notice}</p>}
      </div>
      {alert(loadError)}
      {members?.length === 0 && <p className="empty">No members yet. Only admins and people with access to all projects see this project.</p>}
      {members !== null && members.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <caption className="sr-only">Members of {project.name}</caption>
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Username</th>
                <th scope="col">Role in this project</th>
                {canManage && (
                  <th scope="col">
                    <span className="sr-only">Actions</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {members.map((m) => (
                <tr key={m.user_id}>
                  <td>
                    {m.display_name}
                    {!m.is_active && <span className="muted"> (deactivated)</span>}
                  </td>
                  <td>
                    <code>{m.username}</code>
                  </td>
                  <td>
                    {ROLE_LABEL[m.role]}
                    {canManage && m.read_only && <span className="muted"> (Viewer account)</span>}
                  </td>
                  {canManage && (
                    <td className="table__action">
                      <button type="button" className="btn btn--secondary btn--sm" aria-label={`Edit ${m.username}`} onClick={() => edit(m)}>
                        Edit
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Dialog open={adding} variant="drawer" title="Add member" onClose={close} preventClose={busy}>
        {members !== null && people.length > 0 && outside.length === 0 ? (
          <p>Everyone is already a member of this project.</p>
        ) : (
          <form className="stack" onSubmit={save}>
            {alert(error ?? loadError)}
            <SelectField label="Person" name="person" required value={picked} onChange={(e) => setPicked(e.target.value)}>
              <option value="">Choose a person</option>
              {outside.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.username}
                </option>
              ))}
            </SelectField>
            <ProjectRoleField label="Role in this project" readOnly={person?.read_only ?? false} />
            <div className="actions">
              <button type="submit" className="btn btn--primary" disabled={busy}>
                Add member
              </button>
            </div>
          </form>
        )}
      </Dialog>

      <Dialog open={editing !== null} variant="drawer" title={editing ? `Edit ${editing.username}` : ""} onClose={close} preventClose={busy}>
        {editing && person && (
          <div className="stack">
            <p>
              <strong>{editing.display_name}</strong> <span className={editing.is_active ? "status" : "status status--off"}>{editing.is_active ? "Active" : "Deactivated"}</span>
            </p>
            {alert(error)}
            <form className="stack stack--tight" onSubmit={save}>
              <ProjectRoleField label="Role in this project" readOnly={editing.read_only} value={role} onChange={(e) => setRole(e.target.value as ProjectRole)} />
              {!editing.read_only && (
                <div className="actions">
                  <button type="submit" className="btn btn--primary" disabled={busy || role === editing.role}>
                    Save role
                  </button>
                </div>
              )}
            </form>
            {isAdmin && (
              <p>
                {/* In a new tab, so that a role picked here isn't lost. */}
                <Link to={`/users?user=${editing.user_id}`} target="_blank">
                  Manage or deactivate this account on the Users page (new tab)
                </Link>
              </p>
            )}
            <section className="danger" aria-label="Access">
              <p>Removing them takes away their role in this project. Their account stays as it is.</p>
              <ConfirmButton
                className="btn btn--danger"
                label="Remove from project"
                question={`Remove ${editing.username} from this project?`}
                confirmLabel="Yes, remove"
                disabled={busy}
                onConfirm={() => change(person, null)}
              />
            </section>
          </div>
        )}
      </Dialog>
    </section>
  );
}
