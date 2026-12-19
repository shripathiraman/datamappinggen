import { api, ApiError } from "./client";
import { diagramEdges, hopPairs, isChainEdge } from "./flows";
import type { Flow, FlowEdge, FlowNode, MappingDropDetail } from "./types";

/** US-303: node calls of the flow screen. */

/** A node call that may come back 409 "this deletes N mappings"; `confirm` repeats it with N. */
export type NodeCall = (confirm?: number) => Promise<Flow>;

export function mappingDrop(err: unknown): MappingDropDetail | null {
  if (!(err instanceof ApiError) || err.status !== 409) return null;
  const detail = (err.body as { detail?: unknown } | null)?.detail;
  if (detail && typeof detail === "object" && "mapping_count" in detail) return detail as MappingDropDetail;
  return null;
}

const withConfirm = (path: string, confirm?: number) =>
  confirm === undefined ? path : `${path}${path.includes("?") ? "&" : "?"}confirm=${confirm}`;

export const nodeApi = {
  add: (flowId: string, body: object): NodeCall => (c) => api<Flow>(withConfirm(`/flows/${flowId}/nodes`, c), { method: "POST", body }),
  update: (nodeId: string, body: object): NodeCall => (c) => api<Flow>(withConfirm(`/nodes/${nodeId}`, c), { method: "PATCH", body }),
  reorder: (flowId: string, nodeIds: string[]): NodeCall => (c) =>
    api<Flow>(withConfirm(`/flows/${flowId}/node-order`, c), { method: "PUT", body: { node_ids: nodeIds } }),
  /** US-2005: only the node's own connections go; its neighbours are never joined behind the user's back. */
  remove: (nodeId: string): NodeCall => (c) => api<Flow>(withConfirm(`/nodes/${nodeId}?detach=true`, c), { method: "DELETE" }),
};

type EdgeBody = { source_node_id: string; target_node_id: string; edge_label?: string | null };

/** US-1601: connection (edge) calls; removals may come back 409 like node calls. */
export const edgeApi = {
  add: (flowId: string, body: EdgeBody): NodeCall => () => api<Flow>(`/flows/${flowId}/edges`, { method: "POST", body }),
  remove: (flowId: string, edgeId: string): NodeCall => (c) =>
    api<Flow>(withConfirm(`/flows/${flowId}/edges/${edgeId}`, c), { method: "DELETE" }),
  replace: (flowId: string, edges: EdgeBody[]): NodeCall => (c) =>
    api<Flow>(withConfirm(`/flows/${flowId}/edges`, c), { method: "PUT", body: { edges } }),
  relabel: (flowId: string, edgeId: string, label: string | null): NodeCall => () =>
    api<Flow>(`/flows/${flowId}/edges/${edgeId}`, { method: "PATCH", body: { edge_label: label } }),
};

/**
 * US-2005: connection changes that work the same on every flow. A linear flow's connections
 * have no rows yet (see {@link diagramEdges}), so removing or labelling one rewrites the flow's
 * connections as explicit edges, keeping every other hop.
 */
export const connectionApi = {
  remove: (flow: Flow, edge: FlowEdge): NodeCall =>
    isChainEdge(edge)
      ? edgeApi.replace(
          flow.id,
          hopPairs(flow.nodes)
            .filter(([s, t]) => !(s === edge.source_node_id && t === edge.target_node_id))
            .map(([s, t]) => ({ source_node_id: s, target_node_id: t })),
        )
      : edgeApi.remove(flow.id, edge.id),
  relabel: (flow: Flow, edge: FlowEdge, label: string | null): NodeCall =>
    isChainEdge(edge)
      ? edgeApi.replace(
          flow.id,
          diagramEdges(flow).map((e) => ({
            source_node_id: e.source_node_id,
            target_node_id: e.target_node_id,
            edge_label: e.id === edge.id ? label : null,
          })),
        )
      : edgeApi.relabel(flow.id, edge.id, label),
};

/** "DB · Shop › orders", or just the type when the node has no dataset. */
export const nodeName = (n: FlowNode) => (n.dataset ? `${n.node_type} · ${n.dataset.system_name} › ${n.dataset.name}` : n.node_type);

