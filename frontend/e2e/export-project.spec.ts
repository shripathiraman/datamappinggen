import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { ADMIN, apiCall, signIn } from "./helpers";
import { readXlsx } from "./xlsx";

test("US-803: export a whole project to .xlsx with summary and one sheet per flow hop", async ({ page }) => {
  const tok = crypto.randomUUID().replaceAll("-", "").slice(0, 10);
  await signIn(page, ADMIN.username, ADMIN.password);

  const sys = await apiCall<{ id: string }>(page, "POST", "/systems", {
    name: `ExpSys ${tok}`,
    kind: "database",
  });
  const dsSrc = await apiCall<{ id: string }>(page, "POST", `/systems/${sys.id}/datasets`, {
    name: `ExpSrc ${tok}`,
    kind: "table",
  });
  const dsDst = await apiCall<{ id: string }>(page, "POST", `/systems/${sys.id}/datasets`, {
    name: `ExpDst ${tok}`,
    kind: "table",
  });
  const fSrc = await apiCall<{ id: string }>(page, "POST", `/datasets/${dsSrc.id}/fields`, {
    path: `src_${tok}`,
    data_type: "VARCHAR(40)",
  });
  const fDst = await apiCall<{ id: string }>(page, "POST", `/datasets/${dsDst.id}/fields`, {
    path: `dst_${tok}`,
    data_type: "VARCHAR(40)",
  });

  const proj = await apiCall<{ id: string }>(page, "POST", "/projects", {
    name: `ExpProj ${tok}`,
  });
  const flow = await apiCall<{ id: string }>(page, "POST", `/projects/${proj.id}/flows`, {
    name: `ExpFlow ${tok}`,
  });
  const n1 = await apiCall<{ nodes: Array<{ id: string }> }>(page, "POST", `/flows/${flow.id}/nodes`, {
    node_type: "DB",
    dataset_id: dsSrc.id,
    label: `Src ${tok}`,
  });
  const n2 = await apiCall<{ nodes: Array<{ id: string }> }>(page, "POST", `/flows/${flow.id}/nodes`, {
    node_type: "DB",
    dataset_id: dsDst.id,
    label: `Dst ${tok}`,
  });
  await apiCall(page, "PUT", `/flows/${flow.id}/hops/${n1.nodes[0].id}/${n2.nodes[1].id}/mappings`, {
    rows: [
      {
        source_field_ids: [fSrc.id],
        target_field_id: fDst.id,
        transform_type: "direct",
      },
    ],
  });

  await page.goto(`/projects/${proj.id}`);
  await expect(page.getByRole("heading", { level: 1, name: `ExpProj ${tok}` })).toBeVisible();

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("link", { name: "Export .xlsx" }).click(),
  ]);
  const filePath = await download.path();
  const sheets = readXlsx(readFileSync(filePath!));
  expect(sheets.has("Summary")).toBe(true);
  expect(sheets.size).toBe(2);

  const summary = sheets.get("Summary")!;
  expect(summary.some((row) => row[0] === "Project" && row[1] === `ExpProj ${tok}`)).toBe(true);
  expect(summary.some((row) => row[0] === "Total hops" && row[1] === "1")).toBe(true);
});
