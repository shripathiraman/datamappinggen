import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, apiCall, createUser, newFlow, openNewProject, settleAnimations, signIn, signOut, unique } from "./helpers";

// US-302 (#18): create a flow from one of the five scenario templates, or blank.

const nodes = (page: Page) => page.getByRole("list", { name: "Nodes in order" }).getByRole("listitem");

test("US-302 AC1: template 1 creates three empty nodes UI, API, DB", async ({ page }) => {
  const project = await openNewProject(page);
  await newFlow(page, "Checkout order", /^1\. UI → API → DB/);

  await expect(page.getByRole("heading", { level: 1, name: "Checkout order" })).toBeVisible();
  await expect(page.getByRole("status").getByText("Created Checkout order.")).toBeVisible();
  await expect(page.getByText("Scenario: 1. UI → API → DB inside one app")).toBeVisible();
  await expect(nodes(page)).toHaveCount(3);
  await expect(nodes(page).nth(0)).toContainText("UI");
  await expect(nodes(page).nth(1)).toContainText("API");
  await expect(nodes(page).nth(2)).toContainText("DB");
  for (let i = 0; i < 3; i++) await expect(nodes(page).nth(i)).toContainText("No dataset yet");

  // Stored, and listed on the project with its node count.
  await page.reload();
  await expect(nodes(page)).toHaveCount(3);
  await page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: project }).click();
  const row = page.getByRole("row", { name: /Checkout order/ });
  await expect(row.getByRole("cell").nth(2)).toHaveText("3");
});

test("US-302: a blank flow has no nodes; duplicate names are refused", async ({ page }) => {
  await openNewProject(page);
  await newFlow(page, "Scratch", /^Blank/);
  await expect(page.getByRole("heading", { level: 1, name: "Scratch" })).toBeVisible();
  await expect(page.getByText("This flow has no nodes yet.")).toBeVisible();
  await expect(page.getByText("Scenario: Blank")).toBeVisible();

  await page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link").nth(1).click();
  const dialog = await newFlow(page, "SCRATCH", /^Blank/);
  await expect(dialog.getByRole("alert")).toHaveText("This project already has a flow with that name");
});

test("US-302: editing and deleting a flow", async ({ page }) => {
  const project = await openNewProject(page);
  await newFlow(page, "Customers", /^4\. DB → DB/);
  await expect(nodes(page)).toHaveCount(2);

  await page.getByRole("button", { name: "Edit flow" }).click();
  const dialog = page.getByRole("dialog", { name: "Customers" });
  await dialog.getByLabel("Status").selectOption("done");
  await dialog.getByRole("button", { name: "Save changes" }).click();
  // US-403 AC3: its hop has no datasets yet, so done needs a confirm.
  await dialog.getByRole("button", { name: "Mark done anyway" }).click();
  await expect(page.getByRole("status").getByText("Saved Customers.")).toBeVisible();

  await dialog.getByRole("button", { name: "Delete flow" }).click();
  await expect(dialog).toContainText("Its nodes and their mappings are deleted too.");
  await dialog.getByRole("button", { name: "Yes, delete flow" }).click();
  await expect(page.getByRole("heading", { level: 1, name: project })).toBeVisible();
  await expect(page.getByText("No flows yet.")).toBeVisible();
});

test("US-302: a viewer sees flows but can't create them", async ({ page }) => {
  const viewer = unique("viewer");
  const password = "correct-horse-battery";
  const project = await openNewProject(page);
  await newFlow(page, "Ledger", /^5\. API → API/);
  await expect(nodes(page)).toHaveCount(2);
  await createUser(page, { username: viewer, name: "View Only", password, role: "Viewer" });
  await signOut(page);
  await signIn(page, viewer, password);
  await page.goto("/projects");
  await page.getByRole("link", { name: project }).click();
  await expect(page.getByRole("button", { name: "New flow" })).toHaveCount(0);
  await page.getByRole("link", { name: "Ledger" }).click();
  await expect(nodes(page)).toHaveCount(2);
  await page.getByRole("button", { name: "Flow details" }).click();
  await expect(page.getByRole("dialog", { name: "Ledger" }).getByRole("button", { name: "Delete flow" })).toHaveCount(0);
});

