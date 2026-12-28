import { expect, test, type Page } from "@playwright/test";
import { ADMIN, addDataset, addSystem, openSystem, signIn, unique } from "./helpers";

/**
 * US-205 "Used in". These pin the screen's layout and order with a fixture shaped like the API
 * contract (backend tests/test_field_usage.py checks the real API with real mappings).
 * The real round trip, a mapping made in the grid then opened from "Used in", is in
 * mappings.spec.ts.
 */

const flow = (name: string) => ({ id: crypto.randomUUID(), name, project_id: crypto.randomUUID(), project_name: "Retail" });
const node = (name: string) => ({ id: crypto.randomUUID(), name });

async function openNewDataset(page: Page) {
  const system = unique("Orders DB");
  await addSystem(page, system);
  await openSystem(page, system);
  await addDataset(page, { name: "Orders", kind: "Table" });
  await expect(page.getByRole("status").getByText("Added Orders.")).toBeVisible();
  await page.getByRole("link", { name: "Orders", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Orders" })).toBeVisible();
  await page.getByRole("button", { name: "Add field" }).click();
  const dialog = page.getByRole("dialog", { name: "Add field" });
  await dialog.getByLabel("Name or path").fill("amount");
  await dialog.getByLabel("Data type").fill("DECIMAL");
  await dialog.getByRole("button", { name: "Add field" }).click();
  await expect(page.getByRole("status").getByText("Added amount.")).toBeVisible();
}

test("US-205: a field's Used in tab lists each flow, node pair and mapping, with links", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  await openNewDataset(page);

  const toDwh = flow("Orders to DWH");
  const billing = flow("Billing feed");
  const usages = (fieldId: string) => [
    {
      mapping_id: crypto.randomUUID(),
      flow: billing,
      source_node: node("Billing API"),
      target_node: node("Orders DB"),
      side: "target",
      field_id: fieldId,
      field_path: "amount",
    },
    {
      mapping_id: crypto.randomUUID(),
      flow: toDwh,
      source_node: node("Orders DB"),
      target_node: node("Staging"),
      side: "source",
      field_id: fieldId,
      field_path: "amount",
    },
  ];
  let served: ReturnType<typeof usages> = [];
  await page.route(/\/api\/fields\/[^/]+\/usage$/, async (route) => {
    const fieldId = route.request().url().split("/").at(-2) ?? "";
    served = usages(fieldId);
    await route.fulfill({ json: { usages: served, hidden_mappings: 0, hidden_flows: 0 } });
  });

  await page.getByRole("button", { name: "Edit amount" }).click();
  const dialog = page.getByRole("dialog", { name: "amount" });
  await expect(dialog.getByRole("tab", { name: "Details" })).toHaveAttribute("aria-selected", "true");
  await dialog.getByRole("tab", { name: "Used in" }).click();
  const panel = dialog.getByRole("tabpanel", { name: "Used in" });
  await expect(panel.getByText("Used by 2 mappings in 2 flows.")).toBeVisible();

  const rows = panel.getByRole("row");
  await expect(rows).toHaveCount(3); // header + 2
  const dwh = rows.filter({ hasText: "Orders to DWH" });
  await expect(dwh).toContainText("Retail ›");
  await expect(dwh).toContainText("Orders DB");
  await expect(dwh).toContainText("Staging");
  await expect(dwh).toContainText("Source");
  await expect(dwh.getByRole("link", { name: "Orders to DWH", exact: true })).toHaveAttribute("href", `/flows/${toDwh.id}`);
  const used = served.find((u) => u.flow.id === toDwh.id);
  await expect(dwh.getByRole("link", { name: /^Open mapping in Orders to DWH/ })).toHaveAttribute(
    "href",
    `/flows/${toDwh.id}?hop=${used?.target_node.id}&src=${used?.source_node.id}&mapping=${used?.mapping_id}`,
  );
  await expect(rows.filter({ hasText: "Billing feed" })).toContainText("Target");

  // Arrow keys move between tabs (WAI-ARIA tabs pattern); Details keeps the edit form.
  await dialog.getByRole("tab", { name: "Used in" }).press("ArrowLeft");
  await expect(dialog.getByRole("tab", { name: "Details" })).toBeFocused();
  await expect(dialog.getByLabel("Data type")).toBeVisible();
});

test("US-205: the dataset lists every use of its fields; an unused field says so", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  await openNewDataset(page);

  // Real API, no flows yet: the empty state.
  await page.getByRole("button", { name: "Edit amount" }).click();
  const dialog = page.getByRole("dialog", { name: "amount" });
  await dialog.getByRole("tab", { name: "Used in" }).click();
  await expect(dialog.getByText("No flow uses this field yet.")).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(page.getByText("No flow uses this dataset yet.")).toBeVisible();

  // One mapping that reads `amount` and writes `order_code` of the same dataset counts once.
  const toDwh = flow("Orders to DWH");
  const mappingId = crypto.randomUUID();
  const hop = { mapping_id: mappingId, flow: toDwh, source_node: node("Orders DB"), target_node: node("Orders DB") };
  await page.route(/\/api\/datasets\/[^/]+\/usage$/, (route) =>
    route.fulfill({
      json: {
        usages: [
          { ...hop, side: "source", field_id: crypto.randomUUID(), field_path: "amount" },
          { ...hop, side: "target", field_id: crypto.randomUUID(), field_path: "order_code" },
        ],
        hidden_mappings: 0,
        hidden_flows: 0,
      },
    }),
  );
  await page.reload();
  const section = page.getByRole("region", { name: "Used in" });
  await expect(section.getByText("Used by 1 mapping in 1 flow.")).toBeVisible();
  await expect(section.getByRole("columnheader", { name: "Field" })).toBeVisible();
  await expect(section.getByRole("row")).toHaveCount(3); // header + one row per field
  await expect(section.getByRole("cell", { name: "order_code", exact: true })).toBeVisible();
});
