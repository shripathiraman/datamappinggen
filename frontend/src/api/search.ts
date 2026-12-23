import { api } from "./client";
import { hopUrl, mappingUrl } from "../routes";
import type { GlobalSearchResult, MappingSearchHit } from "./types";

export function fetchGlobalSearch(q: string, limit: number): Promise<GlobalSearchResult> {
  const params = new URLSearchParams({ q, limit: String(limit) });
  return api<GlobalSearchResult>(`/search?${params.toString()}`);
}

export function totalSearchHits(r: GlobalSearchResult): number {
  return Object.values(r).reduce((n, group) => n + group.items.length, 0);
}

export const MAPPING_HIT_LABEL: Record<MappingSearchHit["kind"], string> = {
  rule: "Rule",
  note: "Note",
  question: "Question",
  filter: "Filter",
  join: "Join",
};

/** US-2205: the flow at the hit's hop, with its row selected when it is about one row. */
export const mappingHitUrl = (h: MappingSearchHit) =>
  h.mapping_id
    ? mappingUrl(h.flow_id, h.target_node_id, h.mapping_id, null, h.source_node_id)
    : hopUrl(h.flow_id, h.target_node_id, null, h.source_node_id);
