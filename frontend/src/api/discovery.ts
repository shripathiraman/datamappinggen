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
  datasets: Dataset[];
}

export function discoverTables(connectionId: string, password?: string): Promise<DiscoveredSchema[]> {
  return api<DiscoveredSchema[]>(`/connections/${connectionId}/discover/tables`, {
    method: "POST",
    body: password ? { password } : {},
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
