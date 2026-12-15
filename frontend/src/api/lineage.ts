import { api } from "./client";
import type { FieldLineage } from "./types";

export function fetchFieldLineage(fieldId: string): Promise<FieldLineage> {
  return api<FieldLineage>(`/fields/${fieldId}/lineage`);
}
