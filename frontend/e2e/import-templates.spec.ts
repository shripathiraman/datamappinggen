import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { ADMIN, signIn } from "./helpers";
import { readXlsx } from "./xlsx";

// US-501: download import templates.

const FIELD_COLUMNS = ["system", "system_kind", "dataset", "dataset_kind", "path", "data_type", "length", "precision", "scale", "nullable", "is_key", "sensitive", "business_name", "description", "example", "allowed_values"];
const MAPPING_COLUMNS = ["source_paths", "target_path", "transform_type", "rule", "note", "open_question"];

async function download(page: Page, link: string) {
  const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: link }).click()]);
  return { name: file.suggestedFilename(), body: await readFile((await file.path())!) };
}

test.beforeEach(async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Import" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Import" })).toBeVisible();
});

for (const [title, sheet, columns] of [
  ["catalogue fields", "Fields", FIELD_COLUMNS],
  ["mappings for one hop", "Mappings", MAPPING_COLUMNS],
] as const) {
  test(`Excel template for ${title} has a header row, an example row and a README sheet`, async ({ page }) => {
    const file = await download(page, `Excel template for ${title}`);
    expect(file.name).toMatch(/^dmg-(fields|mappings)-template\.xlsx$/);

    const book = readXlsx(file.body);
    expect([...book.keys()]).toEqual([sheet, "README"]);
    const rows = book.get(sheet)!;
    expect(rows[0]).toEqual(columns);
    expect(rows).toHaveLength(2);
    expect(rows[1].some((v) => v !== "")).toBe(true);

    const readme = book.get("README")!;
    const header = readme.findIndex((r) => r[0] === "Column");
    expect(readme[header].slice(0, 3)).toEqual(["Column", "Required", "What to enter"]);
    const explained = readme.slice(header + 1).filter((r) => r[0]);
    expect(explained.map((r) => r[0])).toEqual(columns);
    for (const r of explained) expect(r[2]).not.toBe("");
  });

  test(`CSV template for ${title} has a header row and an example row`, async ({ page }) => {
    const file = await download(page, `CSV template for ${title}`);
    expect(file.name).toMatch(/\.csv$/);
    const lines = file.body.toString("utf8").replace(/^\uFEFF/, "").trim().split("\r\n");
    expect(lines).toHaveLength(2);
    expect(lines[0].split(",")).toEqual(columns);
  });
}

test("the page explains every column for CSV users", async ({ page }) => {
  const fields = page.getByRole("table", { name: "Columns of the catalogue fields template" });
  await expect(fields.getByRole("rowheader")).toHaveText(FIELD_COLUMNS);
  const transform = page.getByRole("table", { name: "Columns of the mappings for one hop template" }).getByRole("row", { name: /^transform_type/ });
  await expect(transform).toContainText("One of: direct, concat, lookup, constant, expression, not_needed");

  const scan = await new AxeBuilder({ page }).analyze();
  expect(scan.violations).toEqual([]);
});
