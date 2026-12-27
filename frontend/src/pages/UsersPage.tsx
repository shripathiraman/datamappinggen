import { UserPlus } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { api, ApiError } from "../api/client";
import { ROLE_HELP, ROLE_LABEL, type Project, type ProjectRole, type Role, type User } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { AuditStamp } from "../components/AuditStamp";
import { ConfirmButton } from "../components/ConfirmButton";
import { buildDrawerPagination, Dialog, isInteractiveTarget, useScrollSelectedIntoView } from "../components/Dialog";
import { CheckboxField, SelectField, TextField } from "../components/Field";
import { NewRoleField, RoleSelect, SaveRoles } from "../components/ProjectMembers";
import { Tabs } from "../components/Tabs";
import { usePageTitle } from "../components/usePageTitle";
import { useRolePicks } from "../components/useRolePicks";

const ROLES: Role[] = ["admin", "editor", "viewer"];
const fmt = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

function errorText(err: unknown) {
  return err instanceof ApiError ? err.message : "Something went wrong. Try again.";
}

export function UsersPage() {
  usePageTitle("Users");
  const [users, setUsers] = useState<User[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState<User | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(() => {
    api<User[]>("/users").then(setUsers, (e) => setLoadError(errorText(e)));
  }, []);
  useEffect(load, [load]);

  function saved(user: User, message: string | null) {
    setUsers((list) => {
      const rest = (list ?? []).filter((u) => u.id !== user.id);
      return [...rest, user].sort((a, b) => a.username.localeCompare(b.username));
    });
    setSelected((s) => (s && s.id === user.id ? user : s));
    setNotice(message);
  }

  const tbodyRef = useScrollSelectedIntoView(selected?.id);

  return (
    <div className="page">
      <header className="page__head page__head--row">
        <div>
          <h1>Users</h1>
          <p className="page__lede">Who can sign in, and what they can change.</p>
        </div>
        <button type="button" className="btn btn--primary" onClick={() => setCreating(true)}>
          <UserPlus aria-hidden size={18} />
          Add user
        </button>
      </header>

      <div role="status" aria-live="polite">
        {notice && <p className="alert alert--ok">{notice}</p>}
      </div>
      {loadError && (
        <p className="alert alert--error" role="alert">
          {loadError}
        </p>
      )}

      {users && (
        <div className="table-wrap">
          <table className="table">
            <caption className="sr-only">Users</caption>
            <thead>
              <tr>
                <th scope="col">Username</th>
                <th scope="col">Name</th>
                <th scope="col">Role</th>
                <th scope="col">Projects</th>
                <th scope="col">Status</th>
                <th scope="col">Last changed</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody ref={tbodyRef}>
              {users.map((u) => (
                <tr
                  key={u.id}
                  className={[u.is_active ? "" : "is-inactive", "is-clickable", selected?.id === u.id ? "is-selected" : ""]
                    .filter(Boolean)
                    .join(" ")}
                  onClick={(e) => {
                    if (!isInteractiveTarget(e.target)) setSelected(u);
                  }}
                >
                  <td>
                    <code>{u.username}</code>
                  </td>
                  <td>{u.display_name}</td>
                  <td>
                    <span className={`role role--${u.role}`}>{ROLE_LABEL[u.role]}</span>
                  </td>
                  <td>{u.role === "admin" || u.all_projects ? "All projects" : u.projects.length}</td>
                  <td>{u.is_active ? "Active" : "Deactivated"}</td>
                  <td className="muted">
                    {fmt.format(new Date(u.audit.updated_at))}
                    {u.audit.updated_by && (
                      <>
                        {" "}
                        by <code>{u.audit.updated_by.username}</code>
                      </>
                    )}
                  </td>
                  <td className="table__action">
                    <button type="button" className="btn btn--secondary btn--sm" onClick={() => setSelected(u)} aria-label={`Manage ${u.username}`}>
                      Manage
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Dialog open={creating} variant="drawer" title="Add user" onClose={() => setCreating(false)}>
        <CreateUserForm
          onCreated={(u) => {
            setCreating(false);
            saved(u, `Added ${u.username}. They can sign in now.`);
          }}
        />
      </Dialog>
      <Dialog
        open={selected !== null}
        variant="drawer"
        title={selected ? `Manage ${selected.username}` : ""}
        onClose={() => setSelected(null)}
        pagination={buildDrawerPagination(users, selected, setSelected)}
        recordKey={selected ? `${selected.id}:${selected.audit.updated_at}` : null}
      >
        {selected && <ManageUser key={selected.id} user={selected} onSaved={saved} />}
      </Dialog>
    </div>
  );
}

function RoleChoice({ name, value, onChange }: { name: string; value: Role; onChange: (r: Role) => void }) {
  return (
    <fieldset className="choice">
      <legend>Role</legend>
      {ROLES.map((r) => (
        <label key={r} className="choice__opt">
          <input type="radio" name={name} value={r} checked={value === r} onChange={() => onChange(r)} />
          <span>
            <strong>{ROLE_LABEL[r]}</strong>
            <span className="muted">{ROLE_HELP[r]}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

function CreateUserForm({ onCreated }: { onCreated: (u: User) => void }) {
  const [role, setRole] = useState<Role>("editor");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      onCreated(
        await api<User>("/users", {
          method: "POST",
          body: { username: f.get("username"), display_name: f.get("display_name"), password: f.get("password"), role, all_projects: f.has("all_projects") },
        }),
      );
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
      <TextField label="Username" name="username" required minLength={2} maxLength={64} pattern="[A-Za-z0-9._\-]+" hint="Letters, digits, dots, dashes or underscores. Not case-sensitive." autoComplete="off" />
      <TextField label="Full name" name="display_name" required maxLength={128} autoComplete="off" />
      <TextField label="Temporary password" name="password" type="password" required minLength={12} hint="At least 12 characters. Share it with them privately. They choose their own at first sign-in." autoComplete="new-password" />
      <RoleChoice name="new-role" value={role} onChange={setRole} />
      {role !== "admin" && <CheckboxField label="Access to all projects" name="all_projects" hint="New ones too. Otherwise they see only the projects that they are a member of." />}
      <div className="actions">
        <button type="submit" className="btn btn--primary" disabled={busy}>
          {busy ? "Adding…" : "Add user"}
        </button>
      </div>
    </form>
  );
}

interface UserProjectsProps {
  user: User;
  busy: boolean;
  run: (action: () => Promise<User>, msg: () => string | null) => Promise<boolean>;
  onSaved: (u: User, msg: string | null) => void;
}

/** US-906: the projects someone is a member of, with their role in each. */
function UserProjects({ user, busy, run, onSaved }: UserProjectsProps) {
  const [all, setAll] = useState<Project[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    api<Project[]>("/projects").then(
      (p) => current && setAll(p),
      (e) => current && setError(errorText(e)),
    );
    return () => {
      current = false;
    };
  }, []);

  /** `role` null removes them. */
  const change = (project: { id: string; name: string }, role: ProjectRole | null) =>
    run(
      async () => {
        await api(`/projects/${project.id}/members/${user.id}`, role ? { method: "PUT", body: { role } } : { method: "DELETE" });
        return api<User>(`/users/${user.id}`);
      },
      () => (role ? `${user.username} is now ${ROLE_LABEL[role]} of ${project.name}.` : `Removed ${user.username} from ${project.name}.`),
    );

  const readOnly = user.role === "viewer";
  const picks = useRolePicks(user.projects);

  async function saveRoles() {
    let result = { done: 0, error: null as string | null };
    let saved = user;
    await run(
      async () => {
        result = await picks.save(picks.changed, async ({ id, role }) => {
          await api(`/projects/${id}/members/${user.id}`, { method: "PUT", body: { role } });
          saved = { ...saved, projects: saved.projects.map((p) => (p.id === id ? { ...p, role } : p)) };
          onSaved(saved, null);
        });
        setError(result.error);
        return saved;
      },
      () => (result.done === 0 ? null : `Saved ${result.done === 1 ? "the project role" : `${result.done} project roles`} of ${user.username}.`),
    );
  }

  async function remove(project: { id: string; name: string }) {
    if (await change(project, null)) picks.forget(project.id);
  }

  const others = all.filter((p) => !user.projects.some((m) => m.id === p.id));

  function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const project = others.find((p) => p.id === f.get("project"));
    if (project) void change(project, f.get("role") as ProjectRole);
  }

  return (
    <>
      {error && (
        <p className="alert alert--error" role="alert">
          {error}
        </p>
      )}
      {user.projects.length > 0 && (
        <ul className="link-list" aria-label={`Projects of ${user.username}`}>
          {user.projects.map((p) => (
            <li key={p.id}>
              <Link to={`/projects/${p.id}`}>{p.name}</Link>
              <RoleSelect label={`Role in ${p.name}`} value={picks.roleOf(p.id, p.role)} readOnly={readOnly} disabled={busy} onPick={(role) => picks.pick(p.id, role)} />
              <ConfirmButton
                label="Remove"
                ariaLabel={`Remove from ${p.name}`}
                question={`Remove ${user.username} from ${p.name}? Their role in it is lost.`}
                confirmLabel="Yes, remove"
                disabled={busy}
                onConfirm={() => remove(p)}
              />
            </li>
          ))}
        </ul>
      )}
      {!readOnly && user.projects.length > 0 && <SaveRoles count={picks.changed.length} busy={busy} onSave={saveRoles} />}
      {/* Always there: a form that shows up later makes the drawer think something was changed. */}
      <form className="stack stack--tight" onSubmit={add}>
        <SelectField label="Add to a project" name="project" required defaultValue="" data-no-dirty="" key={user.projects.length}>
          <option value="">Choose a project</option>
          {others.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </SelectField>
        <NewRoleField label="Role in it" data-no-dirty="" readOnly={readOnly} />
        <div className="actions">
          <button type="submit" className="btn btn--secondary" disabled={busy || others.length === 0}>
            Add to project
          </button>
        </div>
      </form>
    </>
  );
}

function ManageUser({ user, onSaved }: { user: User; onSaved: (u: User, msg: string | null) => void }) {
  const { user: me } = useAuth();
  const [role, setRole] = useState<Role>(user.role);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const isMe = me?.id === user.id;
  // BUG-232: a Viewer account is only a Viewer of its projects, so saving takes these roles away.
  const lost = role === "viewer" ? user.projects.filter((p) => p.role !== "viewer").length : 0;

  /** `msg` is asked for once the action is done. */
  async function run(action: () => Promise<User>, msg: string | (() => string | null)): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      const saved = await action();
      onSaved(saved, typeof msg === "string" ? msg : msg());
      return true;
    } catch (err) {
      setError(errorText(err));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const patch = (body: object) => api<User>(`/users/${user.id}`, { method: "PATCH", body });

  async function resetPassword(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const password = new FormData(form).get("password");
    const ok = await run(
      () => api<User>(`/users/${user.id}/reset-password`, { method: "POST", body: { password } }),
      `Password reset for ${user.username}. Their open sessions were signed out.`,
    );
    if (ok) form.reset(); // keep what they typed if it failed
  }

  return (
    <div className="stack">
      {error && (
        <p className="alert alert--error" role="alert">
          {error}
        </p>
      )}
      <p>
        <strong>{user.display_name}</strong> <span className={user.is_active ? "status" : "status status--off"}>{user.is_active ? "Active" : "Deactivated"}</span>
      </p>
      <Tabs
        label={`Settings of ${user.username}`}
        tabs={[
          {
            name: "Account",
            panel: (
              <div className="stack">
                <AuditStamp audit={user.audit} />

                <section className="stack stack--tight" aria-label="Role" data-dirty={role !== user.role}>
                  <RoleChoice name="edit-role" value={role} onChange={setRole} />
                  {lost > 0 && (
                    <p id="lost-roles" className="alert alert--warn">
                      Saving also makes {user.username} a Viewer of {lost === 1 ? "1 project" : `${lost} projects`} where they are Editor or Owner now. If you change the account back later, you have to
                      raise those roles by hand.
                    </p>
                  )}
                  <div className="actions">
                    <button type="button" className="btn btn--primary" aria-describedby={lost > 0 ? "lost-roles" : undefined} disabled={busy || role === user.role} onClick={() => run(() => patch({ role }), `${user.username} is now ${ROLE_LABEL[role].toLowerCase()}.`)}>
                      Save role
                    </button>
                  </div>
                </section>

                {isMe ? (
                  <p>
                    <Link to="/account">Change your own password in My account</Link>
                  </p>
                ) : (
                  <form className="stack stack--tight" onSubmit={resetPassword}>
                    <TextField label="New password" name="password" type="password" required minLength={12} hint="At least 12 characters. Signs them out everywhere. They choose their own at the next sign-in." autoComplete="new-password" />
                    <div className="actions">
                      <button type="submit" className="btn btn--secondary" disabled={busy}>
                        Reset password
                      </button>
                    </div>
                  </form>
                )}

                <section className="danger" aria-label="Access">
                  {user.is_active ? (
                    <>
                      <p>Deactivating signs {isMe ? "you" : "them"} out immediately and blocks sign-in. Their records keep their name.</p>
                      <ConfirmButton
                        className="btn btn--danger"
                        label="Deactivate user"
                        question={`Deactivate ${user.username}?`}
                        confirmLabel="Yes, deactivate"
                        disabled={busy || isMe}
                        onConfirm={() => run(() => patch({ is_active: false }), `Deactivated ${user.username}.`)}
                      />
                      {isMe && <p className="field__hint">You can't deactivate your own account.</p>}
                    </>
                  ) : (
                    <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => run(() => patch({ is_active: true }), `Reactivated ${user.username}.`)}>
                      Reactivate user
                    </button>
                  )}
                </section>
              </div>
            ),
          },
          {
            name: "Projects",
            panel: (
              <section className="stack stack--tight">
                <p>
                  {user.role === "admin"
                    ? "Admins see every project."
                    : user.all_projects
                      ? "Sees every project, new ones too."
                      : "Sees only the projects that they are a member of."}
                </p>
                {user.role !== "admin" && (
                  <div className="actions">
                    <ConfirmButton
                      className="btn btn--secondary"
                      label={user.all_projects ? "Limit to their own projects" : "Give access to all projects"}
                      question={
                        user.all_projects
                          ? `Limit ${user.username} to the projects that they are a member of? They no longer see the others.`
                          : `Let ${user.username} see every project, new ones too?`
                      }
                      confirmLabel={user.all_projects ? "Yes, limit access" : "Yes, give access"}
                      disabled={busy}
                      onConfirm={() =>
                        run(
                          () => patch({ all_projects: !user.all_projects }),
                          user.all_projects ? `${user.username} now sees only their own projects.` : `${user.username} now sees every project.`,
                        )
                      }
                    />
                  </div>
                )}
                {/* A Viewer account has no roles to pick: roles picked before are dropped. */}
                <UserProjects key={String(user.role === "viewer")} user={user} busy={busy} run={run} onSaved={onSaved} />
              </section>
            ),
          },
        ]}
      />
    </div>
  );
}
