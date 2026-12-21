import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, apiCall, settleAnimations, signIn, unique, editRow } from "./helpers";

// US-404 (#26): type and length warnings on a mapping. Setup goes through the API; the
// mapping is picked in the grid like a user would.

interface Created {
  id: string;
}
interface FlowOut extends Created {
  nodes: Created[];
}
type FieldSpec = { path: string; data_type: string; length?: number };

async function dataset(page: Page, system: string, name: string, fields: FieldSpec[]) {
  const s = await apiCall<Created>(page, "POST", "/systems", { name: unique(system), kind: "database" });
  const d = await apiCall<Created>(page, "POST", `/systems/${s.id}/datasets`, { name, kind: "table" });
  for (const f of fields) await apiCall(page, "POST", `/datasets/${d.id}/fields`, f);
  return d;
}

/** Scenario 4 (DB → DB): a CRM table into a narrower warehouse table. */
async function seedFlow(page: Page) {
  const project = await apiCall<Created>(page, "POST", "/projects", { name: unique("Retail") });
  const flow = await apiCall<FlowOut>(page, "POST", `/projects/${project.id}/flows`, { name: "Customers", scenario: 4 });
  const source = await dataset(page, "CRM", "customers", [
    { path: "email", data_type: "varchar", length: 50 },
    { path: "phone", data_type: "varchar(20)" },
    { path: "age", data_type: "string" },
  ]);
  const target = await dataset(page, "DWH", "dim_customer", [
    { path: "email", data_type: "varchar", length: 20 },
    { path: "phone", data_type: "varchar", length: 20 },
    { path: "age", data_type: "integer" },
  ]);
  for (const [i, d] of [source, target].entries()) await apiCall(page, "PATCH", `/nodes/${flow.nodes[i]!.id}`, { dataset_id: d.id });
  return flow;
}

const cell = (page: Page, target: string) => page.getByRole("combobox", { name: `Source for ${target}`, exact: true });
const warnings = (page: Page, target: string) => page.getByRole("list", { name: `Warnings for ${target}`, exact: true }).getByRole("listitem");
const chips = (page: Page, target: string) => page.getByRole("list", { name: `Sources of ${target}`, exact: true }).getByRole("listitem");

async function pick(page: Page, target: string, source: string) {
  await editRow(page, target);
  await cell(page, target).fill(source);
  await page.getByRole("option", { name: new RegExp(`^${source}`) }).click();
  await expect(page.getByRole("status").getByText(`Mapped ${target}.`)).toBeVisible();
}

test("US-404 AC1: varchar(50) into varchar(20) shows a length warning, and the mapping is saved", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const flow = await seedFlow(page);
  await page.goto(`/flows/${flow.id}`);
  await expect(page.getByRole("heading", { level: 2, name: "Mappings" })).toBeVisible();

  await pick(page, "email", "email");
  await expect(warnings(page, "email")).toHaveText(["Length: email varchar(50) → varchar(20): values longer than 20 are cut"]);
  await expect(page.getByText("1 row has a type or length warning.")).toBeVisible();

  // A source that fits gives no warning.
  await pick(page, "phone", "phone");
  await expect(warnings(page, "phone")).toHaveCount(0);

  // AC3 seen from the grid: the warned mapping is saved and survives a reload.
  await pick(page, "age", "age");
  await expect(warnings(page, "age")).toHaveText([/^Type: age string → integer/]);
  await expect(page.getByText("2 rows have a type or length warning.")).toBeVisible();
  await page.reload();
  await expect(chips(page, "email")).toHaveText(["email"]);
  // US-2003: the row marks the warning; its text is in the row's side panel.
  await expect(page.locator('tr[data-path="email"] .row-status')).toContainText("warning");
  await editRow(page, "email");
  await expect(warnings(page, "email")).toHaveCount(1);
  await expect(page.getByText("3 of 3 target fields mapped.")).toBeVisible();

  // Removing the source clears the warning with the mapping.
  await page.getByRole("button", { name: /^Remove email/ }).click();
  await expect(page.getByRole("status").getByText("Cleared email.")).toBeVisible();
  await expect(warnings(page, "email")).toHaveCount(0);
  await expect(page.getByText("1 row has a type or length warning.")).toBeVisible();
});

test("US-404: warnings pass an accessibility scan in light and dark themes", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const flow = await seedFlow(page);
  await page.goto(`/flows/${flow.id}`);
  await pick(page, "email", "email");
  await expect(warnings(page, "email")).toHaveCount(1);
  for (const theme of ["light", "dark"]) {
    await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
    await settleAnimations(page);
    const results = await new AxeBuilder({ page }).include(".mapping-grid").include('[role="dialog"]').include(".mapping-warnings__summary").analyze();
    expect(results.violations, theme).toEqual([]);
  }
});
