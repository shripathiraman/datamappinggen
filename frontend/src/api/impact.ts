import { api } from "./client";
import type { ImpactReport } from "./types";

export function fetchImpactReport(kind: "field" | "dataset", id: string): Promise<ImpactReport> {
  const base = kind === "field" ? "fields" : "datasets";
  return api<ImpactReport>(`/${base}/${id}/impact`);
}

export function impactXlsxUrl(kind: "field" | "dataset", id: string): string {
  const base = kind === "field" ? "fields" : "datasets";
  return `/api/${base}/${id}/impact.xlsx`;
}
