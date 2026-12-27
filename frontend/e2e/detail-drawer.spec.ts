import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, apiCall, signIn, unique } from "./helpers";

async function addSystem(page: Page, name: string, kind = "Application") {
  await page.getByRole("button", { name: "Add system" }).click();
  const dialog = page.getByRole("dialog", { name: "Add system" });
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByLabel("Kind").selectOption({ label: kind });
  await dialog.getByRole("button", { name: "Add system" }).click();
  await expect(page.getByRole("status").getByText(`Added ${name}.`)).toBeVisible();
}

test("US-1203: row click opens right-side drawer, highlights active row, and supports pagination", async ({ page }) => {
  const sysA = unique("DrawerA");
  const sysB = unique("DrawerB");
  await signIn(page, ADMIN.username, ADMIN.password);
  await page.goto("/systems");
  await addSystem(page, sysA);
  await addSystem(page, sysB);

  const rowNames = await page.locator("tbody tr td:first-child a").allTextContents();
  const idxA = rowNames.indexOf(sysA);
  expect(idxA).toBeGreaterThanOrEqual(0);
  const nextName = rowNames[idxA + 1] ?? rowNames[idxA - 1];
  expect(nextName).toBeTruthy();
  const isForward = idxA + 1 < rowNames.length;

  // Click non-interactive cell on row A (not the link or Edit button).
  const rowA = page.getByRole("row", { name: new RegExp(sysA) });
  await rowA.getByText("Application").click();

  const drawer = page.getByRole("dialog", { name: sysA });
  await expect(drawer).toBeVisible();
  await expect(drawer).toHaveClass(/dialog--drawer/);
  await expect(rowA).toHaveClass(/is-selected/);

  // Standard drawer width tier (520px on desktop).
  const box = await drawer.boundingBox();
  expect(Math.round(box?.width ?? 0)).toBe(520);

  // Header pagination controls step to the adjacent record and move the highlight.
  await drawer.getByRole("button", { name: isForward ? "Next record" : "Previous record" }).click();

  const drawerNext = page.getByRole("dialog", { name: nextName });
  await expect(drawerNext).toBeVisible();
  await expect(page.getByRole("row", { name: new RegExp(nextName) })).toHaveClass(/is-selected/);
  await expect(rowA).not.toHaveClass(/is-selected/);

  // Clean form closes immediately on Close button.
  await drawerNext.getByRole("button", { name: "Close" }).click();
  await expect(drawerNext).toBeHidden();
});

test("US-1203: unsaved-changes guard intercepts Close, Escape, and Next record when dirty", async ({ page }) => {
  const sysA = unique("DirtyA");
  const sysB = unique("DirtyB");
  await signIn(page, ADMIN.username, ADMIN.password);
  await page.goto("/systems");
  await addSystem(page, sysA);
  await addSystem(page, sysB);

  const rowNames = await page.locator("tbody tr td:first-child a").allTextContents();
  const idxA = rowNames.indexOf(sysA);
  const nextName = rowNames[idxA + 1] ?? rowNames[idxA - 1];
  const isForward = idxA + 1 < rowNames.length;

  await page.getByRole("row", { name: new RegExp(sysA) }).getByText("Application").click();
  const drawer = page.getByRole("dialog", { name: sysA });
  await drawer.getByLabel("Owner").fill("Unsaved owner");

  // Intercepts Close button.
  await drawer.getByRole("button", { name: "Close" }).click();
  const alert = drawer.getByRole("alert");
  await expect(alert).toContainText("You have unsaved changes.");
  await expect(drawer.getByRole("button", { name: "Keep editing" })).toBeFocused();
  await drawer.getByRole("button", { name: "Keep editing" }).click();
  await expect(alert).toBeHidden();

  // Intercepts Escape key.
  await page.keyboard.press("Escape");
  await expect(drawer.getByRole("alert")).toContainText("You have unsaved changes.");
  await drawer.getByRole("button", { name: "Keep editing" }).click();

  // Intercepts pagination and discards on confirmation.
  await drawer.getByRole("button", { name: isForward ? "Next record" : "Previous record" }).click();
  await expect(drawer.getByRole("alert")).toContainText("You have unsaved changes.");
  await drawer.getByRole("button", { name: "Discard & continue" }).click();
  await expect(page.getByRole("dialog", { name: nextName })).toBeVisible();
});

test("US-1203: nested fields open 640px drawer on parent row click and keep Import API schema as centered modal", async ({ page }) => {
  const sysName = unique("ApiSys");
  const dsName = unique("OrdersApi");
  await signIn(page, ADMIN.username, ADMIN.password);
  await page.goto("/systems");
  await addSystem(page, sysName, "API");
  await page.getByRole("link", { name: sysName }).click();

  await page.getByRole("button", { name: "Add dataset" }).click();
  const dsDrawer = page.getByRole("dialog", { name: "Add dataset" });
  await dsDrawer.getByLabel("Name", { exact: true }).fill(dsName);
  await dsDrawer.getByLabel("Kind").selectOption({ label: "API endpoint" });
  await dsDrawer.getByRole("button", { name: "Add dataset" }).click();
  await page.getByRole("link", { name: dsName }).click();

  // Add a nested field (creates parent `payment` and child `payment.amount`).
  await page.getByRole("button", { name: "Add field" }).click();
  const addFieldDrawer = page.getByRole("dialog", { name: "Add field" });
  await addFieldDrawer.getByLabel("Name or path").fill("payment.amount");
  await addFieldDrawer.getByLabel("Data type").fill("number");
  await addFieldDrawer.getByRole("button", { name: "Add field" }).click();
  await expect(page.getByRole("status").getByText("Added payment.amount.")).toBeVisible();

  // Clicking chevron collapses/expands without opening the drawer.
  await page.getByRole("button", { name: "Collapse payment" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "Expand payment" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // Clicking parent row opens the 640px wide drawer.
  const paymentRow = page.getByRole("row", { name: /\bpayment\b/ }).first();
  await paymentRow.getByText("object").click();
  const fieldDrawer = page.getByRole("dialog", { name: "payment" });
  await expect(fieldDrawer).toBeVisible();
  await expect(fieldDrawer).toHaveClass(/dialog--drawer/);
  await expect(fieldDrawer).toHaveClass(/dialog--wide/);
  const box = await fieldDrawer.boundingBox();
  expect(Math.round(box?.width ?? 0)).toBe(640);

  // Axe accessibility check on open drawer.
  const axe = await new AxeBuilder({ page }).include("dialog[open]").analyze();
  expect(axe.violations).toEqual([]);

  await fieldDrawer.getByRole("button", { name: "Close" }).click();

  // Import API schema stays a 960px centered modal (not a drawer).
  await page.getByRole("button", { name: "Import schema" }).click();
  const importModal = page.getByRole("dialog", { name: "Import API schema" });
  await expect(importModal).toBeVisible();
  await expect(importModal).not.toHaveClass(/dialog--drawer/);
  await expect(importModal).toHaveClass(/dialog--wide/);
});

test("closing a drawer right after a save doesn't ask about unsaved changes", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const name = unique("Quick");
  await apiCall(page, "POST", "/projects", { name });
  await page.goto("/projects");
  await page.getByRole("button", { name: `Edit ${name}` }).click();
  const dialog = page.getByRole("dialog", { name });
  await dialog.getByLabel("Description").fill("Saved");
  // A busy computer: the next frame comes long after the save.
  await page.evaluate(() => {
    window.requestAnimationFrame = (run) => window.setTimeout(() => run(0), 60_000);
  });
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText(`Saved ${name}.`)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});
