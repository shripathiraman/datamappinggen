import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, apiCall, settleAnimations, signIn, unique } from "./helpers";

interface Created {
  id: string;
}
interface FlowOut extends Created {
  nodes: Created[];
}

async function seedDataset(page: Page, systemPrefix: string, name: string, paths: string[]) {
  const s = await apiCall<Created>(page, "POST", "/systems", { name: unique(systemPrefix), kind: "database" });
  const d = await apiCall<Created>(page, "POST", `/systems/${s.id}/datasets`, { name, kind: "table" });
  for (const path of paths) await apiCall(page, "POST", `/datasets/${d.id}/fields`, { path, data_type: "varchar" });
  return { system: s, dataset: d };
}

test("US-1801: non-standard Fields CSV on header row 4 auto-matches, shows 3 samples, maps unmapped columns, and imports", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const sysName = unique("VendorSys");
  const sys = await apiCall<Created>(page, "POST", "/systems", { name: sysName, kind: "database" });
  await apiCall<Created>(page, "POST", `/systems/${sys.id}/datasets`, { name: "orders", kind: "table" });

  await page.goto("/import");
  await page.getByRole("button", { name: "Import catalogue fields" }).click();
  const file = Buffer.from(
    [
      "Vendor Export v2",
      "Generated 2026-12-21",
      "",
      "Source System,Table Name,AttrCode,SQL Type,ExtraNoise",
      `${sysName},orders,order_id,uuid,foo1`,
      `${sysName},orders,total_amt,decimal,foo2`,
      `${sysName},orders,status,varchar,foo3`,
    ].join("\r\n") + "\r\n",
    "utf8",
  );

  await page.getByLabel("Fields file").setInputFiles({ name: "vendor_fields.csv", mimeType: "text/csv", buffer: file });
  // Initially header row 1 ("Vendor Export v2") leaves all required fields unmapped.
  await expect(page.getByRole("button", { name: "Preview" })).toBeDisabled();
  await expect(page.getByRole("alert")).toContainText("Map required fields before previewing:");

  // Switch header row to 4: recognized columns auto-match, AttrCode stays unmapped.
  await page.getByLabel("Header row").fill("4");
  const mapper = page.getByRole("table", { name: /Map incoming spreadsheet columns/ });
  await expect(mapper.getByRole("row", { name: /Source System/ })).toContainText("Synonym match");
  await expect(mapper.getByRole("row", { name: /Table Name/ })).toContainText("Synonym match");
  await expect(mapper.getByRole("row", { name: /SQL Type/ })).toContainText("Synonym match");
  await expect(mapper.getByRole("row", { name: /AttrCode/ })).toContainText("Unmapped");
  // Displays 3 sample values per column.
  await expect(mapper.getByRole("row", { name: /AttrCode/ })).toContainText("order_id");
  await expect(mapper.getByRole("row", { name: /AttrCode/ })).toContainText("total_amt");
  await expect(mapper.getByRole("row", { name: /AttrCode/ })).toContainText("status");

  // Required `path` is still missing -> Preview remains disabled with inline prompt.
  await expect(page.getByRole("alert")).toContainText("Map required field before previewing: path");
  await expect(page.getByRole("button", { name: "Preview" })).toBeDisabled();

  // Map AttrCode -> path and ignore ExtraNoise.
  await page.getByLabel("Map column AttrCode").selectOption("path");
  await page.getByLabel("Map column ExtraNoise").selectOption("");
  await expect(page.getByRole("button", { name: "Preview" })).toBeEnabled();

  await settleAnimations(page);
  const scan = await new AxeBuilder({ page }).include(".column-mapper").analyze();
  expect(scan.violations).toEqual([]);

  await page.getByRole("button", { name: "Preview" }).click();
  await expect(page.getByRole("status").filter({ hasText: "3 new fields" })).toBeVisible();
  await page.getByRole("button", { name: "Import 3 rows" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Imported: 3 new fields" })).toBeVisible();
});

test("US-1801: non-standard Mappings CSV on header row 4 guards required target_path and imports after mapping", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const project = await apiCall<Created>(page, "POST", "/projects", { name: unique("MapperProj") });
  const flow = await apiCall<FlowOut>(page, "POST", `/projects/${project.id}/flows`, { name: "Orders", scenario: 4 });
  const src = await seedDataset(page, "SrcSys", "orders_src", ["cust_id", "amount"]);
  const dst = await seedDataset(page, "DstSys", "orders_dst", ["customer_id", "total_amount"]);
  const [n1, n2] = flow.nodes.map((n) => n.id) as [string, string];
  await apiCall(page, "PATCH", `/nodes/${n1}`, { dataset_id: src.dataset.id });
  await apiCall(page, "PATCH", `/nodes/${n2}`, { dataset_id: dst.dataset.id });

  await page.goto(`/flows/${flow.id}`);
  await page.getByRole("button", { name: "Import from file" }).click();
  const dialog = page.getByRole("dialog", { name: /^Import mappings/ });

  const file = Buffer.from(
    [
      "Legacy Mapping Sheet",
      "Owner: Integration",
      "",
      "From Field,DestField,Business Rule,UnusedCol",
      "cust_id,customer_id,,drop1",
      "amount,total_amount,,drop2",
    ].join("\r\n") + "\r\n",
    "utf8",
  );

  await dialog.getByLabel("Mappings file").setInputFiles({ name: "legacy_mappings.csv", mimeType: "text/csv", buffer: file });
  await dialog.getByLabel("Header row").fill("4");

  await expect(dialog.getByRole("alert")).toContainText("Map required field before previewing: target_path");
  await expect(dialog.getByRole("button", { name: "Preview" })).toBeDisabled();

  await dialog.getByLabel("Map column DestField").selectOption("target_path");
  await dialog.getByLabel("Map column UnusedCol").selectOption("");
  await expect(dialog.getByRole("button", { name: "Preview" })).toBeEnabled();

  await dialog.getByRole("button", { name: "Preview" }).click();
  await expect(dialog.getByRole("status").filter({ hasText: "2 new mappings" })).toBeVisible();
  await dialog.getByRole("button", { name: "Import 2 rows" }).click();
  await expect(dialog.getByRole("status").filter({ hasText: "Imported: 2 new mappings" })).toBeVisible();
});
