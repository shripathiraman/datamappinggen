import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, apiCall, flowNodes, settleAnimations, signIn, unique, editRow } from "./helpers";

// US-304 (#20): the flow as a left-to-right diagram with "mapped / total target fields" per hop;
// a hop opens its mapping grid. Setup goes through the API.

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
  const s = await apiCall<Created & { name: string }>(page, "POST", "/systems", { name: unique(system), kind });
  const d = await apiCall<Created>(page, "POST", `/systems/${s.id}/datasets`, { name, kind: dsKind });
  for (const path of paths) await apiCall(page, "POST", `/datasets/${d.id}/fields`, { path, data_type: "VARCHAR" });
  const fields = await apiCall<Field[]>(page, "GET", `/datasets/${d.id}/fields`);
  return { system: s.name, id: d.id, field: (path: string) => fields.find((f) => f.path === path)!.id };
}

/** Scenario-1 flow (UI → API → DB) with datasets on every node and 2 + 1 mappings. */
async function seedFlow(page: Page) {
  const project = await apiCall<Created>(page, "POST", "/projects", { name: unique("Retail") });
  const flow = await apiCall<FlowOut>(page, "POST", `/projects/${project.id}/flows`, { name: "Checkout", scenario: 1 });
  const ui = await dataset(page, "Web", "application", "Checkout form", "ui_screen", ["email", "name", "total"]);
  const api = await dataset(page, "Shop API", "api", "POST /orders", "api_endpoint", ["order.email", "order.name", "order.amount"]);
  const db = await dataset(page, "Orders DB", "database", "orders", "table", ["email", "full_name"]);
  const [n1, n2, n3] = flow.nodes.map((n) => n.id) as [string, string, string];
  for (const [node, d] of [[n1, ui], [n2, api], [n3, db]] as const) await apiCall(page, "PATCH", `/nodes/${node}`, { dataset_id: d.id });
  const map = (s: string, t: string, rows: [string, string][]) =>
    apiCall(page, "PUT", `/flows/${flow.id}/hops/${s}/${t}/mappings`, {
      rows: rows.map(([target, source]) => ({ target_field_id: target, source_field_ids: [source] })),
    });
  await map(n1, n2, [
    [api.field("order.email"), ui.field("email")],
    [api.field("order.amount"), ui.field("total")],
  ]);
  await map(n2, n3, [[db.field("email"), api.field("order.email")]]);
  return { flow, nodes: [n1, n2, n3], systems: [ui.system, api.system, db.system] };
}

const hop = (page: Page, from: number, to: number) => page.getByRole("button", { name: new RegExp(`^Hop ${from} to ${to}:`) });
const grid = (page: Page) => page.getByRole("table", { name: /^Mappings from/ });
const cell = (page: Page, target: string) => page.getByRole("combobox", { name: `Source for ${target}`, exact: true });

test("US-304 AC1+AC2: nodes render left to right with type, system and dataset; each hop shows mapped / total", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { flow, systems } = await seedFlow(page);
  await page.goto(`/flows/${flow.id}`);

  // AC1: position order, type icon + type, system › dataset.
  const nodes = flowNodes(page);
  await expect(nodes).toHaveCount(3);
  const expected = [
    ["1", "UI", `${systems[0]} › Checkout form`],
    ["2", "API", `${systems[1]} › POST /orders`],
    ["3", "DB", `${systems[2]} › orders`],
  ];
  for (const [i, texts] of expected.entries()) {
    for (const t of texts) await expect(nodes.nth(i)).toContainText(t);
    await expect(nodes.nth(i).locator(".chain__type svg")).toBeVisible();
  }
  // Left to right: each node starts further right than the one before (desktop width).
  const xs = await nodes.locator(".chain__node").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().left));
  expect(xs).toEqual([...xs].sort((a, b) => a - b));

  // AC2: leaf target fields only: POST /orders has 3 under the `order` parent; orders has 2.
  await expect(hop(page, 1, 2)).toContainText("2 / 3");
  await expect(hop(page, 1, 2)).toContainText("66% complete");
  await expect(hop(page, 2, 3)).toContainText("1 / 2");
});

test("US-304 AC3: clicking a hop opens its grid, and the grid's edits update the hop's count", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { flow, nodes } = await seedFlow(page);
  await page.goto(`/flows/${flow.id}`);

  await expect(hop(page, 1, 2)).toHaveAttribute("aria-pressed", "true");
  await hop(page, 2, 3).click();
  await expect(page).toHaveURL(new RegExp(`hop=${nodes[2]}`));
  await expect(hop(page, 2, 3)).toHaveAttribute("aria-pressed", "true");
  await expect(hop(page, 1, 2)).toHaveAttribute("aria-pressed", "false");
  await expect(grid(page)).toHaveAccessibleName("Mappings from 2. POST /orders to 3. orders");
  await expect(grid(page).getByRole("rowheader")).toHaveText(["email", "full_name"]);
  await expect(page.getByRole("heading", { level: 2, name: /^Mappings/ })).toBeFocused();

  // Map the last field in the grid: the diagram says the hop is complete, without a reload.
  await editRow(page, "full_name");
  await cell(page, "full_name").fill("order.name");
  await cell(page, "full_name").press("Enter");
  await expect(hop(page, 2, 3)).toContainText("2 / 2");
  await expect(hop(page, 2, 3)).toContainText("Complete");

  // A nested hop is complete once its leaves are mapped; the `order` parent needn't be.
  await hop(page, 1, 2).click();
  await editRow(page, "order.name");
  await cell(page, "order.name").fill("name");
  await cell(page, "order.name").press("Enter");
  await expect(hop(page, 1, 2)).toContainText("3 / 3");
  await expect(hop(page, 1, 2)).toContainText("Complete");
  await expect(page.getByText("3 of 3 target fields mapped (parent objects aren't counted).")).toBeVisible();

  // And it is the server's count too.
  await page.reload();
  await expect(hop(page, 1, 2)).toContainText("3 / 3");
  await expect(hop(page, 2, 3)).toContainText("2 / 2");
});

test("US-304: a hop without datasets says so, and the diagram passes an axe scan", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const project = await apiCall<Created>(page, "POST", "/projects", { name: unique("Empty") });
  const bare = await apiCall<FlowOut>(page, "POST", `/projects/${project.id}/flows`, { name: "Bare", scenario: 4 });
  await page.goto(`/flows/${bare.id}`);
  await expect(hop(page, 1, 2)).toContainText("Link datasets");
  await hop(page, 1, 2).click();
  await expect(page.getByText("Link a dataset to node 1 and node 2 to map this hop.")).toBeVisible();

  const { flow } = await seedFlow(page);
  await page.goto(`/flows/${flow.id}`);
  await expect(hop(page, 1, 2)).toContainText("2 / 3");
  for (const theme of ["light", "dark"]) {
    await page.evaluate((t) => localStorage.setItem("dmg.theme", t), theme);
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await expect(hop(page, 2, 3)).toContainText("1 / 2");
    await settleAnimations(page);
    const results = await new AxeBuilder({ page }).include("section[aria-labelledby='nodes-heading']").analyze();
    expect(results.violations, theme).toEqual([]);
  }
});
