import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { ADMIN, addDataset, addSystem, openSystem, signIn, unique } from "./helpers";

test("US-606: paste sample JSON, preview diff, apply schema, and verify nested fields in tree", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);

  const system = unique("Orders API");
  const dataset = "Create order";
  await addSystem(page, system);
  await openSystem(page, system);
  await addDataset(page, { name: dataset, kind: "API endpoint" });
  await expect(page.getByRole("status").getByText(`Added ${dataset}.`)).toBeVisible();
  await page.getByRole("link", { name: dataset, exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: dataset })).toBeVisible();

  await page.getByRole("button", { name: "Import schema" }).click();
  const dialog = page.getByRole("dialog", { name: "Import API schema" });
  await expect(dialog).toBeVisible();

  const sampleJson = JSON.stringify({
    order: {
      id: "ord-123",
      total: 42.5,
      items: [{ sku: "SKU-1", qty: 2 }],
    },
  });
  await dialog.getByLabel("Sample JSON payload").fill(sampleJson);
  await dialog.getByRole("button", { name: "Preview fields" }).click();

  await expect(dialog.getByText("6 new, 0 changed, 0 unchanged")).toBeVisible();
  await expect(dialog.getByRole("cell", { name: "order.items[].sku" })).toBeVisible();

  const dialogScan = await new AxeBuilder({ page }).include("dialog[open]").analyze();
  expect(dialogScan.violations).toEqual([]);

  await dialog.getByRole("button", { name: "Apply schema" }).click();
  await expect(page.getByRole("status").getByText("Imported schema: 6 created, 0 updated, 0 unchanged.")).toBeVisible();

  await expect(page.getByRole("heading", { name: "Fields (6)" })).toBeVisible();
  const names = page.locator("tbody tr td:first-child code");
  await expect(names).toHaveText(["order", "id", "total", "items", "sku", "qty"]);
  await expect(page.getByRole("button", { name: "Edit order.items[].sku" })).toBeVisible();

  const pageScan = await new AxeBuilder({ page }).analyze();
  expect(pageScan.violations).toEqual([]);
});

test("BUG-217: table and UI screen datasets show kind-aware import actions instead of Import schema", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);

  const system = unique("Warehouse");
  await addSystem(page, system);
  await openSystem(page, system);

  const tableDataset = "fact_sales";
  await addDataset(page, { name: tableDataset, kind: "Table" });
  await expect(page.getByRole("status").getByText(`Added ${tableDataset}.`)).toBeVisible();
  await page.getByRole("link", { name: tableDataset, exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: tableDataset })).toBeVisible();

  await expect(page.getByRole("button", { name: "Import schema" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Import fields" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Connect DB" })).toBeVisible();

  await openSystem(page, system);
  const screenDataset = "Order Form";
  await addDataset(page, { name: screenDataset, kind: "UI screen" });
  await expect(page.getByRole("status").getByText(`Added ${screenDataset}.`)).toBeVisible();
  await page.getByRole("link", { name: screenDataset, exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: screenDataset })).toBeVisible();

  await expect(page.getByRole("button", { name: "Import schema" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Import fields" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Connect DB" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Discover from DB" })).toHaveCount(0);
});
