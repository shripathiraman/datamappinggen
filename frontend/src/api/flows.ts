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

/** US-1601: nodes of a branching flow that no connection touches (they have no hops to map). */
export function unconnectedNodes(nodes: FlowNode[], edges?: FlowEdge[]): FlowNode[] {
  if (!edges) return [];
  const linked = new Set(edges.flatMap((e) => [e.source_node_id, e.target_node_id]));
  return nodes.filter((n) => !linked.has(n.id));
}
