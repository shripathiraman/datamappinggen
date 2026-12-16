import { api } from "./client";
import type { Dataset } from "./types";

export interface DiscoveredTable {
  schema_name: string;
  name: string;
  kind: "table" | "view";
}

export interface DiscoveredSchema {
  schema_name: string;
  tables: DiscoveredTable[];
}

export interface TableRef {
  schema_name: string;
  name: string;
}

export interface DiscoverImportOut {
  datasets_created: number;
  datasets_updated: number;
  fields_created: number;
  fields_updated: number;
  fields_removed?: number;
  fields_flagged_missing?: number;
  datasets: Dataset[];
}

export interface DriftColumnAdded {
  name: string;
  data_type: string;
  length: number | null;
  precision: number | null;
  scale: number | null;
  nullable: boolean;
  is_key: boolean;
}

export interface DriftColumnRemoved {
  field_id: string;
  name: string;
  data_type: string;
  length: number | null;
  precision: number | null;
  scale: number | null;
  is_mapped: boolean;
}

export interface DriftColumnChanged {
  field_id: string;
  name: string;
  old_data_type: string;
  new_data_type: string;
  old_length: number | null;
  new_length: number | null;
  old_precision: number | null;
  new_precision: number | null;
  old_scale: number | null;
  new_scale: number | null;
  old_nullable: boolean;
  new_nullable: boolean;
  old_is_key: boolean;
  new_is_key: boolean;
}

export interface TableDriftOut {
  schema_name: string;
  name: string;
  kind: "table" | "view";
  dataset_id: string | null;
  is_new_dataset: boolean;
  added: DriftColumnAdded[];
  removed: DriftColumnRemoved[];
  changed: DriftColumnChanged[];
  unchanged_count: number;
}

export interface DiscoverPreviewOut {
  tables: TableDriftOut[];
}

export interface ConnectionTestOut {
  ok: boolean;
  error_kind: "auth" | "network" | "database_not_found" | "other" | null;
  message: string;
  can_write: boolean | null;
  warning: string | null;
}

export function testConnection(connectionId: string, password?: string): Promise<ConnectionTestOut> {
  return api<ConnectionTestOut>(`/connections/${connectionId}/test`, {
    method: "POST",
    body: password ? { password } : {},
  });
}

export function discoverTables(connectionId: string, password?: string): Promise<DiscoveredSchema[]> {
  return api<DiscoveredSchema[]>(`/connections/${connectionId}/discover/tables`, {
    method: "POST",
    body: password ? { password } : {},
  });
}

export function previewDiscoveredTables(
  connectionId: string,
  body: { password?: string; tables: TableRef[] },
): Promise<DiscoverPreviewOut> {
  return api<DiscoverPreviewOut>(`/connections/${connectionId}/discover/preview`, {
    method: "POST",
    body,
  });
}

export function importDiscoveredTables(
  connectionId: string,
  body: { password?: string; tables: TableRef[] },
): Promise<DiscoverImportOut> {
  return api<DiscoverImportOut>(`/connections/${connectionId}/discover/import`, {
    method: "POST",
    body,
  });
}
