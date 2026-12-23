import { useEffect, useState } from "react";
import { Link } from "react-router";
import { errorText } from "../api/client";
import { fetchFieldLineage } from "../api/lineage";
import type { LineageFieldRef, LineageHopEdge } from "../api/types";
import { flowUrl, mappingUrl } from "../routes";

export function FieldName({ field }: { field: LineageFieldRef }) {
  return (
    <>
      {field.system_name} › {field.dataset_name} › <code>{field.path}</code>
    </>
  );
}

/** US-2304: every mapping behind one line of the lineage diagram. All of them have the same target. */
export function LineageLineDetails({ steps }: { steps: LineageHopEdge[] }) {
  const target = steps[0]!.target_field;
  const [direct, setDirect] = useState<LineageHopEdge[]>([]);
  const [error, setError] = useState<string | null>(null);

  // The diagram knows only the sources on its own path. The target's lineage has them all.
  useEffect(() => {
    let current = true;
    fetchFieldLineage(target.id).then(
      (res) => current && setDirect(res.upstream.filter((e) => e.target_field.id === target.id)),
      (err: unknown) => current && setError(errorText(err)),
    );
    return () => {
      current = false;
    };
  }, [target.id]);

  return (
    <div className="stack">
      {error && (
        <p className="alert alert--error" role="alert">
          Other sources of the same mapping can't be shown. {error}
        </p>
      )}
      {steps.map((step) => {
        const all = direct.filter((e) => e.mapping_id === step.mapping_id);
        const sources = (all.length ? all : [step]).map((e) => e.source_field);
        return (
          <section key={step.mapping_id} className="stack stack--tight lin-mapping" aria-label={`Mapping in ${step.flow.name}`}>
            <dl className="cat-dl">
              <dt>{sources.length === 1 ? "Source" : "Sources"}</dt>
              <dd>
                {sources.map((s) => (
                  <div key={s.id}>
                    <FieldName field={s} />
                  </div>
                ))}
              </dd>
              <dt>Target</dt>
              <dd>
                <FieldName field={target} />
              </dd>
              <dt>Project</dt>
              <dd>{step.flow.project_name}</dd>
              <dt>Flow</dt>
              <dd>
                <Link to={flowUrl(step.flow.id)}>{step.flow.name}</Link>
              </dd>
              <dt>Hop</dt>
              <dd>
                {step.source_node.name} to {step.target_node.name}
              </dd>
              <dt>Transformation</dt>
              <dd>
                <span className="badge">{step.transform_type}</span>
              </dd>
              <dt>Rule</dt>
              <dd>{step.rule ? <code>{step.rule}</code> : "None"}</dd>
            </dl>
            <div className="actions">
              <Link
                className="btn btn--secondary btn--sm"
                to={mappingUrl(step.flow.id, step.target_node.id, step.mapping_id, null, step.source_node.id)}
              >
                Open mapping
              </Link>
            </div>
          </section>
        );
      })}
    </div>
  );
}
