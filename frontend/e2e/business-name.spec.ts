import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { ADMIN, apiCall, editRow, settleAnimations, signIn, unique } from "./helpers";

// US-2207 (#239): a field's business name shows wherever people read or search the field.

test("US-2207: an editor sets a business name; search, catalogue and mapping grid show it", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const system = unique("Names");
  const business = `Customer email ${unique("b")}`;
  const s = await apiCall<{ id: string }>(page, "POST", "/systems", { name: system, kind: "database" });
  const project = await apiCall<{ id: string }>(page, "POST", "/projects", { name: system });
  const flow = await apiCall<{ id: string; nodes: { id: string }[] }>(page, "POST", `/projects/${project.id}/flows`, { name: "Load", scenario: 4 });
  const datasets: string[] = [];
  for (const [i, name] of ["customers", "dim_customer"].entries()) {
    const d = await apiCall<{ id: string }>(page, "POST", `/systems/${s.id}/datasets`, { name, kind: "table" });
    await apiCall(page, "POST", `/datasets/${d.id}/fields`, { path: "cust_eml_addr", data_type: "VARCHAR(254)" });
    await apiCall(page, "PATCH", `/nodes/${flow.nodes[i]!.id}`, { dataset_id: d.id });
    datasets.push(d.id);
  }

  const plain = unique("id");
  await apiCall(page, "POST", `/datasets/${datasets[1]}/fields`, { path: plain, data_type: "INT" });

  // AC1: set in the field dialog, shown in the dataset's table.
  await page.goto(`/datasets/${datasets[1]}`);
  await page.getByRole("button", { name: "Edit cust_eml_addr" }).click();
  const dialog = page.getByRole("dialog", { name: "cust_eml_addr" });
  await dialog.getByLabel("Business name").fill(business);
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("status").getByText("Saved cust_eml_addr.")).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(page.getByRole("row", { name: /cust_eml_addr/ })).toContainText(business);

  // AC3: the top search box and the results page find it by that name.
  const box = page.getByRole("search", { name: "Global search" }).getByRole("searchbox");
  await box.fill(business);
  await expect(page.getByRole("region", { name: "Search results" }).getByRole("link", { name: /cust_eml_addr/ })).toContainText(business);
  await box.press("Enter");
  await expect(page.getByRole("main").getByRole("region", { name: "Fields" }).getByRole("listitem")).toContainText(business);

  // AC4: catalogue list, tree and inspector.
  const q = encodeURIComponent(business);
  await page.goto(`/catalogue?view=list&q=${q}`);
  await expect(page.getByRole("row", { name: /cust_eml_addr/ })).toContainText(business);
  await page.goto(`/catalogue?view=tree&q=${q}`);
  const node = page.getByRole("treeitem", { name: /cust_eml_addr/ });
  await expect(node).toContainText(business);
  await node.click();
  await expect(page.locator(".cat-inspector")).toContainText(`Business name${business}`);
  await page.goto(`/catalogue?view=tree&q=${plain}`);
  await page.getByRole("treeitem", { name: new RegExp(plain) }).click();
  await expect(page.locator(".cat-inspector")).toContainText("Business name—");

  // AC4: mapping grid and side panel; the source has no business name.
  await page.goto(`/flows/${flow.id}`);
  await expect(page.getByRole("rowheader", { name: /cust_eml_addr/ })).toContainText(business);
  await editRow(page, "cust_eml_addr");
  await expect(page.getByRole("complementary", { name: "Edit mapping for cust_eml_addr" })).toContainText(business);
  await settleAnimations(page);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test("US-2207: a viewer reads the business name in the field details", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const s = await apiCall<{ id: string }>(page, "POST", "/systems", { name: unique("Names"), kind: "database" });
  const d = await apiCall<{ id: string }>(page, "POST", `/systems/${s.id}/datasets`, { name: "customers", kind: "table" });
  await apiCall(page, "POST", `/datasets/${d.id}/fields`, { path: "eml", data_type: "INT", business_name: "Customer email" });
  await apiCall(page, "POST", `/datasets/${d.id}/fields`, { path: "id", data_type: "INT" });
  await page.route("**/api/auth/me", async (route) => {
    const r = await route.fetch();
    await route.fulfill({ response: r, json: { ...(await r.json()), role: "viewer" } });
  });
  await page.goto(`/datasets/${d.id}`);
  for (const [path, text] of [["eml", "Customer email"], ["id", "None"]] as const) {
    await page.getByRole("button", { name: `View ${path}` }).click();
    const dialog = page.getByRole("dialog", { name: path });
    await expect(dialog.getByText("Business name").locator("..")).toContainText(text);
    await dialog.getByRole("button", { name: "Close" }).click();
  }
});
