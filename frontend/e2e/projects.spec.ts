import { expect, test, type Page } from "@playwright/test";
import type { Project } from "../src/api/types";
import { ADMIN, createUser, signIn, signOut, unique } from "./helpers";

const PASSWORD = "correct-horse-battery";

async function addProject(page: Page, opts: { name: string; description?: string }) {
  await page.goto("/projects");
  await page.getByRole("button", { name: "Add project" }).click();
  const dialog = page.getByRole("dialog", { name: "Add project" });
  await dialog.getByLabel("Name").fill(opts.name);
  if (opts.description) await dialog.getByLabel("Description").fill(opts.description);
  await dialog.getByRole("button", { name: "Add project" }).click();
  return dialog;
}

test("US-301 AC1: a created project appears in the list with its flow count", async ({ page }) => {
  const name = unique("Retail");
  await signIn(page, ADMIN.username, ADMIN.password);
  await page.getByRole("link", { name: "Projects" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Projects" })).toBeVisible();
  await addProject(page, { name, description: "Orders and stock to the warehouse" });
  await expect(page.getByRole("status").getByText(`Added ${name}.`)).toBeVisible();

  // Survives a reload: it's stored, not just local state.
  await page.reload();
  const row = page.getByRole("row", { name: new RegExp(name) });
  await expect(row.getByRole("cell").nth(1)).toHaveText("0");
  await expect(row.getByText("Orders and stock to the warehouse")).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Flows" })).toBeVisible();
});

test("US-301: a duplicate name (any case) shows a validation error", async ({ page }) => {
  const name = unique("Finance");
  await signIn(page, ADMIN.username, ADMIN.password);
  await addProject(page, { name });
  await expect(page.getByRole("status").getByText(`Added ${name}.`)).toBeVisible();
  const dialog = await addProject(page, { name: name.toUpperCase() });
  await expect(dialog.getByRole("alert")).toHaveText("A project with that name already exists");
});

test("US-301 AC2: deleting a project with flows warns and sends the confirmation", async ({ page }) => {
  // Flows can't be created in the UI until US-302, so the list is faked to show two.
  const name = unique("Legacy");
  await signIn(page, ADMIN.username, ADMIN.password);
  await addProject(page, { name });
  await expect(page.getByRole("status").getByText(`Added ${name}.`)).toBeVisible();
  await page.route("**/api/projects", async (route) => {
    const response = await route.fetch();
    const list = (await response.json()) as Project[];
    await route.fulfill({ response, json: list.map((p) => (p.name === name ? { ...p, flow_count: 2 } : p)) });
  });
  await page.reload();
  await expect(page.getByRole("row", { name: new RegExp(name) }).getByRole("cell").nth(1)).toHaveText("2");

  await page.getByRole("button", { name: `Edit ${name}` }).click();
  const dialog = page.getByRole("dialog", { name });
  await dialog.getByRole("button", { name: "Delete project" }).click();
  await expect(dialog).toContainText("Its 2 flows and their mappings are deleted too.");
  const del = page.waitForRequest((r) => r.method() === "DELETE" && r.url().includes("/api/projects/"));
  await dialog.getByRole("button", { name: "Yes, delete project" }).click();
  expect(new URL((await del).url()).searchParams.get("confirm")).toBe("true");
  await expect(page.getByRole("status").getByText(`Deleted ${name} and its 2 flows.`)).toBeVisible();
  await expect(page.getByRole("row", { name: new RegExp(name) })).toHaveCount(0);
});

test("US-301: an editor renames a project; a viewer can only view", async ({ page }) => {
  const editor = unique("editor");
  const viewer = unique("viewer");
  const name = unique("Payroll");
  await signIn(page, ADMIN.username, ADMIN.password);
  await createUser(page, { username: editor, name: "Eve Editor", password: PASSWORD, role: "Editor" });
  await createUser(page, { username: viewer, name: "Vic Viewer", password: PASSWORD, role: "Viewer" });
  await signOut(page);

  await signIn(page, editor, PASSWORD);
  await addProject(page, { name });
  await page.getByRole("button", { name: `Edit ${name}` }).click();
  const dialog = page.getByRole("dialog", { name });
  await dialog.getByLabel("Name").fill(`${name}-v2`);
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("status").getByText(`Saved ${name}-v2.`)).toBeVisible();
  await page.keyboard.press("Escape");
  await signOut(page);

  await signIn(page, viewer, PASSWORD);
  await page.goto("/projects");
  await expect(page.getByRole("button", { name: "Add project" })).toHaveCount(0);
  await page.getByRole("button", { name: `View ${name}-v2` }).click();
  await expect(page.getByRole("dialog", { name: `${name}-v2` }).getByRole("button", { name: "Delete project" })).toHaveCount(0);
});
