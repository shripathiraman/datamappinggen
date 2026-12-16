import { Search } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { errorText } from "../api/client";
import {
  discoverTables,
  importDiscoveredTables,
  previewDiscoveredTables,
  type DiscoveredSchema,
  type DiscoverImportOut,
  type DiscoverPreviewOut,
  type TableRef,
} from "../api/discovery";

function formatType(
  dataType: string,
  length: number | null,
  precision: number | null,
  scale: number | null,
): string {
  if (dataType.includes("(")) return dataType;
  if (precision !== null) return `${dataType}(${precision},${scale ?? 0})`;
  return length !== null ? `${dataType}(${length})` : dataType;
}
import type { DbConnection } from "../api/types";
import { CheckboxField, TextField } from "./Field";

const keyOf = (t: TableRef) => `${t.schema_name}.${t.name}`;

export function DiscoverDialog({
  connection,
  onClose,
  onImported,
}: {
  connection: DbConnection;
  onClose: () => void;
  onImported: (result: DiscoverImportOut) => void;
}) {
  const [password, setPassword] = useState("");
  const [schemas, setSchemas] = useState<DiscoveredSchema[] | null>(null);
  const [loading, setLoading] = useState(connection.has_password);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState<Map<string, TableRef>>(new Map());
  const [preview, setPreview] = useState<DiscoverPreviewOut | null>(null);
  const [previewing, setPreviewing] = useState(false);

  useEffect(() => {
    if (!connection.has_password) return;
    let current = true;
    discoverTables(connection.id).then(
      (res) => {
        if (!current) return;
        setSchemas(res);
        setLoading(false);
      },
      (err: unknown) => {
        if (!current) return;
        setError(errorText(err));
        setLoading(false);
      },
    );
    return () => {
      current = false;
    };
  }, [connection.id, connection.has_password]);

  async function handleFetchWithPassword(e: FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const res = await discoverTables(connection.id, password);
      setSchemas(res);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }

  function toggleTable(t: TableRef) {
    setSelected((prev) => {
      const next = new Map(prev);
      const k = keyOf(t);
      if (next.has(k)) next.delete(k);
      else next.set(k, t);
      return next;
    });
  }

  function toggleSchema(schema: DiscoveredSchema) {
    setSelected((prev) => {
      const next = new Map(prev);
      const allSelected = schema.tables.every((t) => next.has(keyOf(t)));
      for (const t of schema.tables) {
        if (allSelected) next.delete(keyOf(t));
        else next.set(keyOf(t), { schema_name: t.schema_name, name: t.name });
      }
      return next;
    });
  }

  async function handlePreview() {
    if (selected.size === 0) return;
    setPreviewing(true);
    setError(null);
    try {
      const res = await previewDiscoveredTables(connection.id, {
        password: password || undefined,
        tables: [...selected.values()],
      });
      setPreview(res);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setPreviewing(false);
    }
  }

  async function handleImport() {
    if (selected.size === 0) return;
    setBusy(true);
    setError(null);
    try {
      const res = await importDiscoveredTables(connection.id, {
        password: password || undefined,
        tables: [...selected.values()],
      });
      onImported(res);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const q = filter.trim().toLowerCase();
  const filteredSchemas = (schemas ?? [])
    .map((s) => ({
      ...s,
      tables: s.tables.filter(
        (t) =>
          !q ||
          s.schema_name.toLowerCase().includes(q) ||
          t.name.toLowerCase().includes(q),
      ),
    }))
    .filter((s) => s.tables.length > 0);

  return (
    <div className="stack">
      {error && (
        <p className="alert alert--error" role="alert">
          {error}
        </p>
      )}

      {!connection.has_password && !schemas && (
        <form className="form" onSubmit={handleFetchWithPassword}>
          <TextField
            label="Database password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            autoComplete="off"
          />
          <div className="actions">
            <button type="button" className="btn btn--secondary" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn--primary" disabled={loading}>
              {loading ? "Connecting…" : "List schemas & tables"}
            </button>
          </div>
        </form>
      )}

      {loading && connection.has_password && <p className="muted">Reading database metadata…</p>}

      {schemas && !preview && (
        <>
          <div className="filters__text">
            <TextField
              label="Filter schemas or tables"
              type="search"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="e.g. public or orders"
              autoComplete="off"
            />
            <Search aria-hidden size={18} className="filters__icon" />
          </div>

          {filteredSchemas.length === 0 ? (
            <p className="empty">No tables or views matched.</p>
          ) : (
            <div className="stack stack--tight" style={{ maxHeight: "340px", overflowY: "auto" }}>
              {filteredSchemas.map((s) => {
                const allChecked = s.tables.every((t) => selected.has(keyOf(t)));
                return (
                  <section key={s.schema_name} className="panel stack stack--tight" aria-label={`Schema ${s.schema_name}`}>
                    <div className="page__head--row">
                      <strong>{s.schema_name}</strong>
                      <button
                        type="button"
                        className="btn btn--ghost btn--sm"
                        onClick={() => toggleSchema(s)}
                      >
                        {allChecked ? "Clear schema" : "Select all"}
                      </button>
                    </div>
                    {s.tables.map((t) => (
                      <CheckboxField
                        key={keyOf(t)}
                        label={`${t.name} (${t.kind})`}
                        checked={selected.has(keyOf(t))}
                        onChange={() => toggleTable(t)}
                      />
                    ))}
                  </section>
                );
              })}
            </div>
          )}

          <div className="actions">
            <button type="button" className="btn btn--secondary" onClick={onClose} disabled={busy || previewing}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn--secondary"
              disabled={busy || previewing || selected.size === 0}
              onClick={() => void handlePreview()}
            >
              {previewing ? "Checking drift…" : "Preview changes"}
            </button>
            <button
              type="button"
              className="btn btn--primary"
              disabled={busy || previewing || selected.size === 0}
              onClick={() => void handleImport()}
            >
              {busy ? "Importing…" : `Import ${selected.size} ${selected.size === 1 ? "table" : "tables"}`}
            </button>
          </div>
        </>
      )}

      {preview && (
        <>
          <div className="stack stack--tight" style={{ maxHeight: "360px", overflowY: "auto" }}>
            {preview.tables.map((t) => {
              const hasDrift = t.added.length > 0 || t.removed.length > 0 || t.changed.length > 0;
              return (
                <section
                  key={`${t.schema_name}.${t.name}`}
                  className="panel stack stack--tight"
                  aria-label={`Drift for ${t.schema_name}.${t.name}`}
                >
                  <div className="page__head--row">
                    <strong>
                      {t.schema_name}.{t.name}
                    </strong>
                    <span className="tag">{t.is_new_dataset ? "New dataset" : `${t.unchanged_count} unchanged`}</span>
                  </div>

                  {!hasDrift && !t.is_new_dataset && (
                    <p className="muted">No schema changes detected.</p>
                  )}

                  {t.added.length > 0 && (
                    <div className="stack stack--tight">
                      <strong className="muted">Added ({t.added.length})</strong>
                      <ul className="stack stack--tight">
                        {t.added.map((c) => (
                          <li key={c.name}>
                            <span className="tag tag--ok">Added</span>{" "}
                            <code>{c.name}</code>{" "}
                            <span className="muted">
                              {formatType(c.data_type, c.length, c.precision, c.scale)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {t.changed.length > 0 && (
                    <div className="stack stack--tight">
                      <strong className="muted">Changed ({t.changed.length})</strong>
                      <ul className="stack stack--tight">
                        {t.changed.map((c) => (
                          <li key={c.field_id}>
                            <span className="tag tag--warn">Changed</span>{" "}
                            <code>{c.name}</code>{" "}
                            <span className="muted">
                              {formatType(c.old_data_type, c.old_length, c.old_precision, c.old_scale)} →{" "}
                              {formatType(c.new_data_type, c.new_length, c.new_precision, c.new_scale)}
                              {c.old_nullable !== c.new_nullable
                                ? ` · nullable: ${c.old_nullable ? "yes" : "no"} → ${c.new_nullable ? "yes" : "no"}`
                                : ""}
                              {c.old_is_key !== c.new_is_key
                                ? ` · key: ${c.old_is_key ? "yes" : "no"} → ${c.new_is_key ? "yes" : "no"}`
                                : ""}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {t.removed.length > 0 && (
                    <div className="stack stack--tight">
                      <strong className="muted">Removed ({t.removed.length})</strong>
                      <ul className="stack stack--tight">
                        {t.removed.map((c) => (
                          <li key={c.field_id}>
                            <span className="tag tag--error">Removed</span>{" "}
                            <code>{c.name}</code>{" "}
                            <span className="muted">
                              {formatType(c.data_type, c.length, c.precision, c.scale)}
                              {c.is_mapped
                                ? " · Mapped — will be flagged missing in source"
                                : " · Unmapped — will be removed"}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </section>
              );
            })}
          </div>

          <div className="actions">
            <button type="button" className="btn btn--secondary" onClick={() => setPreview(null)} disabled={busy}>
              Back
            </button>
            <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void handleImport()}>
              {busy ? "Applying…" : "Apply changes"}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
