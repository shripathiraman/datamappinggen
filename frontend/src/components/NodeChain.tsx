import { ArrowRight, ChevronLeft, ChevronRight, Database, FileText, Monitor, Pencil, Webhook, type LucideIcon } from "lucide-react";
import type { FlowNode, NodeType } from "../api/types";

const NODE_ICON: Record<NodeType, LucideIcon> = {
  UI: Monitor,
  API: Webhook,
  DB: Database,
  File: FileText,
};

/** Compact "UI → API → DB" line, used to preview a scenario template. */
export function ChainPreview({ types }: { types: NodeType[] }) {
  if (types.length === 0) return <span>No nodes</span>;
  return <span className="chain-preview">{types.join(" → ")}</span>;
}

interface Edit {
  onEdit: (node: FlowNode) => void;
  /** Move a node one step earlier (-1) or later (+1). */
  onMove: (node: FlowNode, by: -1 | 1) => void;
  busy: boolean;
}

/** US-302/303: the flow's nodes, left to right in position order; writers get edit and move buttons. */
export function NodeChain({ nodes, edit }: { nodes: FlowNode[]; edit?: Edit }) {
  return (
    <ol className="chain" aria-label="Nodes in order">
      {nodes.map((n, i) => {
        const Icon = NODE_ICON[n.node_type];
        return (
          <li key={n.id} className="chain__step">
            <div className="chain__node">
              <span className="chain__pos">{n.position}</span>
              <span className="chain__type">
                <Icon aria-hidden size={18} />
                {n.node_type}
              </span>
              {n.dataset ? (
                <span className="chain__label">
                  {n.dataset.system_name} › <strong>{n.dataset.name}</strong>
                </span>
              ) : (
                <span className="chain__dataset">No dataset yet</span>
              )}
              {n.label && <span className="chain__dataset">{n.label}</span>}
              {edit && (
                <span className="chain__tools">
                  <button type="button" className="btn btn--ghost btn--icon" aria-label={`Edit node ${n.position}`} onClick={() => edit.onEdit(n)}>
                    <Pencil aria-hidden size={16} />
                  </button>
                  <button
                    type="button"
                    className="btn btn--ghost btn--icon"
                    aria-label={`Move node ${n.position} earlier`}
                    disabled={edit.busy || i === 0}
                    onClick={() => edit.onMove(n, -1)}
                  >
                    <ChevronLeft aria-hidden size={16} />
                  </button>
                  <button
                    type="button"
                    className="btn btn--ghost btn--icon"
                    aria-label={`Move node ${n.position} later`}
                    disabled={edit.busy || i === nodes.length - 1}
                    onClick={() => edit.onMove(n, 1)}
                  >
                    <ChevronRight aria-hidden size={16} />
                  </button>
                </span>
              )}
            </div>
            {i < nodes.length - 1 && <ArrowRight aria-hidden className="chain__arrow" size={20} />}
          </li>
        );
      })}
    </ol>
  );
}
