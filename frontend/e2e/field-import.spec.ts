import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { ADMIN, apiCall, createUser, settleAnimations, signIn, signOut, unique } from "./helpers";

// US-502: import catalogue fields from Excel/CSV.

const HEADER = "system,system_kind,dataset,dataset_kind,path,data_type,length,precision,scale,nullable,is_key,description,example";

function csv(rows: string[]): Buffer {
  return Buffer.from("﻿" + [HEADER, ...rows].join("\r\n") + "\r\n", "utf8");
}

async function openImport(page: Page) {
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Import" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Import" })).toBeVisible();
  await page.getByRole("button", { name: "Import catalogue fields" }).click();
  await expect(page.getByRole("dialog", { name: "Import catalogue fields" })).toBeVisible();
}

async function chooseFile(page: Page, body: Buffer, name = "fields.csv") {
  await page.getByLabel("Fields file").setInputFiles({ name, mimeType: "text/csv", buffer: body });
}

const previewRows = (page: Page) => page.getByRole("table", { name: /^Import preview/ }).locator("tbody tr");

test.beforeEach(async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
});

test("preview marks rows new, update or error, then import writes only the valid rows", async ({ page }) => {
  const system = unique("CRM");
  const created = await apiCall<{ id: string }>(page, "POST", "/systems", { name: system, kind: "database" });
  const dataset = await apiCall<{ id: string }>(page, "POST", `/systems/${created.id}/datasets`, { name: "customer", kind: "table" });
  await apiCall(page, "POST", `/datasets/${dataset.id}/fields`, { name: "id", data_type: "int" });

  await openImport(page);
  await chooseFile(
    page,
    csv([
      `${system},,customer,,id,bigint,,,,no,yes,Customer id,`,
      `${system},,customer,,email,varchar,255,,,,,Email address,a@b.c`,
      `${system},,customer,,bad name,varchar,,,,,,,`,
      `${system},,customer,,"address.lines[].text",varchar,80,,,,,,`,
    ]),
  );
  await page.getByRole("button", { name: "Preview" }).click();

  const rows = previewRows(page);
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(0)).toContainText("Update");
  await expect(rows.nth(1)).toContainText("New");
  await expect(rows.nth(2)).toContainText("Error");
  await expect(rows.nth(2)).toContainText("isn't allowed in a plain name");
  await expect(rows.nth(3)).toContainText("Creates parent address, address.lines[]");
  await expect(page.getByRole("status").filter({ hasText: "2 new fields, 1 update, 0 unchanged, 1 error." })).toBeVisible();

  // Nothing is saved by a preview.
  const before = await apiCall<{ path: string }[]>(page, "GET", `/datasets/${dataset.id}/fields`);
  expect(before.map((f) => f.path)).toEqual(["id"]);

  await page.getByRole("tab", { name: /^Errors/ }).click();
  await expect(rows).toHaveCount(1);

  const scan = await new AxeBuilder({ page }).analyze();
  expect(scan.violations).toEqual([]);

  await page.getByRole("button", { name: "Import 3 rows" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Imported: 2 new fields, 1 field updated, 1 row with errors skipped." })).toBeVisible();

  const after = await apiCall<{ path: string; data_type: string }[]>(page, "GET", `/datasets/${dataset.id}/fields`);
  expect(after.map((f) => f.path).sort()).toEqual(["address", "address.lines[]", "address.lines[].text", "email", "id"]);
  expect(after.find((f) => f.path === "id")?.data_type).toBe("bigint");

  await page.getByRole("link", { name: "Open the catalogue" }).click();
  await expect(page).toHaveURL(/\/catalogue/);
});

test("unknown systems are errors unless create missing is ticked", async ({ page }) => {
  const system = unique("Billing");
  await openImport(page);
  await chooseFile(page, csv([`${system},database,invoice,table,number,varchar,20,,,,,,`]));
  await page.getByRole("button", { name: "Preview" }).click();
  await expect(previewRows(page).first()).toContainText(`System "${system}" doesn't exist`);
  await expect(page.getByRole("button", { name: "Nothing to import" })).toBeDisabled();

  await page.getByRole("checkbox", { name: "Create missing systems and datasets" }).check();
  await page.getByRole("button", { name: "Preview" }).click();
  await expect(page.getByText(`Will create 1 system: ${system}; 1 dataset: ${system} / invoice.`)).toBeVisible();
  await page.getByRole("button", { name: "Import 1 row" }).click();
  await expect(page.getByText(`Created 1 system: ${system}; 1 dataset: ${system} / invoice.`)).toBeVisible();

  const systems = await apiCall<{ name: string; kind: string }[]>(page, "GET", "/systems");
  expect(systems.find((s) => s.name === system)?.kind).toBe("database");
});

test("a file with an unrecognized header keeps Preview disabled until required fields are mapped", async ({ page }) => {
  await openImport(page);
  await chooseFile(page, Buffer.from("system,dataset,path,unknown_col\r\nCRM,c,x,int\r\n"));
  await expect(page.getByRole("alert")).toContainText("Map required field before previewing: data_type");
  await expect(page.getByRole("button", { name: "Preview" })).toBeDisabled();
  await settleAnimations(page);
});

test("viewers don't see the upload", async ({ page }) => {
  const viewer = { username: unique("viewer"), name: "Vi Ewer", password: "viewer-password-123" };
  await createUser(page, { ...viewer, role: "Viewer" });
  await signOut(page);
  await signIn(page, viewer.username, viewer.password);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Import" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Import" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Catalogue fields" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Import catalogue fields" })).toHaveCount(0);
  await expect(page.getByLabel("Fields file")).toHaveCount(0);
});

test("US-903: a new system in the file goes into the chosen project", async ({ page }) => {
  const system = unique("Imported");
  const name = unique("Retail");
  const project = await apiCall<{ id: string }>(page, "POST", "/projects", { name });
  const editor = { username: unique("editor"), name: "Ed Itor", password: "editor-password-1", role: "Editor" as const, allProjects: false };
  await createUser(page, editor);
  const people = await apiCall<{ id: string; username: string }[]>(page, "GET", "/users");
  await apiCall(page, "PUT", `/projects/${project.id}/members/${people.find((u) => u.username === editor.username)!.id}`, { role: "editor" });
  await signOut(page);
  await signIn(page, editor.username, editor.password);

  await openImport(page);
  await chooseFile(page, csv([`${system},database,customer,table,id,int,,,,,,,`]));
  await page.getByLabel("Create missing systems and datasets").check();
  await page.getByRole("button", { name: "Preview" }).click();
  await expect(previewRows(page).first()).toContainText("Error");
  // Choosing the project makes the preview out of date, so it can't be imported as it stands.
  await page.getByLabel("Project (for new systems and import profiles)").selectOption({ label: name });
  await page.getByRole("button", { name: "Re-check preview" }).click();
  await expect(previewRows(page).first()).toContainText("New");
  await page.getByRole("button", { name: "Import 1 row" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Imported: 1 new field" })).toBeVisible();
  const systems = await apiCall<{ name: string; projects: { name: string }[] }[]>(page, "GET", "/systems");
  expect(systems.map((s) => [s.name, s.projects.map((p) => p.name)])).toEqual([[system, [name]]]);
});
