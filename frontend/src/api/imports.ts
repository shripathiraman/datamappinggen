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
