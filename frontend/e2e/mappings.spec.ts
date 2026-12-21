import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, apiCall, settleAnimations, signIn, unique, editRow } from "./helpers";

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
const transform = (page: Page, target: string) => page.getByRole("combobox", { name: `Transformation for ${target}`, exact: true });
const rule = (page: Page, target: string) => page.getByRole("textbox", { name: `Rule for ${target}`, exact: true });
const chips = (page: Page, target: string) => page.getByRole("list", { name: `Sources of ${target}`, exact: true }).getByRole("listitem");

/** Pastes `text` into the focused element the way a browser does for Ctrl+V. */
async function pasteInto(page: Page, target: string, text: string) {
  await editRow(page, target);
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
  await expect(grid(page).getByRole("row", { name: /^id/ }).locator("th code[title]")).toHaveAttribute("title", "customer.id");
  await expect(page.getByText("0 of 4 target fields mapped (parent objects aren't counted).")).toBeVisible();

  // AC2: typing suggests node 1's fields; pick two. Saves are slowed down so the second pick
  // happens while the first is still saving, as when someone types fast.
  await page.route(/\/mappings$/, async (route) => {
    await new Promise((r) => setTimeout(r, 400));
    await route.continue();
  });
  await editRow(page, "customer.name");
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
  // US-402: two sources make the row a concat, which waits for its rule before saving.
  await editRow(page, "customer.name");
  await expect(transform(page, "customer.name")).toHaveValue("concat");
  await expect(page.getByText("Not saved: a concat mapping needs a rule.")).toBeVisible();
  await rule(page, "customer.name").fill("first_name + ' ' + last_name");
  await rule(page, "customer.name").press("Enter");
  await expect(page.getByRole("status").getByText("Saved customer.name as concat.")).toBeVisible();

  // Saved: a reload shows the same picks in the same order.
  await page.reload();
  await expect(chips(page, "customer.name")).toHaveText(["first_name", "last_name"]);

  // Back to direct: two sources don't fit, so it waits; Backspace drops one and it saves.
  await editRow(page, "customer.name");
  await expect(rule(page, "customer.name")).toHaveValue("first_name + ' ' + last_name");
  await transform(page, "customer.name").selectOption("direct");
  await expect(page.getByText(/Not saved: a direct mapping takes one source field, not 2: use concat or expression/)).toBeVisible();
  // Backspace in an empty cell removes the last pick; the chip button removes one too.
  await cell(page, "customer.name").press("Backspace");
  await expect(page.getByRole("status").getByText("Mapped customer.name.")).toBeVisible();
  await expect(chips(page, "customer.name")).toHaveText(["first_name"]);
  await page.getByRole("button", { name: "Remove first_name from customer.name" }).click();
  await expect(page.getByRole("status").getByText("Cleared customer.name.")).toBeVisible();
  await expect(chips(page, "customer.name")).toHaveCount(0);
  await expect(page.getByText("0 of 4 target fields mapped (parent objects aren't counted).")).toBeVisible();
});

test("US-406 AC1+AC2: accept normalized-name suggestions only for unmapped rows", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { flow, target } = await seedFlow(page);
  await apiCall(page, "POST", `/datasets/${target.id}/fields`, { path: "CustomerId", data_type: "VARCHAR" });
  await page.goto(`/flows/${flow.id}`);

  const apply = page.getByRole("button", { name: "Apply all 2 suggestions" });
  await expect(apply).toBeVisible();
  // Keep the existing email match; applying the remaining suggestion must not rewrite this row.
  await editRow(page, "customer.email");
  await cell(page, "customer.email").fill("email");
  await cell(page, "customer.email").press("Enter");
  await expect(chips(page, "customer.email")).toHaveText(["email"]);
  await expect(page.getByRole("button", { name: "Apply all 1 suggestions" })).toBeVisible();

  await page.getByRole("button", { name: "Close row editor" }).click();
  await page.getByRole("button", { name: "Apply all 1 suggestions" }).click();
  await expect(page.getByRole("status").getByText("Applied 1 name suggestion.")).toBeVisible();
  await expect(chips(page, "CustomerId")).toHaveText(["customer_id"]);
  await expect(chips(page, "customer.email")).toHaveText(["email"]);
  await expect(page.getByRole("button", { name: /Apply all/ })).toHaveCount(0);
});

