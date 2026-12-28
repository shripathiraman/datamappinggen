import { ChevronDown, ChevronRight, Database, Download, FileSpreadsheet, Plus, Upload, Waypoints } from "lucide-react";
import { useEffect, useId, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { api, errorText, isMissing } from "../api/client";
import { listConnections } from "../api/connections";
import type { DiscoverImportOut } from "../api/discovery";
import { treeRows } from "../api/fieldTree";
import { looksLikePath, parsePath, prefixes } from "../api/fieldPaths";
import type { CatalogueField, Dataset, DatasetKind, DbConnection, System } from "../api/types";
import { AuditStamp } from "../components/AuditStamp";
import { BackToCatalogue, DeleteSection, useCatalogueOrigin } from "../components/Catalogue";
import { BackToImpact } from "../components/BackToImpact";
import { buildDrawerPagination, Dialog, isInteractiveTarget, useScrollSelectedIntoView } from "../components/Dialog";
import { CheckboxField, TextArea, TextField } from "../components/Field";
import { Tabs } from "../components/Tabs";
import { UsedIn } from "../components/UsedIn";
import { HiddenProjects } from "../components/HiddenProjects";
import { FieldLineage } from "../components/FieldLineage";
import { datasetLineageUrl } from "../routes";
import { ImpactReport } from "../components/ImpactReport";
import { QuestionsList } from "../components/RowQuestions";
import { DiscoverDialog } from "../components/DiscoverDialog";
import { SchemaImportDialog } from "../components/SchemaImportDialog";
import { SensitiveBadge } from "../components/SensitiveBadge";
import { DatasetKindBadge } from "./SystemDetailPage";
import { MissingPage } from "./ForbiddenPage";
import { usePageTitle } from "../components/usePageTitle";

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

/** Tables and views refuse names that differ only in case (decided 2026-12-14). */
const CASE_INSENSITIVE: DatasetKind[] = ["table", "view"];

/** US-203/US-204/US-205: one dataset, its fields as a tree, and where they are used. */
export function DatasetDetailPage() {
  const { datasetId = "" } = useParams();
  // Keyed so moving to another dataset starts from a clean slate, never showing the old one.
  return <DatasetDetail key={datasetId} datasetId={datasetId} />;
}

function DatasetDetail({ datasetId }: { datasetId: string }) {
  const [dataset, setDataset] = useState<Dataset | null>(null);
  usePageTitle(dataset?.name);
  const canWrite = dataset?.can_edit ?? false;
  const [system, setSystem] = useState<System | null>(null);
  const [fields, setFields] = useState<CatalogueField[] | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [creating, setCreating] = useState(false);
  const [importingSchema, setImportingSchema] = useState(false);
  const [connections, setConnections] = useState<DbConnection[] | null>(null);
  const [discoverOpen, setDiscoverOpen] = useState(false);
  const [discoverConn, setDiscoverConn] = useState<DbConnection | null>(null);
  const [selected, setSelected] = useState<CatalogueField | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  // `?field=<id>` (from catalogue search, US-206) opens that field once the list has loaded.
  const [params, setParams] = useSearchParams();
  const linkedField = params.get("field");
  const rows = useMemo(() => treeRows(fields ?? [], collapsed), [fields, collapsed]);
  // A flat table needs no toggle column; only reserve the space once something is nested.
  const nested = (fields ?? []).some((f) => f.parent_field_id !== null);

  function toggle(id: string) {
    setCollapsed((c) => {
      const next = new Set(c);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  useEffect(() => {
    let current = true; // ignore a slow answer after unmount
    Promise.all([api<Dataset>(`/datasets/${datasetId}`), api<CatalogueField[]>(`/datasets/${datasetId}/fields`)])
      .then(async ([d, f]) => {
        const s = await api<System>(`/systems/${d.system_id}`);
        if (!current) return;
        setDataset(d);
        setFields(f);
        setSystem(s);
        if (d.can_edit && (d.kind === "table" || d.kind === "view")) {
          listConnections(d.system_id).then(
            (list) => current && setConnections(list),
            () => current && setConnections([]),
          );
        }
        const linked = f.find((x) => x.id === linkedField);
        if (linked) setSelected(linked);
      })
      .catch((e) => current && setLoadError(e));
    return () => {
      current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the link is read once, on load
  }, [datasetId]);

  function closeField() {
    setSelected(null);
    if (linkedField) {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.delete("field");
          return next;
        },
        { replace: true },
      );
    }
  }

  /** Refresh after a change that touched other fields too (new parents, renamed paths). */
  async function reload() {
    try {
      setFields(await api<CatalogueField[]>(`/datasets/${datasetId}/fields`));
    } catch {
      // The change itself was saved; only the refresh failed, so say that instead of a load error.
      setNotice("Saved, but the field list couldn't refresh. Reload the page to see every change.");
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

  const fromCatalogue = useCatalogueOrigin();
  const originState = fromCatalogue ? { fromCatalogue } : undefined;

  const tbodyRef = useScrollSelectedIntoView(selected?.id);
  const visibleFields = useMemo(() => rows.map((r) => r.field), [rows]);

  if (isMissing(loadError)) return <MissingPage />;

  return (
    <div className="page page--wide">
      <BackToCatalogue />
      <BackToImpact />
      <nav aria-label="Breadcrumb" className="crumbs">
        <Link to="/systems">Systems</Link>
        <span aria-hidden>›</span>
        {system ? <Link to={`/systems/${system.id}`} state={originState}>{system.name}</Link> : <span>…</span>}
        <span aria-hidden>›</span>
        <span aria-current="page">{dataset?.name ?? "…"}</span>
      </nav>

      {loadError !== null && (
        <p className="alert alert--error" role="alert">
          {errorText(loadError)}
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
          <div className="actions">
            <Link to={datasetLineageUrl(datasetId)} state={originState} className="btn btn--secondary">
              <Waypoints aria-hidden size={18} />
              Lineage
            </Link>
            <a
              href={`/api/datasets/${datasetId}/export.xlsx`}
              download
              className="btn btn--secondary"
            >
              <Download aria-hidden size={18} />
              Export .xlsx
            </a>
            {canWrite && (
              <>
              {dataset.kind === "api_endpoint" || dataset.kind === "message" ? (
                <button type="button" className="btn btn--secondary" onClick={() => setImportingSchema(true)}>
                  <Upload aria-hidden size={18} />
                  Import schema
                </button>
              ) : dataset.kind === "table" || dataset.kind === "view" ? (
                <>
                  {connections && connections.length > 0 ? (
                    <button
                      type="button"
                      className="btn btn--secondary"
                      onClick={() => {
                        const first = connections[0];
                        if (connections.length === 1 && first) {
                          setDiscoverConn(first);
                        } else {
                          setDiscoverConn(null);
                          setDiscoverOpen(true);
                        }
                      }}
                    >
                      <Database aria-hidden size={18} />
                      Discover from DB
                    </button>
                  ) : (
                    <Link to={`/systems/${dataset.system_id}`} className="btn btn--secondary">
                      <Database aria-hidden size={18} />
                      Connect DB
                    </Link>
                  )}
                  <Link to="/import" className="btn btn--secondary">
                    <FileSpreadsheet aria-hidden size={18} />
                    Import fields
                  </Link>
                </>
              ) : (
                <Link to="/import" className="btn btn--secondary">
                  <FileSpreadsheet aria-hidden size={18} />
                  Import fields
                </Link>
              )}
              <button type="button" className="btn btn--primary" onClick={() => setCreating(true)}>
                <Plus aria-hidden size={18} />
                Add field
              </button>
              </>
            )}
          </div>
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
                <tbody ref={tbodyRef}>
                  {rows.map(({ field: f, depth, hasChildren }) => (
                    <tr
                      key={f.id}
                      className={selected?.id === f.id ? "is-clickable is-selected" : "is-clickable"}
                      onClick={(e) => {
                        if (!isInteractiveTarget(e.target)) setSelected(f);
                      }}
                    >
                      <td>
                        <span className="tree-name" style={{ paddingInlineStart: `calc(${depth} * var(--space-5))` }}>
                          {hasChildren ? (
                            <button
                              type="button"
                              className="tree-toggle"
                              aria-expanded={!collapsed.has(f.id)}
                              aria-label={`${collapsed.has(f.id) ? "Expand" : "Collapse"} ${f.path}`}
                              onClick={() => toggle(f.id)}
                            >
                              {collapsed.has(f.id) ? <ChevronRight aria-hidden size={16} /> : <ChevronDown aria-hidden size={16} />}
                            </button>
                          ) : (
                            nested && <span className="tree-toggle" aria-hidden />
                          )}
                          <code title={f.path}>{f.name}</code>
                          {f.is_array && (
                            <span className="tag tag--array" title="Array">
                              []<span className="sr-only"> array</span>
                            </span>
                          )}
                          {f.business_name && <span className="business-name">{f.business_name}</span>}
                          {f.is_key && <span className="tag">Key</span>}
                          {f.sensitive && <SensitiveBadge />}
                          {f.missing_in_source && <span className="tag tag--warn">Missing in source</span>}
                        </span>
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

      {dataset && fields && fields.length > 0 && (
        <section aria-labelledby="used-in-heading" className="stack stack--tight">
          <div className="page__head--row">
            <h2 id="used-in-heading" className="section-title">
              Used in
            </h2>
            <Link to={`/datasets/${datasetId}/impact`} state={originState} className="btn btn--secondary btn--sm">
              Impact report
            </Link>
          </div>
          {/* Keyed on the fields so adding, renaming or deleting one reloads the list. */}
          <UsedIn key={fields.map((f) => `${f.id}:${f.path}`).join("|")} path={`/datasets/${datasetId}/usage`} noun="dataset" showField />
        </section>
      )}

      {dataset && (
        <section aria-labelledby="dataset-questions-heading" className="stack stack--tight">
          <h2 id="dataset-questions-heading" className="section-title">
            Questions
          </h2>
          <QuestionsList
            target={{ type: "dataset", id: datasetId }}
            readOnly={!canWrite}
            placeholder={`Ask a question about ${dataset.name}…`}
          />
        </section>
      )}

      <SchemaImportDialog
        open={importingSchema}
        datasetId={datasetId}
        onClose={() => setImportingSchema(false)}
        onApplied={(res) => {
          setImportingSchema(false);
          setFields(res.fields);
          setNotice(`Imported schema: ${res.created} created, ${res.updated} updated, ${res.unchanged} unchanged.`);
        }}
      />
      <Dialog
        open={discoverOpen || discoverConn !== null}
        wide={discoverConn !== null}
        title={discoverConn ? `Discover tables: ${discoverConn.name}` : "Choose a database connection"}
        onClose={() => {
          setDiscoverOpen(false);
          setDiscoverConn(null);
        }}
        recordKey={discoverConn?.id ?? null}
      >
        {discoverConn ? (
          <DiscoverDialog
            connection={discoverConn}
            onClose={() => {
              setDiscoverOpen(false);
              setDiscoverConn(null);
            }}
            onImported={(res: DiscoverImportOut) => {
              setDiscoverOpen(false);
              setDiscoverConn(null);
              const extras = [
                res.fields_removed ? `${res.fields_removed} removed` : "",
                res.fields_flagged_missing ? `${res.fields_flagged_missing} flagged missing in source` : "",
              ]
                .filter(Boolean)
                .join(", ");
              setNotice(
                `Imported ${res.datasets_created + res.datasets_updated} datasets and ${res.fields_created + res.fields_updated} fields${extras ? ` (${extras})` : ""}.`,
              );
              void reload();
            }}
          />
        ) : (
          <div className="stack stack--tight">
            <p className="muted">Select which connection on {system?.name ?? "this system"} to discover tables from.</p>
            <div className="stack stack--tight">
              {(connections ?? []).map((conn) => (
                <button
                  key={conn.id}
                  type="button"
                  className="btn btn--secondary"
                  onClick={() => setDiscoverConn(conn)}
                >
                  <Database aria-hidden size={18} />
                  {conn.name}
                </button>
              ))}
            </div>
          </div>
        )}
      </Dialog>
      <Dialog open={creating} variant="drawer" title="Add field" onClose={() => setCreating(false)}>
        {creating && (
          <FieldForm
            existing={fields ?? []}
            kind={dataset?.kind}
            allowPath
            submitLabel="Add field"
            busyLabel="Adding…"
            onSubmit={(body) => api<CatalogueField>(`/datasets/${datasetId}/fields`, { method: "POST", body })}
            onDone={(f) => {
              setCreating(false);
              saved(f, `Added ${f.path}.`);
              // A full path may have created parent fields too.
              if (f.parent_field_id) void reload();
            }}
          />
        )}
      </Dialog>
      <Dialog
        open={selected !== null}
        variant="drawer"
        wide
        title={selected ? selected.path : ""}
        onClose={closeField}
        pagination={buildDrawerPagination(visibleFields, selected, setSelected)}
        recordKey={selected ? `${selected.id}:${selected.audit.updated_at}` : null}
      >
        {selected && (
          <Tabs
            key={selected.id}
            label={`Field ${selected.path}`}
            tabs={[
              {
                name: "Details",
                panel: canWrite ? (
                  <div className="stack">
                    {system && <HiddenProjects system={system} />}
                    <AuditStamp audit={selected.audit} />
                    <FieldForm
                      key={selected.audit.updated_at}
                      field={selected}
                      existing={(fields ?? []).filter((f) => f.id !== selected.id)}
                      kind={dataset?.kind}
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
                ),
              },
              { name: "Used in", panel: <UsedIn path={`/fields/${selected.id}/usage`} noun="field" /> },
              {
                name: "Lineage",
                panel: <FieldLineage fieldId={selected.id} showFullPageLink />,
              },
              {
                name: "Impact",
                panel: <ImpactReport kind="field" id={selected.id} showFullPageLink />,
              },
              {
                name: "Questions",
                panel: (
                  <QuestionsList
                    target={{ type: "field", id: selected.id }}
                    readOnly={!canWrite}
                    placeholder={`Ask a question about ${selected.path}…`}
                  />
                ),
              },
            ]}
          />
        )}
      </Dialog>
    </div>
  );
}

interface FieldBody {
  /** Either a name (a field's own name; edits always use this) or, on create, a full path. */
  name?: string;
  path?: string;
  is_array?: boolean;
  data_type: string;
  length: number | null;
  precision: number | null;
  scale: number | null;
  nullable: boolean;
  is_key: boolean;
  sensitive: boolean;
  business_name: string | null;
  description: string | null;
  example: string | null;
  allowed_values: string | null;
}

/**
 * Add or edit a field. While the name is typed, similar fields already in the dataset are shown
 * (US-203 AC2), so people reuse a field instead of entering a look-alike. When adding, a full
 * path such as `order.items[].sku` is accepted too, and the parents it will create are previewed
 * (US-204).
 */
function FieldForm({
  field,
  existing,
  kind,
  allowPath = false,
  submitLabel,
  busyLabel,
  onSubmit,
  onDone,
}: {
  field?: CatalogueField;
  existing: CatalogueField[];
  kind?: DatasetKind;
  allowPath?: boolean;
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

  const strictCase = kind !== undefined && CASE_INSENSITIVE.includes(kind);
  const typed = name.trim().toLowerCase();
  const pathMode = allowPath && looksLikePath(name);
  const parsed = pathMode ? parsePath(name) : null;
  // Canonical path of the new field and of each ancestor, as the server will store them.
  const planned = parsed?.ok ? prefixes(parsed.segments) : null;
  const byPath = new Map(existing.map((f) => [f.path, f]));
  const newParents = planned ? planned.slice(0, -1).filter((p) => !byPath.has(p)) : [];
  const effectiveArray = parsed?.ok ? (parsed.segments.at(-1)?.isArray ?? false) : isArray;

  const similar = typed ? existing.filter((f) => f.name.toLowerCase().includes(typed) || f.path.toLowerCase().includes(typed)).slice(0, 8) : [];
  // The server's key is the path, so `items` and `items[]` are different fields.
  let duplicate: CatalogueField | undefined;
  let caseTwin: CatalogueField | undefined;
  if (planned) {
    duplicate = byPath.get(planned.at(-1) ?? "");
    if (!duplicate) {
      const lowered = planned.map((p) => p.toLowerCase());
      caseTwin = existing.find((f) => lowered.includes(f.path.toLowerCase()) && !planned.includes(f.path));
    }
  } else if (!pathMode) {
    // Siblings only: the same name under another parent is a different field.
    const siblings = existing.filter((f) => f.parent_field_id === (field?.parent_field_id ?? null));
    duplicate = siblings.find((f) => f.name === name.trim() && f.is_array === isArray);
    caseTwin = duplicate ? undefined : siblings.find((f) => typed && f.name.toLowerCase() === typed && f.is_array === isArray);
  }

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
          // A full path carries its own array marker, so is_array is left out.
          ...(pathMode ? { path: name.trim() } : { name: name.trim(), is_array: isArray }),
          data_type: text("data_type") ?? "",
          length: num("length"),
          precision: num("precision"),
          scale: num("scale"),
          nullable: f.get("nullable") === "on",
          is_key: f.get("is_key") === "on",
          sensitive: f.get("sensitive") === "on",
          business_name: text("business_name"),
          description: text("description"),
          example: text("example"),
          allowed_values: text("allowed_values"),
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
          label={allowPath ? "Name or path" : "Name"}
          name="name"
          required
          maxLength={allowPath ? 2048 : 256}
          value={name}
          onChange={(e) => setName(e.target.value)}
          hint={
            allowPath
              ? `Column or property name, or a full path like order.items[].sku (missing parents are added). Put names with spaces or dots in double quotes. ${strictCase ? "Names can't differ only in case in a table or view." : "Case-sensitive."}`
              : `Column, attribute or JSON property name. ${strictCase ? "Can't differ only in case from another column." : "Case-sensitive."}`
          }
          autoComplete="off"
          spellCheck={false}
        />
        <div aria-live="polite">
          {parsed && !parsed.ok ? (
            <p className="suggest suggest--dup">
              <span>Path problem: {parsed.error}</span>
            </p>
          ) : duplicate ? (
            <p className="suggest suggest--dup">
              <span>
                <code>{duplicate.path}</code> already exists in this dataset. Edit that field instead of adding a copy.
              </span>
            </p>
          ) : caseTwin ? (
            <p className="suggest suggest--dup">
              <span>
                {strictCase ? (
                  <>
                    <code>{caseTwin.path}</code> differs only in case. A table or view can't hold both; edit that field instead.
                  </>
                ) : (
                  <>
                    <code>{caseTwin.path}</code> differs only in case. Most databases treat these as the same column.
                  </>
                )}
              </span>
            </p>
          ) : newParents.length > 0 ? (
            <p className="suggest">
              <span>
                Also adds {newParents.length === 1 ? "parent" : "parents"}{" "}
                {newParents.map((p, k) => (
                  <span key={p}>
                    {k > 0 && ", "}
                    <code>{p}</code>
                  </span>
                ))}
                .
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
        label="Business name"
        name="business_name"
        maxLength={256}
        defaultValue={field?.business_name ?? ""}
        placeholder="e.g. Customer email"
        hint="Optional. The name business people use."
        autoComplete="off"
      />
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
      <div className="row-2">
        <CheckboxField
          label="Array"
          name="is_array"
          checked={effectiveArray}
          disabled={pathMode}
          onChange={(e) => setIsArray(e.target.checked)}
          hint={pathMode ? "Set by the path: end it with [] for a list." : "A JSON list; shown as name[] in paths."}
        />
        <CheckboxField
          label="Sensitive (PII)"
          name="sensitive"
          defaultChecked={field?.sensitive ?? false}
          hint="Holds personal or sensitive data, such as a name, email or ID number."
        />
      </div>
      <TextArea label="Description" name="description" maxLength={4000} defaultValue={field?.description ?? ""} />
      <TextField label="Example" name="example" maxLength={1000} defaultValue={field?.example ?? ""} placeholder="e.g. 129.95" autoComplete="off" />
      <TextArea
        label="Allowed values"
        name="allowed_values"
        maxLength={4000}
        defaultValue={field?.allowed_values ?? ""}
        placeholder="e.g. A=Active; I=Inactive; D=Deleted"
      />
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
    ["Business name", field.business_name ?? "None"],
    ["Type", <code key="t">{typeLabel(field)}</code>],
    ["Nullable", field.nullable ? "Yes" : "No"],
    ["Key", field.is_key ? "Yes" : "No"],
    ["Sensitive (PII)", field.sensitive ? "Yes" : "No"],
    ["Array", field.is_array ? "Yes" : "No"],
    ["Description", field.description ?? "None"],
    ["Example", field.example ? <code key="e">{field.example}</code> : "None"],
    ["Allowed values", <span key="a" className="allowed-values">{field.allowed_values ?? "None"}</span>],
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
