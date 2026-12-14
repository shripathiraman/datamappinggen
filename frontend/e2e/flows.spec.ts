import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { addProject, ADMIN, createUser, signIn, signOut, unique } from "./helpers";

// US-302 (#18): create a flow from one of the five scenario templates, or blank.

async function openNewProject(page: Page) {
  const name = unique("Retail");
  await signIn(page, ADMIN.username, ADMIN.password);
  await addProject(page, { name });
  await expect(page.getByRole("status").getByText(`Added ${name}.`)).toBeVisible();
  await page.getByRole("link", { name }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  return name;
}

async function newFlow(page: Page, name: string, template: RegExp | string) {
  await page.getByRole("button", { name: "New flow" }).click();
  const dialog = page.getByRole("dialog", { name: "New flow" });
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByRole("radio", { name: template }).check();
  await dialog.getByRole("button", { name: "Create flow" }).click();
  return dialog;
}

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
    // Wait for entry animations (dialog fade-in) so axe measures real colours.
    await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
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
