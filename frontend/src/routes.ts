/**
 * Links into flows and mappings. Mappings live on the flow page, one hop at a time (US-401).
 */
export const flowUrl = (flowId: string) => `/flows/${flowId}`;
/** US-401: the flow page with the hop that ends at `targetNodeId` open and the mapping highlighted. */
export const mappingUrl = (flowId: string, targetNodeId: string, mappingId: string) =>
  `/flows/${flowId}?hop=${encodeURIComponent(targetNodeId)}&mapping=${encodeURIComponent(mappingId)}`;
export const fieldLineageUrl = (fieldId: string) => `/fields/${fieldId}/lineage`;
