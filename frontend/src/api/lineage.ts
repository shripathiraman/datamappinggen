import { api } from "./client";
import type { DatasetLineage, FieldLineage, LineageGraph, LineageHopEdge } from "./types";

export function fetchFieldLineage(fieldId: string): Promise<FieldLineage> {
  return api<FieldLineage>(`/fields/${fieldId}/lineage`);
}

export function fetchDatasetLineage(datasetId: string): Promise<DatasetLineage> {
  return api<DatasetLineage>(`/datasets/${datasetId}/lineage`);
}

/** US-2307: `scope` is `project_id=…`, `flow_id=…` or empty for all flows. */
export async function fetchLineageGraph(scope: string): Promise<LineageGraph> {
  const { steps, ...graph } = await api<Omit<LineageGraph, "upstream" | "downstream"> & { steps: LineageHopEdge[] }>(
    `/lineage/graph?${scope}`,
  );
  return { ...graph, upstream: steps, downstream: [] };
}
