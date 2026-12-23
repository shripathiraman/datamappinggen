import { api } from "./client";
import { withDepth } from "../routes";
import type { MappingSuggestion } from "./mappings";
import type { DatasetLineage, FieldLineage, FlowRef, LineageGraph, LineageHopEdge } from "./types";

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

/** US-2208: the flows that connect two datasets already, and their columns alike by name. */
export interface DatasetConnection {
  flows: FlowRef[];
  suggestions: MappingSuggestion[];
}

export function fetchConnection(sourceId: string, targetId: string): Promise<DatasetConnection> {
  return api<DatasetConnection>(`/lineage/connection?source_dataset_id=${sourceId}&target_dataset_id=${targetId}`);
}
