import { AppWindow, Database, FileText, Plus, Plug, Warehouse, type LucideIcon } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, ApiError } from "../api/client";
import { SYSTEM_KIND_LABEL, SYSTEM_KINDS, type FlowRef, type System, type SystemKind } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { CanWrite } from "../auth/guards";
import { AuditStamp } from "../components/AuditStamp";
import { Dialog } from "../components/Dialog";
import { SelectField, TextArea, TextField } from "../components/Field";

const KIND_ICON: Record<SystemKind, LucideIcon> = {
  application: AppWindow,
  database: Database,
  dwh: Warehouse,
  api: Plug,
  file: FileText,
};

const fmt = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const byName = (a: System, b: System) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" });

function errorText(err: unknown) {
  return err instanceof ApiError ? err.message : "Something went wrong. Try again.";
}

function KindBadge({ kind }: { kind: SystemKind }) {
  const Icon = KIND_ICON[kind];
  return (
    <span className="kind">
      <Icon aria-hidden size={16} />
      {SYSTEM_KIND_LABEL[kind]}
    </span>
  );
}

/** US-201: the shared list of systems every flow points at. */
export function SystemsPage() {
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

  return (
    <div className="page">
      <header className="page__head page__head--row">
        <div>
          <h1>Systems</h1>
          <p className="page__lede">Applications, databases, warehouses, APIs and files that flows read from and write to. Each one is defined once and shared by every project.</p>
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
            <tbody>
              {systems.map((s) => (
                <tr key={s.id}>
                  <td>
                    <strong>{s.name}</strong>
                  </td>
                  <td>
                    <KindBadge kind={s.kind} />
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
                    <button type="button" className="btn btn--secondary btn--sm" onClick={() => setSelected(s)} aria-label={`${canWrite ? "Edit" : "View"} ${s.name}`}>
                      {canWrite ? "Edit" : "View"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Dialog open={creating} title="Add system" onClose={() => setCreating(false)}>
        <SystemForm
          submitLabel="Add system"
          busyLabel="Adding…"
          onSubmit={(body) => api<System>("/systems", { method: "POST", body })}
          onDone={(s) => {
            setCreating(false);
            saved(s, `Added ${s.name}.`);
          }}
        />
      </Dialog>
      <Dialog open={selected !== null} title={selected ? selected.name : ""} onClose={() => setSelected(null)}>
        {selected && (canWrite ? <EditSystem system={selected} onSaved={saved} onDeleted={deleted} /> : <SystemDetails system={selected} />)}
      </Dialog>
    </div>
  );
}

interface SystemBody {
  name: string;
  kind: SystemKind;
  owner: string | null;
  description: string | null;
}

function SystemForm({
  system,
  submitLabel,
  busyLabel,
  onSubmit,
  onDone,
}: {
  system?: System;
  submitLabel: string;
  busyLabel: string;
  onSubmit: (body: SystemBody) => Promise<System>;
  onDone: (s: System) => void;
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
      onDone(await onSubmit({ name: text("name") ?? "", kind: f.get("kind") as SystemKind, owner: text("owner"), description: text("description") }));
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
            <KindBadge kind={system.kind} />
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
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [blockers, setBlockers] = useState<FlowRef[]>([]);

  async function remove() {
    setBusy(true);
    setError(null);
    setBlockers([]);
    try {
      await api(`/systems/${system.id}`, { method: "DELETE" });
      onDeleted(system);
    } catch (err) {
      setError(errorText(err));
      const detail = err instanceof ApiError ? (err.body as { detail?: { flows?: FlowRef[] } } | null)?.detail : undefined;
      setBlockers(detail?.flows ?? []);
      setConfirming(false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <AuditStamp audit={system.audit} />
      <SystemForm
        key={system.audit.updated_at}
        system={system}
        submitLabel="Save changes"
        busyLabel="Saving…"
        onSubmit={(body) => api<System>(`/systems/${system.id}`, { method: "PATCH", body })}
        onDone={(s) => onSaved(s, `Saved ${s.name}.`)}
      />
      <section className="danger" aria-label="Delete system">
        {error && (
          <div className="alert alert--error" role="alert">
            <p>{error}</p>
            {blockers.length > 0 && (
              <ul className="blockers" aria-label="Flows using this system">
                {blockers.map((f) => (
                  <li key={f.id}>
                    {f.project_name} › <strong>{f.name}</strong>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {confirming ? (
          <>
            <p>Delete {system.name}? This can't be undone.</p>
            <div className="actions">
              <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => setConfirming(false)}>
                Cancel
              </button>
              <button type="button" className="btn btn--danger" disabled={busy} onClick={remove}>
                {busy ? "Deleting…" : "Yes, delete system"}
              </button>
            </div>
          </>
        ) : (
          <button type="button" className="btn btn--danger" onClick={() => setConfirming(true)}>
            Delete system
          </button>
        )}
      </section>
    </div>
  );
}
