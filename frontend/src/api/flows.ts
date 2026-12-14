import type { FlowNode, FlowTemplate } from "./types";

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
