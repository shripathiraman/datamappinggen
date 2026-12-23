/**
 * Links into flows, mappings, and projects. Mappings live on the flow page, one hop at a time (US-401).
 */

/** Restrict return URLs to internal app routes (starts with a single `/`). */
export function safeImpactReturnUrl(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\")) return null;
  return raw;
}

/** Append `?from=<returnUrl>` (or `&from=`) when a valid internal return URL is provided. */
export function withImpactOrigin(path: string, fromUrl?: string | null): string {
  const safe = safeImpactReturnUrl(fromUrl);
  if (!safe) return path;
  const sep = path.includes("?") ? "&" : "?";
  return `${path}${sep}from=${encodeURIComponent(safe)}`;
}

export const projectUrl = (projectId: string, fromUrl?: string | null) =>
  withImpactOrigin(`/projects/${projectId}`, fromUrl);

export const flowUrl = (flowId: string, fromUrl?: string | null) =>
  withImpactOrigin(`/flows/${flowId}`, fromUrl);

/** `&src=` names the hop's source node, so an N:1 hop (US-1601) opens the right branch. */
const srcParam = (sourceNodeId?: string | null) => (sourceNodeId ? `&src=${encodeURIComponent(sourceNodeId)}` : "");

export const hopUrl = (flowId: string, targetNodeId: string, fromUrl?: string | null, sourceNodeId?: string | null) =>
  withImpactOrigin(`/flows/${flowId}?hop=${encodeURIComponent(targetNodeId)}${srcParam(sourceNodeId)}`, fromUrl);

/** US-401: the flow page with the hop that ends at `targetNodeId` open and the mapping highlighted. */
export const mappingUrl = (
  flowId: string,
  targetNodeId: string,
  mappingId: string,
  fromUrl?: string | null,
  sourceNodeId?: string | null,
) =>
  withImpactOrigin(
    `/flows/${flowId}?hop=${encodeURIComponent(targetNodeId)}${srcParam(sourceNodeId)}&mapping=${encodeURIComponent(mappingId)}`,
    fromUrl,
  );

export const datasetUrl = (datasetId: string, fromUrl?: string | null) =>
  withImpactOrigin(`/datasets/${datasetId}`, fromUrl);

export const datasetImpactUrl = (datasetId: string) => `/datasets/${datasetId}/impact`;

export const datasetFieldUrl = (datasetId: string, fieldId: string, fromUrl?: string | null) =>
  withImpactOrigin(`/datasets/${datasetId}?field=${encodeURIComponent(fieldId)}`, fromUrl);

export const fieldLineageUrl = (fieldId: string) => `/fields/${fieldId}/lineage`;

/** US-2307: the Lineage page for all flows, a project or a flow. */
export const lineageUrl = (scope?: "project" | "flow", id?: string) => (scope && id ? `/lineage?${scope}=${id}` : "/lineage");

export const datasetLineageUrl = (datasetId: string) => `/datasets/${datasetId}/lineage`;

/** US-2310: a lineage address that reaches at most `depth` hops in each direction. */
export const withDepth = (url: string, depth?: string) => (depth ? `${url}${url.includes("?") ? "&" : "?"}depth=${depth}` : url);
