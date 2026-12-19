import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { ArrowRight, Check, ChevronLeft, ChevronRight, Database, FileText, Monitor, Pencil, Waypoints, Webhook, type LucideIcon } from "lucide-react";
import { hopComplete, wouldLoop } from "../api/flows";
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
  /** US-1601: connect two nodes (drag on the canvas). */
  onConnect?: (sourceNodeId: string, targetNodeId: string) => void;
  /** US-1601: open the node's "Sends data to" list. */
  onConnections?: (node: FlowNode) => void;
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

const CARD_W = 240;
const CARD_H = 92;
const COL_GAP = 170;
const ROW_GAP = 28;
const PAD = 16;
const DIP = 110;
const DIP_STEP = 70;

/** Depth of each node in a branching DAG flow (longest path from a start node), US-1601. */
function dagDepths(nodes: FlowNode[], edges: FlowEdge[]): Map<string, number> {
  const depth = new Map<string, number>(nodes.map((n) => [n.id, 0]));
  for (let pass = 0; pass < nodes.length; pass++) {
    let changed = false;
    for (const e of edges) {
      const sd = depth.get(e.source_node_id) ?? 0;
      if (sd + 1 > (depth.get(e.target_node_id) ?? 0)) {
        depth.set(e.target_node_id, sd + 1);
        changed = true;
      }
    }
    if (!changed) break;
  }
  return depth;
}

interface Layout {
  pos: Map<string, { x: number; y: number }>;
  /** Downward bend (px) of each wire that skips a column. */
  dips: Map<string, number>;
  unconnected: FlowNode[];
  trayY: number;
  width: number;
  height: number;
}

/** Columns by depth, nodes in position order inside each; unconnected nodes in a tray below. */
function layout(nodes: FlowNode[], edges: FlowEdge[]): Layout {
  const depth = dagDepths(nodes, edges);
  const linked = new Set(edges.flatMap((e) => [e.source_node_id, e.target_node_id]));
  const rows = new Map<number, number>();
  const pos = new Map<string, { x: number; y: number }>();
  let maxDepth = 0;
  let maxRows = 0;
  for (const n of nodes) {
    if (!linked.has(n.id)) continue;
    const d = depth.get(n.id) ?? 0;
    const r = rows.get(d) ?? 0;
    pos.set(n.id, { x: PAD + d * (CARD_W + COL_GAP), y: PAD + r * (CARD_H + ROW_GAP) });
    rows.set(d, r + 1);
    maxDepth = Math.max(maxDepth, d);
    maxRows = Math.max(maxRows, r + 1);
  }
  // Wires that skip a column bend below the cards, each a little deeper so they don't overlap.
  const dips = new Map<string, number>();
  let skipped = 0;
  for (const e of edges) {
    if ((depth.get(e.target_node_id) ?? 0) - (depth.get(e.source_node_id) ?? 0) > 1) dips.set(e.id, DIP + DIP_STEP * skipped++);
  }
  const deepest = skipped > 0 ? DIP + DIP_STEP * (skipped - 1) : 0;
  const graphH = PAD + maxRows * (CARD_H + ROW_GAP) - ROW_GAP + deepest * 0.75 + (skipped > 0 ? 24 : 0) + PAD;
  const unconnected = nodes.filter((n) => !linked.has(n.id));
  const trayY = graphH;
  unconnected.forEach((n, i) => pos.set(n.id, { x: PAD + 16 + i * (CARD_W + 16), y: trayY + 40 }));
  const width = Math.max(
    PAD * 2 + maxDepth * (CARD_W + COL_GAP) + CARD_W,
    PAD * 2 + 32 + unconnected.length * (CARD_W + 16),
  );
  const height = unconnected.length > 0 ? trayY + 40 + CARD_H + 16 + PAD : graphH;
  return { pos, dips, unconnected, trayY, width, height };
}

interface Drag {
  from: string;
  x: number;
  y: number;
  over: string | null;
}

/** The node card under a viewport point, by its `data-node-id`. */
function nodeAt(clientX: number, clientY: number): string | null {
  const el = document.elementFromPoint(clientX, clientY);
  return el?.closest<HTMLElement>("[data-node-id]")?.dataset.nodeId ?? null;
}

