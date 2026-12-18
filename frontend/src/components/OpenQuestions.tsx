import { CircleHelp } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { errorText } from "../api/client";
import { hopApi, type OpenQuestion } from "../api/mappings";
import type { FlowNode } from "../api/types";
import { mappingUrl } from "../routes";

interface Props {
  flowId: string;
  nodes: FlowNode[];
  /** Changes whenever the flow's mappings may have changed (a grid save, a node change). */
  refresh: string;
}

/**
 * US-405: every mapping row of the flow flagged as an open question, across all hops. Each
 * one links to its row in the hop's grid.
 */
export function OpenQuestions({ flowId, nodes, refresh }: Props) {
  const [items, setItems] = useState<OpenQuestion[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    hopApi.openQuestions(flowId).then(
      (q) => {
        if (!current) return;
        setItems(q);
        setError(null);
      },
      (e) => current && setError(errorText(e)),
    );
    return () => {
      current = false;
    };
  }, [flowId, refresh]);

  const byId = new Map(nodes.map((n) => [n.id, n]));
  const name = (id: string) => {
    const n = byId.get(id);
    return n ? `${n.position}. ${n.dataset?.name ?? n.node_type}` : "?";
  };

  return (
    <section aria-labelledby="open-questions-heading" className="stack stack--tight">
      <h2 id="open-questions-heading" className="section-title">
        Open questions
        {items && <span className="section-title__sub">{items.length}</span>}
      </h2>
      {error && (
        <p className="alert alert--error" role="alert">
          {error}
        </p>
      )}
      {items && items.length === 0 && <p className="muted">No open questions. Flag a mapping row with "Open question" to track it here.</p>}
      {items && items.length > 0 && (
        <ul className="open-questions" aria-label="Open questions in this flow">
          {items.map((q) => (
            <li key={q.mapping_id} className="open-questions__item">
              <span>
                <CircleHelp aria-hidden size={14} />{" "}
                <Link to={mappingUrl(flowId, q.target_node_id, q.mapping_id, null, q.source_node_id)}>
                  <code>{q.target_path}</code>
                </Link>{" "}
                <span className="muted">
                  {name(q.source_node_id)} to {name(q.target_node_id)}
                  {!q.mapped && " · not mapped yet"}
                </span>
              </span>
              {q.note && <p className="open-questions__note">{q.note}</p>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
