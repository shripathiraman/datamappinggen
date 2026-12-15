import { useCallback, useState } from "react";
import { Link, useParams } from "react-router";
import type { ImpactReport as ImpactReportData } from "../api/types";
import { ImpactReport } from "../components/ImpactReport";

/**
 * US-703: Dedicated impact report page for a field or dataset.
 */
export function ImpactReportPage({ kind }: { kind: "field" | "dataset" }) {
  const params = useParams();
  const id = (kind === "field" ? params.fieldId : params.datasetId) ?? "";
  const [data, setData] = useState<ImpactReportData | null>(null);
  const handleLoaded = useCallback((res: ImpactReportData) => setData(res), []);

  return (
    <div className="page">
      <header className="page__head">
        {data ? (
          <>
            <nav aria-label="Breadcrumb" className="crumb">
              <Link to={`/systems/${data.system_id}`}>{data.system_name}</Link>
              <span aria-hidden> › </span>
              <Link to={`/datasets/${data.dataset_id}`}>{data.dataset_name}</Link>
            </nav>
            <h1>
              Impact report: <code>{data.subject_name}</code>
            </h1>
            <p className="page__lede">
              Affected projects, flows, hops, mappings and transform rules for this {kind}.
            </p>
          </>
        ) : (
          <h1>Impact report</h1>
        )}
      </header>

      <ImpactReport key={`${kind}:${id}`} kind={kind} id={id} onLoaded={handleLoaded} />
    </div>
  );
}
