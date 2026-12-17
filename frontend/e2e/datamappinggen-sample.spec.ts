import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { ADMIN, apiCall, signIn } from "./helpers";

test("US-1406: load and inspect DataMappingGen UI -> API -> DB sample project, then remove", async ({
  page,
}) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  await apiCall(page, "DELETE", "/projects/sample-data");

  await page.goto("/");
  const footer = page.getByText("Admin utility: Sample data");
  const loadDmg = page.getByRole("button", { name: "Load DataMappingGen sample" });
  await expect(loadDmg.or(footer)).toBeVisible();
  if (await footer.isVisible()) await footer.click();
  await loadDmg.click();
  await expect(page.getByRole("status").getByText("DataMappingGen sample project loaded.")).toBeVisible();

  const scan = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(scan.violations).toEqual([]);

  await page.goto("/projects");
  await page.getByRole("link", { name: "DataMappingGen — UI → API → DB" }).click();
  await page.getByRole("link", { name: "Create Project (UI → API → DB)" }).click();

  await expect(page.getByText("Projects screen", { exact: true })).toBeVisible();
  await expect(page.getByText("POST /api/projects", { exact: true })).toBeVisible();
  await expect(page.getByText("public.project", { exact: true })).toBeVisible();

  await page.goto("/");
  const footerAfter = page.getByText("Admin utility: Sample data");
  const removeBtn = page.getByRole("button", { name: "Remove sample data" });
  await expect(removeBtn.or(footerAfter)).toBeVisible();
  if (await footerAfter.isVisible()) await footerAfter.click();
  await removeBtn.click();
  await page.getByRole("dialog").getByRole("button", { name: "Remove sample data" }).click();
  await expect(page.getByRole("status").getByText("Sample projects removed.")).toBeVisible();
});
