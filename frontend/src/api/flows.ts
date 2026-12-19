import type { FlowEdge, FlowHop, FlowNode, FlowTemplate } from "./types";

/** "1. UI → API → DB inside one app", or "Blank" for a flow without a template. */
export const scenarioLabel = (scenario: number | null, templates: FlowTemplate[] | null) => {
  if (scenario === null) return "Blank";
  const t = templates?.find((x) => x.scenario === scenario);
  return t ? `${scenario}. ${t.name}` : `Scenario ${scenario}`;
};

/** US-1601: a branching flow's edges (possibly none), or undefined for a linear flow. */
export const flowEdges = (flow: { branching: boolean; edges: FlowEdge[] }): FlowEdge[] | undefined =>
  flow.branching ? flow.edges : undefined;

/** US-2005: id prefix of a linear flow's implicit connections (they have no row of their own). */
const CHAIN_EDGE = "chain:";

/** US-2005: true for a connection that only exists as two adjacent nodes of a linear flow. */
export const isChainEdge = (e: FlowEdge) => e.id.startsWith(CHAIN_EDGE);

/**
 * US-2005: every flow is drawn the same way, so the diagram always gets a list of connections:
 * a branching flow's edges, or a linear flow's adjacent node pairs as stand-in edges.
 */
export function diagramEdges(flow: { branching: boolean; edges: FlowEdge[]; nodes: FlowNode[] }): FlowEdge[] {
  if (flow.branching) return flow.edges;
  return flowHops(flow.nodes).map(([s, t]) => ({
    id: `${CHAIN_EDGE}${s.id}:${t.id}`,
    source_node_id: s.id,
    target_node_id: t.id,
    edge_label: null,
    condition_expr: null,
  }));
}

/** The flow's hops: a branching flow's edges (see {@link flowEdges}), else adjacent nodes in chain order. */
export function flowHops(nodes: FlowNode[], edges?: FlowEdge[]): [FlowNode, FlowNode][] {
  if (edges) {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const pairs: [FlowNode, FlowNode][] = [];
    for (const e of edges) {
      const s = byId.get(e.source_node_id);
      const t = byId.get(e.target_node_id);
      if (s && t) pairs.push([s, t]);
    }
    return pairs;
  }
  const pairs: [FlowNode, FlowNode][] = [];
  nodes.forEach((t, i) => {
    const s = nodes[i - 1];
    if (s) pairs.push([s, t]);
  });
  return pairs;
}

/** The hop named by `?hop=<target node id>` (and optional `&src=<source node id>`), else the first one. */
export function selectedHop(
  nodes: FlowNode[],
  hopParam: string | null,
  edges?: FlowEdge[],
  srcParam?: string | null,
): [FlowNode, FlowNode] | undefined {
  const hops = flowHops(nodes, edges);
  if (hopParam && srcParam) {
    const exact = hops.find(([s, t]) => s.id === srcParam && t.id === hopParam);
    if (exact) return exact;
  }
  return hops.find(([, t]) => t.id === hopParam) ?? hops[0];
}

/** US-403: the API's `completeness`: a whole percent rounded down, so 99.5% never shows as 100%. */
export const completeness = (done: number, total: number | null): number | null => (total ? Math.min(100, Math.floor((done * 100) / total)) : null);

/** US-403: a hop is complete when every leaf target field is mapped or marked "not needed". */
export const hopComplete = (h: FlowHop) => h.total !== null && h.total > 0 && h.mapped + h.not_needed >= h.total;

/** US-403 AC3: the hops still short of 100%, with their nodes, in chain/edge order. */
export function incompleteHops(nodes: FlowNode[], hops: FlowHop[], edges?: FlowEdge[]): { source: FlowNode; target: FlowNode; hop: FlowHop | undefined }[] {
  return flowHops(nodes, edges)
    .map(([source, target]) => ({ source, target, hop: hops.find((h) => h.source_node_id === source.id && h.target_node_id === target.id) }))
    .filter(({ hop }) => !hop || !hopComplete(hop));
}

/** US-1601: the flow's hops as [source id, target id] pairs (explicit edges or the linear chain). */
export const hopPairs = (nodes: FlowNode[], edges?: FlowEdge[]): [string, string][] =>
  flowHops(nodes, edges).map(([s, t]) => [s.id, t.id]);

/** US-1601: true when `from -> to` would close a loop over `pairs`. */
export function wouldLoop(pairs: [string, string][], from: string, to: string): boolean {
  if (from === to) return true;
  const seen = new Set<string>();
  const stack = [to];
  while (stack.length > 0) {
    const x = stack.pop()!;
    if (x === from) return true;
    if (seen.has(x)) continue;
    seen.add(x);
    for (const [s, t] of pairs) if (s === x) stack.push(t);
  }
  return false;
}

/**
 * US-1601/2005: nodes that no connection touches (they have no hops to map). A lone node isn't
 * flagged: there is nothing to connect it to yet.
 */
export function unconnectedNodes(nodes: FlowNode[], edges?: FlowEdge[]): FlowNode[] {
  if (!edges || nodes.length < 2) return [];
  const linked = new Set(edges.flatMap((e) => [e.source_node_id, e.target_node_id]));
  return nodes.filter((n) => !linked.has(n.id));
}

/**
 * US-2005: the nodes `from` may send data to: not itself, not one it already sends to, and never
 * one that would loop back. Loops are not offered at all, rather than offered and refused.
 */
export function connectableTargets(nodes: FlowNode[], pairs: [string, string][], from: string): FlowNode[] {
  return nodes.filter((n) => !pairs.some(([s, t]) => s === from && t === n.id) && !wouldLoop(pairs, from, n.id));
}
