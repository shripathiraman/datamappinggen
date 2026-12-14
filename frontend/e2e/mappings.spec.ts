import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, apiCall, settleAnimations, signIn, unique } from "./helpers";

// US-401 (#23): map the fields of two adjacent nodes in a grid. Setup goes through the API;
// the grid itself is driven like a user would, keyboard first.

interface Created {
  id: string;
}
interface FlowOut extends Created {
  nodes: Created[];
}

/** A dataset with the given field paths (nested paths create their parents). */
async function dataset(page: Page, system: string, kind: string, name: string, dsKind: string, paths: string[]) {
  const s = await apiCall<Created>(page, "POST", "/systems", { name: unique(system), kind });
  const d = await apiCall<Created>(page, "POST", `/systems/${s.id}/datasets`, { name, kind: dsKind });
  for (const path of paths) await apiCall(page, "POST", `/datasets/${d.id}/fields`, { path, data_type: "VARCHAR" });
  return d;
}

/** Scenario-4 flow (DB → DB): a flat customer table into a nested customer payload. */
async function seedFlow(page: Page, { scenario = 4 } = {}) {
  const project = await apiCall<Created>(page, "POST", "/projects", { name: unique("Retail") });
  const flow = await apiCall<FlowOut>(page, "POST", `/projects/${project.id}/flows`, { name: "Customers", scenario });
  const source = await dataset(page, "CRM", "database", "customers", "table", ["customer_id", "first_name", "last_name", "email"]);
  const target = await dataset(page, "Hub", "api", "Customer event", "message", ["customer.id", "customer.name", "customer.email", "status"]);
  const datasets = scenario === 1 ? [source, target, await dataset(page, "DWH", "dwh", "dim_customer", "table", ["customer_key", "full_name"])] : [source, target];
  for (const [i, d] of datasets.entries()) {
    const node = flow.nodes[i];
    if (node) await apiCall(page, "PATCH", `/nodes/${node.id}`, { dataset_id: d.id });
  }
  return { flow, source, target };
}

const grid = (page: Page) => page.getByRole("table", { name: /^Mappings from/ });
const cell = (page: Page, target: string) => page.getByRole("combobox", { name: `Source for ${target}`, exact: true });
const chips = (page: Page, target: string) => page.getByRole("list", { name: `Sources of ${target}`, exact: true }).getByRole("listitem");

/** Pastes `text` into the focused element the way a browser does for Ctrl+V. */
async function pasteInto(page: Page, target: string, text: string) {
  await cell(page, target).focus();
  await cell(page, target).evaluate((el, value) => {
    const data = new DataTransfer();
    data.setData("text/plain", value);
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
}

test("US-401 AC1+AC2: target fields are listed as a tree and each row picks one or several source fields", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { flow } = await seedFlow(page);
  await page.goto(`/flows/${flow.id}`);

  await expect(page.getByRole("heading", { level: 2, name: "Mappings" })).toBeVisible();
  // AC1: every field of node 2's dataset is a row, nested ones under their parent.
  const rows = grid(page).getByRole("rowheader");
  await expect(rows).toHaveText(["customer", "id", "name", "email", "status"]);
  await expect(grid(page).getByRole("row", { name: /^id/ }).locator("code[title]")).toHaveAttribute("title", "customer.id");
  await expect(page.getByText("0 of 4 target fields mapped (parent objects aren't counted).")).toBeVisible();

  // AC2: typing suggests node 1's fields; pick two. Saves are slowed down so the second pick
  // happens while the first is still saving, as when someone types fast.
  await page.route(/\/mappings$/, async (route) => {
    await new Promise((r) => setTimeout(r, 400));
    await route.continue();
  });
  await cell(page, "customer.name").fill("name");
  const options = page.getByRole("listbox", { name: "Source fields for customer.name" }).getByRole("option");
  await expect(options).toHaveText([/^first_name/, /^last_name/]);
  await cell(page, "customer.name").press("Enter");
  await cell(page, "customer.name").fill("last");
  await page.getByRole("option", { name: /^last_name/ }).click();
  await expect(chips(page, "customer.name")).toHaveText(["first_name", "last_name"]);
  await expect(page.getByRole("status").getByText("Mapped customer.name.")).toBeVisible();
  await expect(page.getByText("Saving…")).toHaveCount(0);
  await expect(page.getByText("1 of 4 target fields mapped (parent objects aren't counted).")).toBeVisible();
  await page.unroute(/\/mappings$/);

  // Saved: a reload shows the same picks in the same order.
  await page.reload();
  await expect(chips(page, "customer.name")).toHaveText(["first_name", "last_name"]);

  // Backspace in an empty cell removes the last pick; the chip button removes one too.
  await cell(page, "customer.name").press("Backspace");
  await expect(chips(page, "customer.name")).toHaveText(["first_name"]);
  await page.getByRole("button", { name: "Remove first_name from customer.name" }).click();
  await expect(page.getByRole("status").getByText("Cleared customer.name.")).toBeVisible();
  await expect(chips(page, "customer.name")).toHaveCount(0);
  await expect(page.getByText("0 of 4 target fields mapped (parent objects aren't counted).")).toBeVisible();
});

test("US-401 AC4: Tab moves down the grid and a pasted Excel column fills row by row", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { flow } = await seedFlow(page);
  await page.goto(`/flows/${flow.id}`);
  await expect(grid(page)).toBeVisible();

  // Type, Tab: the best match is taken and focus moves to the next row's source cell.
  await cell(page, "customer.id").fill("cust");
  await page.keyboard.press("Tab");
  await expect(cell(page, "customer.name")).toBeFocused();
  await expect(chips(page, "customer.id")).toHaveText(["customer_id"]);
  // Tab on an empty cell just moves on.
  await page.keyboard.press("Tab");
  await expect(cell(page, "customer.email")).toBeFocused();

  // A column copied from Excel (CRLF lines, extra columns ignored), pasted into the first row.
  // A blank cell leaves its row alone; an unknown name is reported, not guessed.
  await pasteInto(page, "customer", "\r\nCUSTOMER_ID\tignored\r\nfirst_name, last_name\r\nemail\r\nnope\r\n");
  await expect(page.getByRole("status").getByText("Filled 3 rows from the paste.")).toBeVisible();
  await expect(chips(page, "customer.id")).toHaveText(["customer_id"]);
  await expect(chips(page, "customer.name")).toHaveText(["first_name", "last_name"]);
  await expect(chips(page, "customer.email")).toHaveText(["email"]);
  await expect(chips(page, "status")).toHaveCount(0);
  await expect(page.getByRole("alert")).toContainText('status: no source field "nope"');
  await expect(page.getByText("3 of 4 target fields mapped (parent objects aren't counted).")).toBeVisible();

  // Lines past the last row are skipped and said so.
  await pasteInto(page, "status", "email\nemail\n");
  await expect(page.getByRole("alert")).toContainText("1 pasted line goes past the last row");
  await expect(chips(page, "status")).toHaveText(["email"]);

  await page.reload();
  await expect(chips(page, "customer.name")).toHaveText(["first_name", "last_name"]);
  await expect(chips(page, "status")).toHaveText(["email"]);
});

