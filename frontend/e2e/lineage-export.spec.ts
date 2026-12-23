import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { ADMIN, apiCall, settleAnimations, signIn, unique } from "./helpers";
import { readXlsx } from "./xlsx";

// US-2206 (#232): download a field's lineage and a whole flow end to end.

async function download(page: Page, link: string) {
  const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: link }).click()]);
  return { name: file.suggestedFilename(), book: readXlsx(await readFile((await file.path())!)) };
}

test("US-2206: the flow page and the lineage page download one sheet each", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const name = unique("Trace");
  const system = await apiCall<{ id: string }>(page, "POST", "/systems", { name, kind: "database" });
  const project = await apiCall<{ id: string }>(page, "POST", "/projects", { name });
  const flow = await apiCall<{ id: string; nodes: { id: string }[] }>(page, "POST", `/projects/${project.id}/flows`, { name, scenario: 3 });
  const ids: string[] = [];
  for (const [i, table] of ["orders", "stg_orders", "fact_orders"].entries()) {
    const ds = await apiCall<{ id: string }>(page, "POST", `/systems/${system.id}/datasets`, { name: table, kind: "table" });
    ids.push((await apiCall<{ id: string }>(page, "POST", `/datasets/${ds.id}/fields`, { path: `amount_${i}`, data_type: "INT" })).id);
    await apiCall(page, "PATCH", `/nodes/${flow.nodes[i]!.id}`, { dataset_id: ds.id });
  }
  for (const i of [0, 1]) {
    await apiCall(page, "PUT", `/flows/${flow.id}/hops/${flow.nodes[i]!.id}/${flow.nodes[i + 1]!.id}/mappings`, {
      rows: [{ target_field_id: ids[i + 1], source_field_ids: [ids[i]] }],
    });
  }

  await page.goto(`/flows/${flow.id}`);
  const whole = await download(page, "End-to-end");
  expect(whole.name).toBe(`${name}-end-to-end.xlsx`);
  const rows = whole.book.get("End to end")!;
  expect(rows).toHaveLength(2);
  expect(rows[1]!.slice(0, 2)).toEqual(["orders → stg_orders → fact_orders", "amount_2"]);
  expect(rows[1]).toContain("amount_0");
  await settleAnimations(page);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await page.goto(`/fields/${ids[1]}/lineage`);
  const lineage = await download(page, "Download Excel");
  expect(lineage.name).toBe("amount_1-lineage.xlsx");
  expect(lineage.book.get("Lineage")!.slice(1).map((r) => r[0])).toEqual(["Upstream", "Downstream"]);
  await settleAnimations(page);
  expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze()).violations).toEqual([]);
});
