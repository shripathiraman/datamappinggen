import { expect, test } from "@playwright/test";
import { ADMIN, addDataset, addProject, addSystem, newFlow, openSystem, signIn } from "./helpers";

test("US-701: global search finds systems, datasets, fields and flows grouped by type", async ({ page }) => {
  const tok = crypto.randomUUID().replaceAll("-", "").slice(0, 10);
  const systemName = `GlobalSys ${tok}`;
  const datasetName = `GlobalTbl ${tok}`;
  const fieldPath = `order.items_${tok}.sku`;
  const projectName = `GlobalProj ${tok}`;
  const flowName = `GlobalFlow ${tok}`;

  await signIn(page, ADMIN.username, ADMIN.password);

  await addSystem(page, systemName);
  await openSystem(page, systemName);
  await addDataset(page, { name: datasetName, kind: "Table" });
  await page.getByRole("link", { name: datasetName, exact: true }).click();
  await page.getByRole("button", { name: "Add field" }).click();
  const dialog = page.getByRole("dialog", { name: "Add field" });
  await dialog.getByLabel("Name or path").fill(fieldPath);
  await dialog.getByLabel("Data type").fill("VARCHAR(64)");
  await dialog.getByRole("button", { name: "Add field" }).click();
  await expect(page.getByRole("status").getByText(`Added ${fieldPath}.`)).toBeVisible();

  await addProject(page, { name: projectName });
  await page.getByRole("link", { name: projectName, exact: true }).click();
  await newFlow(page, flowName, /^Blank/);
  await expect(page.getByRole("heading", { level: 1, name: flowName })).toBeVisible();

  // Focus global search via Ctrl+K shortcut and type uppercase token.
  const searchBox = page.getByRole("search", { name: "Global search" }).getByRole("searchbox");
  await page.keyboard.press("Control+k");
  await expect(searchBox).toBeFocused();
  await searchBox.fill(tok.toUpperCase());

  const dropdown = page.getByRole("region", { name: "Search results" });
  await expect(dropdown).toBeVisible();
  await expect(dropdown.getByRole("region", { name: "Systems" }).getByRole("link", { name: systemName })).toBeVisible();
  await expect(
    dropdown.getByRole("region", { name: "Datasets" }).getByRole("link", { name: `${systemName} › ${datasetName}` }),
  ).toBeVisible();
  await expect(
    dropdown
      .getByRole("region", { name: "Fields" })
      .getByRole("link", { name: `${systemName} › ${datasetName} › ${fieldPath}` }),
  ).toBeVisible();
  await expect(
    dropdown.getByRole("region", { name: "Flows" }).getByRole("link", { name: `${projectName} › ${flowName}` }),
  ).toBeVisible();

  // Press Enter to open full /search page.
  await searchBox.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/search\\?q=${tok.toUpperCase()}`));
  await expect(page.getByRole("heading", { level: 1, name: "Search" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Fields" }).getByText(`${systemName} › ${datasetName} › ${fieldPath}`)).toBeVisible();

  // Clicking a field hit opens the dataset page with that field dialog open.
  await page.getByRole("region", { name: "Fields" }).getByRole("link", { name: new RegExp(fieldPath) }).click();
  await expect(page.getByRole("heading", { level: 1, name: datasetName })).toBeVisible();
  await expect(page.getByRole("dialog", { name: fieldPath })).toBeVisible();
});

test("WCAG 4.1.3: a screen reader hears how the search went", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const tok = crypto.randomUUID().slice(0, 8);
  await addSystem(page, `Heard one ${tok}`);
  const box = page.getByRole("search", { name: "Global search" }).getByRole("searchbox");
  const live = page.locator(".global-search [aria-live=polite]");
  await expect(live).toBeEmpty();

  let answer = () => {};
  const waiting = new Promise<void>((resolve) => (answer = resolve));
  await page.route("**/api/search?*", async (route) => {
    await waiting;
    await route.continue();
  });
  await box.fill(tok);
  await expect(live).toHaveText("Searching…");
  answer();
  await expect(live).toHaveText("1 result shown");
  await page.keyboard.press("Escape");
  await expect(live).toBeEmpty();
  await box.fill(`${tok}-nothing`);
  await expect(live).toHaveText("No matches");
  await page.unroute("**/api/search?*");

  await addSystem(page, `Heard two ${tok}`);
  await page.goto(`/search?q=${tok}`);
  await expect(page.locator(".page > [aria-live=polite]")).toHaveText("2 results shown");

  await page.route("**/api/search?*", (route) => route.fulfill({ status: 500, json: { detail: "Search is down" } }));
  await box.fill(tok);
  await expect(live).toHaveText("Search is down");
});
