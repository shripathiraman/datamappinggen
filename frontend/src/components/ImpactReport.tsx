import { ArrowRight, Download, ExternalLink } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { errorText } from "../api/client";
import { fetchImpactReport, impactXlsxUrl, type ImpactKind } from "../api/impact";
import type { ImpactReport as ImpactReportData } from "../api/types";
import { flowUrl, mappingUrl } from "../routes";

const KIND_LABEL: Record<ImpactKind, string> = {
  field: "Field",
  dataset: "Dataset",
  flow: "Flow",
};

function formatSubjectTitle(data: ImpactReportData): string {
  if (data.subject_kind === "field") {
    return [data.system_name, data.dataset_name, data.subject_name].filter(Boolean).join(" › ");
  }
  if (data.subject_kind === "dataset") {
    return [data.system_name, data.subject_name].filter(Boolean).join(" › ");
  }
  return data.subject_name;
}

/**
 * US-703: Impact report for a field or dataset, with .xlsx export.
 */
export function ImpactReport({
  kind,
  id,
  showFullPageLink = false,
  showSubjectHeader = false,
  onLoaded,
}: {
  kind: ImpactKind;
  id: string;
  showFullPageLink?: boolean;
  showSubjectHeader?: boolean;
  onLoaded?: (data: ImpactReportData) => void;
}) {
  const [state, setState] = useState<{ key: string; data: ImpactReportData | null; error: string | null }>({
    key: "",
    data: null,
    error: null,
  });
  const reqKey = `${kind}:${id}`;

  useEffect(() => {
    let current = true;
    fetchImpactReport(kind, id).then(
      (res) => {
        if (!current) return;
        setState({ key: reqKey, data: res, error: null });
        onLoaded?.(res);
      },
      (err: unknown) => current && setState({ key: reqKey, data: null, error: errorText(err) }),
    );
    return () => {
      current = false;
    };
  }, [kind, id, reqKey, onLoaded]);

  const data = state.key === reqKey ? state.data : null;
  const error = state.key === reqKey ? state.error : null;

  if (error) {
    return (
      <p className="alert alert--error" role="alert">
        {error}
      </p>
    );
  }
  if (!data) return <p className="muted">Loading impact report…</p>;

  const fullPagePath =
    kind === "field" ? `/fields/${id}/impact` : kind === "dataset" ? `/datasets/${id}/impact` : `/flows/${id}/impact`;

  return (
    <div className="stack">
      {showSubjectHeader && (
        <div className="impact__subject">
          <span className="badge">{KIND_LABEL[data.subject_kind]}</span>
          <h2 className="impact__subject-name">{formatSubjectTitle(data)}</h2>
        </div>
      )}
      <div className="impact__bar">
        <p className="impact__summary">
          <strong>{data.project_count}</strong> {data.project_count === 1 ? "project" : "projects"} ·{" "}
          <strong>{data.flow_count}</strong> {data.flow_count === 1 ? "flow" : "flows"} ·{" "}
          <strong>{data.mapping_count}</strong> {data.mapping_count === 1 ? "mapping" : "mappings"}
        </p>
        <div className="impact__actions">
          {showFullPageLink && (
            <Link to={fullPagePath} className="btn btn--secondary btn--sm">
              Open full report <ExternalLink aria-hidden size={14} />
            </Link>
          )}
          <a href={impactXlsxUrl(kind, id)} download className="btn btn--secondary btn--sm">
            <Download aria-hidden size={14} /> Export .xlsx
          </a>
        </div>
      </div>

      {data.rows.length === 0 ? (
        <p className="empty">
          {kind === "flow"
            ? "No external mappings reference the datasets in this flow yet."
            : `No mappings reference this ${kind} yet.`}
        </p>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <caption className="sr-only">Affected projects, flows, hops, mappings and transform rules</caption>
            <thead>
              <tr>
                <th scope="col">Project / Flow</th>
                <th scope="col">Hop</th>
                {(kind === "dataset" || kind === "flow") && <th scope="col">Field</th>}
                <th scope="col">Mapping</th>
                <th scope="col">Transform</th>
                <th scope="col">Notes</th>
                <th scope="col">
                  <span className="sr-only">Open</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r) => (
                <tr key={`${r.mapping_id}:${r.field_id}:${r.side}`}>
                  <td>
                    <div className="muted">{r.project_name}</div>
                    <Link className="table__link" to={flowUrl(r.flow_id)}>
                      {r.flow_name}
                    </Link>
                  </td>
                  <td>
                    <span className="hop-inline">
                      {r.source_node.name}
                      <ArrowRight aria-hidden size={14} />
                      {r.target_node.name}
                    </span>
                  </td>
                  {(kind === "dataset" || kind === "flow") && (
                    <td>
                      <code>{r.field_path}</code>{" "}
                      <span className="badge">{r.side}</span>
                    </td>
                  )}
                  <td>
                    <div>
                      <code>{r.source_paths.join(", ") || "—"}</code>
                      <ArrowRight aria-hidden size={12} />
                      <code>{r.target_path}</code>
                    </div>
                  </td>
                  <td>
                    <span className="badge">{r.transform_type}</span>
                    {r.rule && <code className="lineage__rule">{r.rule}</code>}
                  </td>
                  <td>
                    {r.open_question || r.note ? (
                      <div className="impact__notes">
                        {r.open_question && <span className="badge badge--warn">Open question</span>}
                        {r.note && <span className="impact__note">{r.note}</span>}
                      </div>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td className="table__action">
                    <Link
                      className="btn btn--secondary btn--sm"
                      to={mappingUrl(r.flow_id, r.target_node.id, r.mapping_id)}
                    >
                      Open mapping
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
