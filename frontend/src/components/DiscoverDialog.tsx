import { Search } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { errorText } from "../api/client";
import {
  discoverTables,
  importDiscoveredTables,
  type DiscoveredSchema,
  type DiscoverImportOut,
  type TableRef,
} from "../api/discovery";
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

      {schemas && (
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
            <button type="button" className="btn btn--secondary" onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn--primary"
              disabled={busy || selected.size === 0}
              onClick={() => void handleImport()}
            >
              {busy ? "Importing…" : `Import ${selected.size} ${selected.size === 1 ? "table" : "tables"}`}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
