import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { ADMIN, apiCall, editRow, settleAnimations, signIn, unique } from "./helpers";

// US-2202 (#228): a field's allowed values, shown where the mapping rule is written.

test("US-2202: allowed values are set on a field and shown for the row's target and sources", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const name = unique("Codes");
  const system = await apiCall<{ id: string }>(page, "POST", "/systems", { name, kind: "database" });
  const project = await apiCall<{ id: string }>(page, "POST", "/projects", { name });
  const flow = await apiCall<{ id: string; nodes: { id: string }[] }>(page, "POST", `/projects/${project.id}/flows`, { name: "Load", scenario: 4 });
  const ids: string[] = [];
  let source = "";
  for (const [i, table] of ["cust", "dim_customer"].entries()) {
    const ds = await apiCall<{ id: string }>(page, "POST", `/systems/${system.id}/datasets`, { name: table, kind: "table" });
    source ||= ds.id;
    for (const path of ["st_cd", "id"]) {
      ids.push((await apiCall<{ id: string }>(page, "POST", `/datasets/${ds.id}/fields`, { path, data_type: "CHAR(1)" })).id);
    }
    await apiCall(page, "PATCH", `/nodes/${flow.nodes[i]!.id}`, { dataset_id: ds.id });
  }
  await apiCall(page, "PATCH", `/fields/${ids[2]}`, { allowed_values: "1=Active\n2=Inactive" });

  // AC1: the field dialog.
  await page.goto(`/datasets/${source}`);
  await page.getByRole("button", { name: "Edit st_cd" }).click();
  const dialog = page.getByRole("dialog", { name: "st_cd" });
  await dialog.getByLabel("Allowed values").fill("A=Active; I=Inactive");
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("status").getByText("Saved st_cd.")).toBeVisible();

  // AC3: the side panel, first for the target only, then with the source that is picked.
  await page.goto(`/flows/${flow.id}`);
  await editRow(page, "st_cd");
  const panel = page.getByRole("complementary", { name: "Edit mapping for st_cd" });
  const groups = panel.locator("dl.allowed-values > div");
  await expect(groups).toHaveText(["Target st_cd1=Active\n2=Inactive"]);
  await panel.getByRole("combobox", { name: /source/i }).fill("st_cd");
  await panel.getByRole("option", { name: /st_cd/ }).click();
  await expect(groups).toHaveText(["Target st_cd1=Active\n2=Inactive", "Source st_cdA=Active; I=Inactive"]);
  await settleAnimations(page);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  // No allowed values on either side: no empty section.
  await panel.getByRole("button", { name: "Next record" }).click();
  await expect(page.getByRole("complementary", { name: "Edit mapping for id" })).toBeVisible();
  await expect(page.locator("dl.allowed-values")).toHaveCount(0);
});

test("US-2202: a viewer reads the allowed values in the field details", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const s = await apiCall<{ id: string }>(page, "POST", "/systems", { name: unique("Codes"), kind: "database" });
  const d = await apiCall<{ id: string }>(page, "POST", `/systems/${s.id}/datasets`, { name: "cust", kind: "table" });
  await apiCall(page, "POST", `/datasets/${d.id}/fields`, { path: "st_cd", data_type: "INT", allowed_values: "A=Active" });
  await apiCall(page, "POST", `/datasets/${d.id}/fields`, { path: "id", data_type: "INT" });
  await page.route("**/api/auth/me", async (route) => {
    const r = await route.fetch();
    await route.fulfill({ response: r, json: { ...(await r.json()), role: "viewer" } });
  });
  await page.goto(`/datasets/${d.id}`);
  for (const [path, text] of [["st_cd", "A=Active"], ["id", "None"]] as const) {
    await page.getByRole("button", { name: `View ${path}` }).click();
    const dialog = page.getByRole("dialog", { name: path });
    await expect(dialog.getByText("Allowed values").locator("..")).toContainText(text);
    await dialog.getByRole("button", { name: "Close" }).click();
  }
});
