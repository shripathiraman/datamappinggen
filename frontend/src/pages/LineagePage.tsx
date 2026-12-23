import { Download, Table2, Waypoints } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { errorText } from "../api/client";
import { fetchDatasetLineage, fetchFieldLineage, fetchLineageGraph } from "../api/lineage";
import type { DatasetLineage, FieldLineage, LineageGraph } from "../api/types";
import { BackToCatalogue, useCatalogueOrigin } from "../components/Catalogue";
import { CycleNotice, LineageTable, LineageTables } from "../components/FieldLineage";
import { LineageDiagram } from "../components/LineageDiagram";
import { LineageScope, type ScopeOption } from "../components/LineageScope";
import { datasetLineageUrl, fieldLineageUrl, lineageUrl } from "../routes";

const VIEWS = [
  { value: "diagram", label: "Diagram", icon: Waypoints },
  { value: "table", label: "Table", icon: Table2 },
] as const;

/** What the Scope list offers next to flows and projects: the datasets here, and the start's columns. */
function scopesOf(data: FieldLineage | DatasetLineage | LineageGraph): { datasets: ScopeOption[]; fields: ScopeOption[] } {
  const datasets = new Map<string, string>();
  const fields = new Map<string, string>();
  if ("hops" in data) {
    for (const d of data.datasets) datasets.set(d.id, `${d.system_name} › ${d.name}`);
  } else {
    const startId = "field" in data ? data.field.dataset_id : data.dataset.id;
    if ("field" in data) fields.set(data.field.id, data.field.path);
    else datasets.set(startId, `${data.dataset.system_name} › ${data.dataset.name}`);
    for (const f of [...("field" in data ? [data.field] : []), ...[...data.upstream, ...data.downstream].flatMap((e) => [e.source_field, e.target_field])]) {
      datasets.set(f.dataset_id, `${f.system_name} › ${f.dataset_name}`);
      if (f.dataset_id === startId) fields.set(f.id, f.path);
    }
  }
  const options = (names: Map<string, string>, url: (id: string) => string) =>
    [...names].map(([id, label]) => ({ url: url(id), label })).sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
  return { datasets: options(datasets, datasetLineageUrl), fields: options(fields, fieldLineageUrl) };
}

/**
 * US-702 and US-2302: the lineage of one field or of a whole dataset, as a diagram or as tables.
 * US-2307: without either, that of all flows, or of the project or flow in the address.
 */
export function LineagePage() {
  const { fieldId, datasetId } = useParams();
  const [params] = useSearchParams();
  const whole = fieldId || datasetId ? undefined : { flowId: params.get("flow"), projectId: params.get("project") };
  return <Lineage key={fieldId ?? datasetId ?? whole?.flowId ?? whole?.projectId} fieldId={fieldId} datasetId={datasetId} {...whole} />;
}