test("US-401 AC4: Tab moves down the grid and a pasted Excel column fills row by row", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { flow } = await seedFlow(page);
  await page.goto(`/flows/${flow.id}`);
  await expect(grid(page)).toBeVisible();

  // Type, Tab: the best match is taken and focus moves to the next row's source cell.
  await editRow(page, "customer.id");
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
  await expect(page.getByRole("status").getByText("Filled 2 rows from the paste.")).toBeVisible();
  await expect(chips(page, "customer.id")).toHaveText(["customer_id"]);
  await expect(chips(page, "customer.name")).toHaveText(["first_name", "last_name"]);
  await expect(chips(page, "customer.email")).toHaveText(["email"]);
  await expect(chips(page, "status")).toHaveCount(0);
  await expect(page.getByRole("alert")).toContainText('status: no source field "nope"');
  // US-402: a two-field cell becomes a concat waiting for its rule, and the paste says so.
  await expect(page.getByRole("alert")).toContainText("customer.name: a concat mapping needs a rule. Finish it in its row to save it.");
  await expect(page.getByText("2 of 4 target fields mapped (parent objects aren't counted).")).toBeVisible();
  await editRow(page, "customer.name");
  await rule(page, "customer.name").fill("first + last");
  await rule(page, "customer.name").blur();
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
  await editRow(page, "full_name");
  await cell(page, "full_name").fill("customer.name");
  await cell(page, "full_name").press("Enter");
  await expect(chips(page, "full_name")).toHaveText(["customer.name"]);

  // Back on hop 1, map email so the source dataset has a usage.
  await hops.first().click();
  await editRow(page, "customer.email");
  await cell(page, "customer.email").fill("email");
  await cell(page, "customer.email").press("Enter");
  await expect(chips(page, "customer.email")).toHaveText(["email"]);

  // The source dataset's "Used in" now lists the real mapping and links back to it.
  await page.goto(`/datasets/${source.id}`);
  await page.getByRole("link", { name: /^Open mapping in Customers/ }).click();
  // US-1601: the link also names the hop's source node, so N:1 hops open the right branch.
  await expect(page).toHaveURL(new RegExp(`/flows/${flow.id}\\?hop=${flow.nodes[1]?.id}&src=${flow.nodes[0]?.id}&mapping=`));
  await expect(grid(page).locator("tr.is-highlighted")).toContainText("email");
  await expect(hops.first()).toHaveAttribute("aria-pressed", "true");
});

test("US-401: the grid passes an axe scan and a node without a dataset says what to do", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { flow } = await seedFlow(page);
  await page.goto(`/flows/${flow.id}`);
  await editRow(page, "customer.name");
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

test("US-402 AC1: each mapping picks direct, concat, lookup, constant or expression with its rule", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { flow } = await seedFlow(page);
  await page.goto(`/flows/${flow.id}`);
  await expect(grid(page)).toBeVisible();

  await editRow(page, "customer.id");
  await expect(transform(page, "customer.id").getByRole("option")).toHaveText(["Direct", "Concat", "Lookup", "Constant", "Expression", "Not needed"]);
  await expect(transform(page, "customer.id")).toHaveValue("direct");

  // Lookup: pick the source, choose the type; focus goes to the rule, which saves on Enter.
  await cell(page, "customer.id").fill("customer_id");
  await cell(page, "customer.id").press("Enter");
  await expect(page.getByRole("status").getByText("Mapped customer.id.")).toBeVisible();
  await transform(page, "customer.id").selectOption("lookup");
  await expect(rule(page, "customer.id")).toBeFocused();
  await expect(page.getByText("Not saved: a lookup mapping needs a rule.")).toBeVisible();
  await page.keyboard.type("ref.customer_keys by customer_id");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status").getByText("Saved customer.id as lookup.")).toBeVisible();

  // Constant: no source at all; the source cell says so.
  await editRow(page, "status");
  await rule(page, "status").fill("'ACTIVE'");
  await transform(page, "status").selectOption("constant");
  await expect(page.getByRole("status").getByText("Saved status as constant.")).toBeVisible();
  await expect(grid(page).getByRole("row", { name: /^status/ })).toContainText("No source: a constant");

  // Expression with a source.
  await editRow(page, "customer.email");
  await cell(page, "customer.email").fill("email");
  await cell(page, "customer.email").press("Enter");
  await transform(page, "customer.email").selectOption("expression");
  await rule(page, "customer.email").fill("lower(email)");
  await rule(page, "customer.email").blur();
  await expect(page.getByRole("status").getByText("Saved customer.email as expression.")).toBeVisible();
  await expect(page.getByText("3 of 4 target fields mapped (parent objects aren't counted).")).toBeVisible();

  // Escape in the rule box puts the saved rule back; Undo drops an unsaved edit.
  await rule(page, "customer.email").fill("upper(email)");
  await rule(page, "customer.email").press("Escape");
  await expect(rule(page, "customer.email")).toHaveValue("lower(email)");
  await rule(page, "customer.email").fill("");
  await rule(page, "customer.email").press("Enter");
  await expect(page.getByText("Not saved: an expression mapping needs a rule.")).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(transform(page, "customer.email")).toHaveValue("expression");
  await expect(rule(page, "customer.email")).toHaveValue("lower(email)");

  // Saved: a reload shows every type and rule.
  await page.reload();
  await editRow(page, "customer.id");
  await expect(transform(page, "customer.id")).toHaveValue("lookup");
  await expect(rule(page, "customer.id")).toHaveValue("ref.customer_keys by customer_id");
  await editRow(page, "status");
  await expect(transform(page, "status")).toHaveValue("constant");
  await expect(rule(page, "status")).toHaveValue("'ACTIVE'");
  await editRow(page, "customer.email");
  await expect(transform(page, "customer.email")).toHaveValue("expression");

  // A server refusal shows on the row, and the grid goes back to what was saved.
  await page.route(/\/mappings$/, (route) => route.fulfill({ status: 422, contentType: "application/json", body: JSON.stringify({ detail: "status: a constant mapping needs a rule." }) }));
  await editRow(page, "status");
  await rule(page, "status").fill("'X'");
  await rule(page, "status").press("Enter");
  // US-2003: the message is in the row's side panel; the row's status says the save failed.
  await expect(page.getByRole("complementary", { name: "Edit mapping for status" })).toContainText("status: a constant mapping needs a rule.");
  await expect(grid(page).getByRole("row", { name: /^status/ })).toContainText("Save failed");
  await expect(rule(page, "status")).toHaveValue("'ACTIVE'");
  await page.unroute(/\/mappings$/);

  await settleAnimations(page);
  const results = await new AxeBuilder({ page }).include("section[aria-labelledby='mappings-heading']").analyze();
  expect(results.violations).toEqual([]);
});

