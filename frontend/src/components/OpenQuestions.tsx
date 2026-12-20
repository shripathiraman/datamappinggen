import { CircleHelp } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { errorText } from "../api/client";
import { hopApi, type OpenQuestion } from "../api/mappings";
import { QUESTION_TARGET_LABELS, questionApi, type QuestionTarget } from "../api/questions";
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

interface HopOption {
  sourceNodeId: string;
  targetNodeId: string;
  label: string;
}

interface Props {
  flowId: string;
  nodes: FlowNode[];
  edges?: { source_node_id: string; target_node_id: string }[];
  canWrite?: boolean;
  /** Changes whenever the flow's mappings may have changed (a grid save, a node change). */
  refresh: string;
}

/**
 * US-405/US-2101/US-2102: every open question visible in the flow — mapping rows, hops, the
 * flow itself, and shared catalogue fields/datasets used by nodes in this flow.
 */
export function OpenQuestions({ flowId, nodes, edges = [], canWrite = false, refresh }: Props) {
  const [items, setItems] = useState<OpenQuestion[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [localRefresh, setLocalRefresh] = useState(0);
  const [scope, setScope] = useState("flow");
  const [newText, setNewText] = useState("");
  const [saving, setSaving] = useState(false);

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
  }, [flowId, refresh, localRefresh]);

  const byId = new Map(nodes.map((n) => [n.id, n]));
  const name = (id: string | null) => {
    if (!id) return "?";
    const n = byId.get(id);
    return n ? `${n.position}. ${n.dataset?.name ?? n.node_type}` : "?";
  };

  // Build adjacent hop options (explicit edges for branching flows, else linear chain order).
  const hopOptions: HopOption[] = [];
  if (edges.length > 0) {
    for (const e of edges) {
      hopOptions.push({
        sourceNodeId: e.source_node_id,
        targetNodeId: e.target_node_id,
        label: `${name(e.source_node_id)} to ${name(e.target_node_id)}`,
      });
    }
  } else {
    const ordered = [...nodes].sort((a, b) => a.position - b.position);
    for (let i = 0; i < ordered.length - 1; i++) {
      const s = ordered[i]!;
      const t = ordered[i + 1]!;
      hopOptions.push({
        sourceNodeId: s.id,
        targetNodeId: t.id,
        label: `${name(s.id)} to ${name(t.id)}`,
      });
    }
  }

  async function askScoped() {
    const trimmed = newText.trim();
    if (!trimmed) return;
    setSaving(true);
    setError(null);
    try {
      let target: QuestionTarget = { type: "flow", id: flowId };
      if (scope.startsWith("hop:")) {
        const [, srcId = "", tgtId = ""] = scope.split(":");
        target = { type: "hop", flowId, sourceNodeId: srcId, targetNodeId: tgtId };
      }
      await questionApi.create(target, trimmed);
      setNewText("");
      setLocalRefresh((n) => n + 1);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  }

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
          {canWrite && (
            <div
              className="stack stack--tight"
              style={{
                paddingBottom: "0.75rem",
                borderBottom: "1px solid var(--border)",
                marginBottom: "0.25rem",
              }}
            >
              <label htmlFor="flow-question-scope" className="muted" style={{ fontSize: "0.82rem" }}>
                Ask about this flow or a hop
              </label>
              <select
                id="flow-question-scope"
                aria-label="Question target"
                value={scope}
                onChange={(e) => setScope(e.target.value)}
              >
                <option value="flow">Whole flow</option>
                {hopOptions.map((h) => (
                  <option key={`${h.sourceNodeId}:${h.targetNodeId}`} value={`hop:${h.sourceNodeId}:${h.targetNodeId}`}>
                    Hop: {h.label}
                  </option>
                ))}
              </select>
              <textarea
                className="note-cell__input"
                rows={2}
                aria-label="Flow or hop question"
                placeholder="Ask a question about the selected scope…"
                maxLength={4000}
                value={newText}
                onChange={(e) => setNewText(e.target.value)}
              />
              <div style={{ display: "flex", justifyContent: "flex-end" }}>
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  disabled={saving || !newText.trim()}
                  onClick={() => void askScoped()}
                >
                  <CircleHelp aria-hidden size={14} />
                  Ask question
                </button>
              </div>
            </div>
          )}
          {items && items.length === 0 && (
            <p className="muted">No open questions. Open a mapping row, dataset or field to ask a question and track it here.</p>
          )}
          {items && items.length > 0 && (
            <ul className="open-questions" aria-label="Open questions in this flow">
              {items.map((q) => {
                const kind = q.target_type ?? "mapping";
                const key = q.question_id ?? q.mapping_id ?? `${kind}:${q.target_label}`;
                return (
                  <li key={key} className="open-questions__item">
                    <span>
                      <CircleHelp aria-hidden size={14} />{" "}
                      <span className="tag" style={{ marginRight: "0.35rem" }}>
                        {QUESTION_TARGET_LABELS[kind]}
                      </span>
                      {kind === "mapping" && q.mapping_id && q.source_node_id && q.target_node_id ? (
                        <>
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
                          </span>
                        </>
                      ) : kind === "field" && q.dataset_id && q.field_id ? (
                        <Link to={`/datasets/${q.dataset_id}?field=${q.field_id}`} onClick={() => setOpen(false)}>
                          <code>{q.target_label ?? q.target_path}</code>
                        </Link>
                      ) : kind === "dataset" && q.dataset_id ? (
                        <Link to={`/datasets/${q.dataset_id}`} onClick={() => setOpen(false)}>
                          <strong>{q.target_label}</strong>
                        </Link>
                      ) : (
                        <span className="muted">
                          {q.target_label ?? (kind === "hop" ? `${name(q.source_node_id)} to ${name(q.target_node_id)}` : "Flow")}
                        </span>
                      )}
                      {q.asked_by && <span className="muted"> · {q.asked_by.username}</span>}
                    </span>
                    {(q.text ?? q.note) && <p className="open-questions__note">{q.text ?? q.note}</p>}
                    {(q.question_id || q.owner_user || q.owner_text || q.due_date) && (
                      <div className="muted" style={{ fontSize: "0.78rem", display: "flex", gap: "0.6rem", flexWrap: "wrap", alignItems: "center" }}>
                        {q.overdue && (
                          <span className="tag" data-overdue="true" style={{ color: "var(--danger, #b42318)", borderColor: "var(--danger, #b42318)" }}>
                            Overdue
                          </span>
                        )}
                        {q.days_open !== undefined && <span>{q.days_open}d open</span>}
                        {(q.owner_user || q.owner_text) && (
                          <span>Owner: {q.owner_user?.username ?? q.owner_text}</span>
                        )}
                        {q.due_date && <span>Due: {q.due_date}</span>}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </Dialog>
    </>
  );
}
