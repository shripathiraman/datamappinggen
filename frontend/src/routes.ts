/**
 * Links into flows and mappings. The flow screens arrive in E3/E4; until then nothing can use a
 * field, so these links are never shown. Change the URLs here when those screens land.
 */
export const flowUrl = (flowId: string) => `/flows/${flowId}`;
export const mappingUrl = (flowId: string, mappingId: string) => `/flows/${flowId}/mappings/${mappingId}`;
