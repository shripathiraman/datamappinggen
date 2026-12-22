import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, apiCall, createUser, settleAnimations, signIn, signOut, unique } from "./helpers";

// US-503 (#32): import one hop's mappings from Excel/CSV, on the flow page or on the Import page
// after picking project, flow and hop. Setup goes through the API.

interface Created {
  id: string;
}
interface Field extends Created {
  path: string;
  data_type: string;
}
interface FlowOut extends Created {
  nodes: Created[];
}

const HEADER = "source_paths,target_path,transform_type,rule,note,open_question";
const csv = (rows: string[]) => Buffer.from("﻿" + [HEADER, ...rows].join("\r\n") + "\r\n", "utf8");

async function dataset(page: Page, system: string, name: string, paths: string[]) {
  const s = await apiCall<Created>(page, "POST", "/systems", { name: unique(system), kind: "database" });
  const d = await apiCall<Created>(page, "POST", `/systems/${s.id}/datasets`, { name, kind: "table" });
  for (const path of paths) await apiCall(page, "POST", `/datasets/${d.id}/fields`, { path, data_type: "varchar" });
  return d;
}

/** Scenario-4 flow (DB → DB) with 3 target fields and nothing mapped. */
async function seedFlow(page: Page) {
  const project = await apiCall<Created>(page, "POST", "/projects", { name: unique("Retail") });
  const flow = await apiCall<FlowOut>(page, "POST", `/projects/${project.id}/flows`, { name: "Customers", scenario: 4 });
  const src = await dataset(page, "CRM", "customers", ["id", "first_name", "last_name"]);
  const dst = await dataset(page, "Hub", "dim_customer", ["customer_id", "full_name", "segment"]);
  const [n1, n2] = flow.nodes.map((n) => n.id) as [string, string];
  await apiCall(page, "PATCH", `/nodes/${n1}`, { dataset_id: src.id });
  await apiCall(page, "PATCH", `/nodes/${n2}`, { dataset_id: dst.id });
  return { flow, src, dst };
}

const dialog = (page: Page) => page.getByRole("dialog", { name: /^Import mappings/ });
const previewRows = (page: Page) => dialog(page).getByRole("table", { name: /^Import preview/ }).locator("tbody tr");

async function chooseFile(page: Page, body: Buffer) {
  await dialog(page).getByLabel("Mappings file").setInputFiles({ name: "mappings.csv", mimeType: "text/csv", buffer: body });
}

test("US-503 AC1/AC2: preview a mappings file, then import it into the hop", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { flow } = await seedFlow(page);
  await page.goto(`/flows/${flow.id}`);
  await expect(page.getByText("0 of 3 target fields mapped. 0% complete.")).toBeVisible();

  await page.getByRole("button", { name: "Import from file" }).click();
  await expect(dialog(page)).toBeVisible();
  await chooseFile(
    page,
    csv([
      "id,customer_id,,,,",
      'first_name; last_name,full_name,concat,"First, space, last",,',
      "region,segment,,,,", // unknown source field
      ",segment,,,Who owns this?,yes", // segment twice: an error on the second row
    ]),
  );
  await dialog(page).getByRole("button", { name: "Preview" }).click();

  const rows = previewRows(page);
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(0)).toContainText("New");
  await expect(rows.nth(1)).toContainText("first_name, last_name");
  await expect(rows.nth(2)).toContainText("Error");
  await expect(rows.nth(2)).toContainText("region isn't a field of the source dataset");
  await expect(rows.nth(3)).toContainText("New"); // row 4 is first for segment: row 3 failed
  await expect(dialog(page).getByRole("status")).toContainText("3 new mappings, 0 updates, 0 unchanged, 1 error.");

  await settleAnimations(page);
  const scan = await new AxeBuilder({ page }).include("dialog[open]").analyze();
  expect(scan.violations).toEqual([]);

  // AC2: ticking "Create missing fields" turns the unknown source into a new field.
  await dialog(page).getByRole("checkbox", { name: "Create missing fields" }).check();
  await dialog(page).getByRole("button", { name: "Preview" }).click();
  await expect(rows.nth(2)).toContainText("Creates region");
  await expect(rows.nth(3)).toContainText("Error");
  await expect(rows.nth(3)).toContainText("Row 4 already maps segment");

  await dialog(page).getByRole("button", { name: "Import 3 rows" }).click();
  await expect(dialog(page).getByRole("status")).toContainText("Imported: 3 new mappings, 0 mappings updated, 1 field created, 1 row with errors skipped.");
  await dialog(page).getByRole("button", { name: "Close" }).click();

  // The grid reloads with the imported rows and the diagram follows.
  await expect(page.getByText("3 of 3 target fields mapped. 100% complete.")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Hop 1 to 2:/ })).toContainText("Complete");
});

