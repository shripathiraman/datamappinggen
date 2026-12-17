import { expect, test } from "@playwright/test";
import { ADMIN, apiCall, signIn } from "./helpers";

test("admin loads and removes the five sample projects", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  await apiCall(page, "DELETE", "/projects/sample-data");
  await page.reload();
  const footer = page.getByText("Admin utility: Sample data");
  const load = page.getByRole("button", { name: "Load sample data" });
  await expect(load.or(footer)).toBeVisible();
  if (await footer.isVisible()) await footer.click();
  await expect(load).toBeEnabled();
  await load.click();
  await expect(page.getByRole("status")).toHaveText("Sample projects loaded.");
  await expect(page.getByRole("button", { name: "Remove sample data" })).toBeEnabled();

  const projects = await apiCall<Array<{ name: string }>>(page, "GET", "/projects");
  expect(projects.filter((project) => project.name.startsWith("BlueHarbor Retail —"))).toHaveLength(5);
  const systems = await apiCall<Array<{ name: string }>>(page, "GET", "/systems");
  expect(systems.some((system) => system.name === "BlueHarbor Web Shop")).toBe(true);

  await page.getByRole("button", { name: "Remove sample data" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Remove sample data" }).click();
  await expect(page.getByRole("status")).toHaveText("Sample projects removed.");
  const remaining = await apiCall<Array<{ name: string }>>(page, "GET", "/projects");
  expect(remaining.some((project) => project.name.startsWith("BlueHarbor Retail —"))).toBe(false);
  const remainingSystems = await apiCall<Array<{ name: string }>>(page, "GET", "/systems");
  expect(remainingSystems.some((system) => system.name === "BlueHarbor Web Shop")).toBe(false);
});