test("US-401: a three-node flow switches hops, and Used in opens the mapping on its hop", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { flow, source } = await seedFlow(page, { scenario: 1 });
  await page.goto(`/flows/${flow.id}`);

  // The flow diagram's hops (US-304) pick the grid.
  const hops = page.getByRole("button", { name: /^Hop \d to \d/ });
  await expect(hops).toHaveText([/Hop 1 to 2/, /Hop 2 to 3/]);
  await expect(hops.first()).toHaveAttribute("aria-pressed", "true");
  await hops.nth(1).click();
  await expect(page).toHaveURL(new RegExp(`hop=${flow.nodes[2]?.id}`));
  await expect(grid(page).getByRole("rowheader")).toHaveText(["customer_key", "full_name"]);
  await cell(page, "full_name").fill("customer.name");
  await cell(page, "full_name").press("Enter");
  await expect(chips(page, "full_name")).toHaveText(["customer.name"]);

  // Back on hop 1, map email so the source dataset has a usage.
  await hops.first().click();
  await cell(page, "customer.email").fill("email");
  await cell(page, "customer.email").press("Enter");
  await expect(chips(page, "customer.email")).toHaveText(["email"]);

  // The source dataset's "Used in" now lists the real mapping and links back to it.
  await page.goto(`/datasets/${source.id}`);
  await page.getByRole("link", { name: /^Open mapping in Customers/ }).click();
  await expect(page).toHaveURL(new RegExp(`/flows/${flow.id}\\?hop=${flow.nodes[1]?.id}&mapping=`));
  await expect(grid(page).locator("tr.is-highlighted")).toContainText("email");
  await expect(hops.first()).toHaveAttribute("aria-pressed", "true");
});

test("US-401: the grid passes an axe scan and a node without a dataset says what to do", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { flow } = await seedFlow(page);
  await page.goto(`/flows/${flow.id}`);
  await cell(page, "customer.name").fill("name");
  await expect(page.getByRole("listbox", { name: "Source fields for customer.name" })).toBeVisible();
  await settleAnimations(page);
  const results = await new AxeBuilder({ page }).include("section[aria-labelledby='mappings-heading']").analyze();
  expect(results.violations).toEqual([]);

  const empty = await apiCall<FlowOut>(page, "POST", `/projects/${(await apiCall<Created>(page, "POST", "/projects", { name: unique("Empty") })).id}/flows`, {
    name: "Bare",
    scenario: 4,
  });
  await page.goto(`/flows/${empty.id}`);
  await expect(page.getByText("Link a dataset to node 1 and node 2 to map this hop.")).toBeVisible();
});
