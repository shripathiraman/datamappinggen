import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, apiCall, settleAnimations, signIn, unique, editRow } from "./helpers";

// US-403 (#25): mark target fields "not needed" with a reason, see each hop's completeness, and
// confirm before marking an incomplete flow done. Setup goes through the API.

interface Created {
  id: string;
}
interface Field extends Created {
  path: string;
}
interface FlowOut extends Created {
  nodes: Created[];
}

async function dataset(page: Page, system: string, kind: string, name: string, dsKind: string, paths: string[]) {
  const s = await apiCall<Created>(page, "POST", "/systems", { name: unique(system), kind });
  const d = await apiCall<Created>(page, "POST", `/systems/${s.id}/datasets`, { name, kind: dsKind });
  for (const path of paths) await apiCall(page, "POST", `/datasets/${d.id}/fields`, { path, data_type: "VARCHAR" });
  const fields = await apiCall<Field[]>(page, "GET", `/datasets/${d.id}/fields`);
  return { id: d.id, field: (path: string) => fields.find((f) => f.path === path)!.id };
}

/** Scenario-4 flow (DB → DB): 3 target fields, 2 of them mapped. */
async function seedFlow(page: Page) {
  const project = await apiCall<Created>(page, "POST", "/projects", { name: unique("Retail") });
  const flow = await apiCall<FlowOut>(page, "POST", `/projects/${project.id}/flows`, { name: "Customers", scenario: 4 });
  const src = await dataset(page, "CRM", "database", "customers", "table", ["id", "email", "fax"]);
  const dst = await dataset(page, "Hub", "database", "dim_customer", "table", ["customer_id", "email", "legacy_code"]);
  const [n1, n2] = flow.nodes.map((n) => n.id) as [string, string];
  await apiCall(page, "PATCH", `/nodes/${n1}`, { dataset_id: src.id });
  await apiCall(page, "PATCH", `/nodes/${n2}`, { dataset_id: dst.id });
  await apiCall(page, "PUT", `/flows/${flow.id}/hops/${n1}/${n2}/mappings`, {
    rows: [
      { target_field_id: dst.field("customer_id"), source_field_ids: [src.field("id")] },
      { target_field_id: dst.field("email"), source_field_ids: [src.field("email")] },
    ],
  });
  return { flow };
}

const hop = (page: Page) => page.getByRole("button", { name: /^Hop 1 to 2:/ });
const transform = (page: Page, target: string) => page.getByRole("combobox", { name: `Transformation for ${target}`, exact: true });
const reason = (page: Page, target: string) => page.getByRole("textbox", { name: `Rule for ${target}`, exact: true });

test("US-403 AC1+AC2: a field marked not needed with a reason counts as complete", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { flow } = await seedFlow(page);
  await page.goto(`/flows/${flow.id}`);

  await expect(hop(page)).toContainText("2 / 3");
  await expect(hop(page)).toContainText("66% complete");
  await expect(page.getByText("2 of 3 target fields mapped. 66% complete.")).toBeVisible();

  // No reason yet: held as a draft with a hint, nothing saved.
  await editRow(page, "legacy_code");
  await transform(page, "legacy_code").selectOption("not_needed");
  await expect(reason(page, "legacy_code")).toBeFocused();
  await expect(page.getByText("Not saved: a field marked not needed needs a reason.")).toBeVisible();
  await expect(hop(page)).toContainText("2 / 3");

  await reason(page, "legacy_code").fill("Dropped in the new hub");
  await reason(page, "legacy_code").press("Enter");
  await expect(page.getByRole("status").last().getByText("Marked legacy_code as not needed.")).toBeVisible();
  await expect(page.getByText("2 of 3 target fields mapped, 1 not needed. 100% complete.")).toBeVisible();
  await expect(hop(page)).toContainText("3 / 3");
  await expect(hop(page)).toContainText("Complete");

  // The server agrees.
  await page.reload();
  await expect(hop(page)).toContainText("3 / 3");
  await editRow(page, "legacy_code");
  await expect(transform(page, "legacy_code")).toHaveValue("not_needed");
  await expect(reason(page, "legacy_code")).toHaveValue("Dropped in the new hub");

  // Back to direct with nothing picked: "not mapped" again.
  await transform(page, "legacy_code").selectOption("direct");
  await reason(page, "legacy_code").fill("");
  await reason(page, "legacy_code").press("Enter");
  await expect(hop(page)).toContainText("2 / 3");
});

test("US-403 AC3: marking an incomplete flow done lists its open hops and asks to confirm", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { flow } = await seedFlow(page);
  await page.goto(`/flows/${flow.id}`);

  await page.getByRole("button", { name: "Edit flow" }).click();
  const dialog = page.getByRole("dialog", { name: "Customers" });
  await dialog.getByLabel("Status").selectOption("done");
  await dialog.getByRole("button", { name: "Save changes" }).click();
  const warning = dialog.getByRole("alert");
  await expect(warning).toContainText("1 hop is not complete");
  await expect(warning.getByRole("listitem")).toHaveText(["Hop 1 to 2 (customers → dim_customer): 2 of 3 target fields done (66%)"]);
  await settleAnimations(page);
  const scan = await new AxeBuilder({ page }).include("dialog[open]").analyze();
  expect(scan.violations).toEqual([]);

  // Keep editing: nothing saved, still a draft.
  await dialog.getByRole("button", { name: "Keep editing" }).click();
  await expect(warning).toHaveCount(0);
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await dialog.getByRole("button", { name: "Mark done anyway" }).click();
  await expect(page.getByRole("status").first().getByText("Saved Customers.")).toBeVisible();
  await expect(page.locator(".page__meta .tag")).toHaveText("Done");
});

test("US-403 AC3: a complete flow is marked done without a warning", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { flow } = await seedFlow(page);
  await page.goto(`/flows/${flow.id}`);
  await editRow(page, "legacy_code");
  await transform(page, "legacy_code").selectOption("not_needed");
  await reason(page, "legacy_code").fill("Dropped");
  await reason(page, "legacy_code").press("Enter");
  await expect(hop(page)).toContainText("Complete");

  await page.getByRole("button", { name: "Close row editor" }).click();
  await page.getByRole("button", { name: "Edit flow" }).click();
  const dialog = page.getByRole("dialog", { name: "Customers" });
  await dialog.getByLabel("Status").selectOption("done");
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("status").first().getByText("Saved Customers.")).toBeVisible();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
});

test("US-403: switching a not-needed row to another type doesn't reuse the reason as its rule", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { flow } = await seedFlow(page);
  await page.goto(`/flows/${flow.id}`);

  await editRow(page, "legacy_code");
  await transform(page, "legacy_code").selectOption("not_needed");
  await reason(page, "legacy_code").fill("Dropped in the new hub");
  await reason(page, "legacy_code").press("Enter");
  await expect(page.getByRole("status").last().getByText("Marked legacy_code as not needed.")).toBeVisible();

  await transform(page, "legacy_code").selectOption("constant");
  await expect(reason(page, "legacy_code")).toHaveValue("");
  await expect(page.getByText("Not saved: a constant mapping needs a rule.")).toBeVisible();
});