test("US-402: a direct mapping saved with two sources before types existed is flagged", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { flow } = await seedFlow(page);
  // The API refuses this now, so fake what an older save left behind.
  await page.route(/\/hops\/[^/]+\/[^/]+$/, async (route) => {
    const response = await route.fetch();
    const hop = await response.json();
    const name = hop.target_fields.find((f: { path: string }) => f.path === "customer.name");
    const sources = hop.source_fields.filter((f: { name: string }) => f.name.endsWith("_name")).map((f: { id: string }) => f.id);
    hop.mappings.push({ id: "legacy", target_field_id: name.id, source_field_ids: sources, transform_type: "direct", rule: null, warnings: [], audit: { created_at: "", created_by: null, updated_at: "", updated_by: null } });
    await route.fulfill({ response, json: hop });
  });
  await page.goto(`/flows/${flow.id}`);
  await expect(chips(page, "customer.name")).toHaveText(["first_name", "last_name"]);
  await editRow(page, "customer.name");
  await expect(page.getByRole("complementary", { name: "Edit mapping for customer.name" })).toContainText("Saved before types existed: a direct mapping takes one source.");
  await editRow(page, "customer.name");
  await transform(page, "customer.name").selectOption("concat");
  await expect(page.getByText("Not saved: a concat mapping needs a rule.")).toBeVisible();
});

test("Review fixes: clearing, not needed, paste and Undo don't lose or save the wrong thing", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { flow } = await seedFlow(page);
  await page.goto(`/flows/${flow.id}`);
  await expect(grid(page)).toBeVisible();

  // Removing the only source of a lookup clears the row, as on a direct row.
  await editRow(page, "customer.id");
  await cell(page, "customer.id").fill("customer_id");
  await cell(page, "customer.id").press("Enter");
  await transform(page, "customer.id").selectOption("lookup");
  await page.keyboard.type("ref.keys");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status").getByText("Saved customer.id as lookup.")).toBeVisible();
  await page.getByRole("button", { name: "Remove customer_id from customer.id" }).click();
  await expect(page.getByRole("status").getByText("Cleared customer.id.")).toBeVisible();
  await editRow(page, "customer.id");
  await expect(transform(page, "customer.id")).toHaveValue("direct");

  // "Not needed" on a row with a rule asks for a reason instead of reusing the rule.
  await editRow(page, "customer.email");
  await cell(page, "customer.email").fill("email");
  await cell(page, "customer.email").press("Enter");
  await transform(page, "customer.email").selectOption("expression");
  await rule(page, "customer.email").fill("lower(email)");
  await rule(page, "customer.email").press("Enter");
  await expect(page.getByRole("status").getByText("Saved customer.email as expression.")).toBeVisible();
  await transform(page, "customer.email").selectOption("not_needed");
  await expect(page.getByText("Not saved: a field marked not needed needs a reason.")).toBeVisible();
  await expect(rule(page, "customer.email")).toHaveValue("");
  // Undo after typing (without Enter) drops the text: the blur must not save it first.
  await rule(page, "customer.email").fill("Not used");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(transform(page, "customer.email")).toHaveValue("expression");
  await expect(rule(page, "customer.email")).toHaveValue("lower(email)");
  await page.reload();
  await editRow(page, "customer.email");
  await expect(transform(page, "customer.email")).toHaveValue("expression");
  await expect(chips(page, "customer.email")).toHaveText(["email"]);

  // A pasted cell of separators only is blank (the mapping stays); a constant row is skipped and said.
  await editRow(page, "status");
  await rule(page, "status").fill("'ACTIVE'");
  await transform(page, "status").selectOption("constant");
  await expect(page.getByRole("status").getByText("Saved status as constant.")).toBeVisible();
  await pasteInto(page, "customer.email", ",\nfirst_name");
  await expect(page.getByText("status: a constant takes no source fields, so this row was skipped")).toBeVisible();
  await page.reload();
  await expect(chips(page, "customer.email")).toHaveText(["email"]);
  await editRow(page, "status");
  await expect(transform(page, "status")).toHaveValue("constant");
});
