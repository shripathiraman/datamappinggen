import { Eye, FileText, Monitor, MessageSquare, Plus, Table2, Webhook, type LucideIcon } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router";
import { api, errorText, isMissing } from "../api/client";
import { DATASET_KIND_LABEL, DATASET_KINDS, type Dataset, type DatasetKind, type System } from "../api/types";
import { SystemProjects } from "../components/SystemProjects";
import { AuditStamp } from "../components/AuditStamp";
import { ConnectionsSection } from "../components/ConnectionsSection";
import { BackToCatalogue, DeleteSection, KindBadge } from "../components/Catalogue";
import { buildDrawerPagination, Dialog, isInteractiveTarget, useScrollSelectedIntoView } from "../components/Dialog";
import { SelectField, TextArea, TextField } from "../components/Field";
import { HiddenProjects } from "../components/HiddenProjects";
import { SystemKindBadge } from "./SystemsPage";
import { MissingPage } from "./ForbiddenPage";
import { usePageTitle } from "../components/usePageTitle";

export const DATASET_KIND_ICON: Record<DatasetKind, LucideIcon> = {
  table: Table2,
  view: Eye,
  api_endpoint: Webhook,
  ui_screen: Monitor,
  file: FileText,
  message: MessageSquare,
};

/** Placeholder per kind, so people see what "physical name" means for that kind. */
const PHYSICAL_HINT: Record<DatasetKind, string> = {
  table: "dbo.orders",
  view: "reporting.v_open_orders",
  api_endpoint: "POST /orders",
  ui_screen: "/checkout/payment",
  file: "orders_YYYYMMDD.csv",
  message: "orders.created (topic)",
};

const fmt = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const byName = (a: Dataset, b: Dataset) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" });

export function DatasetKindBadge({ kind }: { kind: DatasetKind }) {
  return <KindBadge icon={DATASET_KIND_ICON[kind]} label={DATASET_KIND_LABEL[kind]} />;
}

/** US-202: one system and the datasets it exposes. Each dataset opens its fields (US-203). */
export function SystemDetailPage() {
  const { systemId = "" } = useParams();
  // Keyed so moving to another system starts from a clean slate, never showing the old one.
  return <SystemDetail key={systemId} systemId={systemId} />;
}

