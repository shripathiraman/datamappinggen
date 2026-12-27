import { Database, KeyRound, Lock, PlugZap, Plus, RefreshCw } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { errorText } from "../api/client";
import { createConnection, listConnections, listEngines, updateConnection, type ConnectionCreateBody, type EngineOut } from "../api/connections";
import { testConnection, type ConnectionTestOut, type DiscoverImportOut } from "../api/discovery";
import { CONNECTION_ENGINE_LABEL, type ConnectionEngine, type DbConnection } from "../api/types";
import { AuditStamp } from "./AuditStamp";
import { DeleteSection, KindBadge } from "./Catalogue";
import { buildDrawerPagination, Dialog, isInteractiveTarget, useScrollSelectedIntoView } from "./Dialog";
import { DiscoverDialog } from "./DiscoverDialog";
import { CheckboxField, SelectField, TextField } from "./Field";

const byName = (a: DbConnection, b: DbConnection) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" });

export function ConnectionsSection({
  systemId,
  systemName,
  canWrite,
  onDiscovered,
}: {
  systemId: string;
  systemName: string;
  canWrite: boolean;
  onDiscovered?: () => void;
}) {
  const [connections, setConnections] = useState<DbConnection[] | null>(null);
  const [engines, setEngines] = useState<EngineOut[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState<DbConnection | null>(null);
  const [discovering, setDiscovering] = useState<DbConnection | null>(null);
  const [testingConn, setTestingConn] = useState<DbConnection | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{ name: string; out: ConnectionTestOut } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    listConnections(systemId).then(
      (list) => {
        if (current) setConnections(list);
      },
      (e) => current && setLoadError(errorText(e)),
    );
    listEngines().then(
      (list) => {
        if (current) setEngines(list);
      },
      () => {
        // Non-fatal: fallback options remain available.
      },
    );
    return () => {
      current = false;
    };
  }, [systemId]);

  function saved(conn: DbConnection, message: string) {
    setConnections((list) => [...(list ?? []).filter((c) => c.id !== conn.id), conn].sort(byName));
    setSelected((c) => (c && c.id === conn.id ? conn : c));
    setNotice(message);
  }

  function deleted(conn: DbConnection) {
    setConnections((list) => (list ?? []).filter((c) => c.id !== conn.id));
    setSelected(null);
    setNotice(`Deleted connection ${conn.name}.`);
  }

  async function runTest(conn: DbConnection, password?: string) {
    if (!conn.has_password && !password) {
      setTestingConn(conn);
      return;
    }
    setTestingId(conn.id);
    setLoadError(null);
    try {
      const out = await testConnection(conn.id, password);
      setTestResult({ name: conn.name, out });
      setTestingConn(null);
    } catch (e) {
      setLoadError(errorText(e));
    } finally {
      setTestingId(null);
    }
  }

  const tbodyRef = useScrollSelectedIntoView(selected?.id);

  return (
    <section aria-labelledby="connections-heading" className="stack stack--tight">
      <div className="page__head--row">
        <h2 id="connections-heading" className="section-title">
          Database connections
        </h2>
        {canWrite && (
          <button type="button" className="btn btn--secondary btn--sm" onClick={() => setCreating(true)}>
            <Plus aria-hidden size={16} />
            Add connection
          </button>
        )}
      </div>

      {loadError && (
        <p className="alert alert--error" role="alert">
          {loadError}
        </p>
      )}
      <div role="status" aria-live="polite">
        {notice && <p className="alert alert--ok">{notice}</p>}
        {testResult && (
          <div className={testResult.out.ok ? (testResult.out.warning ? "alert alert--warn" : "alert alert--ok") : "alert alert--error"}>
            <strong>{testResult.name}:</strong> {testResult.out.message}
            {testResult.out.warning && <div>{testResult.out.warning}</div>}
          </div>
        )}
      </div>

      {connections &&
        (connections.length === 0 ? (
          <div className="empty">
            <p>
              No saved connections yet.
              {canWrite ? " Save a PostgreSQL connection to discover schemas without re-typing credentials." : ""}
            </p>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <caption className="sr-only">Database connections for {systemName}</caption>
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">Engine</th>
                  <th scope="col">Host</th>
                  <th scope="col">Database</th>
                  <th scope="col">Credentials</th>
                  <th scope="col">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody ref={tbodyRef}>
                {connections.map((c) => (
                  <tr
                    key={c.id}
                    className={selected?.id === c.id ? "is-clickable is-selected" : "is-clickable"}
                    onClick={(e) => {
                      if (!isInteractiveTarget(e.target)) setSelected(c);
                    }}
                  >
                    <td>
                      <strong>{c.name}</strong>
                    </td>
                    <td>
                      <KindBadge icon={Database} label={CONNECTION_ENGINE_LABEL[c.engine]} />
                    </td>
                    <td>
                      <code>
                        {c.host}:{c.port}
                      </code>
                    </td>
                    <td>
                      <code>{c.database}</code> <span className="muted">({c.username})</span>
                    </td>
                    <td>
                      {c.has_password ? (
                        <KindBadge icon={Lock} label="Saved password" />
                      ) : (
                        <span className="muted">Prompt on run</span>
                      )}
                    </td>
                    <td className="table__action">
                      <div className="actions">
                        {canWrite && (
                          <>
                          <button
                            type="button"
                            className="btn btn--secondary btn--sm"
                            disabled={testingId === c.id}
                            onClick={() => void runTest(c)}
                            aria-label={`Test connection ${c.name}`}
                          >
                            <PlugZap aria-hidden size={14} />
                            {testingId === c.id ? "Testing…" : "Test"}
                          </button>
                          <button
                            type="button"
                            className="btn btn--secondary btn--sm"
                            onClick={() => setDiscovering(c)}
                            aria-label={`Discover tables from ${c.name}`}
                          >
                            <RefreshCw aria-hidden size={14} />
                            Discover
                          </button>
                          </>
                        )}
                        <button
                          type="button"
                          className="btn btn--secondary btn--sm"
                          onClick={() => setSelected(c)}
                          aria-label={`${canWrite ? "Edit" : "View"} connection ${c.name}`}
                        >
                          {canWrite ? "Edit" : "View"}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}

      <Dialog open={creating} variant="drawer" title="Add database connection" onClose={() => setCreating(false)}>
        <ConnectionForm
          systemId={systemId}
          engines={engines}
          submitLabel="Save connection"
          busyLabel="Saving…"
          onSubmit={(body) => createConnection(body)}
          onDone={(c) => {
            setCreating(false);
            saved(c, `Saved connection ${c.name}.`);
          }}
        />
      </Dialog>

      <Dialog
        open={testingConn !== null}
        title={testingConn ? `Test connection: ${testingConn.name}` : "Test connection"}
        onClose={() => setTestingConn(null)}
      >
        {testingConn && (
          <TestPasswordForm
            busy={testingId === testingConn.id}
            onCancel={() => setTestingConn(null)}
            onSubmit={(pw) => void runTest(testingConn, pw)}
          />
        )}
      </Dialog>

      <Dialog
        open={discovering !== null}
        variant="drawer"
        wide
        title={discovering ? `Discover tables: ${discovering.name}` : "Discover tables"}
        onClose={() => setDiscovering(null)}
        recordKey={discovering?.id ?? null}
      >
        {discovering && (
          <DiscoverDialog
            connection={discovering}
            onClose={() => setDiscovering(null)}
            onImported={(res: DiscoverImportOut) => {
              setDiscovering(null);
              const extras = [
                res.fields_removed ? `${res.fields_removed} removed` : "",
                res.fields_flagged_missing ? `${res.fields_flagged_missing} flagged missing in source` : "",
              ]
                .filter(Boolean)
                .join(", ");
              setNotice(
                `Imported ${res.datasets_created + res.datasets_updated} datasets and ${res.fields_created + res.fields_updated} fields${extras ? ` (${extras})` : ""}.`,
              );
              onDiscovered?.();
            }}
          />
        )}
      </Dialog>

      <Dialog
        open={selected !== null}
        variant="drawer"
        title={selected ? selected.name : ""}
        onClose={() => setSelected(null)}
        pagination={buildDrawerPagination(connections, selected, setSelected)}
        recordKey={selected ? `${selected.id}:${selected.audit.updated_at}` : null}
      >
        {selected &&
          (canWrite ? (
            <div className="stack">
              <AuditStamp audit={selected.audit} />
              <ConnectionForm
                key={selected.audit.updated_at}
                systemId={systemId}
                connection={selected}
                engines={engines}
                submitLabel="Save changes"
                busyLabel="Saving…"
                onSubmit={(body) => updateConnection(selected.id, body)}
                onDone={(c) => saved(c, `Updated connection ${c.name}.`)}
              />
              <DeleteSection path={`/connections/${selected.id}`} noun="connection" name={selected.name} onDeleted={() => deleted(selected)} />
            </div>
          ) : (
            <ConnectionDetails connection={selected} />
          ))}
      </Dialog>
    </section>
  );
}

function TestPasswordForm({
  busy,
  onCancel,
  onSubmit,
}: {
  busy: boolean;
  onCancel: () => void;
  onSubmit: (password: string) => void;
}) {
  const [pw, setPw] = useState("");
  return (
    <form
      className="form"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(pw);
      }}
    >
      <TextField
        label="Database password"
        type="password"
        value={pw}
        onChange={(e) => setPw(e.target.value)}
        required
        autoComplete="off"
      />
      <div className="actions">
        <button type="button" className="btn btn--secondary" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="btn btn--primary" disabled={busy}>
          {busy ? "Testing…" : "Run test"}
        </button>
      </div>
    </form>
  );
}

const DEFAULT_ENGINES: EngineOut[] = [
  { engine: "postgres", label: "PostgreSQL", default_port: 5432, available: true, message: null },
  { engine: "mysql", label: "MySQL", default_port: 3306, available: true, message: null },
  { engine: "sqlserver", label: "SQL Server", default_port: 1433, available: true, message: null },
  { engine: "oracle", label: "Oracle", default_port: 1521, available: true, message: null },
];

function ConnectionForm({
  systemId,
  connection,
  engines,
  submitLabel,
  busyLabel,
  onSubmit,
  onDone,
}: {
  systemId: string;
  connection?: DbConnection;
  engines: EngineOut[] | null;
  submitLabel: string;
  busyLabel: string;
  onSubmit: (body: ConnectionCreateBody) => Promise<DbConnection>;
  onDone: (c: DbConnection) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [engine, setEngine] = useState<ConnectionEngine>(connection?.engine ?? "postgres");
  const [port, setPort] = useState<number>(connection?.port ?? 5432);
  const [savePassword, setSavePassword] = useState<boolean>(connection?.save_password ?? true);

  const engineList = engines ?? DEFAULT_ENGINES;
  const visibleEngines = engineList.filter((e) => e.available || e.engine === connection?.engine);
  const unavailableEngines = engineList.filter((e) => !e.available);

  function handleEngineChange(nextEngine: ConnectionEngine) {
    const prevDefault = engineList.find((e) => e.engine === engine)?.default_port;
    const nextDefault = engineList.find((e) => e.engine === nextEngine)?.default_port;
    setEngine(nextEngine);
    if (nextDefault && port === prevDefault) {
      setPort(nextDefault);
    }
  }

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const str = (k: string) => String(f.get(k) ?? "").trim();
    const rawPassword = String(f.get("password") ?? "");

    setBusy(true);
    setError(null);
    try {
      const body: ConnectionCreateBody = {
        system_id: systemId,
        name: str("name"),
        engine,
        host: str("host"),
        port,
        database: str("database"),
        username: str("username"),
        save_password: savePassword,
        ...(savePassword && rawPassword ? { password: rawPassword } : {}),
      };
      onDone(await onSubmit(body));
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
      <TextField label="Connection name" name="name" required maxLength={128} defaultValue={connection?.name} placeholder="e.g. Prod Read Replica" autoComplete="off" />
      <SelectField label="Engine" name="engine" required value={engine} onChange={(e) => handleEngineChange(e.target.value as ConnectionEngine)}>
        {visibleEngines.map((item) => (
          <option key={item.engine} value={item.engine}>
            {item.label || CONNECTION_ENGINE_LABEL[item.engine]}
          </option>
        ))}
      </SelectField>
      {unavailableEngines.length > 0 && (
        <p className="muted" role="note">
          {unavailableEngines.map((u) => u.message ?? `${u.label} driver unavailable.`).join(" ")}
        </p>
      )}
      <TextField label="Host" name="host" required maxLength={255} defaultValue={connection?.host} placeholder="localhost" autoComplete="off" spellCheck={false} />
      <TextField
        label="Port"
        name="port"
        type="number"
        required
        min={1}
        max={65535}
        value={String(port)}
        onChange={(e) => setPort(Number(e.target.value) || 0)}
      />
      <TextField label="Database" name="database" required maxLength={128} defaultValue={connection?.database} autoComplete="off" spellCheck={false} />
      <TextField
        label="Username"
        name="username"
        required
        maxLength={128}
        defaultValue={connection?.username}
        hint="Use a read-only database account for schema discovery."
        autoComplete="off"
        spellCheck={false}
      />
      <CheckboxField
        label="Save password encrypted"
        name="save_password"
        checked={savePassword}
        onChange={(e) => setSavePassword(e.target.checked)}
        hint="Uncheck to enter the password each time discovery runs."
      />
      {savePassword && (
        <TextField
          label="Password"
          name="password"
          type="password"
          maxLength={1024}
          autoComplete="new-password"
          placeholder={connection?.has_password ? "•••••••• (leave blank to keep saved password)" : "Enter database password"}
          hint={
            connection?.has_password ? (
              <span className="muted">
                <KeyRound aria-hidden size={13} style={{ verticalAlign: "text-bottom", marginRight: 4 }} />
                A password is already saved. Leave blank to keep it, unless you change the engine, host or port.
              </span>
            ) : undefined
          }
        />
      )}
      <div className="actions">
        <button type="submit" className="btn btn--primary" disabled={busy}>
          {busy ? busyLabel : submitLabel}
        </button>
      </div>
    </form>
  );
}

function ConnectionDetails({ connection }: { connection: DbConnection }) {
  return (
    <div className="stack">
      <dl className="audit">
        <div>
          <dt>Engine</dt>
          <dd>{CONNECTION_ENGINE_LABEL[connection.engine]}</dd>
        </div>
        <div>
          <dt>Host</dt>
          <dd>
            <code>
              {connection.host}:{connection.port}
            </code>
          </dd>
        </div>
        <div>
          <dt>Database</dt>
          <dd>
            <code>{connection.database}</code>
          </dd>
        </div>
        <div>
          <dt>Username</dt>
          <dd>
            <code>{connection.username}</code>
          </dd>
        </div>
        <div>
          <dt>Credentials</dt>
          <dd>{connection.has_password ? "Saved password (encrypted)" : "Prompt on run"}</dd>
        </div>
      </dl>
      <AuditStamp audit={connection.audit} />
    </div>
  );
}
