import fs from "node:fs";
import type { FullConfig } from "@playwright/test";
import { BASELINE_FILE, loginAdminContext, resolveBaseUrl, type BaselineIds } from "./cleanup";

/**
 * Remove projects, flows, mappings, connections, fields, datasets, and systems created during
 * the Playwright run, preserving anything that existed before globalSetup.
 */
export default async function globalTeardown(config: FullConfig) {
  if (!fs.existsSync(BASELINE_FILE)) return;
  let baseline: BaselineIds;
  try {
    baseline = JSON.parse(fs.readFileSync(BASELINE_FILE, "utf8")) as BaselineIds;
  } catch {
    return;
  } finally {
    fs.rmSync(BASELINE_FILE, { force: true });
  }

  const session = await loginAdminContext(resolveBaseUrl(config));
  if (!session) return;

  const headers = { "X-CSRF-Token": session.csrf };
  const keepProjects = new Set(baseline.projectIds);
  const keepSystems = new Set(baseline.systemIds);

  try {
    // 1. Delete new projects first (cascades flows, nodes, and mappings that would block system/dataset deletes).
    const projRes = await session.api.get("/api/projects");
    if (projRes.ok()) {
      const projects = (await projRes.json()) as Array<{ id: string }>;
      for (const p of projects) {
        if (!keepProjects.has(p.id)) {
          await session.api.delete(`/api/projects/${p.id}`, { headers });
        }
      }
    }

    // 2. Delete new systems bottom-up: connections & fields (deepest path first) -> datasets -> systems.
    const sysRes = await session.api.get("/api/systems");
    if (sysRes.ok()) {
      const systems = (await sysRes.json()) as Array<{ id: string }>;
      for (const s of systems) {
        if (keepSystems.has(s.id)) continue;

        const connRes = await session.api.get(`/api/systems/${s.id}/connections`);
        if (connRes.ok()) {
          const conns = (await connRes.json()) as Array<{ id: string }>;
          for (const c of conns) {
            await session.api.delete(`/api/connections/${c.id}`, { headers });
          }
        }

        const dsRes = await session.api.get(`/api/systems/${s.id}/datasets`);
        if (dsRes.ok()) {
          const datasets = (await dsRes.json()) as Array<{ id: string }>;
          for (const d of datasets) {
            const fieldsRes = await session.api.get(`/api/datasets/${d.id}/fields`);
            if (fieldsRes.ok()) {
              const fields = (await fieldsRes.json()) as Array<{ id: string; path: string }>;
              fields.sort((a, b) => b.path.length - a.path.length);
              for (const f of fields) {
                await session.api.delete(`/api/fields/${f.id}`, { headers });
              }
            }
            await session.api.delete(`/api/datasets/${d.id}`, { headers });
          }
        }

        await session.api.delete(`/api/systems/${s.id}`, { headers });
      }
    }
  } finally {
    await session.api.dispose();
  }
}
