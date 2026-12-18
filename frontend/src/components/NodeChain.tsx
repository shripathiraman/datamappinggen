import { ArrowRight, Check, ChevronLeft, ChevronRight, Database, FileText, Monitor, Pencil, Trash2, Webhook, type LucideIcon } from "lucide-react";
import { hopComplete } from "../api/flows";
import type { FlowEdge, FlowHop, FlowNode, NodeType } from "../api/types";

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
  onDeleteEdge?: (edge: FlowEdge) => void;
  busy: boolean;
}

interface Hops {
  counts: FlowHop[];
  /** Target node id of the hop whose grid is open. */
  selected: string | undefined;
  /** Optional source node id when multiple incoming edges target the same node (N:1). */
  selectedSource?: string | undefined;
  onOpen: (targetNodeId: string, sourceNodeId?: string) => void;
}

function nodeShortLabel(n: FlowNode): string {
  return n.dataset ? `${n.dataset.system_name} › ${n.dataset.name}` : n.label || `${n.position}. ${n.node_type}`;
}

/** Group nodes into topological layers for branching DAG flows (US-1601). */
function dagLayers(nodes: FlowNode[], edges: FlowEdge[]): FlowNode[][] {
  const depth = new Map<string, number>(nodes.map((n) => [n.id, 0]));
  for (let pass = 0; pass < nodes.length; pass++) {
    let changed = false;
    for (const e of edges) {
      const sd = depth.get(e.source_node_id) ?? 0;
      const td = depth.get(e.target_node_id) ?? 0;
      if (sd + 1 > td) {
        depth.set(e.target_node_id, sd + 1);
        changed = true;
      }
    }
    if (!changed) break;
  }
  const maxDepth = Math.max(0, ...depth.values());
  const layers: FlowNode[][] = Array.from({ length: maxDepth + 1 }, () => []);
  for (const n of nodes) {
    layers[depth.get(n.id) ?? 0]!.push(n);
  }
  return layers.filter((l) => l.length > 0);
}

/**
 * US-302/303/304/1601: the flow's nodes, left to right in position order (MVP1 linear), or
 * layered DAG + directed edge hops when explicit edges exist (N:1 / 1:N).
 */
export function NodeChain({
  nodes,
  edges,
  edit,
  hops,
}: {
  nodes: FlowNode[];
  edges?: FlowEdge[];
  edit?: Edit;
  hops?: Hops;
}) {
  if (edges && edges.length > 0) {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const layers = dagLayers(nodes, edges);
    return (
      <div className="dag" aria-label="Branching flow topology">
        <div className="dag__layers">
          {layers.map((layer, li) => (
            <div key={li} className="dag__layer">
              {layer.map((n) => {
                const Icon = NODE_ICON[n.node_type];
                return (
                  <div key={n.id} className="chain__node">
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
                        <button
                          type="button"
                          className="btn btn--ghost btn--icon"
                          aria-label={`Edit node ${n.position}`}
                          onClick={() => edit.onEdit(n)}
                        >
                          <Pencil aria-hidden size={16} />
                        </button>
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
        <div className="dag__edges" role="list" aria-label="Flow connections">
          {edges.map((edge) => {
            const source = byId.get(edge.source_node_id);
            const target = byId.get(edge.target_node_id);
            if (!source || !target) return null;
            const count = hops?.counts.find(
              (h) => h.source_node_id === source.id && h.target_node_id === target.id,
            );
            const isSelected =
              hops?.selected === target.id &&
              (!hops.selectedSource || hops.selectedSource === source.id);
            return (
              <div key={edge.id} className="dag__edge" role="listitem">
                <span className="dag__edge-endpoints">
                  <span>{nodeShortLabel(source)}</span>
                  <ArrowRight aria-hidden size={14} />
                  <span>{nodeShortLabel(target)}</span>
                  {edge.edge_label && <span className="badge">{edge.edge_label}</span>}
                </span>
                {hops && (
                  <HopButton
                    source={source}
                    target={target}
                    count={count}
                    selected={isSelected}
                    onOpen={(tid) => hops.onOpen(tid, source.id)}
                  />
                )}
                {edit?.onDeleteEdge && (
                  <button
                    type="button"
                    className="btn btn--ghost btn--icon"
                    aria-label={`Remove connection ${nodeShortLabel(source)} to ${nodeShortLabel(target)}`}
                    disabled={edit.busy}
                    onClick={() => edit.onDeleteEdge!(edge)}
                  >
                    <Trash2 aria-hidden size={16} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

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
  if (hopComplete(count)) return { state: "done", label: "Complete" } as const;
  return { state: "partial", label: `${count.percent ?? 0}% complete` } as const;
}

/**
 * US-304/403: one hop of the diagram: done (mapped + not needed) / total leaf target fields, and a
 * button that opens its grid.
 */
function HopButton({ source, target, count, selected, onOpen }: HopProps) {
  const { state, label } = hopState(source, target, count);
  const done = count ? count.mapped + count.not_needed : 0;
  const total = count?.total ?? 0;
  const share = total === 0 ? 0 : Math.min(1, done / total);
  return (
    <button type="button" className="hop" data-state={state} aria-pressed={selected} onClick={() => onOpen(target.id)}>
      <span className="sr-only">
        Hop {source.position} to {target.position}:{" "}
      </span>
      <ArrowRight aria-hidden className="hop__arrow" size={20} />
      {state !== "unlinked" && (
        <span className="hop__count" title={count ? `${count.mapped} mapped, ${count.not_needed} not needed` : undefined}>
          {done} / {total}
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
