import type { FlowHop, FlowNode, FlowTemplate } from "./types";

/** "1. UI → API → DB inside one app", or "Blank" for a flow without a template. */
export const scenarioLabel = (scenario: number | null, templates: FlowTemplate[] | null) => {
  if (scenario === null) return "Blank";
  const t = templates?.find((x) => x.scenario === scenario);
  return t ? `${scenario}. ${t.name}` : `Scenario ${scenario}`;
};

/** The flow's hops (node N → node N+1), in chain order. */
export function flowHops(nodes: FlowNode[]): [FlowNode, FlowNode][] {
  const pairs: [FlowNode, FlowNode][] = [];
  nodes.forEach((t, i) => {
    const s = nodes[i - 1];
    if (s) pairs.push([s, t]);
  });
  return pairs;
}

/** The hop named by `?hop=<target node id>`, else the first one. */
export function selectedHop(nodes: FlowNode[], hopParam: string | null): [FlowNode, FlowNode] | undefined {
  const hops = flowHops(nodes);
  return hops.find(([, t]) => t.id === hopParam) ?? hops[0];
}

/** US-403: the API's `completeness`: a whole percent rounded down, so 99.5% never shows as 100%. */
export const completeness = (done: number, total: number | null): number | null => (total ? Math.min(100, Math.floor((done * 100) / total)) : null);

/** US-403: a hop is complete when every leaf target field is mapped or marked "not needed". */
export const hopComplete = (h: FlowHop) => h.total !== null && h.total > 0 && h.mapped + h.not_needed >= h.total;

/** US-403 AC3: the hops still short of 100%, with their nodes, in chain order. */
export function incompleteHops(nodes: FlowNode[], hops: FlowHop[]): { source: FlowNode; target: FlowNode; hop: FlowHop | undefined }[] {
  return flowHops(nodes)
    .map(([source, target]) => ({ source, target, hop: hops.find((h) => h.source_node_id === source.id && h.target_node_id === target.id) }))
    .filter(({ hop }) => !hop || !hopComplete(hop));
}
