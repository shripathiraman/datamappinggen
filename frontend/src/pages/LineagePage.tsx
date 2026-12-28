import { Cable, Download, Table2, Waypoints } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { errorText, isMissing } from "../api/client";
import { fetchDatasetLineage, fetchFieldLineage, fetchLineageGraph } from "../api/lineage";
import type { DatasetLineage, FieldLineage, LineageGraph } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { BackToCatalogue, useCatalogueOrigin } from "../components/Catalogue";
import { ConnectDatasets } from "../components/ConnectDatasets";
import { Dialog } from "../components/Dialog";
import { IfInProject } from "../components/Empty";
import { CycleNotice, LineageTable, LineageTables } from "../components/FieldLineage";
import type { Layers, LineageDiagram as Diagram } from "../components/LineageDiagram";
import { LineageStage } from "../components/LineageStage";
import { LineageScope, type ScopeOption } from "../components/LineageScope";
import { datasetLineageUrl, fieldLineageUrl, lineageUrl } from "../routes";
import { MissingPage } from "./ForbiddenPage";
import { usePageTitle } from "../components/usePageTitle";

/** US-2306: its code is only fetched when a diagram opens. */
const LineageDiagram = lazy<typeof Diagram>(() =>
  import("../components/LineageDiagram").then(
    (m) => ({ default: m.LineageDiagram }),
    () => ({ default: DiagramFailed }),
  ),
);

function DiagramFailed() {
  return (
    <p className="alert alert--error" role="alert">
      The diagram could not be loaded. Reload the page, or use the Table view.
    </p>
  );
}

const VIEWS = [
  { value: "diagram", label: "Diagram", icon: Waypoints },
  { value: "table", label: "Table", icon: Table2 },
] as const;

const DEPTHS = ["1", "2", "3", "5"];

