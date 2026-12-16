import fs from "node:fs";
import path from "node:path";
import type { FullConfig } from "@playwright/test";
import { BASELINE_FILE, loginAdminContext, resolveBaseUrl, type BaselineIds } from "./cleanup";

/**
 * Snapshot pre-existing project and system IDs before the E2E suite runs so globalTeardown
 * only deletes records created during the test run.
 */
export default async function globalSetup(config: FullConfig) {
  const session = await loginAdminContext(resolveBaseUrl(config));
  if (!session) return;

  try {
    const [projRes, sysRes] = await Promise.all([session.api.get("/api/projects"), session.api.get("/api/systems")]);
    if (!projRes.ok() || !sysRes.ok()) return;

    const projects = (await projRes.json()) as Array<{ id: string }>;
    const systems = (await sysRes.json()) as Array<{ id: string }>;
    const baseline: BaselineIds = {
      projectIds: projects.map((p) => p.id),
      systemIds: systems.map((s) => s.id),
    };
    fs.mkdirSync(path.dirname(BASELINE_FILE), { recursive: true });
    fs.writeFileSync(BASELINE_FILE, JSON.stringify(baseline), "utf8");
  } finally {
    await session.api.dispose();
  }
}