test("US-302: project, new-flow dialog and flow pages have no axe violations", async ({ page }) => {
  const check = async (where: string) => {
    await settleAnimations(page);
    const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    expect(results.violations.map((v) => `${where}: ${v.id} (${v.nodes.length})`)).toEqual([]);
  };
  await openNewProject(page);
  await check("project");
  await page.getByRole("button", { name: "New flow" }).click();
  await expect(page.getByRole("dialog", { name: "New flow" })).toBeVisible();
  await check("new flow dialog");
  await page.getByRole("dialog", { name: "New flow" }).getByRole("button", { name: "Close" }).click();
  await newFlow(page, "Orders to mart", /^3\. Source DB/);
  await expect(nodes(page)).toHaveCount(3);
  await check("flow");
});

test("US-302: a new flow starts with its datasets linked, so mapping can begin at once", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  // Sorts first: a list shows at most 500 datasets, and other tests add theirs too.
  const name = unique(`0-start${"-long".repeat(20)}`);
  const system = await apiCall<{ id: string }>(page, "POST", "/systems", { name, kind: "database" });
  for (const table of ["Screen", "Request", "Table"]) {
    const ds = await apiCall<{ id: string }>(page, "POST", `/systems/${system.id}/datasets`, { name: table, kind: "table" });
    await apiCall(page, "POST", `/datasets/${ds.id}/fields`, { path: "email", data_type: "TEXT" });
  }

  await page.goto("/");
  await page.getByRole("link", { name: "New project" }).click();
  const project = page.getByRole("dialog", { name: "Add project" });
  await project.getByLabel("Name").fill(name);
  await project.getByRole("button", { name: "Add project" }).click();
  await page.getByRole("button", { name: "New flow" }).click();
  const dialog = page.getByRole("dialog", { name: "New flow" });
  await dialog.getByLabel("Name").fill("Sign-up");
  // The lists follow the template; UI → API → DB is chosen first.
  await dialog.getByRole("radio", { name: /^4\./ }).check();
  await expect(dialog.getByRole("combobox")).toHaveCount(2);
  await dialog.getByRole("radio", { name: /^Blank/ }).check();
  await expect(dialog.getByRole("combobox")).toHaveCount(0);
  await dialog.getByRole("radio", { name: /^1\./ }).check();
  await dialog.getByLabel("Step 1: UI dataset").selectOption({ label: `${name} › Screen` });
  await dialog.getByLabel("Step 2: API dataset").selectOption({ label: `${name} › Request` });
  await dialog.getByLabel("Step 3: DB dataset").selectOption({ label: `${name} › Table` });
  // A long name doesn't widen the form.
  for (const width of [768, 1366]) {
    await page.setViewportSize({ width, height: 900 });
    const list = dialog.getByLabel("Step 3: DB dataset");
    const [form, field] = await Promise.all([dialog.boundingBox(), list.boundingBox()]);
    expect(field!.x + field!.width).toBeLessThan(form!.x + form!.width);
  }
  await expect(dialog.getByText("Choosing a dataset also shares its system")).toBeVisible();
  await settleAnimations(page);
  const scan = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(scan.violations).toEqual([]);
  await dialog.getByRole("button", { name: "Create flow" }).click();

  await expect(page.getByRole("heading", { level: 1, name: "Sign-up" })).toBeVisible();
  await page.getByRole("button", { name: "Apply all 1 suggestions" }).click();
  await expect(page.getByText("Applied 1 name suggestion.")).toBeVisible();
});

test("US-302: an editor is offered only datasets that the project can use", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const editor = unique("editor");
  await createUser(page, { username: editor, name: "Eve Editor", password: "correct-horse-battery", role: "Editor" });
  const name = unique("Other");
  const system = await apiCall<{ id: string }>(page, "POST", "/systems", { name, kind: "database" });
  await apiCall(page, "POST", `/systems/${system.id}/datasets`, { name: "Table", kind: "table" });
  await signOut(page);
  await signIn(page, editor, "correct-horse-battery");
  await openNewProject(page, { signedIn: true });

  // A long catalogue is cut, and a failed request is explained.
  await page.route("**/api/catalogue/search?*", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), truncated: true } });
  });
  await page.getByRole("button", { name: "New flow" }).click();
  const dialog = page.getByRole("dialog", { name: "New flow" });
  await expect(dialog.getByText("An admin can share more systems with it.")).toBeVisible();
  await expect(dialog.getByText("Only the first 500 are listed")).toBeVisible();
  await expect(dialog.getByLabel("Step 1: UI dataset").getByRole("option")).toHaveCount(1);
  await dialog.getByRole("button", { name: "Close" }).click();
  await page.route("**/api/catalogue/search?*", (route) => route.fulfill({ status: 500, json: { detail: "No luck" } }));
  await page.getByRole("button", { name: "New flow" }).click();
  await expect(dialog.getByRole("alert")).toBeVisible();
});
