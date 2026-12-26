import { expect, test, type Page } from "@playwright/test";
import { ADMIN, openNewProject, addDataset, addSystem, createUser, openSystem, signIn, signOut, unique } from "./helpers";

const PASSWORD = "correct-horse-battery";

/** A fresh system with one dataset, opened on its fields page. */
async function openNewDataset(page: Page, dataset = "Orders", project?: string) {
  const system = unique("Shop DB");
  await addSystem(page, system, project);
  await openSystem(page, system);
  await addDataset(page, { name: dataset, kind: "Table", physical: "dbo.orders" });
  await expect(page.getByRole("status").getByText(`Added ${dataset}.`)).toBeVisible();
  await page.getByRole("link", { name: dataset, exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: dataset })).toBeVisible();
  return system;
}

async function addField(
  page: Page,
  f: { name: string; type: string; length?: string; precision?: string; scale?: string; nullable?: boolean; key?: boolean; description?: string; example?: string },
) {
  await page.getByRole("button", { name: "Add field" }).click();
  const dialog = page.getByRole("dialog", { name: "Add field" });
  await dialog.getByLabel("Name or path").fill(f.name);
  await dialog.getByLabel("Data type").fill(f.type);
  if (f.length) await dialog.getByLabel("Length").fill(f.length);
  if (f.precision) await dialog.getByLabel("Precision").fill(f.precision);
  if (f.scale) await dialog.getByLabel("Scale").fill(f.scale);
  if (f.nullable === false) await dialog.getByLabel("Nullable").uncheck();
  if (f.key) await dialog.getByLabel("Key", { exact: true }).check();
  if (f.description) await dialog.getByLabel("Description").fill(f.description);
  if (f.example) await dialog.getByLabel("Example").fill(f.example);
  await dialog.getByRole("button", { name: "Add field" }).click();
  return dialog;
}

test("US-203: a field is saved with type, size, nullable, key, description and example", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  await openNewDataset(page);
  await expect(page.getByText("No fields yet.")).toBeVisible();

  await addField(page, { name: "order_id", type: "INT", nullable: false, key: true });
  await expect(page.getByRole("status").getByText("Added order_id.")).toBeVisible();
  await addField(page, { name: "amount", type: "DECIMAL", precision: "18", scale: "2", nullable: false, description: "Order total incl. tax", example: "129.95" });
  await expect(page.getByRole("status").getByText("Added amount.")).toBeVisible();

  // Stored on the server: reload and check the row and the saved values.
  await page.reload();
  const idRow = page.getByRole("row", { name: /order_id/ });
  await expect(idRow.getByText("Key", { exact: true })).toBeVisible();
  const row = page.getByRole("row", { name: /amount/ });
  await expect(row.getByText("DECIMAL(18,2)")).toBeVisible();
  await expect(row.getByRole("cell", { name: "No", exact: true })).toBeVisible();
  await expect(row.getByText("Order total incl. tax")).toBeVisible();

  await page.getByRole("button", { name: "Edit amount" }).click();
  const dialog = page.getByRole("dialog", { name: "amount" });
  await expect(dialog.getByLabel("Example")).toHaveValue("129.95");
  await expect(dialog.getByLabel("Nullable")).not.toBeChecked();
  await expect(dialog.getByLabel("Record history")).toContainText(`by ${ADMIN.username}`);
});

