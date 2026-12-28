import { useCallback, useState } from "react";
import { Link, useLocation, useParams, useSearchParams } from "react-router";
import type { ImpactKind } from "../api/impact";
import type { ImpactReport as ImpactReportData } from "../api/types";
import { BackToCatalogue, useCatalogueOrigin } from "../components/Catalogue";
import { ImpactReport } from "../components/ImpactReport";
import { datasetUrl, flowUrl, projectUrl } from "../routes";
import { MissingPage } from "./ForbiddenPage";
import { usePageTitle } from "../components/usePageTitle";

/**
 * US-703 / US-706: Dedicated impact report page for a field, dataset, or flow.
 */
export function ImpactReportPage({ kind }: { kind: ImpactKind }) {
  const params = useParams();
  const id = (kind === "field" ? params.fieldId : kind === "dataset" ? params.datasetId : params.flowId) ?? "";
  // Keyed so moving to another report starts from a clean slate, never showing the old one.
  return <Report key={`${kind}:${id}`} kind={kind} id={id} />;
}

function Report({ kind, id }: { kind: ImpactKind; id: string }) {
  const [data, setData] = useState<ImpactReportData | null>(null);
  usePageTitle(data ? `Impact report: ${data.subject_name}` : "Impact report");
  const handleLoaded = useCallback((res: ImpactReportData) => setData(res), []);
  const [missing, setMissing] = useState(false);
  const handleMissing = useCallback(() => setMissing(true), []);
  const fromCatalogue = useCatalogueOrigin();
  const originState = fromCatalogue ? { fromCatalogue } : undefined;
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const hubQs = new URLSearchParams({ kind, id });
  for (const key of ["side", "flow", "transform", "open"] as const) {
    const val = searchParams.get(key);
    if (val) hubQs.set(key, val);
  }
  const currentReportUrl = `${location.pathname}${location.search}`;

  if (missing) return <MissingPage />;

  return (
    <div className="page page--wide">
      <BackToCatalogue />
      {!fromCatalogue && (
        <div className="cat-back-bar">
          <Link to={`/impact?${hubQs.toString()}`} className="crumb__back">
            ← Impact hub
          </Link>
        </div>
      )}
      <header className="page__head">
        {data ? (
          <>
            <nav aria-label="Breadcrumb" className="crumb">
              {kind === "flow" ? (
                <>
                  <Link to="/projects">Projects</Link>
                  {data.project_id && data.project_name && (
                    <>
                      <span aria-hidden> › </span>
                      <Link to={projectUrl(data.project_id, currentReportUrl)}>{data.project_name}</Link>
                    </>
                  )}
                  <span aria-hidden> › </span>
                  <Link to={flowUrl(id, currentReportUrl)}>{data.subject_name}</Link>
                </>
              ) : (
                <>
                  <Link to={`/systems/${data.system_id}`} state={originState}>{data.system_name}</Link>
                  <span aria-hidden> › </span>
                  <Link to={datasetUrl(data.dataset_id ?? "", currentReportUrl)} state={originState}>{data.dataset_name}</Link>
                </>
              )}
            </nav>
            <h1>
              Impact report: <code>{data.subject_name}</code>
            </h1>
            <p className="page__lede">
              {kind === "flow"
                ? "External projects, flows, hops, mappings and transform rules sharing datasets with this flow."
                : `Affected projects, flows, hops, mappings and transform rules for this ${kind}.`}
            </p>
          </>
        ) : (
          <div className="stack stack--tight" aria-hidden="true">
            <div className="impact-skeleton__head" />
            <div className="impact-skeleton__lede" />
          </div>
        )}
      </header>

      <ImpactReport kind={kind} id={id} onLoaded={handleLoaded} onMissing={handleMissing} />
    </div>
  );
}
