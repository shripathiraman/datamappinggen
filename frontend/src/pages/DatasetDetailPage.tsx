import { Plus } from "lucide-react";
import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { Link, useParams } from "react-router";
import { api, errorText } from "../api/client";
import type { CatalogueField, Dataset, System } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { CanWrite } from "../auth/guards";
import { AuditStamp } from "../components/AuditStamp";
import { DeleteSection } from "../components/Catalogue";
import { Dialog } from "../components/Dialog";
import { CheckboxField, TextArea, TextField } from "../components/Field";
import { DatasetKindBadge } from "./SystemDetailPage";

/** Common types across databases, APIs and files. Free text: any type a system uses is fine. */
const COMMON_TYPES = [
  "VARCHAR",
  "NVARCHAR",
  "CHAR",
  "TEXT",
  "INT",
  "BIGINT",
  "SMALLINT",
  "DECIMAL",
  "NUMERIC",
  "FLOAT",
  "BOOLEAN",
  "DATE",
  "TIMESTAMP",
  "TIME",
  "UUID",
  "JSON",
  "string",
  "integer",
  "number",
  "boolean",
  "object",
  "array",
];

/** `VARCHAR(20)`, `DECIMAL(18,2)` or just `DATE`. Every size entered is shown. */
function typeLabel(f: Pick<CatalogueField, "data_type" | "length" | "precision" | "scale">): string {
  const sizes: string[] = [];
  if (f.length !== null) sizes.push(String(f.length));
  if (f.precision !== null || f.scale !== null) sizes.push(`${f.precision ?? "?"}${f.scale !== null ? `,${f.scale}` : ""}`);
  return sizes.length ? `${f.data_type}(${sizes.join("; ")})` : f.data_type;
}

/** US-203: one dataset and its fields. */
export function DatasetDetailPage() {
  const { datasetId = "" } = useParams();
  // Keyed so moving to another dataset starts from a clean slate, never showing the old one.
  return <DatasetDetail key={datasetId} datasetId={datasetId} />;
}

