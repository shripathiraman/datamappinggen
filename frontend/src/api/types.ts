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
