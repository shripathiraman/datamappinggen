import { CircleHelp } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { errorText } from "../api/client";
import { hopApi, type OpenQuestion } from "../api/mappings";
import type { FlowNode } from "../api/types";
import { mappingUrl } from "../routes";
import { Dialog } from "./Dialog";

/**
 * Closing the drawer hands focus back to the badge; a question link should leave keyboard users
 * on the row it opened instead. The row may need a hop load first, so wait for it a little.
 */
function focusLandedRow(targetPath: string) {
  const selector = `.mapping-grid tr.is-highlighted[data-path="${CSS.escape(targetPath)}"]`;
  let frames = 0;
  const step = () => {
    const row = document.querySelector<HTMLElement>(selector);
    if (row) row.focus({ preventScroll: true });
    else if (++frames < 120) requestAnimationFrame(step);
    else document.getElementById("mappings-heading")?.focus();
  };
  requestAnimationFrame(step);
}

interface Props {
  flowId: string;
  nodes: FlowNode[];
  /** Changes whenever the flow's mappings may have changed (a grid save, a node change). */
  refresh: string;
}

/**
 * US-405: every mapping row of the flow flagged as an open question, across all hops. Each
 * one links to its row in the hop's grid.
 * US-2004: shown as a count badge in the flow header that opens the list in a drawer, so the
 * list never pushes the mapping grid down.
 */
export function OpenQuestions({ flowId, nodes, refresh }: Props) {
  const [items, setItems] = useState<OpenQuestion[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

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
  const count = items?.length ?? null;

  return (
    <>
      <button
        type="button"
        className="question-badge"
        data-count={count ?? undefined}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <CircleHelp aria-hidden size={14} />
        Open questions
        <span className="question-badge__count">{error !== null ? "!" : (count ?? "…")}</span>
      </button>
      <Dialog open={open} variant="drawer" title="Open questions" onClose={() => setOpen(false)}>
        <div className="stack stack--tight">
          {error && (
            <p className="alert alert--error" role="alert">
              {error}
            </p>
          )}
          {items && items.length === 0 && (
            <p className="muted">No open questions. Open a mapping row to ask a question and track it here.</p>
          )}
          {items && items.length > 0 && (
            <ul className="open-questions" aria-label="Open questions in this flow">
              {items.map((q) => (
                <li key={q.question_id ?? q.mapping_id} className="open-questions__item">
                  <span>
                    <CircleHelp aria-hidden size={14} />{" "}
                    <Link
                      to={mappingUrl(flowId, q.target_node_id, q.mapping_id, null, q.source_node_id)}
                      onClick={() => {
                        setOpen(false);
                        focusLandedRow(q.target_path);
                      }}
                    >
                      <code>{q.target_path}</code>
                    </Link>{" "}
                    <span className="muted">
                      {name(q.source_node_id)} to {name(q.target_node_id)}
                      {!q.mapped && " · not mapped yet"}
                      {q.asked_by ? ` · ${q.asked_by.username}` : ""}
                    </span>
                  </span>
                  {(q.text ?? q.note) && <p className="open-questions__note">{q.text ?? q.note}</p>}
                </li>
              ))}
            </ul>
          )}
        </div>
      </Dialog>
    </>
  );
}
