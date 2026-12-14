import { ArrowRight, Check, ChevronLeft, ChevronRight, Database, FileText, Monitor, Pencil, Webhook, type LucideIcon } from "lucide-react";
import type { FlowHop, FlowNode, NodeType } from "../api/types";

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

interface Hops {
  counts: FlowHop[];
  /** Target node id of the hop whose grid is open. */
  selected: string | undefined;
  onOpen: (targetNodeId: string) => void;
}

/**
 * US-302/303/304: the flow's nodes, left to right in position order, with each hop's
 * "mapped / total target fields" between them; a hop opens its mapping grid.
 * Writers get edit and move buttons.
 */
export function NodeChain({ nodes, edit, hops }: { nodes: FlowNode[]; edit?: Edit; hops?: Hops }) {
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
            {i < nodes.length - 1 &&
              (hops ? (
                <HopButton
                  source={n}
                  target={nodes[i + 1]!}
                  count={hops.counts.find((h) => h.source_node_id === n.id && h.target_node_id === nodes[i + 1]!.id)}
                  selected={hops.selected === nodes[i + 1]!.id}
                  onOpen={hops.onOpen}
                />
              ) : (
                <ArrowRight aria-hidden className="chain__arrow" size={20} />
              ))}
          </li>
        );
      })}
    </ol>
  );
}

interface HopProps {
  source: FlowNode;
  target: FlowNode;
  count: FlowHop | undefined;
  selected: boolean;
  onOpen: (targetNodeId: string) => void;
}

/** "What does this hop still need?" in words, so the state never rests on colour alone. */
function hopState(source: FlowNode, target: FlowNode, count: FlowHop | undefined) {
  if (!source.dataset || !target.dataset || !count || count.total === null) return { state: "unlinked", label: "Link datasets" } as const;
  if (count.total === 0) return { state: "empty", label: "No target fields" } as const;
  if (count.mapped >= count.total) return { state: "done", label: "All mapped" } as const;
  return { state: "partial", label: "mapped" } as const;
}

/** US-304: one hop of the diagram: its completeness, and a button that opens its grid. */
function HopButton({ source, target, count, selected, onOpen }: HopProps) {
  const { state, label } = hopState(source, target, count);
  const mapped = count?.mapped ?? 0;
  const total = count?.total ?? 0;
  const share = total === 0 ? 0 : Math.min(1, mapped / total);
  return (
    <button type="button" className="hop" data-state={state} aria-pressed={selected} onClick={() => onOpen(target.id)}>
      <span className="sr-only">
        Hop {source.position} to {target.position}:{" "}
      </span>
      <ArrowRight aria-hidden className="hop__arrow" size={20} />
      {state !== "unlinked" && (
        <span className="hop__count">
          {mapped} / {total}
        </span>
      )}
      <span className="hop__label">
        {state === "done" && <Check aria-hidden size={14} />}
        {label}
      </span>
      {state !== "unlinked" && (
        <span className="hop__meter" aria-hidden>
          <span className="hop__fill" style={{ inlineSize: `${share * 100}%` }} />
        </span>
      )}
    </button>
  );
}
