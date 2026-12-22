import AxeBuilder from "@axe-core/playwright";
import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, apiCall, settleAnimations, signIn, unique } from "./helpers";

// US-504 (#34): download the rejected rows with an error column; big files run in the
// background with a progress indicator.

interface Created {
  id: string;
}

const FIELDS_HEADER = "system,system_kind,dataset,dataset_kind,path,data_type,length,precision,scale,nullable,is_key,description,example";
const csv = (header: string, rows: string[]) => Buffer.from("\uFEFF" + [header, ...rows].join("\r\n") + "\r\n", "utf8");

async function openImport(page: Page) {
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Import" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Import" })).toBeVisible();
  await page.getByRole("button", { name: "Import catalogue fields" }).click();
  await expect(page.getByRole("dialog", { name: "Import catalogue fields" })).toBeVisible();
}

async function seedDataset(page: Page) {
  const system = unique("CRM");
  const s = await apiCall<Created>(page, "POST", "/systems", { name: system, kind: "database" });
  const d = await apiCall<Created>(page, "POST", `/systems/${s.id}/datasets`, { name: "customer", kind: "table" });
  return { system, dataset: d };
}

/** Clicks the link and returns the downloaded file's name and text (without the BOM). */
async function download(page: Page, name: string | RegExp) {
  const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name }).click()]);
  const text = (await readFile(await file.path())).toString("utf8").replace(/^\uFEFF/, "");
  return { filename: file.suggestedFilename(), lines: text.trimEnd().split("\r\n") };
}

test.beforeEach(async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
});

test("US-504 AC1: download the rejected field rows with an error column, after preview and after import", async ({ page }) => {
  const { system, dataset } = await seedDataset(page);
  const good = `${system},,customer,,id,int,,,,,,,`;
  const badLength = `${system},,customer,,email,varchar,lots,,,,,Email address,a@b.c`;
  const badName = `${system},,customer,,bad name,varchar,,,,,,,`;
  await openImport(page);
  await page.getByLabel("Fields file").setInputFiles({ name: "fields.csv", mimeType: "text/csv", buffer: csv(FIELDS_HEADER, [good, badLength, badName]) });
  await page.getByRole("button", { name: "Preview" }).click();
  await expect(page.getByRole("status").filter({ hasText: "1 new field, 0 updates, 0 unchanged, 2 errors." })).toBeVisible();

  const preview = await download(page, "Download 2 rows with errors");
  expect(preview.filename).toBe("dmg-fields-preview-errors.csv");
  expect(preview.lines).toHaveLength(3);
  expect(preview.lines[0]).toBe(`${FIELDS_HEADER},error`);
  // The original row, cell for cell, then the reason.
  expect(preview.lines[1]?.startsWith(`${badLength},`)).toBe(true);
  expect(preview.lines[1]).toContain("length");
  expect(preview.lines[2]?.startsWith(`${badName},`)).toBe(true);
  expect(preview.lines[2]).toContain("isn't allowed in a plain name");

  await settleAnimations(page);
  const scan = await new AxeBuilder({ page }).analyze();
  expect(scan.violations).toEqual([]);

  await page.getByRole("button", { name: "Import 1 row" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Imported: 1 new field, 0 fields updated, 2 rows with errors skipped." })).toBeVisible();
  const imported = await download(page, "Download 2 rows with errors");
  expect(imported.filename).toBe("dmg-fields-errors.csv");
  expect(imported.lines.slice(1).map((l) => l.split(",")[4])).toEqual(["email", "bad name"]);

  const fields = await apiCall<{ path: string }[]>(page, "GET", `/datasets/${dataset.id}/fields`);
  expect(fields.map((f) => f.path)).toEqual(["id"]);
});

test("US-504 AC1: a clean file offers no error report", async ({ page }) => {
  const { system } = await seedDataset(page);
  await openImport(page);
  await page.getByLabel("Fields file").setInputFiles({ name: "fields.csv", mimeType: "text/csv", buffer: csv(FIELDS_HEADER, [`${system},,customer,,id,int,,,,,,,`]) });
  await page.getByRole("button", { name: "Preview" }).click();
  await expect(page.getByRole("status").filter({ hasText: "1 new field" })).toBeVisible();
  await expect(page.getByRole("link", { name: /with errors/ })).toHaveCount(0);
});

test("US-504 AC1: the mapping import dialog offers the rejected rows too", async ({ page }) => {
  const project = await apiCall<Created>(page, "POST", "/projects", { name: unique("Retail") });
  const flow = await apiCall<Created & { nodes: Created[] }>(page, "POST", `/projects/${project.id}/flows`, { name: "Customers", scenario: 4 });
  const ids: string[] = [];
  for (const [sys, paths] of [
    ["CRM", ["id", "name"]],
    ["Hub", ["customer_id", "full_name"]],
  ] as const) {
    const s = await apiCall<Created>(page, "POST", "/systems", { name: unique(sys), kind: "database" });
    const d = await apiCall<Created>(page, "POST", `/systems/${s.id}/datasets`, { name: "t", kind: "table" });
    for (const path of paths) await apiCall(page, "POST", `/datasets/${d.id}/fields`, { path, data_type: "varchar" });
    ids.push(d.id);
  }
  await apiCall(page, "PATCH", `/nodes/${flow.nodes[0]!.id}`, { dataset_id: ids[0] });
  await apiCall(page, "PATCH", `/nodes/${flow.nodes[1]!.id}`, { dataset_id: ids[1] });

  await page.goto(`/flows/${flow.id}`);
  await page.getByRole("button", { name: "Import from file" }).click();
  const dialog = page.getByRole("dialog", { name: /^Import mappings/ });
  const header = "source_paths,target_path,transform_type,rule,note,open_question";
  await dialog.getByLabel("Mappings file").setInputFiles({ name: "m.csv", mimeType: "text/csv", buffer: csv(header, ["id,customer_id,,,,", "nope,full_name,,,,"]) });
  await dialog.getByRole("button", { name: "Preview" }).click();
  await expect(dialog.getByText(/1 new mapping, 0 updates, 0 unchanged, 1 error\./)).toBeVisible();
  const report = await download(page, "Download 1 row with errors");
  expect(report.filename).toBe("dmg-mappings-preview-errors.csv");
  expect(report.lines[0]).toBe(`${header},error`);
  expect(report.lines[1]?.startsWith("nope,full_name,,,,,")).toBe(true);
  expect(report.lines[1]).toContain("nope");
});

test("US-504 AC2: a file over 10,000 rows is checked in the background with a progress indicator", async ({ page }) => {
  test.slow();
  const { system, dataset } = await seedDataset(page);
  const n = 10_001;
  const rows = Array.from({ length: n }, (_, i) => `${system},,customer,,f${i},varchar,,,,,,,`);
  rows[42] = `${system},,customer,,f42,varchar,many,,,,,,`;
  await openImport(page);
  await page.getByLabel("Fields file").setInputFiles({ name: "big.csv", mimeType: "text/csv", buffer: csv(FIELDS_HEADER, rows) });

  await page.getByRole("button", { name: "Preview" }).click();
  await expect(page.getByRole("progressbar", { name: "Import progress" })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "10,000 new fields, 0 updates, 0 unchanged, 1 error." })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole("progressbar", { name: "Import progress" })).toHaveCount(0);
  await expect(page.getByText("Showing the first 1,000 of 10,001 rows.")).toBeVisible();

  await page.getByRole("button", { name: "Import 10,000 rows" }).click();
  await expect(page.getByRole("progressbar", { name: "Import progress" })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "Imported: 10,000 new fields" })).toBeVisible({ timeout: 60_000 });
  const report = await download(page, "Download 1 row with errors");
  expect(report.lines).toHaveLength(2);
  expect(report.lines[1]?.startsWith(rows[42]!)).toBe(true);
  const fields = await apiCall<unknown[]>(page, "GET", `/datasets/${dataset.id}/fields`);
  expect(fields).toHaveLength(10_000);
});

