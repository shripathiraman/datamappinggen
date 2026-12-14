import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import {
  addDataset,
  addSystem,
  ADMIN,
  createUser,
  flowNodes as nodes,
  newFlow,
  openNewProject,
  openSystem,
  settleAnimations,
  signIn,
  signOut,
  unique,
} from "./helpers";

// US-303 (#19): add, move, remove nodes of a flow and link them to catalogue datasets.

/** A system with one dataset, made through the catalogue screens. */
async function catalogueDataset(page: Page, dataset: string) {
  const system = unique("Shop");
  await addSystem(page, system);
  await openSystem(page, system);
  await addDataset(page, { name: dataset, kind: "Table" });
  await expect(page.getByRole("status").getByText(`Added ${dataset}.`)).toBeVisible();
  return system;
}

async function openFlow(page: Page, { signedIn = false } = {}) {
  await openNewProject(page, { signedIn });
  await newFlow(page, "Checkout", /^1\. UI → API → DB/);
  await expect(page.getByRole("heading", { level: 1, name: "Checkout" })).toBeVisible();
}

const positions = async (page: Page) => (await page.locator(".chain__pos").allTextContents()).map(Number);

test("US-303 AC1: add a node, choose its type and search-select an existing dataset", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const dataset = unique("orders");
  const system = await catalogueDataset(page, dataset);
  await openFlow(page, { signedIn: true });

  await page.getByRole("button", { name: "Add node" }).click();
  const dialog = page.getByRole("dialog", { name: "Add node" });
  await dialog.getByLabel("Type").selectOption("File");
  await dialog.getByLabel("Position").selectOption({ label: "Before 3. DB" });
  await dialog.getByLabel("Label (optional)").fill("Nightly export");
  await dialog.getByLabel("Search datasets").fill(dataset);
  // Enter in the search box searches; it must not submit the node form.
  await dialog.getByLabel("Search datasets").press("Enter");
  await expect(dialog).toBeVisible();
  await expect(nodes(page)).toHaveCount(3);
  await dialog.getByRole("list", { name: "Matching datasets" }).getByRole("button", { name: new RegExp(dataset) }).click();
  await expect(dialog.getByText(`Linked to ${system} › ${dataset}`)).toBeVisible();
  await dialog.getByRole("button", { name: "Add node" }).click();

  await expect(page.getByRole("status").getByText("Added a File node at position 3.")).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect(nodes(page)).toHaveCount(4);
  await expect(nodes(page).nth(2)).toContainText("File");
  await expect(nodes(page).nth(2)).toContainText(`${system} › ${dataset}`);
  await expect(nodes(page).nth(2)).toContainText("Nightly export");
  expect(await positions(page)).toEqual([1, 2, 3, 4]);
  await page.reload();
  await expect(nodes(page).nth(3)).toContainText("DB");
});

test("US-303 AC1: create a dataset inline and link it to an existing node", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const system = unique("Warehouse");
  await addSystem(page, system);
  await openFlow(page, { signedIn: true });

  await page.getByRole("button", { name: "Edit node 3" }).click();
  const dialog = page.getByRole("dialog", { name: "Node 3" });
  await dialog.getByRole("button", { name: "Create a new dataset" }).click();
  const form = dialog.getByRole("group", { name: "New dataset" });
  await form.getByLabel("System").selectOption({ label: system });
  await form.getByLabel("Dataset name").fill("fact_orders");
  await form.getByRole("button", { name: "Create and link" }).click();
  await expect(dialog.getByText(`Linked to ${system} › fact_orders`)).toBeVisible();
  await dialog.getByRole("button", { name: "Save node" }).click();
  await expect(page.getByRole("status").getByText("Saved node 3.")).toBeVisible();
  await expect(nodes(page).nth(2)).toContainText(`${system} › fact_orders`);

  // The dataset is now used by the flow, so the catalogue refuses to delete it.
  await openSystem(page, system);
  await page.getByRole("button", { name: "Edit fact_orders" }).click();
  const ds = page.getByRole("dialog", { name: "fact_orders" });
  await ds.getByRole("button", { name: "Delete dataset" }).click();
  await ds.getByRole("button", { name: "Yes, delete dataset" }).click();
  await expect(ds.getByRole("alert")).toContainText("This dataset is used by 1 flow.");
  await expect(ds.getByRole("list", { name: "Flows using this dataset" })).toContainText("Checkout");
});

