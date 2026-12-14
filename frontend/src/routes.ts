/**
 * Links into flows and mappings. The flow page exists since US-302; mapping screens arrive in E4.
 */
export const flowUrl = (flowId: string) => `/flows/${flowId}`;
export const mappingUrl = (flowId: string, mappingId: string) => `/flows/${flowId}/mappings/${mappingId}`;
