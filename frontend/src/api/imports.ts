/** E5 bulk import. US-501: the templates people fill in offline. */

export type TemplateKind = "fields" | "mappings";

export interface TemplateColumn {
  name: string;
  required: boolean;
  description: string;
  example: string;
  choices: string[];
}

export interface ImportTemplate {
  kind: TemplateKind;
  title: string;
  summary: string;
  xlsx_url: string;
  csv_url: string;
  columns: TemplateColumn[];
}

/** US-502: what the field import does (preview) or did (import) with one row. */
export type ImportRowStatus = "new" | "update" | "unchanged" | "error";

export interface FieldImportRow {
  row: number;
  system: string;
  dataset: string;
  path: string;
  status: ImportRowStatus;
  messages: string[];
  creates_system: boolean;
  creates_dataset: boolean;
  creates_parents: string[];
}

export interface FieldImportResult {
  committed: boolean;
  counts: Record<ImportRowStatus, number>;
  systems_created: string[];
  datasets_created: string[];
  rows: FieldImportRow[];
}

export const fieldImportUrl = (preview: boolean, createMissing: boolean) =>
  `/imports/fields${preview ? "/preview" : ""}?create_missing=${createMissing}`;

/** US-503: what the mapping import does (preview) or did (import) with one row. */
export type MappingImportStatus = "new" | "update" | "unchanged" | "skip" | "error";

export interface MappingImportRow {
  row: number;
  target_path: string;
  source_paths: string[];
  transform_type: string | null;
  status: MappingImportStatus;
  messages: string[];
  creates_target: boolean;
  creates_fields: string[];
}

export interface MappingImportResult {
  committed: boolean;
  counts: Record<MappingImportStatus, number>;
  fields_created: number;
  rows: MappingImportRow[];
}

export const mappingImportUrl = (flowId: string, sourceNodeId: string, targetNodeId: string, preview: boolean, createMissing: boolean) =>
  `/imports/flows/${flowId}/hops/${sourceNodeId}/${targetNodeId}/mappings${preview ? "/preview" : ""}?create_missing=${createMissing}`;

/**
 * US-504: imports run as background jobs on the server. Start one, then poll it: `total` is
 * null until the file is read, `processed` counts rows checked. When done, `result` is what the
 * preview or import returned and `error_report_url` (if rows were rejected) downloads them with
 * an `error` column.
 */
export type ImportJobStatus = "queued" | "running" | "done" | "failed";

export interface ImportJob<R> {
  id: string;
  kind: TemplateKind;
  preview: boolean;
  status: ImportJobStatus;
  processed: number;
  total: number | null;
  error: string | null;
  result: R | null;
  error_rows: number;
  error_report_url: string | null;
}

export const fieldImportJobUrl = (preview: boolean, createMissing: boolean) =>
  `/imports/jobs/fields?preview=${preview}&create_missing=${createMissing}`;

export const mappingImportJobUrl = (flowId: string, sourceNodeId: string, targetNodeId: string, preview: boolean, createMissing: boolean) =>
  `/imports/jobs/flows/${flowId}/hops/${sourceNodeId}/${targetNodeId}/mappings?preview=${preview}&create_missing=${createMissing}`;

export const importJobUrl = (id: string) => `/imports/jobs/${id}`;

/** A preview of a big file lists this many rows; the counts and the error report cover all. */
export const MAX_ROWS_SHOWN = 1000;