test("US-503: an exported-style file with nothing new imports nothing", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { flow } = await seedFlow(page);
  await page.goto(`/flows/${flow.id}`);
  await page.getByRole("button", { name: "Import from file" }).click();
  await chooseFile(page, csv([",customer_id,,,,", ",segment,,,,"]));
  await dialog(page).getByRole("button", { name: "Preview" }).click();
  await expect(previewRows(page)).toHaveCount(2);
  await expect(previewRows(page).first()).toContainText("Skipped");
  await expect(dialog(page).getByRole("button", { name: "Nothing to import" })).toBeDisabled();
});

test("US-503: viewers don't get the import button", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { flow } = await seedFlow(page);
  const viewer = { username: unique("viewer"), name: "Vi Ewer", password: "viewer-password-123" };
  await createUser(page, { ...viewer, role: "Viewer" });
  await signOut(page);
  await signIn(page, viewer.username, viewer.password);
  await page.goto(`/flows/${flow.id}`);
  await expect(page.getByRole("heading", { name: /^Mappings/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Import from file" })).toHaveCount(0);
});

test("US-503: fields created by the import have data type unknown", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { flow, dst } = await seedFlow(page);
  await page.goto(`/flows/${flow.id}`);
  await page.getByRole("button", { name: "Import from file" }).click();
  await chooseFile(page, csv(["id,loyalty.tier,,,,"]));
  await dialog(page).getByRole("checkbox", { name: "Create missing fields" }).check();
  await dialog(page).getByRole("button", { name: "Preview" }).click();
  await expect(previewRows(page).first()).toContainText("Creates the target field");
  await expect(previewRows(page).first()).toContainText("Creates loyalty");
  await dialog(page).getByRole("button", { name: "Import 1 row" }).click();
  await expect(dialog(page).getByRole("status")).toContainText("2 fields created");
  const fields = await apiCall<Field[]>(page, "GET", `/datasets/${dst.id}/fields`);
  expect(fields.find((f) => f.path === "loyalty.tier")?.data_type).toBe("unknown");
  expect(fields.find((f) => f.path === "loyalty")?.data_type).toBe("object");
});

test("US-503: the Import page imports a mappings file after picking project, flow and hop", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { flow } = await seedFlow(page);
  const project = await apiCall<{ project_id: string; project_name: string }>(page, "GET", `/flows/${flow.id}`);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Import" }).click();
  await page.getByRole("button", { name: "Import mappings for one hop" }).click();
  const section = page.getByRole("dialog", { name: "Import mappings" });
  await expect(section.getByLabel("Mappings file")).toHaveCount(0);

  await section.getByLabel("Project").selectOption({ label: project.project_name });
  await section.getByLabel("Flow").selectOption({ label: "Customers" });
  await section.getByLabel("Hop").selectOption({ index: 1 });
  await expect(section.getByLabel("Hop")).toContainText(/1\. customers to 2\. dim_customer/);

  await section.getByLabel("Mappings file").setInputFiles({ name: "m.csv", mimeType: "text/csv", buffer: csv(["id,customer_id,,,,"]) });
  await section.getByRole("button", { name: "Preview" }).click();
  await expect(section.getByRole("table", { name: /^Import preview/ }).locator("tbody tr")).toHaveCount(1);
  await settleAnimations(page);
  const scan = await new AxeBuilder({ page }).analyze();
  expect(scan.violations).toEqual([]);

  await section.getByRole("button", { name: "Import 1 row" }).click();
  await expect(section.getByRole("status")).toContainText("Imported: 1 new mapping");
  await section.getByRole("link", { name: "Open this hop's mappings" }).click();
  await expect(page.getByText("1 of 3 target fields mapped. 33% complete.")).toBeVisible();
});

test("US-503: on the Import page a failed flow load can be retried", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { flow } = await seedFlow(page);
  const project = await apiCall<{ project_name: string }>(page, "GET", `/flows/${flow.id}`);
  let fail = true;
  await page.route(`**/api/flows/${flow.id}`, (route) => (fail ? route.fulfill({ status: 500, body: "{}" }) : route.fallback()));
  await page.goto("/import");
  await page.getByRole("button", { name: "Import mappings for one hop" }).click();
  const section = page.getByRole("dialog", { name: "Import mappings" });
  await section.getByLabel("Project").selectOption({ label: project.project_name });
  await section.getByLabel("Flow").selectOption({ label: "Customers" });
  await expect(section.getByRole("alert")).toBeVisible();
  await expect(section.getByLabel("Hop")).toContainText("Couldn't load the flow");
  fail = false;
  await section.getByRole("button", { name: "Try again" }).click();
  await expect(section.getByRole("alert")).toHaveCount(0);
  await section.getByLabel("Hop").selectOption({ index: 1 });
  await expect(section.getByLabel("Mappings file")).toBeVisible();
});