test("US-504 AC2: the progress indicator shows how many rows have been checked", async ({ page }) => {
  const { system } = await seedDataset(page);
  let polls = 0;
  let release = false;
  // Hold the job at a known point so the indicator can be read, then let it finish for real.
  await page.route(/\/api\/imports\/jobs\/[0-9a-f-]{36}$/, async (route) => {
    polls += 1;
    if (release) return route.fallback();
    const job = await (await route.fetch()).json();
    await route.fulfill({ json: { ...job, status: "running", processed: 5000, total: 12000, result: null, error_report_url: null } });
  });
  await openImport(page);
  await page.getByLabel("Fields file").setInputFiles({ name: "fields.csv", mimeType: "text/csv", buffer: csv(FIELDS_HEADER, [`${system},,customer,,id,int,,,,,,,`]) });
  await page.getByRole("button", { name: "Preview" }).click();

  const bar = page.getByRole("progressbar", { name: "Import progress" });
  await expect(page.getByText("Checking rows: 5,000 of 12,000")).toBeVisible();
  await expect(bar).toHaveAttribute("value", "5000");
  await expect(bar).toHaveAttribute("max", "12000");
  await expect(page.getByRole("button", { name: "Checking…" })).toBeDisabled();
  await settleAnimations(page);
  const scan = await new AxeBuilder({ page }).analyze();
  expect(scan.violations).toEqual([]);

  release = true;
  await expect(page.getByRole("status").filter({ hasText: "1 new field" })).toBeVisible();
  await expect(bar).toHaveCount(0);
  expect(polls).toBeGreaterThan(1);
});

test("US-504: a file with unmapped required columns shows the missing fields and no progress", async ({ page }) => {
  await openImport(page);
  await page.getByLabel("Fields file").setInputFiles({ name: "fields.csv", mimeType: "text/csv", buffer: csv("system,dataset,colour", ["a,b,c"]) });
  await expect(page.getByRole("alert")).toContainText("Map required fields before previewing: path, data_type");
  await expect(page.getByRole("button", { name: "Preview" })).toBeDisabled();
  await expect(page.getByRole("progressbar", { name: "Import progress" })).toHaveCount(0);
});

test("US-504: a failed progress check is retried while the import keeps running", async ({ page }) => {
  const { system } = await seedDataset(page);
  let failures = 0;
  await page.route(/\/api\/imports\/jobs\/[0-9a-f-]{36}$/, async (route) => {
    if (failures < 2) {
      failures += 1;
      return route.fulfill({ status: 502, body: "Bad gateway" });
    }
    return route.fallback();
  });
  await openImport(page);
  await page.getByLabel("Fields file").setInputFiles({ name: "fields.csv", mimeType: "text/csv", buffer: csv(FIELDS_HEADER, [`${system},,customer,,id,int,,,,,,,`]) });
  await page.getByRole("button", { name: "Preview" }).click();
  await expect(page.getByRole("status").filter({ hasText: "1 new field" })).toBeVisible({ timeout: 15_000 });
  expect(failures).toBe(2);
  await expect(page.getByRole("alert")).toHaveCount(0);
});