/** What the Scope list offers next to flows and projects: the datasets here, and the start's columns. */
function scopesOf(data: FieldLineage | DatasetLineage | LineageGraph): { datasets: ScopeOption[]; fields: ScopeOption[] } {
  const datasets = new Map(data.datasets.map((d) => [d.id, `${d.system_name} › ${d.name}`]));
  const start = "field" in data ? data.field.dataset_id : "dataset" in data ? data.dataset.id : null;
  const fields = new Map("field" in data ? [[data.field.id, data.field.path]] : []);
  for (const f of [...data.upstream, ...data.downstream].flatMap((e) => [e.source_field, e.target_field])) {
    if (f.dataset_id === start) fields.set(f.id, f.path);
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
  // Kept here, so that another scope or the Table view doesn't reset it.
  const [layers, setLayers] = useState<Layers>();
  const [full, setFull] = useState(false);
  return <Lineage key={fieldId ?? datasetId ?? whole?.flowId ?? whole?.projectId} fieldId={fieldId} datasetId={datasetId} {...whole} layers={layers} onLayers={setLayers} full={full} onFull={setFull} />;
}

function Lineage({
  fieldId,
  datasetId,
  flowId,
  projectId,
  layers,
  onLayers,
  full,
  onFull,
}: {
  fieldId?: string;
  datasetId?: string;
  flowId?: string | null;
  projectId?: string | null;
  layers?: Layers;
  onLayers: (layers: Layers) => void;
  full: boolean;
  onFull: (full: boolean) => void;
}) {
  const [loaded, setLoaded] = useState<{ data: FieldLineage | DatasetLineage | LineageGraph; depth?: string } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const shown = loaded?.data;
  const subject = shown && ("field" in shown ? shown.field.path : "dataset" in shown ? shown.dataset.name : null);
  usePageTitle(subject ? `Lineage: ${subject}` : "Lineage");
  const [params, setParams] = useSearchParams();
  // The diagram puts its own controls in the toolbar; the Table view has none.
  const [tools, setTools] = useState<HTMLElement | null>(null);
  // All flows and a project have no start to count from.
  const hasStart = Boolean(fieldId || datasetId || flowId);
  const view = params.get("view") === "table" ? "table" : "diagram";
  const depth = DEPTHS.find((d) => d === params.get("depth"));
  const fromCatalogue = useCatalogueOrigin();
  const originState = fromCatalogue ? { fromCatalogue } : undefined;

  const setParam = (name: string, value: string) =>
    setParams(
      (prev) => {
        if (value) prev.set(name, value);
        else prev.delete(name);
        return prev;
      },
      { replace: true, state: originState },
    );

  const { canWrite } = useAuth();
  const [connecting, setConnecting] = useState(false);
  const leaveFull = useCallback(() => onFull(false), [onFull]);

  useEffect(() => {
    let current = true;
    const scope = new URLSearchParams(flowId ? { flow_id: flowId } : projectId ? { project_id: projectId } : {});
    const lineage = fieldId ? fetchFieldLineage(fieldId, depth) : datasetId ? fetchDatasetLineage(datasetId, depth) : fetchLineageGraph(scope.toString(), depth);
    lineage.then(
      (data) => current && setLoaded({ data, depth }),
      (err: unknown) => current && setError(err),
    );
    return () => {
      current = false;
    };
  }, [fieldId, datasetId, flowId, projectId, depth]);

  if (isMissing(error)) return <MissingPage />;
  if (!loaded || error) {
    return (
      <div className="page">
        <BackToCatalogue />
        <h1>Lineage</h1>
        {error ? (
          <p className="alert alert--error" role="alert">
            {errorText(error)}
          </p>
        ) : (
          <p className="muted">Loading lineage…</p>
        )}
      </div>
    );
  }

  const { data } = loaded;
  const field = "field" in data ? data.field : null;
  const dataset = field
    ? { id: field.dataset_id, name: field.dataset_name, system_id: field.system_id, system_name: field.system_name }
    : "dataset" in data
      ? data.dataset
      : null;
  const graph = dataset ? null : data;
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
      <header className="page__head--row">
        <div className="page__head">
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
          <p className="page__lede">Where the data comes from and where it goes, across all flows.</p>
        </div>
        <div className="actions">
          {canWrite && (
            <button type="button" className="btn btn--secondary btn--sm" onClick={() => setConnecting(true)}>
              <Cable aria-hidden size={18} />
              Connect datasets
            </button>
          )}
          {steps > 0 && field && (
            <a href={`/api/fields/${field.id}/lineage.xlsx`} download className="btn btn--secondary btn--sm">
              <Download aria-hidden size={18} />
              Download Excel
            </a>
          )}
          {steps > 0 && (
            <div className="cat-segmented" role="group" aria-label="Lineage view">
              {VIEWS.map(({ value, label, icon: Icon }) => (
                <button
                  key={value}
                  type="button"
                  className={`cat-segmented__btn${view === value ? " is-active" : ""}`}
                  aria-pressed={view === value}
                  onClick={() => setParam("view", value === "table" ? value : "")}
                >
                  <Icon aria-hidden size={15} />
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>
      </header>
      <Dialog open={connecting} variant="drawer" title="Connect datasets" onClose={() => setConnecting(false)}>
        <ConnectDatasets projectId={projectId} />
      </Dialog>

      {data.has_cycles && <CycleNotice />}
      {"truncated" in data && data.truncated && (
        <p className="alert alert--warn" role="status">
          This lineage is too large to show in full. {graph ? `Only the first ${steps.toLocaleString()}` : `Only the ${steps.toLocaleString()} nearest`} steps are here. To see everything behind one field, open its
          lineage from the <Link to="/catalogue">Catalogue</Link>.
        </p>
      )}
      <LineageStage full={full} title={`Lineage${dataset ? `: ${field?.path ?? dataset.name}` : ""}`} onClose={leaveFull}>
        <div className="lin-toolbar">
          <LineageScope current={scopeUrl} depth={depth} {...scopesOf(data)} />
          <label className="lin-scope">
            Depth
            <select value={(hasStart && depth) || ""} disabled={!hasStart} onChange={(e) => setParam("depth", e.target.value)}>
              {DEPTHS.map((d) => (
                <option key={d} value={d}>
                  {d} {d === "1" ? "hop" : "hops"}
                </option>
              ))}
              <option value="">All hops</option>
            </select>
          </label>
          <div ref={setTools} className="lin-toolbar__diagram" />
        </div>
        <Suspense fallback={<p className="muted">Loading lineage…</p>}>
          {graph ? (
            graph.datasets.length === 0 ? (
              <div className="empty">
                <IfInProject>
                  {() => (
                    <p>
                      {flowId ? "This flow uses no dataset yet" : projectId ? "This project has no flows with a dataset yet" : "There are no flows with a dataset yet"}, so
                      there is no lineage to show. <Link to="/projects">Open Projects</Link>
                    </p>
                  )}
                </IfInProject>
              </div>
            ) : view === "table" && steps > 0 ? (
              <LineageTable edges={data.upstream} />
            ) : (
              <LineageDiagram key={loaded.depth} flowId={flowId ?? undefined} data={graph} layers={layers} onLayers={onLayers} tools={tools} full={full} onFull={onFull} />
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
            <LineageDiagram key={loaded.depth} startId={dataset!.id} data={data} layers={layers} onLayers={onLayers} tools={tools} full={full} onFull={onFull} />
          )}
        </Suspense>
      </LineageStage>
    </div>
  );
}
