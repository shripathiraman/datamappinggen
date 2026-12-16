import { api } from "./client";
import type { ImpactReport } from "./types";

export type ImpactKind = "field" | "dataset" | "flow";

function basePath(kind: ImpactKind): string {
  if (kind === "field") return "fields";
  if (kind === "dataset") return "datasets";
  return "flows";
}

export function fetchImpactReport(kind: ImpactKind, id: string): Promise<ImpactReport> {
  return api<ImpactReport>(`/${basePath(kind)}/${id}/impact`);
}

export function impactXlsxUrl(kind: ImpactKind, id: string): string {
  return `/api/${basePath(kind)}/${id}/impact.xlsx`;
}