function Lineage({
  fieldId,
  datasetId,
  flowId,
  projectId,
}: {
  fieldId?: string;
  datasetId?: string;
  flowId?: string | null;
  projectId?: string | null;
}) {
  const [data, setData] = useState<FieldLineage | DatasetLineage | LineageGraph | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [params, setParams] = useSearchParams();
  const view = params.get("view") === "table" ? "table" : "diagram";
  const fromCatalogue = useCatalogueOrigin();
  const originState = fromCatalogue ? { fromCatalogue } : undefined;

  const showView = (value: string) =>
    setParams(
      (prev) => {
        if (value === "table") prev.set("view", value);
        else prev.delete("view");
        return prev;
      },
      { replace: true, state: originState },
    );

  useEffect(() => {
    let current = true;
    const scope = new URLSearchParams(flowId ? { flow_id: flowId } : projectId ? { project_id: projectId } : {});
    const lineage = fieldId ? fetchFieldLineage(fieldId) : datasetId ? fetchDatasetLineage(datasetId) : fetchLineageGraph(scope.toString());
    lineage.then(
      (res) => current && setData(res),
      (err: unknown) => current && setError(errorText(err)),
    );
    return () => {
      current = false;
    };
  }, [fieldId, datasetId, flowId, projectId]);

  if (!data) {
    return (
      <div className="page">
        <BackToCatalogue />
        <h1>Lineage</h1>
        {error ? (
          <p className="alert alert--error" role="alert">
            {error}
          </p>
        ) : (
          <p className="muted">Loading lineage…</p>
        )}
      </div>
    );
  }

  const graph = "hops" in data ? data : null;
  const field = "field" in data ? data.field : null;
  const dataset =
    "hops" in data
      ? null
      : "field" in data
      ? { id: data.field.dataset_id, name: data.field.dataset_name, system_id: data.field.system_id, system_name: data.field.system_name }
      : data.dataset;
  const steps = data.upstream.length + data.downstream.length;
  const datasetLink = field ? `/datasets/${field.dataset_id}?field=${field.id}` : `/datasets/${dataset?.id}`;
  const scopeUrl = field
    ? fieldLineageUrl(field.id)
    : dataset
      ? datasetLineageUrl(dataset.id)
      : flowId
        ? lineageUrl("flow", flowId)
        : lineageUrl("project", projectId ?? undefined);

  return (
    <div className="page page--wide">
      <BackToCatalogue />
      <header className="page__head">
        {dataset && (
          <nav aria-label="Breadcrumb" className="crumb">
            <Link to={`/systems/${dataset.system_id}`} state={originState}>{dataset.system_name}</Link>
            <span aria-hidden> › </span>
            <Link to={datasetLink} state={originState}>{dataset.name}</Link>
          </nav>
        )}
        <h1>
          Lineage{dataset && ": "}
          {field ? <code>{field.path}</code> : dataset?.name}
        </h1>
        <p className="page__lede">Where the data comes from and where it goes, across all flows.{flowId && " Dashed lines belong to other flows."}</p>
        <div className="section-head lin-bar">
          <LineageScope current={scopeUrl} {...scopesOf(data)} />
          {steps > 0 && (
            <div className="actions">
              {field && (
                <a href={`/api/fields/${field.id}/lineage.xlsx`} download className="btn btn--secondary btn--sm">
                  <Download aria-hidden size={18} />
                  Download Excel
                </a>
              )}
              <div className="cat-segmented" role="group" aria-label="Lineage view">
                {VIEWS.map(({ value, label, icon: Icon }) => (
                  <button
                    key={value}
                    type="button"
                    className={`cat-segmented__btn${view === value ? " is-active" : ""}`}
                    aria-pressed={view === value}
                    onClick={() => showView(value)}
                  >
                    <Icon aria-hidden size={15} />
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </header>

      {data.has_cycles && <CycleNotice />}
      {"truncated" in data && data.truncated && (
        <p className="alert alert--warn" role="status">
          This lineage is too large to show in full. {graph ? `Only the first ${steps.toLocaleString()}` : `Only the ${steps.toLocaleString()} nearest`} steps are here.
        </p>
      )}
      {graph ? (
        graph.datasets.length === 0 ? (
          <div className="empty">
            <p>
              {flowId ? "This flow uses no dataset yet" : projectId ? "This project has no flows with a dataset yet" : "There are no flows with a dataset yet"}, so
              there is no lineage to show. <Link to="/projects">Open Projects</Link>
            </p>
          </div>
        ) : view === "table" && steps > 0 ? (
          <LineageTable edges={data.upstream} />
        ) : (
          <LineageDiagram flowId={flowId ?? undefined} data={graph} />
        )
      ) : steps === 0 ? (
        <div className="empty">
          <p>
            No mappings use {field ? "this field" : "this dataset"} yet, so there is no lineage to show.{" "}
            <Link to={datasetLink} state={originState}>Open {dataset!.name}</Link>
          </p>
        </div>
      ) : view === "table" ? (
        <LineageTables data={data} headingLevel="h2" />
      ) : (
        <LineageDiagram startId={dataset!.id} data={data} />
      )}
    </div>
  );
}