function DatasetDetail({ datasetId }: { datasetId: string }) {
  const { canWrite } = useAuth();
  const [dataset, setDataset] = useState<Dataset | null>(null);
  const [system, setSystem] = useState<System | null>(null);
  const [fields, setFields] = useState<CatalogueField[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState<CatalogueField | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let current = true; // ignore a slow answer after unmount
    Promise.all([api<Dataset>(`/datasets/${datasetId}`), api<CatalogueField[]>(`/datasets/${datasetId}/fields`)])
      .then(async ([d, f]) => {
        const s = await api<System>(`/systems/${d.system_id}`);
        if (!current) return;
        setDataset(d);
        setFields(f);
        setSystem(s);
      })
      .catch((e) => current && setLoadError(errorText(e)));
    return () => {
      current = false;
    };
  }, [datasetId]);

  async function reload() {
    try {
      setFields(await api<CatalogueField[]>(`/datasets/${datasetId}/fields`));
    } catch (e) {
      setLoadError(errorText(e));
    }
  }

  function saved(field: CatalogueField, message: string) {
    // Keep the server's order (as entered); a new field goes last.
    setFields((list) => {
      const rest = list ?? [];
      return rest.some((f) => f.id === field.id) ? rest.map((f) => (f.id === field.id ? field : f)) : [...rest, field];
    });
    setSelected((f) => (f && f.id === field.id ? field : f));
    setNotice(message);
  }

  function deleted(field: CatalogueField) {
    setFields((list) => (list ?? []).filter((f) => f.id !== field.id));
    setSelected(null);
    setNotice(`Deleted ${field.path}.`);
  }

  return (
    <div className="page">
      <nav aria-label="Breadcrumb" className="crumbs">
        <Link to="/systems">Systems</Link>
        <span aria-hidden>›</span>
        {system ? <Link to={`/systems/${system.id}`}>{system.name}</Link> : <span>…</span>}
        <span aria-hidden>›</span>
        <span aria-current="page">{dataset?.name ?? "…"}</span>
      </nav>

      {loadError && (
        <p className="alert alert--error" role="alert">
          {loadError}
        </p>
      )}

      {dataset && (
        <header className="page__head page__head--row">
          <div>
            <h1>{dataset.name}</h1>
            <p className="page__meta">
              <DatasetKindBadge kind={dataset.kind} />
              {dataset.physical_name && <code>{dataset.physical_name}</code>}
            </p>
            {dataset.description && <p className="page__lede">{dataset.description}</p>}
          </div>
          <CanWrite>
            <button type="button" className="btn btn--primary" onClick={() => setCreating(true)}>
              <Plus aria-hidden size={18} />
              Add field
            </button>
          </CanWrite>
        </header>
      )}

      <div role="status" aria-live="polite">
        {notice && <p className="alert alert--ok">{notice}</p>}
      </div>

      {dataset && fields && (
        <section aria-labelledby="fields-heading" className="stack stack--tight">
          <h2 id="fields-heading" className="section-title">
            Fields <span className="muted">({fields.length})</span>
          </h2>
          {fields.length === 0 ? (
            <div className="empty">
              <p>
                No fields yet.
                {canWrite ? " Add the columns, attributes or properties this dataset carries." : " An editor needs to add them."}
              </p>
            </div>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <caption className="sr-only">Fields of {dataset.name}</caption>
                <thead>
                  <tr>
                    <th scope="col">Name</th>
                    <th scope="col">Type</th>
                    <th scope="col">Nullable</th>
                    <th scope="col">Description</th>
                    <th scope="col">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {fields.map((f) => (
                    <tr key={f.id}>
                      <td>
                        <code>{f.path}</code> {f.is_key && <span className="tag">Key</span>}
                      </td>
                      <td>
                        <code>{typeLabel(f)}</code>
                      </td>
                      <td>{f.nullable ? "Yes" : "No"}</td>
                      <td className="muted">{f.description ?? ""}</td>
                      <td className="table__action">
                        <button
                          type="button"
                          className="btn btn--secondary btn--sm"
                          onClick={() => setSelected(f)}
                          aria-label={`${canWrite ? "Edit" : "View"} ${f.path}`}
                        >
                          {canWrite ? "Edit" : "View"}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      <Dialog open={creating} title="Add field" onClose={() => setCreating(false)}>
        {creating && (
          <FieldForm
            existing={fields ?? []}
            submitLabel="Add field"
            busyLabel="Adding…"
            onSubmit={(body) => api<CatalogueField>(`/datasets/${datasetId}/fields`, { method: "POST", body })}
            onDone={(f) => {
              setCreating(false);
              saved(f, `Added ${f.path}.`);
            }}
          />
        )}
      </Dialog>
      <Dialog open={selected !== null} title={selected ? selected.path : ""} onClose={() => setSelected(null)}>
        {selected &&
          (canWrite ? (
            <div className="stack">
              <AuditStamp audit={selected.audit} />
              <FieldForm
                key={selected.audit.updated_at}
                field={selected}
                existing={(fields ?? []).filter((f) => f.id !== selected.id)}
                submitLabel="Save changes"
                busyLabel="Saving…"
                onSubmit={(body) => api<CatalogueField>(`/fields/${selected.id}`, { method: "PATCH", body })}
                onDone={(f) => {
                  saved(f, `Saved ${f.path}.`);
                  // A new name or array flag rewrites nested fields' paths on the server too.
                  if (f.path !== selected.path) void reload();
                }}
              />
              <DeleteSection path={`/fields/${selected.id}`} noun="field" name={selected.path} onDeleted={() => deleted(selected)} />
            </div>
          ) : (
            <FieldDetails field={selected} />
          ))}
      </Dialog>
    </div>
  );
}

interface FieldBody {
  name: string;
  is_array: boolean;
  data_type: string;
  length: number | null;
  precision: number | null;
  scale: number | null;
  nullable: boolean;
  is_key: boolean;
  description: string | null;
  example: string | null;
}

/**
 * Add or edit a field. While the name is typed, similar fields already in the dataset are shown
 * (US-203 AC2), so people reuse a field instead of entering a look-alike.
 */
function FieldForm({
  field,
  existing,
  submitLabel,
  busyLabel,
  onSubmit,
  onDone,
}: {
  field?: CatalogueField;
  existing: CatalogueField[];
  submitLabel: string;
  busyLabel: string;
  onSubmit: (body: FieldBody) => Promise<CatalogueField>;
  onDone: (f: CatalogueField) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState(field?.name ?? "");
  const [isArray, setIsArray] = useState(field?.is_array ?? false);
  const typesId = useId();

  const typed = name.trim().toLowerCase();
  const similar = typed ? existing.filter((f) => f.name.toLowerCase().includes(typed) || f.path.toLowerCase().includes(typed)).slice(0, 8) : [];
  // Siblings only: the same name under another parent is a different field.
  const siblings = existing.filter((f) => f.parent_field_id === (field?.parent_field_id ?? null));
  // The server's key is the path, so `items` and `items[]` are different fields.
  const duplicate = siblings.find((f) => f.name === name.trim() && f.is_array === isArray);
  const caseTwin = duplicate ? undefined : siblings.find((f) => typed && f.name.toLowerCase() === typed && f.is_array === isArray);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const text = (k: string) => String(f.get(k) ?? "").trim() || null;
    const num = (k: string) => {
      const v = text(k);
      return v === null ? null : Number(v);
    };
    setBusy(true);
    setError(null);
    try {
      onDone(
        await onSubmit({
          name: name.trim(),
          is_array: isArray,
          data_type: text("data_type") ?? "",
          length: num("length"),
          precision: num("precision"),
          scale: num("scale"),
          nullable: f.get("nullable") === "on",
          is_key: f.get("is_key") === "on",
          description: text("description"),
          example: text("example"),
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
      <div className="stack stack--tight">
        <TextField
          label="Name"
          name="name"
          required
          maxLength={256}
          value={name}
          onChange={(e) => setName(e.target.value)}
          hint="Column, attribute or JSON property name. Case-sensitive."
          autoComplete="off"
          spellCheck={false}
        />
        <div aria-live="polite">
          {duplicate ? (
            <p className="suggest suggest--dup">
              <span>
                <code>{duplicate.path}</code> already exists in this dataset. Edit that field instead of adding a copy.
              </span>
            </p>
          ) : caseTwin ? (
            <p className="suggest suggest--dup">
              <span>
                <code>{caseTwin.path}</code> differs only in case. Most databases treat these as the same column.
              </span>
            </p>
          ) : (
            similar.length > 0 && (
              <div className="suggest">
                <span id={`${typesId}-similar`}>Existing fields like this</span>
                <ul aria-labelledby={`${typesId}-similar`}>
                  {similar.map((f) => (
                    <li key={f.id}>
                      <code>{f.path}</code> <span className="muted">{typeLabel(f)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )
          )}
        </div>
      </div>
      <TextField
        label="Data type"
        name="data_type"
        required
        maxLength={64}
        defaultValue={field?.data_type ?? ""}
        list={typesId}
        placeholder="e.g. VARCHAR, DECIMAL, string"
        hint="As the system calls it. Pick a common one or type your own."
        autoComplete="off"
        spellCheck={false}
      />
      <datalist id={typesId}>
        {COMMON_TYPES.map((t) => (
          <option key={t} value={t} />
        ))}
      </datalist>
      <div className="row-3">
        <TextField label="Length" name="length" type="number" min={0} inputMode="numeric" defaultValue={field?.length ?? ""} />
        <TextField label="Precision" name="precision" type="number" min={0} inputMode="numeric" defaultValue={field?.precision ?? ""} />
        <TextField label="Scale" name="scale" type="number" min={0} inputMode="numeric" defaultValue={field?.scale ?? ""} />
      </div>
      <div className="row-2">
        <CheckboxField label="Nullable" name="nullable" defaultChecked={field?.nullable ?? true} />
        <CheckboxField label="Key" name="is_key" defaultChecked={field?.is_key ?? false} hint="Part of the primary or business key." />
      </div>
      <CheckboxField label="Array" name="is_array" checked={isArray} onChange={(e) => setIsArray(e.target.checked)} hint="A JSON list; shown as name[] in paths." />
      <TextArea label="Description" name="description" maxLength={4000} defaultValue={field?.description ?? ""} />
      <TextField label="Example" name="example" maxLength={1000} defaultValue={field?.example ?? ""} placeholder="e.g. 129.95" autoComplete="off" />
      <div className="actions">
        <button type="submit" className="btn btn--primary" disabled={busy}>
          {busy ? busyLabel : submitLabel}
        </button>
      </div>
    </form>
  );
}

function FieldDetails({ field }: { field: CatalogueField }) {
  const rows: [string, ReactNode][] = [
    ["Type", <code key="t">{typeLabel(field)}</code>],
    ["Nullable", field.nullable ? "Yes" : "No"],
    ["Key", field.is_key ? "Yes" : "No"],
    ["Array", field.is_array ? "Yes" : "No"],
    ["Description", field.description ?? "None"],
    ["Example", field.example ? <code key="e">{field.example}</code> : "None"],
  ];
  return (
    <div className="stack">
      <dl className="audit">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <AuditStamp audit={field.audit} />
    </div>
  );
}
