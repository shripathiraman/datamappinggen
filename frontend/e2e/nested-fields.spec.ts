import { expect, test, type Page } from "@playwright/test";
import { ADMIN, addDataset, addSystem, openSystem, signIn, unique } from "./helpers";

/** A fresh system with one dataset of the given kind, opened on its fields page. */
async function openNewDataset(page: Page, kind: string, dataset = "Create order") {
  const system = unique("Shop API");
  await addSystem(page, system);
  await openSystem(page, system);
  await addDataset(page, { name: dataset, kind });
  await expect(page.getByRole("status").getByText(`Added ${dataset}.`)).toBeVisible();
  await page.getByRole("link", { name: dataset, exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: dataset })).toBeVisible();
}

async function addByPath(page: Page, path: string, type: string) {
  await page.getByRole("button", { name: "Add field" }).click();
  const dialog = page.getByRole("dialog", { name: "Add field" });
  await dialog.getByLabel("Name or path").fill(path);
  await dialog.getByLabel("Data type").fill(type);
  await dialog.getByRole("button", { name: "Add field" }).click();
  return dialog;
}

test("US-204: a full path adds its parents and the fields show as a collapsible tree", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  await openNewDataset(page, "API endpoint");

  // The dialog previews the parents it will add, and the array flag follows the path.
  await page.getByRole("button", { name: "Add field" }).click();
  const dialog = page.getByRole("dialog", { name: "Add field" });
  await dialog.getByLabel("Name or path").fill("order.items[].sku");
  await expect(dialog.getByText("Also adds parents order, order.items[].")).toBeVisible();
  await expect(dialog.getByLabel("Array")).toBeDisabled();
  await expect(dialog.getByLabel("Array")).not.toBeChecked();
  await dialog.getByLabel("Data type").fill("string");
  await dialog.getByRole("button", { name: "Add field" }).click();
  await expect(page.getByRole("status").getByText("Added order.items[].sku.")).toBeVisible();

  await addByPath(page, "order.items[].qty", "integer");
  await expect(page.getByRole("status").getByText("Added order.items[].qty.")).toBeVisible();

  // Tree: parents first, children below, array marker on items.
  await page.reload();
  await expect(page.getByRole("heading", { name: "Fields (4)" })).toBeVisible();
  const names = page.locator("tbody tr td:first-child code");
  await expect(names).toHaveText(["order", "items", "sku", "qty"]);
  await expect(page.getByRole("row", { name: /items/ }).getByText("[]")).toBeVisible();
  await expect(page.getByRole("button", { name: "Edit order.items[].sku" })).toBeVisible();

  // Collapsing `order` hides everything below it; expanding brings it back.
  await page.getByRole("button", { name: "Collapse order", exact: true }).click();
  await expect(names).toHaveText(["order"]);
  await expect(page.getByRole("button", { name: "Expand order", exact: true })).toHaveAttribute("aria-expanded", "false");
  await page.getByRole("button", { name: "Expand order", exact: true }).click();
  await expect(names).toHaveText(["order", "items", "sku", "qty"]);

  // Renaming the parent rewrites the children's paths.
  await page.getByRole("button", { name: "Edit order", exact: true }).click();
  const edit = page.getByRole("dialog", { name: "order" });
  await edit.getByLabel("Name", { exact: true }).fill("purchase");
  await edit.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("status").getByText("Saved purchase.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Edit purchase.items[].sku" })).toBeVisible();
});

test("US-204: an invalid path names the problem before and after submitting", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  await openNewDataset(page, "Message");
  const dialog = await addByPath(page, "a..b", "string");
  await expect(dialog.getByText("Path problem: Empty name at position 3: two dots in a row")).toBeVisible();
  await expect(dialog.getByRole("alert")).toHaveText("Empty name at position 3: two dots in a row");

  await dialog.getByLabel("Name or path").fill("a[");
  await expect(dialog.getByText("Path problem: '[' at position 2 isn't closed")).toBeVisible();
});

test("Decision 2026-12-14: a table refuses case-only twins, an API payload allows them", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  await openNewDataset(page, "Table", "Orders");
  await addByPath(page, "Status", "VARCHAR");
  await expect(page.getByRole("status").getByText("Added Status.")).toBeVisible();
  const dialog = await addByPath(page, "status", "VARCHAR");
  await expect(dialog.getByText("A table or view can't hold both")).toBeVisible();
  await expect(dialog.getByRole("alert")).toHaveText(
    "status differs only in case from Status, which already exists. Table and view columns can't differ only in case.",
  );
  await page.keyboard.press("Escape");

  await openNewDataset(page, "API endpoint", "Webhook");
  await addByPath(page, "Status", "string");
  await expect(page.getByRole("status").getByText("Added Status.")).toBeVisible();
  await addByPath(page, "status", "string");
  await expect(page.getByRole("status").getByText("Added status.")).toBeVisible();
});
