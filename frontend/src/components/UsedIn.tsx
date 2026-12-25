import { ArrowRight } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { api, errorText } from "../api/client";
import { USAGE_SIDE_LABEL, type FieldUsage } from "../api/types";
import { flowUrl, mappingUrl } from "../routes";

/**
 * US-205 "Used in": every flow, node pair and mapping that uses a field, or (with `showField`)
 * any field of a dataset. Loads from `path` (`/fields/{id}/usage` or `/datasets/{id}/usage`).
 * Loads once per mount; give it a `key` if `path` can change under it.
 */
export function UsedIn({ path, noun, showField = false }: { path: string; noun: "field" | "dataset"; showField?: boolean }) {
  const [usages, setUsages] = useState<FieldUsage[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    api<FieldUsage[]>(path)
      .then((u) => current && setUsages(u))
      .catch((e) => current && setError(errorText(e)));
    return () => {
      current = false;
    };
  }, [path]);

  if (error) {
    return (
      <p className="alert alert--error" role="alert">
        {error}
      </p>
    );
  }
  if (usages === null) return <p className="muted">Loading…</p>;
  if (usages.length === 0) {
    return (
      <div className="empty">
        <p>No flow uses this {noun} yet. You can change it without breaking a mapping.</p>
      </div>
    );
  }
  // One mapping can use several fields of a dataset (or read one and write another): count it once.
  const mappings = new Set(usages.map((u) => u.mapping_id)).size;
  const flows = new Set(usages.map((u) => u.flow.id)).size;
  return (
    <div className="stack stack--tight">
      <p>
        Used by {mappings} {mappings === 1 ? "mapping" : "mappings"} in {flows} {flows === 1 ? "flow" : "flows"}. Check them before you change or delete this{" "}
        {noun}.
      </p>
      <div className="table-wrap">
        <table className="table">
          <caption className="sr-only">Mappings that use this {noun}</caption>
          <thead>
            <tr>
              <th scope="col">Flow</th>
              <th scope="col">Hop</th>
              {showField && <th scope="col">Field</th>}
              <th scope="col">Used as</th>
              <th scope="col">
                <span className="sr-only">Mapping</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {usages.map((u) => (
              <tr key={`${u.mapping_id}:${u.field_id}:${u.side}`}>
                <td>
                  <span className="muted">{u.flow.project_name} › </span>
                  <Link className="table__link" to={flowUrl(u.flow.id)}>
                    {u.flow.name}
                  </Link>
                </td>
                <td>
                  <span className="hop-inline">
                    {u.source_node.name}
                    <ArrowRight aria-hidden size={14} />
                    <span className="sr-only"> to </span>
                    {u.target_node.name}
                  </span>
                </td>
                {showField && (
                  <td>
                    <code>{u.field_path}</code>
                  </td>
                )}
                <td>{USAGE_SIDE_LABEL[u.side]}</td>
                <td className="table__action">
                  <Link
                    className="btn btn--secondary btn--sm"
                    to={mappingUrl(u.flow.id, u.target_node.id, u.mapping_id, null, u.source_node.id)}
                    aria-label={`Open mapping in ${u.flow.name}, ${u.source_node.name} to ${u.target_node.name}${showField ? `, ${u.field_path}` : ""}`}
                  >
                    Open mapping
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
