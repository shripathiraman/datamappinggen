import { api } from "./client";
import type { CatalogueField } from "./types";

export type SchemaSourceKind = "sample_json" | "openapi" | "json_schema";
export type BodyKind = "request" | "response";

export interface OpenApiBodyOption {
  id: string;
  kind: BodyKind;
  status_code: string | null;
  content_type: string;
  description: string | null;
}

export interface OpenApiOperationOption {
  method: string;
  path: string;
  operation_id: string | null;
  summary: string | null;
  bodies: OpenApiBodyOption[];
}

export interface SchemaInspectResponse {
  format: "openapi" | "json_schema";
  operations: OpenApiOperationOption[];
}

export interface SchemaImportRequest {
  kind: SchemaSourceKind;
  content: string;
  method?: string | null;
  operation_path?: string | null;
  body_kind?: BodyKind | null;
  status_code?: string | null;
  content_type?: string | null;
}

export interface SchemaFieldDiff {
  path: string;
  name: string;
  parent_path: string | null;
  is_array: boolean;
  data_type: string;
  nullable: boolean;
  description: string | null;
  example: string | null;
  changes: string[];
}

export interface SchemaPreviewResponse {
  counts: {
    new: number;
    changed: number;
    unchanged: number;
  };
  new: SchemaFieldDiff[];
  changed: SchemaFieldDiff[];
  unchanged: SchemaFieldDiff[];
  warnings: string[];
}

export interface SchemaApplyResponse {
  created: number;
  updated: number;
  unchanged: number;
  warnings: string[];
  fields: CatalogueField[];
}

export function inspectSchema(datasetId: string, content: string): Promise<SchemaInspectResponse> {
  return api<SchemaInspectResponse>(`/datasets/${datasetId}/schema/inspect`, {
    method: "POST",
    body: { content },
  });
}

export function previewSchema(datasetId: string, body: SchemaImportRequest): Promise<SchemaPreviewResponse> {
  return api<SchemaPreviewResponse>(`/datasets/${datasetId}/schema/preview`, {
    method: "POST",
    body,
  });
}

export function applySchema(datasetId: string, body: SchemaImportRequest): Promise<SchemaApplyResponse> {
  return api<SchemaApplyResponse>(`/datasets/${datasetId}/schema/apply`, {
    method: "POST",
    body,
  });
}
