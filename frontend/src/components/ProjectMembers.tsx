import { useEffect, useState, type FormEvent, type SelectHTMLAttributes } from "react";
import { api, ApiError, errorText } from "../api/client";
import { questionApi } from "../api/questions";
import { PROJECT_ROLE_HELP, PROJECT_ROLES, ROLE_LABEL, type Person, type Project, type ProjectMember, type ProjectRole } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { ConfirmButton } from "./ConfirmButton";
import { SelectField } from "./Field";
import { useRolePicks, type RoleEntry } from "./useRolePicks";

const roleOptions = PROJECT_ROLES.map((r) => (
  <option key={r} value={r}>
    {ROLE_LABEL[r]}
  </option>
));

/** Someone's role in a project. A Viewer account has no other (BUG-232). */
export function RoleSelect({ label, value, readOnly, disabled, onPick }: { label: string; value: ProjectRole; readOnly: boolean; disabled: boolean; onPick: (role: ProjectRole) => void }) {
  if (readOnly) {
    return (
      <span>
        {ROLE_LABEL[value]} <span className="muted">(Viewer account)</span>
      </span>
    );
  }
  return (
    <select className="input-inline" aria-label={label} value={value} disabled={disabled} onChange={(e) => onPick(e.target.value as ProjectRole)}>
      {roleOptions}
    </select>
  );
}

/** BUG-233: the one Save button of a list of roles. It keeps the focus once everything is saved, so it is never `disabled`. */
export function SaveRoles({ count, busy, onSave }: { count: number; busy: boolean; onSave: () => Promise<unknown> }) {
  const idle = busy || count === 0;
  return (
    <div className="actions" data-dirty={count > 0} data-saving={busy}>
      <button type="button" className="btn btn--primary" aria-disabled={idle} onClick={() => !idle && void onSave()}>
        Save roles
      </button>
    </div>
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
  const editable = (members ?? []).filter((m) => !m.read_only).map((m) => ({ id: m.user_id, name: m.username, role: m.role }));
  const picks = useRolePicks(editable);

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
        picks.forget(person.id);
        setNotice(`Removed ${person.username} from this project.`);
      }
      if (person.id === user?.id) onMyRoleChanged();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function saveRoles() {
    // New Owners first, so that the last one can step down; my own role last, as it may end my say.
    const turn = (c: RoleEntry) => (c.role === "owner" ? 0 : c.id === user?.id ? 2 : 1);
    const changes = picks.changed.sort((a, b) => turn(a) - turn(b));
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await picks.save(changes, async ({ id, role }, refused) => {
      // I may not be able to try the refused one again after this.
      if (refused && id === user?.id) throw new ApiError(0, "Not changed, because another role wasn't saved.");
      setMembers(await api<ProjectMember[]>(`${url}/${id}`, { method: "PUT", body: { role } }));
      if (id === user?.id) onMyRoleChanged();
    });
    setBusy(false);
    setError(result.error);
    if (result.done) setNotice(result.done === 1 ? "Saved the role." : `Saved ${result.done} roles.`);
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
                        value={picks.roleOf(m.user_id, m.role)}
                        readOnly={m.read_only}
                        disabled={busy}
                        onPick={(role) => picks.pick(m.user_id, role)}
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
      {canManage && editable.length > 0 && <SaveRoles count={picks.changed.length} busy={busy} onSave={saveRoles} />}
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
