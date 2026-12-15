import { api } from "./client";
import type { GlobalSearchResult } from "./types";

export function fetchGlobalSearch(q: string, limit: number): Promise<GlobalSearchResult> {
  const params = new URLSearchParams({ q, limit: String(limit) });
  return api<GlobalSearchResult>(`/search?${params.toString()}`);
}

export function totalSearchHits(r: GlobalSearchResult): number {
  return r.systems.items.length + r.datasets.items.length + r.fields.items.length + r.flows.items.length;
}
