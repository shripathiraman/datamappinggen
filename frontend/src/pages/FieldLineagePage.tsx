import { Download } from "lucide-react";
import { useCallback, useState } from "react";
import { Link, useParams } from "react-router";
import type { FieldLineage as FieldLineageData } from "../api/types";
import { BackToCatalogue, useCatalogueOrigin } from "../components/Catalogue";
import { FieldLineage } from "../components/FieldLineage";

/**
 * US-702: Dedicated page for a field's upstream and downstream lineage across flows.
 */
export function FieldLineagePage() {
  const { fieldId = "" } = useParams();
  const [data, setData] = useState<FieldLineageData | null>(null);
  const handleLoaded = useCallback((res: FieldLineageData) => setData(res), []);
  const fromCatalogue = useCatalogueOrigin();
  const originState = fromCatalogue ? { fromCatalogue } : undefined;

  return (
    <div className="page">
      <BackToCatalogue />
      <header className="page__head">
        {data ? (
          <>
            <nav aria-label="Breadcrumb" className="crumb">
              <Link to={`/systems/${data.field.system_id}`} state={originState}>{data.field.system_name}</Link>
              <span aria-hidden> › </span>
              <Link to={`/datasets/${data.field.dataset_id}?field=${data.field.id}`} state={originState}>
                {data.field.dataset_name}
              </Link>
            </nav>
            <h1>
              Lineage: <code>{data.field.path}</code>
            </h1>
            <p className="page__lede">
              Upstream sources and downstream targets across all flows sharing catalogue fields.
            </p>
            <div className="actions">
              <a href={`/api/fields/${data.field.id}/lineage.xlsx`} download className="btn btn--secondary btn--sm">
                <Download aria-hidden size={18} />
                Download Excel
              </a>
            </div>
          </>
        ) : (
          <h1>Field lineage</h1>
        )}
      </header>

      <FieldLineage key={fieldId} fieldId={fieldId} onLoaded={handleLoaded} />
    </div>
  );
}
