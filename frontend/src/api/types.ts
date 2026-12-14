export type Role = "admin" | "editor" | "viewer";

export interface Principal {
  id: string;
  username: string;
  display_name: string;
  role: Role;
}

export interface AuditActor {
  id: string;
  username: string;
}

export interface AuditInfo {
  created_at: string;
  created_by: AuditActor | null;
  updated_at: string;
  updated_by: AuditActor | null;
}

export interface User {
  id: string;
  username: string;
  display_name: string;
  role: Role;
  is_active: boolean;
  audit: AuditInfo;
}

export const ROLE_LABEL: Record<Role, string> = {
  admin: "Admin",
  editor: "Editor",
  viewer: "Viewer",
};

export const ROLE_HELP: Record<Role, string> = {
  admin: "Everything editors can do, plus managing users",
  editor: "Create and change systems, flows and mappings",
  viewer: "Browse, search, view lineage and export. No changes",
};

export type SystemKind = "application" | "database" | "dwh" | "api" | "file";

export const SYSTEM_KINDS: SystemKind[] = ["application", "database", "dwh", "api", "file"];

export const SYSTEM_KIND_LABEL: Record<SystemKind, string> = {
  application: "Application",
  database: "Database",
  dwh: "Data warehouse",
  api: "API",
  file: "File",
};

export interface System {
  id: string;
  name: string;
  kind: SystemKind;
  owner: string | null;
  description: string | null;
  audit: AuditInfo;
}

/** A flow that uses a catalogue entry; returned when a delete is blocked. */
export interface FlowRef {
  id: string;
  name: string;
  project_id: string;
  project_name: string;
}

export type DatasetKind = "table" | "view" | "api_endpoint" | "ui_screen" | "file" | "message";

export const DATASET_KINDS: DatasetKind[] = ["table", "view", "api_endpoint", "ui_screen", "file", "message"];

export const DATASET_KIND_LABEL: Record<DatasetKind, string> = {
  table: "Table",
  view: "View",
  api_endpoint: "API endpoint",
  ui_screen: "UI screen",
  file: "File",
  message: "Message",
};

/** A table, view, endpoint, screen, file or message of one system (US-202). */
export interface Dataset {
  id: string;
  system_id: string;
  name: string;
  kind: DatasetKind;
  physical_name: string | null;
  description: string | null;
  audit: AuditInfo;
}
