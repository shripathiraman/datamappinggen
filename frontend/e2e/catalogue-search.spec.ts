import { expect, test, type Page } from "@playwright/test";
import { ADMIN, addDataset, addSystem, openSystem, signIn } from "./helpers";

/** The full paths of the rows shown, as `system › dataset › path`. */
const shownPaths = (page: Page) => page.getByTestId("hit-path").evaluateAll((els) => els.map((e) => e.getAttribute("data-path")));

test("US-206: filter the catalogue by text, level and type, each hit with its full path", async ({ page }) => {
  // A token no other test data contains, so the matches are exactly what this test adds.
  const tok = crypto.randomUUID().replaceAll("-", "").slice(0, 10);
  const system = `Search CRM ${tok}`;
  const dataset = `Customers ${tok}`;
  const fieldPath = `profile.email_${tok}`;

  await signIn(page, ADMIN.username, ADMIN.password);
  await addSystem(page, system);
  await openSystem(page, system);
  await addDataset(page, { name: dataset, kind: "Table" });
  await page.getByRole("link", { name: dataset, exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: dataset })).toBeVisible();
  for (const [path, type] of [
    [fieldPath, "VARCHAR(320)"],
    ["customer_id", "BIGINT"],
  ]) {
    await page.getByRole("button", { name: "Add field" }).click();
    const dialog = page.getByRole("dialog", { name: "Add field" });
    await dialog.getByLabel("Name or path").fill(path);
    await dialog.getByLabel("Data type").fill(type);
    await dialog.getByRole("button", { name: "Add field" }).click();
    await expect(page.getByRole("status").getByText(`Added ${path}.`)).toBeVisible();
  }

  // AC1: text matches systems, datasets and fields, each shown with its full path (List view).
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Catalogue" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Catalogue" })).toBeVisible();
  await page.getByRole("button", { name: "List" }).click();
  await page.getByLabel("Name, path or description").fill(tok.toUpperCase());
  await expect.poll(() => shownPaths(page)).toEqual([system, `${system} › ${dataset}`, `${system} › ${dataset} › ${fieldPath}`]);
  await expect(page.getByRole("status").getByText("3 matches")).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`q=${tok.toUpperCase()}`));

  // Narrow to one level, then by data type (prefix, any case).
  await page.getByLabel("Show").selectOption({ label: "Fields" });
  await expect.poll(() => shownPaths(page)).toEqual([`${system} › ${dataset} › ${fieldPath}`]);
  await page.getByLabel("Show").selectOption({ label: "Everything" });
  await page.getByLabel("Data type").selectOption("BIGINT");
  await expect(page.getByText("Nothing in the catalogue matches.")).toBeVisible();
  await page.getByLabel("Data type").selectOption("VARCHAR(320)");
  await expect.poll(() => shownPaths(page)).toEqual([`${system} › ${dataset} › ${fieldPath}`]);
  await page.getByLabel("Data type").selectOption("");

  // Kind filters: a dataset kind hides systems; another system kind hides them all.
  await page.getByLabel("Dataset kind").selectOption({ label: "Table" });
  await expect.poll(() => shownPaths(page)).toEqual([`${system} › ${dataset}`, `${system} › ${dataset} › ${fieldPath}`]);
  await page.getByLabel("Dataset kind").selectOption({ label: "Any" });
  await page.getByLabel("System kind").selectOption({ label: "API" });
  await expect(page.getByText("Nothing in the catalogue matches.")).toBeVisible();
  await page.getByLabel("System kind").selectOption({ label: "Database" });
  await expect.poll(() => shownPaths(page)).toHaveLength(3);

  // The filter survives a reload (it lives in the URL), and a field hit opens that field.
  await page.reload();
  await expect.poll(() => shownPaths(page)).toHaveLength(3);
  await page.getByRole("link", { name: fieldPath }).click();
  await expect(page.getByRole("heading", { level: 1, name: dataset })).toBeVisible();
  await expect(page.getByRole("dialog", { name: fieldPath })).toBeVisible();
  await page.getByRole("dialog", { name: fieldPath }).getByRole("button", { name: "Close" }).click();
  await expect(page).not.toHaveURL(/field=/);
});
