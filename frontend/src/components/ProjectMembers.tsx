import { useEffect, useState, type FormEvent, type SelectHTMLAttributes } from "react";
import { api, errorText } from "../api/client";
import { questionApi } from "../api/questions";
import { PROJECT_ROLE_HELP, PROJECT_ROLES, ROLE_LABEL, type Person, type Project, type ProjectMember, type ProjectRole } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { ConfirmButton } from "./ConfirmButton";
import { SelectField } from "./Field";

const roleOptions = PROJECT_ROLES.map((r) => (
  <option key={r} value={r}>
    {ROLE_LABEL[r]}
  </option>
));

/** Someone's role in a project. Another choice waits for its Save button (BUG-233). A Viewer account has no other (BUG-232). */
export function RoleSelect({ label, value, readOnly, busy, onSave }: { label: string; value: ProjectRole; readOnly: boolean; busy: boolean; onSave: (role: ProjectRole) => Promise<unknown> }) {
  const [picked, setPicked] = useState<ProjectRole | null>(null);
  const role = picked ?? value;
  const dirty = role !== value;

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    e.currentTarget.querySelector("select")?.focus(); // the Save button goes away
    await onSave(role);
    setPicked((p) => (p === role ? null : p)); // refused: back to the saved role
  }

  if (readOnly) {
    return (
      <span>
        {ROLE_LABEL[value]} <span className="muted">(Viewer account)</span>
      </span>
    );
  }
  return (
    <form className="role-select" data-dirty={dirty} onSubmit={(e) => void save(e)}>
      <select className="input-inline" aria-label={label} value={role} onChange={(e) => setPicked(e.target.value as ProjectRole)}>
        {roleOptions}
      </select>
      {dirty && (
        <button type="submit" className="btn btn--primary btn--sm" aria-label={`Save ${label}`} disabled={busy}>
          Save
        </button>
      )}
    </form>
  );
}

/** The role for someone who is being added. `readOnly`: they have a Viewer account. */
export function NewRoleField({ readOnly, ...select }: { label: string; readOnly: boolean } & SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <SelectField
      {...select}
      key={String(readOnly)}
      name="role"
      defaultValue={readOnly ? "viewer" : "editor"}
      hint={readOnly ? "This is a Viewer account, so it can only be a Viewer of a project." : PROJECT_ROLE_HELP}
    >
      {readOnly ? <option value="viewer">{ROLE_LABEL.viewer}</option> : roleOptions}
    </SelectField>
  );
}

/** US-903: who can open the project. Owners and admins add people, change roles and remove them. */
export function ProjectMembers({ project, onMyRoleChanged }: { project: Project; onMyRoleChanged: () => void }) {
  const { user } = useAuth();
  const [members, setMembers] = useState<ProjectMember[] | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState("");
  const url = `/projects/${project.id}/members`;
  const canManage = project.can_manage;

  useEffect(() => {
    let current = true;
    const failed = (e: unknown) => current && setError(errorText(e));
    api<ProjectMember[]>(url).then((m) => current && setMembers(m), failed);
    if (canManage) questionApi.owners().then((p) => current && setPeople(p), failed);
    return () => {
      current = false;
    };
  }, [url, canManage]);

  /** `role` null removes the person. */
  async function change(person: { id: string; username: string }, role: ProjectRole | null) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (role) {
        setMembers(await api<ProjectMember[]>(`${url}/${person.id}`, { method: "PUT", body: { role } }));
        setNotice(`${person.username} is now ${ROLE_LABEL[role]} of this project.`);
      } else {
        await api(`${url}/${person.id}`, { method: "DELETE" });
        setMembers((list) => (list ?? []).filter((m) => m.user_id !== person.id));
        setNotice(`Removed ${person.username} from this project.`);
      }
      if (person.id === user?.id) onMyRoleChanged();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const outside = people.filter((p) => !members?.some((m) => m.user_id === p.id));
  const person = outside.find((p) => p.id === picked);

  async function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const role = new FormData(e.currentTarget).get("role") as ProjectRole;
    if (person) await change(person, role);
  }

  return (
    <section aria-labelledby="members-heading" className="stack stack--tight">
      <h2 id="members-heading" className="section-title">
        Members
      </h2>
      <p className="muted">Only members see this project. Admins and people with access to all projects see it too.</p>
      <div role="status" aria-live="polite">
        {notice && <p className="alert alert--ok">{notice}</p>}
      </div>
      {error && (
        <p className="alert alert--error" role="alert">
          {error}
        </p>
      )}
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
                    {canManage ? (
                      <RoleSelect
                        label={`Role of ${m.username}`}
                        value={m.role}
                        readOnly={m.read_only}
                        busy={busy}
                        onSave={(role) => change({ id: m.user_id, username: m.username }, role)}
                      />
                    ) : (
                      ROLE_LABEL[m.role]
                    )}
                  </td>
                  {canManage && (
                    <td className="table__action">
                      <ConfirmButton
                        label="Remove"
                        ariaLabel={`Remove ${m.username}`}
                        question={`Remove ${m.username} from this project? Their role in it is lost.`}
                        confirmLabel="Yes, remove"
                        disabled={busy}
                        onConfirm={() => change({ id: m.user_id, username: m.username }, null)}
                      />
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {canManage && outside.length > 0 && (
        <form className="add-row" onSubmit={(e) => void add(e)}>
          <SelectField label="Add a person" name="person" required value={person?.id ?? ""} onChange={(e) => setPicked(e.target.value)}>
            <option value="">Choose a person</option>
            {outside.map((p) => (
              <option key={p.id} value={p.id}>
                {p.username}
              </option>
            ))}
          </SelectField>
          <NewRoleField label="Role" readOnly={person?.read_only ?? false} />
          <button type="submit" className="btn btn--secondary" disabled={busy}>
            Add member
          </button>
        </form>
      )}
    </section>
  );
}