/**
 * US-1601: a branching flow as a canvas. Wires are drawn between node cards; each wire's chip
 * opens that hop's grid. Writers drag from a card's handle onto another card to connect them.
 */
function FlowCanvas({ nodes, edges, edit, hops }: { nodes: FlowNode[]; edges: FlowEdge[]; edit?: Edit; hops?: Hops }) {
  const canvasRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const { pos, dips, unconnected, trayY, width, height } = layout(nodes, edges);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const pairs = edges.map((e) => [e.source_node_id, e.target_node_id] as [string, string]);

  function startDrag(from: string, ev: ReactPointerEvent<HTMLButtonElement>) {
    const canvas = canvasRef.current;
    if (!canvas || !edit?.onConnect || edit.busy) return;
    ev.preventDefault();
    const at = (e: { clientX: number; clientY: number }): Drag => {
      const r = canvas.getBoundingClientRect();
      return { from, x: e.clientX - r.left, y: e.clientY - r.top, over: nodeAt(e.clientX, e.clientY) };
    };
    const move = (e: PointerEvent) => setDrag(at(e));
    const up = (e: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      setDrag(null);
      const to = nodeAt(e.clientX, e.clientY);
      if (to && to !== from) edit.onConnect?.(from, to);
    };
    const cancel = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      setDrag(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    setDrag(at(ev));
  }

  /** While dragging: why a card can't take the connection, or null when it can. */
  function dropState(n: FlowNode): "source" | "exists" | "loop" | "ok" | null {
    if (!drag) return null;
    if (n.id === drag.from) return "source";
    if (pairs.some(([s, t]) => s === drag.from && t === n.id)) return "exists";
    if (wouldLoop(pairs, drag.from, n.id)) return "loop";
    return "ok";
  }
  const DROP_HINT = { source: "Connecting from here", exists: "Already connected", loop: "Would loop back", ok: "Drop to connect" } as const;

  const dragFrom = drag ? pos.get(drag.from) : undefined;
  return (
    <div className="flow-canvas" aria-label="Branching flow diagram">
      <div ref={canvasRef} className="flow-canvas__plane" data-dragging={drag ? "true" : undefined} style={{ width, height }}>
        <svg className="flow-canvas__wires" width={width} height={height} aria-hidden>
          {edges.map((e) => {
            const a = pos.get(e.source_node_id);
            const b = pos.get(e.target_node_id);
            if (!a || !b) return null;
            const dip = dips.get(e.id) ?? 0;
            const sx = a.x + CARD_W;
            const sy = a.y + CARD_H / 2;
            const tx = b.x;
            const ty = b.y + CARD_H / 2;
            const selected = hops?.selected === e.target_node_id && (!hops.selectedSource || hops.selectedSource === e.source_node_id);
            return (
              <g key={e.id} className="flow-canvas__wire" data-selected={selected ? "true" : undefined}>
                <path d={`M${sx} ${sy} C${sx + 70} ${sy + dip} ${tx - 70} ${ty + dip} ${tx - 9} ${ty}`} fill="none" />
                <polygon points={`${tx - 10},${ty - 6} ${tx},${ty} ${tx - 10},${ty + 6}`} />
              </g>
            );
          })}
          {drag && dragFrom && (
            <path
              className="flow-canvas__ghost"
              d={`M${dragFrom.x + CARD_W - 22} ${dragFrom.y + CARD_H / 2} C${dragFrom.x + CARD_W + 60} ${dragFrom.y + CARD_H / 2} ${drag.x - 60} ${drag.y} ${drag.x} ${drag.y}`}
              fill="none"
            />
          )}
        </svg>

        {unconnected.length > 0 && (
          <div className="flow-canvas__tray" style={{ top: trayY, height: CARD_H + 56 }}>
            <span className="flow-canvas__tray-label">Not connected</span>
          </div>
        )}

        {nodes.map((n) => {
          const p = pos.get(n.id)!;
          const Icon = NODE_ICON[n.node_type];
          const state = dropState(n);
          const isUnconnected = unconnected.includes(n);
          return (
            <div
              key={n.id}
              className="flow-card"
              data-node-id={n.id}
              data-drop={state ?? undefined}
              data-over={drag?.over === n.id && state === "ok" ? "true" : undefined}
              data-unconnected={isUnconnected ? "true" : undefined}
              style={{ left: p.x, top: p.y, width: CARD_W, height: CARD_H }}
            >
              <div className="flow-card__body">
                <span className="chain__type">
                  <Icon aria-hidden size={16} />
                  {n.node_type}
                </span>
                {n.dataset ? (
                  <span className="flow-card__name" title={`${n.dataset.system_name} › ${n.dataset.name}`}>
                    <strong>{n.dataset.name}</strong>
                    <span className="flow-card__system">{n.dataset.system_name}</span>
                  </span>
                ) : (
                  <span className="chain__dataset">No dataset yet</span>
                )}
                <span className="flow-card__hint">
                  {state ? DROP_HINT[state] : isUnconnected ? "Not connected" : n.label}
                </span>
              </div>
              {edit && (
                <span className="flow-card__tools">
                  <button type="button" className="btn btn--ghost btn--icon" aria-label={`Edit node ${nodeShortLabel(n)}`} onClick={() => edit.onEdit(n)}>
                    <Pencil aria-hidden size={16} />
                  </button>
                  {edit.onConnections && (
                    <button
                      type="button"
                      className="btn btn--ghost btn--icon"
                      aria-label={`Connections of ${nodeShortLabel(n)}`}
                      onClick={() => edit.onConnections?.(n)}
                    >
                      <Waypoints aria-hidden size={16} />
                    </button>
                  )}
                </span>
              )}
              {edit?.onConnect && (
                <button
                  type="button"
                  className="flow-card__handle"
                  aria-label={`Drag to connect from ${nodeShortLabel(n)}`}
                  title="Drag onto another node to connect"
                  disabled={edit.busy}
                  onPointerDown={(ev) => startDrag(n.id, ev)}
                  onClick={() => edit.onConnections?.(n)}
                >
                  <span aria-hidden className="flow-card__dot" />
                </button>
              )}
            </div>
          );
        })}

        {hops &&
          edges.map((e) => {
            const source = byId.get(e.source_node_id);
            const target = byId.get(e.target_node_id);
            const a = pos.get(e.source_node_id);
            const b = pos.get(e.target_node_id);
            if (!source || !target || !a || !b) return null;
            // A cubic's midpoint sits 3/4 of the way to its control points' bend.
            const dip = (dips.get(e.id) ?? 0) * 0.75;
            const x = (a.x + CARD_W + b.x) / 2;
            const y = (a.y + b.y + CARD_H) / 2 + dip;
            const count = hops.counts.find((h) => h.source_node_id === source.id && h.target_node_id === target.id);
            const selected = hops.selected === target.id && (!hops.selectedSource || hops.selectedSource === source.id);
            return (
              <div key={e.id} className="flow-canvas__chip" style={{ left: x, top: y }}>
                <HopChip source={source} target={target} count={count} label={e.edge_label} selected={selected} onOpen={() => hops.onOpen(target.id, source.id)} />
              </div>
            );
          })}
      </div>
    </div>
  );
}

/** US-1601: a wire's compact hop button: done / total, its state in words, and its branch label. */
function HopChip({ source, target, count, label, selected, onOpen }: { source: FlowNode; target: FlowNode; count: FlowHop | undefined; label: string | null; selected: boolean; onOpen: () => void }) {
  const { state, label: stateLabel } = hopState(source, target, count);
  const done = count ? count.mapped + count.not_needed : 0;
  return (
    <button type="button" className="hop hop--chip" data-state={state} aria-pressed={selected} onClick={onOpen}>
      <span className="sr-only">
        Hop {nodeShortLabel(source)} to {nodeShortLabel(target)}:{" "}
      </span>
      {label && <span className="badge">{label}</span>}
      {state !== "unlinked" && (
        <span className="hop__count">
          {done} / {count?.total ?? 0}
        </span>
      )}
      <span className="hop__label">
        {state === "done" && <Check aria-hidden size={14} />}
        {stateLabel}
      </span>
    </button>
  );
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
  if (edges) return <FlowCanvas nodes={nodes} edges={edges} edit={edit} hops={hops} />;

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
                <span className="chain__label" title={`${n.dataset.system_name} › ${n.dataset.name}`}>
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