test("US-203: typing a field name suggests existing fields so duplicates are avoided", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  await openNewDataset(page);
  await addField(page, { name: "customer_id", type: "INT" });
  await expect(page.getByRole("status").getByText("Added customer_id.")).toBeVisible();
  await addField(page, { name: "customer_name", type: "VARCHAR", length: "200" });
  await expect(page.getByRole("status").getByText("Added customer_name.")).toBeVisible();

  await page.getByRole("button", { name: "Add field" }).click();
  const dialog = page.getByRole("dialog", { name: "Add field" });
  const name = dialog.getByLabel("Name or path");

  await name.fill("cust");
  const similar = dialog.getByRole("list", { name: "Existing fields like this" });
  await expect(similar.getByRole("listitem")).toHaveCount(2);
  await expect(similar).toContainText("customer_id");
  await expect(similar).toContainText("VARCHAR(200)");

  await name.fill("customer_id");
  await expect(dialog.getByText("customer_id already exists in this dataset.")).toBeVisible();

  await name.fill("Customer_ID");
  await expect(dialog.getByText("customer_id differs only in case.")).toBeVisible();

  // The server is the final guard: an exact duplicate is refused.
  await name.fill("customer_id");
  await dialog.getByLabel("Data type").fill("INT");
  await dialog.getByRole("button", { name: "Add field" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("This dataset already has a field at customer_id");
});

test("US-203: editor edits and deletes a field; viewer sees fields read-only", async ({ page }) => {
  const editor = unique("editor");
  const viewer = unique("viewer");
  await signIn(page, ADMIN.username, ADMIN.password);
  await createUser(page, { username: editor, name: "Eve Editor", password: PASSWORD, role: "Editor" });
  await createUser(page, { username: viewer, name: "Val Viewer", password: PASSWORD, role: "Viewer" });
  await signOut(page);

  await signIn(page, editor, PASSWORD);
  const system = await openNewDataset(page, "Customers", await openNewProject(page, { signedIn: true }));
  await addField(page, { name: "email", type: "VARCHAR", length: "100" });
  await addField(page, { name: "fax", type: "VARCHAR" });
  await expect(page.getByRole("status").getByText("Added fax.")).toBeVisible();

  await page.getByRole("button", { name: "Edit email" }).click();
  let dialog = page.getByRole("dialog", { name: "email" });
  await dialog.getByLabel("Length").fill("320");
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("status").getByText("Saved email.")).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("row", { name: /email/ }).getByText("VARCHAR(320)")).toBeVisible();

  await page.getByRole("button", { name: "Edit fax" }).click();
  dialog = page.getByRole("dialog", { name: "fax" });
  await dialog.getByRole("button", { name: "Delete field" }).click();
  await dialog.getByRole("button", { name: "Yes, delete field" }).click();
  await expect(page.getByRole("status").getByText("Deleted fax.")).toBeVisible();
  await expect(page.getByRole("row", { name: /fax/ })).toHaveCount(0);
  await signOut(page);

  await signIn(page, viewer, PASSWORD);
  await openSystem(page, system);
  await page.getByRole("link", { name: "Customers", exact: true }).click();
  await expect(page.getByRole("button", { name: "Add field" })).toHaveCount(0);
  await page.getByRole("button", { name: "View email" }).click();
  dialog = page.getByRole("dialog", { name: "email" });
  await expect(dialog.getByText("VARCHAR(320)")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Delete field" })).toHaveCount(0);
});

test("US-203: a dataset that still has fields can't be deleted, and the fields are listed", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const system = await openNewDataset(page, "Invoices");
  await addField(page, { name: "invoice_no", type: "VARCHAR", key: true });
  await expect(page.getByRole("status").getByText("Added invoice_no.")).toBeVisible();

  await page.getByRole("link", { name: system }).click();
  await page.getByRole("button", { name: "Edit Invoices" }).click();
  const dialog = page.getByRole("dialog", { name: "Invoices" });
  await dialog.getByRole("button", { name: "Delete dataset" }).click();
  await dialog.getByRole("button", { name: "Yes, delete dataset" }).click();
  await expect(dialog.getByRole("alert")).toContainText("This dataset has 1 field. Delete them first.");
  await expect(dialog.getByRole("list", { name: "Fields of this dataset" })).toContainText("invoice_no");
});

test("a dialog reopened while its last close is still being reported stays open", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  await openNewDataset(page);
  const add = page.getByRole("button", { name: "Add field" });
  await add.click();
  const dialog = page.getByRole("dialog", { name: "Add field" });
  // Press "Add field" again right after the dialog closes, before the browser's close event.
  const button = await add.first().elementHandle();
  await dialog.evaluate((el, b) => {
    const closed = new MutationObserver(() => {
      closed.disconnect();
      (b as HTMLButtonElement).click();
      el.addEventListener("close", () => el.setAttribute("data-close-seen", ""));
    });
    closed.observe(el, { attributeFilter: ["open"] });
  }, button);
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(page.locator("dialog[data-close-seen]")).toHaveCount(1);
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});
