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
