import { api } from "./client";
import { withDepth } from "../routes";
import type { DatasetLineage, FieldLineage, LineageGraph, LineageHopEdge } from "./types";

export function fetchFieldLineage(fieldId: string, depth?: string): Promise<FieldLineage> {
  return api<FieldLineage>(withDepth(`/fields/${fieldId}/lineage`, depth));
}

export function fetchDatasetLineage(datasetId: string, depth?: string): Promise<DatasetLineage> {
  return api<DatasetLineage>(withDepth(`/datasets/${datasetId}/lineage`, depth));
}

/** US-2307: `scope` is `project_id=…`, `flow_id=…` or empty for all flows. */
export async function fetchLineageGraph(scope: string, depth?: string): Promise<LineageGraph> {
  const { steps, ...graph } = await api<Omit<LineageGraph, "upstream" | "downstream"> & { steps: LineageHopEdge[] }>(
    withDepth(`/lineage/graph?${scope}`, depth),
  );
  return { ...graph, upstream: steps, downstream: [] };
}
