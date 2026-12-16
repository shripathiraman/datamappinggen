import path from "node:path";
import { request, type APIRequestContext, type FullConfig } from "@playwright/test";

export const BASELINE_FILE = path.resolve(import.meta.dirname, "../test-results/.baseline-ids.json");

export interface BaselineIds {
  projectIds: string[];
  systemIds: string[];
}

export function resolveBaseUrl(config: FullConfig): string {
  return config.projects[0]?.use?.baseURL ?? process.env.BASE_URL ?? "http://localhost:8080";
}

export async function loginAdminContext(baseURL: string): Promise<{ api: APIRequestContext; csrf: string } | null> {
  const api = await request.newContext({ baseURL });
  const username = process.env.ADMIN_USERNAME ?? "admin";
  const password = process.env.ADMIN_PASSWORD ?? "admin-password-123";
  try {
    const res = await api.post("/api/auth/login", { data: { username, password } });
    if (!res.ok()) {
      await api.dispose();
      return null;
    }
    const state = await api.storageState();
    const csrf = state.cookies.find((c) => c.name === "dmg_csrf")?.value ?? "";
    return { api, csrf };
  } catch {
    await api.dispose();
    return null;
  }
}
