import { Download, Table2, Waypoints } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { errorText } from "../api/client";
import { fetchDatasetLineage, fetchFieldLineage } from "../api/lineage";
import type { DatasetLineage, FieldLineage } from "../api/types";
import { BackToCatalogue, useCatalogueOrigin } from "../components/Catalogue";
import { CycleNotice, LineageTables } from "../components/FieldLineage";
import { LineageDiagram } from "../components/LineageDiagram";

const VIEWS = [
  { value: "diagram", label: "Diagram", icon: Waypoints },
  { value: "table", label: "Table", icon: Table2 },
] as const;

/** US-702 and US-2302: the lineage of one field or of a whole dataset, as a diagram or as tables. */
export function LineagePage() {
  const { fieldId, datasetId } = useParams();
  return <Lineage key={fieldId ?? datasetId} fieldId={fieldId} datasetId={datasetId} />;
}

function Lineage({ fieldId, datasetId }: { fieldId?: string; datasetId?: string }) {
  const [data, setData] = useState<FieldLineage | DatasetLineage | null>(null);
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
    (fieldId ? fetchFieldLineage(fieldId) : fetchDatasetLineage(datasetId!)).then(
      (res) => current && setData(res),
      (err: unknown) => current && setError(errorText(err)),
    );
    return () => {
      current = false;
    };
  }, [fieldId, datasetId]);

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

  const field = "field" in data ? data.field : null;
  const dataset =
    "field" in data
      ? { id: data.field.dataset_id, name: data.field.dataset_name, system_id: data.field.system_id, system_name: data.field.system_name }
      : data.dataset;
  const steps = data.upstream.length + data.downstream.length;
  const datasetLink = field ? `/datasets/${dataset.id}?field=${field.id}` : `/datasets/${dataset.id}`;

  return (
    <div className="page page--wide">
      <BackToCatalogue />
      <header className="page__head">
        <nav aria-label="Breadcrumb" className="crumb">
          <Link to={`/systems/${dataset.system_id}`} state={originState}>{dataset.system_name}</Link>
          <span aria-hidden> › </span>
          <Link to={datasetLink} state={originState}>{dataset.name}</Link>
        </nav>
        <h1>Lineage: {field ? <code>{field.path}</code> : dataset.name}</h1>
        <p className="page__lede">Where the data comes from and where it goes, across all flows.</p>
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
      </header>

      {data.has_cycles && <CycleNotice />}
      {"truncated" in data && data.truncated && (
        <p className="alert alert--warn" role="status">
          This lineage is too large to show in full. Only the {steps.toLocaleString()} nearest steps are here.
        </p>
      )}
      {steps === 0 ? (
        <div className="empty">
          <p>
            No mappings use {field ? "this field" : "this dataset"} yet, so there is no lineage to show.{" "}
            <Link to={datasetLink} state={originState}>Open {dataset.name}</Link>
          </p>
        </div>
      ) : view === "table" ? (
        <LineageTables data={data} headingLevel="h2" />
      ) : (
        <LineageDiagram startId={dataset.id} data={data} />
      )}
    </div>
  );
}
