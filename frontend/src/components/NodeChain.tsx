import { ArrowRight, Database, FileText, Monitor, Webhook, type LucideIcon } from "lucide-react";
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

/** US-302: the flow's nodes, left to right in position order. */
export function NodeChain({ nodes }: { nodes: FlowNode[] }) {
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
              <span className="chain__dataset">{n.label ?? (n.dataset_id ? "Linked dataset" : "No dataset yet")}</span>
            </div>
            {i < nodes.length - 1 && <ArrowRight aria-hidden className="chain__arrow" size={20} />}
          </li>
        );
      })}
    </ol>
  );
}