test("US-303 AC3: moving and removing nodes keeps positions 1..n", async ({ page }) => {
  await openFlow(page);
  await page.getByRole("button", { name: "Move node 3 earlier" }).click();
  await expect(page.getByRole("status").getByText("Moved node 3 to position 2.")).toBeVisible();
  await expect(nodes(page).nth(1)).toContainText("DB");
  await expect(nodes(page).nth(2)).toContainText("API");
  await expect(page.getByRole("button", { name: "Move node 1 earlier" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Move node 3 later" })).toBeDisabled();

  await page.getByRole("button", { name: "Edit node 2" }).click();
  const dialog = page.getByRole("dialog", { name: "Node 2" });
  await dialog.getByRole("button", { name: "Remove node" }).click();
  await expect(dialog).toContainText("The dataset stays in the catalogue.");
  await dialog.getByRole("button", { name: "Yes, remove node" }).click();
  await expect(page.getByRole("status").getByText("Removed node 2.")).toBeVisible();
  await expect(nodes(page)).toHaveCount(2);
  expect(await positions(page)).toEqual([1, 2]);
  await expect(nodes(page).nth(0)).toContainText("UI");
  await expect(nodes(page).nth(1)).toContainText("API");
});

/**
 * Mappings arrive with E4, so the API never reports any yet. Fake the 409 the API sends when a
 * change would delete mappings, and let the confirmed retry (?confirm=2) through.
 */
async function fakeMappings(page: Page, pattern: string) {
  const calls: string[] = [];
  await page.route(pattern, async (route) => {
    const url = route.request().url();
    calls.push(url);
    if (url.includes("confirm=2")) return route.continue();
    const flow = { id: "f", name: "Checkout", project_id: "p", project_name: "Retail" };
    await route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({
        detail: {
          message: "This change deletes 2 mappings. Confirm to go ahead.",
          mapping_count: 2,
          mappings: [
            { id: "m1", flow, target_path: "order_id" },
            { id: "m2", flow, target_path: "customer.email" },
          ],
        },
      }),
    });
  });
  return calls;
}

test("US-303 AC2: removing a node with mappings lists them and needs a confirm", async ({ page }) => {
  await openFlow(page);
  const calls = await fakeMappings(page, "**/api/nodes/*");
  await page.getByRole("button", { name: "Edit node 2" }).click();
  const dialog = page.getByRole("dialog", { name: "Node 2" });
  await dialog.getByRole("button", { name: "Remove node" }).click();
  await dialog.getByRole("button", { name: "Yes, remove node" }).click();

  const warning = dialog.getByRole("alert");
  await expect(warning).toContainText("This change deletes 2 mappings.");
  await expect(warning.getByRole("list", { name: "Mappings that will be deleted" }).getByRole("listitem")).toHaveText([
    "Checkout → order_id",
    "Checkout → customer.email",
  ]);
  // Cancel keeps the node.
  await warning.getByRole("button", { name: "Cancel" }).click();
  await expect(warning).toBeHidden();
  await expect(nodes(page)).toHaveCount(3);

  await dialog.getByRole("button", { name: "Remove node" }).click();
  await dialog.getByRole("button", { name: "Yes, remove node" }).click();
  await dialog.getByRole("button", { name: "Yes, delete 2 mappings" }).click();
  await expect(page.getByRole("status").getByText("Removed node 2.")).toBeVisible();
  await expect(nodes(page)).toHaveCount(2);
  expect(calls.at(-1)).toContain("confirm=2");
});

test("US-303 AC2: moving a node with mappings lists them and needs a confirm", async ({ page }) => {
  await openFlow(page);
  await fakeMappings(page, "**/api/flows/*/node-order*");
  await page.getByRole("button", { name: "Move node 1 later" }).click();
  const warning = page.getByRole("alert").filter({ hasText: "deletes 2 mappings" });
  await expect(warning).toBeVisible();
  await expect(nodes(page).nth(0)).toContainText("UI"); // nothing moved yet
  await warning.getByRole("button", { name: "Yes, delete 2 mappings" }).click();
  await expect(page.getByRole("status").getByText("Moved node 1 to position 2.")).toBeVisible();
  await expect(nodes(page).nth(0)).toContainText("API");
  await expect(nodes(page).nth(1)).toContainText("UI");
});

test("US-303: a viewer sees nodes but can't change them", async ({ page }) => {
  const viewer = unique("viewer");
  const password = "correct-horse-battery";
  await openFlow(page);
  const url = page.url();
  await createUser(page, { username: viewer, name: "View Only", password, role: "Viewer" });
  await signOut(page);
  await signIn(page, viewer, password);
  await page.goto(url);
  await expect(nodes(page)).toHaveCount(3);
  await expect(page.getByRole("button", { name: "Add node" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Edit node|^Move node/ })).toHaveCount(0);
});

test("US-303: flow page and node dialogs have no axe violations", async ({ page }) => {
  const check = async (where: string) => {
    await settleAnimations(page);
    const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    expect(results.violations.map((v) => `${where}: ${v.id} (${v.nodes.length})`)).toEqual([]);
  };
  await signIn(page, ADMIN.username, ADMIN.password);
  await catalogueDataset(page, unique("orders"));
  await openFlow(page, { signedIn: true });
  await check("flow with node tools");
  await page.getByRole("button", { name: "Add node" }).click();
  const dialog = page.getByRole("dialog", { name: "Add node" });
  await expect(dialog.getByRole("list", { name: "Matching datasets" })).toBeVisible();
  await check("add node dialog");
  await dialog.getByRole("button", { name: "Create a new dataset" }).click();
  await expect(dialog.getByRole("group", { name: "New dataset" })).toBeVisible();
  await check("inline dataset form");
});
