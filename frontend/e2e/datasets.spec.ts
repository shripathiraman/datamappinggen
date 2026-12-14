import { expect, test, type Page } from "@playwright/test";
import { ADMIN, createUser, signIn, signOut, unique } from "./helpers";

const PASSWORD = "correct-horse-battery";

async function addSystem(page: Page, name: string) {
  await page.goto("/systems");
  await page.getByRole("button", { name: "Add system" }).click();
  const dialog = page.getByRole("dialog", { name: "Add system" });
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByLabel("Kind").selectOption({ label: "Database" });
  await dialog.getByRole("button", { name: "Add system" }).click();
  await expect(page.getByRole("status").getByText(`Added ${name}.`)).toBeVisible();
}

async function openSystem(page: Page, name: string) {
  await page.goto("/systems");
  await page.getByRole("link", { name, exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
}

async function addDataset(page: Page, opts: { name: string; kind: string; physical?: string }) {
  await page.getByRole("button", { name: "Add dataset" }).click();
  const dialog = page.getByRole("dialog", { name: "Add dataset" });
  await dialog.getByLabel("Name", { exact: true }).fill(opts.name);
  await dialog.getByLabel("Kind").selectOption({ label: opts.kind });
  if (opts.physical) await dialog.getByLabel("Physical name").fill(opts.physical);
  await dialog.getByRole("button", { name: "Add dataset" }).click();
  return dialog;
}

test("US-202: a dataset added with name, kind and physical name shows under its system", async ({ page }) => {
  const system = unique("Orders DB");
  const other = unique("Billing DB");
  await signIn(page, ADMIN.username, ADMIN.password);
  await addSystem(page, system);
  await addSystem(page, other);

  await openSystem(page, system);
  await expect(page.getByText("No datasets yet.")).toBeVisible();
  await addDataset(page, { name: "Orders", kind: "Table", physical: "dbo.orders" });
  await expect(page.getByRole("status").getByText("Added Orders.")).toBeVisible();

  const row = page.getByRole("row", { name: /Orders/ });
  await expect(row.getByText("Table", { exact: true })).toBeVisible();
  await expect(row.getByText("dbo.orders")).toBeVisible();

  // Stored under this system on the server, and only this one.
  await page.reload();
  await expect(page.getByRole("row", { name: /dbo\.orders/ })).toBeVisible();
  await page.getByRole("button", { name: "Edit Orders" }).click();
  await expect(page.getByRole("dialog", { name: "Orders" }).getByLabel("Record history")).toContainText(`by ${ADMIN.username}`);
  await page.keyboard.press("Escape");

  await openSystem(page, other);
  await expect(page.getByText("No datasets yet.")).toBeVisible();
});

test("US-202: a duplicate dataset name in the same system shows a validation error", async ({ page }) => {
  const system = unique("CRM");
  await signIn(page, ADMIN.username, ADMIN.password);
  await addSystem(page, system);
  await openSystem(page, system);
  await addDataset(page, { name: "Customers", kind: "Table" });
  await expect(page.getByRole("status").getByText("Added Customers.")).toBeVisible();

  const dialog = await addDataset(page, { name: "customers", kind: "View" });
  await expect(dialog.getByRole("alert")).toHaveText("This system already has a dataset with that name");
});

test("US-202: editor edits and deletes a dataset; viewer sees it read-only", async ({ page }) => {
  const editor = unique("editor");
  const viewer = unique("viewer");
  const system = unique("Shop API");
  await signIn(page, ADMIN.username, ADMIN.password);
  await createUser(page, { username: editor, name: "Eve Editor", password: PASSWORD, role: "Editor" });
  await createUser(page, { username: viewer, name: "Val Viewer", password: PASSWORD, role: "Viewer" });
  await signOut(page);

  await signIn(page, editor, PASSWORD);
  await addSystem(page, system);
  await openSystem(page, system);
  await addDataset(page, { name: "Create order", kind: "API endpoint", physical: "POST /orders" });
  await addDataset(page, { name: "Old feed", kind: "File" });
  await expect(page.getByRole("status").getByText("Added Old feed.")).toBeVisible();

  await page.getByRole("button", { name: "Edit Create order" }).click();
  let dialog = page.getByRole("dialog", { name: "Create order" });
  await dialog.getByLabel("Physical name").fill("POST /v2/orders");
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("status").getByText("Saved Create order.")).toBeVisible();
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Edit Old feed" }).click();
  dialog = page.getByRole("dialog", { name: "Old feed" });
  await dialog.getByRole("button", { name: "Delete dataset" }).click();
  await dialog.getByRole("button", { name: "Yes, delete dataset" }).click();
  await expect(page.getByRole("status").getByText("Deleted Old feed.")).toBeVisible();
  await expect(page.getByRole("row", { name: /Old feed/ })).toHaveCount(0);
  await signOut(page);

  await signIn(page, viewer, PASSWORD);
  await openSystem(page, system);
  await expect(page.getByRole("button", { name: "Add dataset" })).toHaveCount(0);
  await page.getByRole("button", { name: "View Create order" }).click();
  dialog = page.getByRole("dialog", { name: "Create order" });
  await expect(dialog.getByText("POST /v2/orders")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Delete dataset" })).toHaveCount(0);
});

test("US-202: a system that still has datasets can't be deleted, and the datasets are listed", async ({ page }) => {
  const system = unique("Warehouse");
  await signIn(page, ADMIN.username, ADMIN.password);
  await addSystem(page, system);
  await openSystem(page, system);
  await addDataset(page, { name: "Sales fact", kind: "Table", physical: "dw.fact_sales" });
  await expect(page.getByRole("status").getByText("Added Sales fact.")).toBeVisible();

  await page.goto("/systems");
  await page.getByRole("button", { name: `Edit ${system}` }).click();
  const dialog = page.getByRole("dialog", { name: system });
  await dialog.getByRole("button", { name: "Delete system" }).click();
  await dialog.getByRole("button", { name: "Yes, delete system" }).click();
  await expect(dialog.getByRole("alert")).toContainText("This system has 1 dataset. Delete them first.");
  await expect(dialog.getByRole("list", { name: "Datasets of this system" })).toContainText("Sales fact");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("link", { name: system, exact: true })).toBeVisible();
});
