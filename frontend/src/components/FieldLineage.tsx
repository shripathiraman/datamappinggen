import { ArrowRight, ExternalLink, Repeat } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { errorText } from "../api/client";
import { fetchFieldLineage } from "../api/lineage";
import type { FieldLineage as FieldLineageData, LineageFieldRef, LineageHopEdge, LineageSteps } from "../api/types";
import { fieldLineageUrl, flowUrl, mappingUrl } from "../routes";

function FieldPathLink({ field }: { field: LineageFieldRef }) {
  return (
    <Link to={fieldLineageUrl(field.id)} className="lineage__field-link">
      {field.system_name} › {field.dataset_name} › <code>{field.path}</code>
    </Link>
  );
}

export function LineageTable({
  edges,
  direction,
}: {
  edges: LineageHopEdge[];
  /** Left out for whole flows (US-2307), where a step has no distance to a start. */
  direction?: "upstream" | "downstream";
}) {
  if (edges.length === 0) {
    return (
      <p className="empty">
        No {direction} mappings found.
      </p>
    );
  }
  return (
    <div className="table-wrap">
      <table className="table">
        <caption className="sr-only">
          {direction === undefined ? "Mapped columns" : direction === "upstream" ? "Upstream field lineage" : "Downstream field lineage"}
        </caption>
        <thead>
          <tr>
            <th scope="col">{direction ? "Hop" : <span className="sr-only">Cycle</span>}</th>
            <th scope="col">Source field</th>
            <th scope="col">Target field</th>
            <th scope="col">Flow</th>
            <th scope="col">Transform</th>
            <th scope="col">
              <span className="sr-only">Mapping</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {edges.map((e) => (
            <tr key={`${direction}:${e.hop}:${e.mapping_id}:${e.source_field.id}:${e.target_field.id}`}>
              <td>
                {direction && <span className="badge">Hop {e.hop}</span>}
                {e.is_cycle && (
                  <span className="badge lineage__cycle" title="Cycle detected; traversal stopped here">
                    <Repeat aria-hidden size={12} /> Cycle
                  </span>
                )}
              </td>
              <td>
                <FieldPathLink field={e.source_field} />
              </td>
              <td>
                <FieldPathLink field={e.target_field} />
              </td>
              <td>
                <div>
                  <span className="muted">{e.flow.project_name} › </span>
                  <Link className="table__link" to={flowUrl(e.flow.id)}>
                    {e.flow.name}
                  </Link>
                </div>
                <div className="hop muted">
                  {e.source_node.name}
                  <ArrowRight aria-hidden size={13} />
                  {e.target_node.name}
                </div>
              </td>
              <td>
                <span className="badge">{e.transform_type}</span>
                {e.rule && <code className="lineage__rule">{e.rule}</code>}
              </td>
              <td className="table__action">
                <Link
                  className="btn btn--secondary btn--sm"
                  to={mappingUrl(e.flow.id, e.target_node.id, e.mapping_id, null, e.source_node.id)}
                >
                  Open mapping
                </Link>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function LineageTables({ data, headingLevel: Heading = "h3" }: { data: LineageSteps; headingLevel?: "h2" | "h3" }) {
  return (
    <>
      <section className="stack stack--tight" aria-label="Upstream lineage">
        <Heading className="section-title">Upstream ({data.upstream.length})</Heading>
        <LineageTable edges={data.upstream} direction="upstream" />
      </section>

      <section className="stack stack--tight" aria-label="Downstream lineage">
        <Heading className="section-title">Downstream ({data.downstream.length})</Heading>
        <LineageTable edges={data.downstream} direction="downstream" />
      </section>
    </>
  );
}

export function CycleNotice() {
  return (
    <p className="alert alert--warn" role="status">
      Cycle detected — traversal stopped at visited fields and marked the cycle edge.
    </p>
  );
}

/**
 * US-702: Upstream and downstream hop-by-hop lineage across flows sharing catalogue fields.
 */
export function FieldLineage({
  fieldId,
  showFullPageLink = false,
}: {
  fieldId: string;
  showFullPageLink?: boolean;
}) {
  const [state, setState] = useState<{ id: string; data: FieldLineageData | null; error: string | null }>({
    id: "",
    data: null,
    error: null,
  });

  useEffect(() => {
    let current = true;
    fetchFieldLineage(fieldId).then(
      (res) => {
        if (!current) return;
        setState({ id: fieldId, data: res, error: null });
      },
      (err: unknown) => current && setState({ id: fieldId, data: null, error: errorText(err) }),
    );
    return () => {
      current = false;
    };
  }, [fieldId]);

  const data = state.id === fieldId ? state.data : null;
  const error = state.id === fieldId ? state.error : null;

  if (error) {
    return (
      <p className="alert alert--error" role="alert">
        {error}
      </p>
    );
  }
  if (!data) return <p className="muted">Loading lineage…</p>;

  return (
    <div className="stack">
      {showFullPageLink && (
        <div className="lineage__toolbar">
          <Link to={fieldLineageUrl(fieldId)} className="btn btn--secondary btn--sm">
            Open full lineage page <ExternalLink aria-hidden size={14} />
          </Link>
        </div>
      )}

      {data.has_cycles && <CycleNotice />}
      <LineageTables data={data} />
    </div>
  );
}
