import { expect, test, type Page } from "@playwright/test";
import { ADMIN, createUser, openNewProject, signIn, signOut, unique } from "./helpers";

const PASSWORD = "correct-horse-battery";

async function addSystem(page: Page, opts: { name: string; kind: string; owner?: string; project?: string }) {
  await page.goto("/systems");
  await page.getByRole("button", { name: "Add system" }).click();
  const dialog = page.getByRole("dialog", { name: "Add system" });
  await dialog.getByLabel("Name").fill(opts.name);
  await dialog.getByLabel("Kind").selectOption({ label: opts.kind });
  if (opts.project) await dialog.getByLabel("Project").selectOption({ label: opts.project });
  if (opts.owner) await dialog.getByLabel("Owner").fill(opts.owner);
  await dialog.getByRole("button", { name: "Add system" }).click();
  return dialog;
}

test("US-201: a created system appears in the catalogue with its audit stamp", async ({ page }) => {
  const name = unique("CRM");
  await signIn(page, ADMIN.username, ADMIN.password);
  await page.getByRole("link", { name: "Systems" }).click();
  await addSystem(page, { name, kind: "Data warehouse", owner: "Data team" });
  await expect(page.getByRole("status").getByText(`Added ${name}.`)).toBeVisible();

  const row = page.getByRole("row", { name: new RegExp(name) });
  await expect(row.getByText("Data warehouse")).toBeVisible();
  await expect(row.getByText("Data team")).toBeVisible();

  // Survives a reload: it's in the catalogue, not just local state.
  await page.reload();
  await page.getByRole("button", { name: `Edit ${name}` }).click();
  const history = page.getByRole("dialog", { name }).getByLabel("Record history");
  await expect(history).toContainText(`by ${ADMIN.username}`);
});

test("US-201: a duplicate name (any case) shows a validation error", async ({ page }) => {
  const name = unique("Billing");
  await signIn(page, ADMIN.username, ADMIN.password);
  await addSystem(page, { name, kind: "Application" });
  await expect(page.getByRole("status").getByText(`Added ${name}.`)).toBeVisible();

  const dialog = await addSystem(page, { name: name.toUpperCase(), kind: "API" });
  await expect(dialog.getByRole("alert")).toContainText("A system with that name already exists.");
});

test("US-201: editor edits and deletes an unused system", async ({ page }) => {
  const username = unique("editor");
  const name = unique("Legacy");
  await signIn(page, ADMIN.username, ADMIN.password);
  await createUser(page, { username, name: "Eve Editor", password: PASSWORD, role: "Editor" });
  await signOut(page);
  await signIn(page, username, PASSWORD);

  await addSystem(page, { name, kind: "Database", project: await openNewProject(page, { signedIn: true }) });
  await page.getByRole("button", { name: `Edit ${name}` }).click();
  const dialog = page.getByRole("dialog", { name });
  await dialog.getByLabel("Owner").fill("Platform team");
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("status").getByText(`Saved ${name}.`)).toBeVisible();

  await dialog.getByRole("button", { name: "Delete system" }).click();
  await dialog.getByRole("button", { name: "Yes, delete system" }).click();
  await expect(page.getByRole("status").getByText(`Deleted ${name}.`)).toBeVisible();
  await expect(page.getByRole("row", { name: new RegExp(name) })).toHaveCount(0);
});

test("US-201: viewer browses systems read-only", async ({ page }) => {
  const username = unique("viewer");
  const name = unique("Partner API");
  await signIn(page, ADMIN.username, ADMIN.password);
  await addSystem(page, { name, kind: "API" });
  await createUser(page, { username, name: "Val Viewer", password: PASSWORD, role: "Viewer" });
  await signOut(page);

  await signIn(page, username, PASSWORD);
  await page.goto("/systems");
  await expect(page.getByRole("button", { name: "Add system" })).toHaveCount(0);
  await page.getByRole("button", { name: `View ${name}` }).click();
  const dialog = page.getByRole("dialog", { name });
  await expect(dialog.getByText("API", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Delete system" })).toHaveCount(0);
});
