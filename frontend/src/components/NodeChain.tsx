import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Check, Database, FileText, Monitor, Pencil, Webhook, type LucideIcon } from "lucide-react";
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
  /** US-2005: open the node's drawer (details and connections). */
  onOpen: (node: FlowNode, focus?: "connections") => void;
  /** Connect two nodes (drag on the diagram). */
  onConnect: (sourceNodeId: string, targetNodeId: string) => void;
  busy: boolean;
}

interface Hops {
  counts: FlowHop[];
  /** Target node id of the hop whose grid is open. */
  selected: string | undefined;
  /** Source node id of that hop (a target can have several sources). */
  selectedSource?: string | undefined;
  onOpen: (targetNodeId: string, sourceNodeId?: string) => void;
}

function nodeShortLabel(n: FlowNode): string {
  return n.dataset ? `${n.dataset.system_name} › ${n.dataset.name}` : n.label || n.node_type;
}

const CARD_W = 240;
const CARD_H = 72;
const COL_GAP = 170;
const ROW_GAP = 28;
const PAD = 8;
const DIP = 110;
const DIP_STEP = 70;
/** How close (px) to the diagram box's edge a drag starts scrolling it. */
const EDGE = 48;

/** Depth of each node (longest path from a start node). */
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
function layout(nodes: FlowNode[], edges: FlowEdge[], unconnectedIds: Set<string>): Layout {
  const depth = dagDepths(nodes, edges);
  const rows = new Map<number, number>();
  const pos = new Map<string, { x: number; y: number }>();
  let maxDepth = 0;
  let maxRows = 0;
  for (const n of nodes) {
    if (unconnectedIds.has(n.id)) continue;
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
  // No connected node at all: the tray starts at the top instead of above it.
  const graphH = maxRows > 0 ? PAD + maxRows * (CARD_H + ROW_GAP) - ROW_GAP + deepest * 0.75 + (skipped > 0 ? 24 : 0) + PAD : PAD;
  const unconnected = nodes.filter((n) => unconnectedIds.has(n.id));
  const trayY = graphH;
  unconnected.forEach((n, i) => pos.set(n.id, { x: PAD + 16 + i * (CARD_W + 16), y: trayY + 40 }));
  const width = Math.max(
    maxRows > 0 ? PAD * 2 + maxDepth * (CARD_W + COL_GAP) + CARD_W : 0,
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

interface Chip {
  edge: FlowEdge;
  source: FlowNode;
  target: FlowNode;
  x: number;
  y: number;
  /** Half the chip's height, for spacing. */
  half: number;
}

/**
 * Each wire's chip sits at the wire's middle. Wires that share a column gap (two sources into
 * one target, say) would put their chips on top of each other, so those are pushed apart.
 */
function placeChips(edges: FlowEdge[], byId: Map<string, FlowNode>, pos: Map<string, { x: number; y: number }>, dips: Map<string, number>): Chip[] {
  const chips: Chip[] = [];
  for (const e of edges) {
    const source = byId.get(e.source_node_id);
    const target = byId.get(e.target_node_id);
    const a = pos.get(e.source_node_id);
    const b = pos.get(e.target_node_id);
    if (!source || !target || !a || !b) continue;
    // A cubic's midpoint sits 3/4 of the way to its control points' bend.
    const dip = (dips.get(e.id) ?? 0) * 0.75;
    chips.push({ edge: e, source, target, x: (a.x + CARD_W + b.x) / 2, y: (a.y + b.y + CARD_H) / 2 + dip, half: e.edge_label ? 42 : 30 });
  }
  const byGap = new Map<number, Chip[]>();
  for (const c of chips) {
    const key = Math.round(c.x / 60);
    byGap.set(key, [...(byGap.get(key) ?? []), c]);
  }
  for (const group of byGap.values()) {
    group.sort((p, q) => p.y - q.y);
    for (let i = 1; i < group.length; i++) {
      const prev = group[i - 1]!;
      const c = group[i]!;
      const min = prev.y + prev.half + c.half + 6;
      if (c.y < min) c.y = min;
    }
  }
  return chips;
}

/** The node card under a viewport point, by its `data-node-id`. */
function nodeAt(clientX: number, clientY: number): string | null {
  const el = document.elementFromPoint(clientX, clientY);
  return el?.closest<HTMLElement>("[data-node-id]")?.dataset.nodeId ?? null;
}

/**
 * US-1601/2005: every flow as one diagram. Wires are drawn between node cards; each wire's chip
 * opens that hop's grid. Writers drag from a card's dot onto another card to connect them; a
 * card that would close a loop never lights up as a drop target.
 */
export function NodeChain({
  nodes,
  edges,
  unconnected: unconnectedIds,
  edit,
  hops,
  openNodeId,
}: {
  nodes: FlowNode[];
  edges: FlowEdge[];
  /** Nodes to show in the "Not connected" tray. */
  unconnected: Set<string>;
  edit?: Edit;
  hops?: Hops;
  /** The node whose drawer is open, so its card stays marked. */
  openNodeId?: string;
}) {
  const canvasRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  // Set when a drag ends, so the click that may follow it doesn't also open the drawer.
  const dragged = useRef(false);
  const { pos, dips, unconnected, trayY, width, height: graphHeight } = layout(nodes, edges, unconnectedIds);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const chips = placeChips(edges, byId, pos, dips);
  // Chips nudged apart may hang below the cards: the diagram grows to keep them inside.
  const height = Math.max(graphHeight, ...chips.map((c) => c.y + c.half + PAD));
  const pairs = edges.map((e) => [e.source_node_id, e.target_node_id] as [string, string]);

  function startDrag(from: string, ev: ReactPointerEvent<HTMLButtonElement>) {
    const canvas = canvasRef.current;
    if (!canvas || !edit || edit.busy || ev.button !== 0) return;
    ev.preventDefault();
    const start = { x: ev.clientX, y: ev.clientY };
    let moved = false;
    const at = (e: { clientX: number; clientY: number }): Drag => {
      const r = canvas.getBoundingClientRect();
      return { from, x: e.clientX - r.left, y: e.clientY - r.top, over: nodeAt(e.clientX, e.clientY) };
    };
    // Near an edge of the diagram's scroll box, keep scrolling so far-off cards can be reached
    // (a tablet shows only two or three cards at once).
    let last = start;
    let frame = 0;
    const edgeScroll = () => {
      const box = canvas.parentElement;
      if (box) {
        const r = box.getBoundingClientRect();
        const step = (d: number) => (d < EDGE ? Math.ceil(((EDGE - d) / EDGE) * 14) : 0);
        const dx = step(r.right - last.x) - step(last.x - r.left);
        const dy = step(r.bottom - last.y) - step(last.y - r.top);
        if (dx || dy) {
          box.scrollBy(dx, dy);
          setDrag(at({ clientX: last.x, clientY: last.y }));
        }
      }
      frame = requestAnimationFrame(edgeScroll);
    };
    const stop = () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", stop);
      setDrag(null);
    };
    const move = (e: PointerEvent) => {
      last = { x: e.clientX, y: e.clientY };
      // A few pixels of wobble on a click is not a drag.
      if (!moved && Math.hypot(e.clientX - start.x, e.clientY - start.y) < 4) return;
      if (!moved) frame = requestAnimationFrame(edgeScroll);
      moved = true;
      setDrag(at(e));
    };
    const up = (e: PointerEvent) => {
      stop();
      // A press without a drag is a click: the button's onClick opens the drawer.
      if (!moved) return;
      dragged.current = true;
      const to = nodeAt(e.clientX, e.clientY);
      if (to && to !== from && !pairs.some(([s, t]) => s === from && t === to) && !wouldLoop(pairs, from, to)) edit.onConnect(from, to);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", stop);
  }

  /** While dragging: why a card can't take the connection, or "ok" when it can. */
  function dropState(n: FlowNode): "source" | "exists" | "loop" | "ok" | null {
    if (!drag) return null;
    if (n.id === drag.from) return "source";
    if (pairs.some(([s, t]) => s === drag.from && t === n.id)) return "exists";
    if (wouldLoop(pairs, drag.from, n.id)) return "loop";
    return "ok";
  }
  const DROP_HINT = { source: "Connecting from here", exists: "Already connected", loop: "Can't connect: would loop back", ok: "Drop to connect" } as const;

  const dragFrom = drag ? pos.get(drag.from) : undefined;
  return (
    <div className="flow-canvas" aria-label="Flow diagram" role="group">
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

        <ol className="flow-canvas__nodes" aria-label="Nodes in order">
          {nodes.map((n) => {
            const p = pos.get(n.id)!;
            const Icon = NODE_ICON[n.node_type];
            const state = dropState(n);
            const isUnconnected = unconnectedIds.has(n.id);
            return (
              <li
                key={n.id}
                className="flow-card"
                data-node-id={n.id}
                data-drop={state ?? undefined}
                data-over={drag?.over === n.id && state === "ok" ? "true" : undefined}
                data-unconnected={isUnconnected ? "true" : undefined}
                data-open={openNodeId === n.id ? "true" : undefined}
                style={{ left: p.x, top: p.y, width: CARD_W, height: CARD_H }}
              >
                <div className="flow-card__body">
                  <span className="chain__type">
                    <span className="chain__pos">{n.position}</span>
                    <Icon aria-hidden size={16} />
                    {n.node_type}
                    {n.label && <span className="flow-card__label">{n.label}</span>}
                  </span>
                  {n.dataset ? (
                    <strong className="flow-card__name" title={`${n.dataset.system_name} › ${n.dataset.name}`}>
                      {n.dataset.name}
                    </strong>
                  ) : (
                    <span className="chain__dataset">No dataset yet</span>
                  )}
                  {state ? (
                    <span className="flow-card__hint">{DROP_HINT[state]}</span>
                  ) : (
                    n.dataset && <span className="flow-card__system">{n.dataset.system_name}</span>
                  )}
                </div>
                {edit && (
                  <span className="flow-card__tools">
                    <button
                      type="button"
                      className="btn btn--ghost btn--icon"
                      aria-label={`Edit node ${n.position}`}
                      title={`Edit node ${n.position}: details and connections`}
                      onClick={() => edit.onOpen(n)}
                    >
                      <Pencil aria-hidden size={16} />
                    </button>
                  </span>
                )}
                {edit && (
                  <button
                    type="button"
                    className="flow-card__handle"
                    aria-label={`Connect from node ${n.position}`}
                    title="Drag onto another node to connect, or click to pick one"
                    disabled={edit.busy}
                    onPointerDown={(ev) => {
                      dragged.current = false;
                      startDrag(n.id, ev);
                    }}
                    onClick={() => {
                      if (dragged.current) dragged.current = false;
                      else edit.onOpen(n, "connections");
                    }}
                  >
                    <span aria-hidden className="flow-card__dot" />
                  </button>
                )}
              </li>
            );
          })}
        </ol>

        {hops &&
          chips.map(({ edge: e, source, target, x, y }) => {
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
        Hop {source.position} to {target.position}: {nodeShortLabel(source)} to {nodeShortLabel(target)},{" "}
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

/** "What does this hop still need?" in words, so the state never rests on colour alone. */
function hopState(source: FlowNode, target: FlowNode, count: FlowHop | undefined) {
  if (!source.dataset || !target.dataset || !count || count.total === null) return { state: "unlinked", label: "Link datasets" } as const;
  if (count.total === 0) return { state: "empty", label: "No target fields" } as const;
  if (hopComplete(count)) return { state: "done", label: "Complete" } as const;
  return { state: "partial", label: `${count.percent ?? 0}% complete` } as const;
}
