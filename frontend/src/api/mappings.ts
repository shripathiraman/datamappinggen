import { api } from "./client";
import type { AuditInfo, FlowNode } from "./types";

/** US-401: a field of a hop's source or target dataset. */
export interface HopField {
  id: string;
  parent_field_id: string | null;
  name: string;
  path: string;
  is_array: boolean;
  data_type: string;
  length: number | null;
}

export type TransformType = "direct" | "concat" | "lookup" | "constant" | "expression";

export interface Mapping {
  id: string;
  target_field_id: string;
  /** In the order they were picked. */
  source_field_ids: string[];
  transform_type: TransformType;
  rule: string | null;
  audit: AuditInfo;
}

/** One hop (node N → node N+1): both datasets' fields and the hop's mappings. */
export interface Hop {
  flow_id: string;
  source_node: FlowNode;
  target_node: FlowNode;
  source_fields: HopField[];
  target_fields: HopField[];
  mappings: Mapping[];
}

export interface MappingRow {
  target_field_id: string;
  /** Empty removes the row's mapping. */
  source_field_ids: string[];
}

const hopPath = (flowId: string, sourceId: string, targetId: string) => `/flows/${flowId}/hops/${sourceId}/${targetId}`;

export const hopApi = {
  get: (flowId: string, sourceId: string, targetId: string) => api<Hop>(hopPath(flowId, sourceId, targetId)),
  save: (flowId: string, sourceId: string, targetId: string, rows: MappingRow[]) =>
    api<Hop>(`${hopPath(flowId, sourceId, targetId)}/mappings`, { method: "PUT", body: { rows } }),
};

/**
 * Turns one pasted cell into source fields. A cell names one field by path (`order.email`),
 * or by name when only one source field has it; several fields are separated by `,` `;` or `+`.
 * Matching ignores case when it is unambiguous.
 */
export function resolveSources(cell: string, fields: HopField[]): { ids: string[]; unknown: string[] } {
  const byExact = new Map(fields.map((f) => [f.path, f]));
  const one = (token: string): HopField | undefined => {
    const exact = byExact.get(token);
    if (exact) return exact;
    const lower = token.toLowerCase();
    const byPath = fields.filter((f) => f.path.toLowerCase() === lower);
    if (byPath.length === 1) return byPath[0];
    const byName = fields.filter((f) => f.name.toLowerCase() === lower);
    return byName.length === 1 ? byName[0] : undefined;
  };
  const whole = one(cell);
  if (whole) return { ids: [whole.id], unknown: [] };
  const ids: string[] = [];
  const unknown: string[] = [];
  for (const token of cell.split(/\s*[,;+]\s*/).filter(Boolean)) {
    const f = one(token);
    if (f) ids.push(f.id);
    else unknown.push(token);
  }
  return { ids: [...new Set(ids)], unknown };
}

/** Splits clipboard text from Excel into the first column's cells, one per line. */
export function pastedCells(text: string): string[] {
  const lines = text.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");
  return lines.map((line) => (line.split("\t")[0] ?? "").trim());
}
