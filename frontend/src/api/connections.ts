import { api } from "./client";
import type { ConnectionEngine, DbConnection } from "./types";

export interface ConnectionCreateBody {
  system_id: string;
  name: string;
  engine: ConnectionEngine;
  host: string;
  port: number;
  database: string;
  username: string;
  password?: string | null;
  save_password: boolean;
}

export interface ConnectionUpdateBody {
  name?: string;
  engine?: ConnectionEngine;
  host?: string;
  port?: number;
  database?: string;
  username?: string;
  password?: string | null;
  save_password?: boolean;
}

export interface EngineOut {
  engine: ConnectionEngine;
  label: string;
  default_port: number;
  available: boolean;
  message: string | null;
}

export function listEngines(): Promise<EngineOut[]> {
  return api<EngineOut[]>("/connections/engines");
}

export function listConnections(systemId?: string): Promise<DbConnection[]> {
  const qs = systemId ? `?system_id=${encodeURIComponent(systemId)}` : "";
  return api<DbConnection[]>(`/connections${qs}`);
}

export function createConnection(body: ConnectionCreateBody): Promise<DbConnection> {
  return api<DbConnection>("/connections", { method: "POST", body });
}

export function updateConnection(id: string, body: ConnectionUpdateBody): Promise<DbConnection> {
  return api<DbConnection>(`/connections/${id}`, { method: "PATCH", body });
}
