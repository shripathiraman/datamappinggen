import { api } from "./client";
import type { DatasetLineage, FieldLineage } from "./types";

export function fetchFieldLineage(fieldId: string): Promise<FieldLineage> {
  return api<FieldLineage>(`/fields/${fieldId}/lineage`);
}

export function fetchDatasetLineage(datasetId: string): Promise<DatasetLineage> {
  return api<DatasetLineage>(`/datasets/${datasetId}/lineage`);
}