function SystemDetail({ systemId }: { systemId: string }) {
  const [system, setSystem] = useState<System | null>(null);
  usePageTitle(system?.name);
  const canWrite = system?.can_edit ?? false;
  const [datasets, setDatasets] = useState<Dataset[] | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState<Dataset | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let current = true; // ignore a slow answer after unmount
    Promise.all([api<System>(`/systems/${systemId}`), api<Dataset[]>(`/systems/${systemId}/datasets`)]).then(
      ([s, d]) => {
        if (!current) return;
        setSystem(s);
        setDatasets(d);
      },
      (e) => current && setLoadError(e),
    );
    return () => {
      current = false;
    };
  }, [systemId]);

  function saved(dataset: Dataset, message: string) {
    setDatasets((list) => [...(list ?? []).filter((d) => d.id !== dataset.id), dataset].sort(byName));
    setSelected((d) => (d && d.id === dataset.id ? dataset : d));
    setNotice(message);
  }

  function deleted(dataset: Dataset) {
    setDatasets((list) => (list ?? []).filter((d) => d.id !== dataset.id));
    setSelected(null);
    setNotice(`Deleted ${dataset.name}.`);
  }

  const tbodyRef = useScrollSelectedIntoView(selected?.id);

  if (isMissing(loadError)) return <MissingPage />;

  return (
    <div className="page">
      <BackToCatalogue />
      <nav aria-label="Breadcrumb" className="crumbs">
        <Link to="/systems">Systems</Link>
        <span aria-hidden>›</span>
        <span aria-current="page">{system?.name ?? "…"}</span>
      </nav>

      {loadError !== null && (
        <p className="alert alert--error" role="alert">
          {errorText(loadError)}
        </p>
      )}

      {system && (
        <header className="page__head page__head--row">
          <div>
            <h1>{system.name}</h1>
            <p className="page__meta">
              <SystemKindBadge kind={system.kind} />
              {system.owner && <span>Owned by {system.owner}</span>}
            </p>
            {system.description && <p className="page__lede">{system.description}</p>}
          </div>
          {canWrite && (
            <button type="button" className="btn btn--primary" onClick={() => setCreating(true)}>
              <Plus aria-hidden size={18} />
              Add dataset
            </button>
          )}
        </header>
      )}

      <div role="status" aria-live="polite">
        {notice && <p className="alert alert--ok">{notice}</p>}
      </div>

      {system && (system.kind === "database" || system.kind === "dwh") && (
        <ConnectionsSection
          systemId={system.id}
          systemName={system.name}
          canWrite={canWrite}
          onDiscovered={() => {
            void api<Dataset[]>(`/systems/${systemId}/datasets`).then((d) => setDatasets(d.sort(byName)));
          }}
        />
      )}

      {system && datasets && (
        <section aria-labelledby="datasets-heading" className="stack stack--tight">
          <h2 id="datasets-heading" className="section-title">
            Datasets
          </h2>
          {datasets.length === 0 ? (
            <div className="empty">
              <p>
                No datasets yet.
                {canWrite ? " Add the tables, endpoints, screens, files or messages this system exposes." : " An editor needs to add them."}
              </p>
            </div>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <caption className="sr-only">Datasets of {system.name}</caption>
                <thead>
                  <tr>
                    <th scope="col">Name</th>
                    <th scope="col">Kind</th>
                    <th scope="col">Physical name</th>
                    <th scope="col">Last changed</th>
                    <th scope="col">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody ref={tbodyRef}>
                  {datasets.map((d) => (
                    <tr
                      key={d.id}
                      className={selected?.id === d.id ? "is-clickable is-selected" : "is-clickable"}
                      onClick={(e) => {
                        if (!isInteractiveTarget(e.target)) setSelected(d);
                      }}
                    >
                      <td>
                        <Link to={`/datasets/${d.id}`} className="table__link">
                          {d.name}
                        </Link>
                      </td>
                      <td>
                        <DatasetKindBadge kind={d.kind} />
                      </td>
                      <td>{d.physical_name ? <code>{d.physical_name}</code> : <span className="muted">Not set</span>}</td>
                      <td className="muted">
                        {fmt.format(new Date(d.audit.updated_at))}
                        {d.audit.updated_by && (
                          <>
                            {" "}
                            by <code>{d.audit.updated_by.username}</code>
                          </>
                        )}
                      </td>
                      <td className="table__action">
                        <button type="button" className="btn btn--secondary btn--sm" onClick={() => setSelected(d)} aria-label={`${canWrite ? "Edit" : "View"} ${d.name}`}>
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

      {system && <SystemProjects system={system} onChanged={setSystem} />}

      <Dialog open={creating} variant="drawer" title="Add dataset" onClose={() => setCreating(false)}>
        <DatasetForm
          submitLabel="Add dataset"
          busyLabel="Adding…"
          onSubmit={(body) => api<Dataset>(`/systems/${systemId}/datasets`, { method: "POST", body })}
          onDone={(d) => {
            setCreating(false);
            saved(d, `Added ${d.name}.`);
          }}
        />
      </Dialog>
      <Dialog
        open={selected !== null}
        variant="drawer"
        title={selected ? selected.name : ""}
        onClose={() => setSelected(null)}
        pagination={buildDrawerPagination(datasets, selected, setSelected)}
        recordKey={selected ? `${selected.id}:${selected.audit.updated_at}` : null}
      >
        {selected &&
          (system?.can_edit ? (
            <div className="stack">
              <HiddenProjects system={system} />
              <AuditStamp audit={selected.audit} />
              <DatasetForm
                key={selected.audit.updated_at}
                dataset={selected}
                submitLabel="Save changes"
                busyLabel="Saving…"
                onSubmit={(body) => api<Dataset>(`/datasets/${selected.id}`, { method: "PATCH", body })}
                onDone={(d) => saved(d, `Saved ${d.name}.`)}
              />
              <DeleteSection path={`/datasets/${selected.id}`} noun="dataset" name={selected.name} onDeleted={() => deleted(selected)} />
            </div>
          ) : (
            <DatasetDetails dataset={selected} />
          ))}
      </Dialog>
    </div>
  );
}

interface DatasetBody {
  name: string;
  kind: DatasetKind;
  physical_name: string | null;
  description: string | null;
}

function DatasetForm({
  dataset,
  submitLabel,
  busyLabel,
  onSubmit,
  onDone,
}: {
  dataset?: Dataset;
  submitLabel: string;
  busyLabel: string;
  onSubmit: (body: DatasetBody) => Promise<Dataset>;
  onDone: (d: Dataset) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [kind, setKind] = useState<DatasetKind>(dataset?.kind ?? "table");

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const text = (k: string) => String(f.get(k) ?? "").trim() || null;
    setBusy(true);
    setError(null);
    try {
      onDone(await onSubmit({ name: text("name") ?? "", kind, physical_name: text("physical_name"), description: text("description") }));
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
      <TextField label="Name" name="name" required maxLength={128} defaultValue={dataset?.name} hint="Unique within this system. Not case-sensitive." autoComplete="off" />
      <SelectField label="Kind" name="kind" required value={kind} onChange={(e) => setKind(e.target.value as DatasetKind)}>
        {DATASET_KINDS.map((k) => (
          <option key={k} value={k}>
            {DATASET_KIND_LABEL[k]}
          </option>
        ))}
      </SelectField>
      <TextField
        label="Physical name"
        name="physical_name"
        maxLength={512}
        defaultValue={dataset?.physical_name ?? ""}
        placeholder={`e.g. ${PHYSICAL_HINT[kind]}`}
        hint="What the system calls it: table name, endpoint, route, file pattern or topic."
        autoComplete="off"
        spellCheck={false}
      />
      <TextArea label="Description" name="description" maxLength={4000} defaultValue={dataset?.description ?? ""} />
      <div className="actions">
        <button type="submit" className="btn btn--primary" disabled={busy}>
          {busy ? busyLabel : submitLabel}
        </button>
      </div>
    </form>
  );
}

function DatasetDetails({ dataset }: { dataset: Dataset }) {
  return (
    <div className="stack">
      <dl className="audit">
        <div>
          <dt>Kind</dt>
          <dd>
            <DatasetKindBadge kind={dataset.kind} />
          </dd>
        </div>
        <div>
          <dt>Physical name</dt>
          <dd>{dataset.physical_name ? <code>{dataset.physical_name}</code> : "Not set"}</dd>
        </div>
        <div>
          <dt>Description</dt>
          <dd>{dataset.description ?? "None"}</dd>
        </div>
      </dl>
      <AuditStamp audit={dataset.audit} />
    </div>
  );
}
