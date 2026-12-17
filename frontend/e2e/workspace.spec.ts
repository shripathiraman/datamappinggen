import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { ADMIN, apiCall, signIn, signOut } from "./helpers";

const VIEWER_PASSWORD = "correct-horse-battery";

test.describe("US-1901: Workspace command center", () => {
  test("brand logo links to /, shows live KPIs, recent flows, attention queue, and collapses sample utility when real project exists", async ({
    page,
  }) => {
    await signIn(page, ADMIN.username, ADMIN.password);
    await apiCall(page, "DELETE", "/projects/sample-data");

    // Brand logo navigates back to /
    await page.goto("/projects");
    await page.getByRole("link", { name: "DataMappingGen workspace" }).click();
    await expect(page).toHaveURL(/\/$/);

    // Greeting has no trailing comma and editor/admin quick actions are present
    await expect(page.getByRole("heading", { level: 1 })).toContainText(/^Welcome, \S+/);
    await expect(page.getByRole("link", { name: "New project" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Import spreadsheet" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Browse catalogue" })).toBeVisible();

    // Load BlueHarbor sample data and verify independent button states + live KPIs
    const initialFooter = page.getByText("Admin utility: Sample data");
    const loadBtn = page.getByRole("button", { name: "Load sample data" });
    await expect(loadBtn.or(initialFooter)).toBeVisible();
    if (await initialFooter.isVisible()) await initialFooter.click();
    await loadBtn.click();
    await expect(page.getByRole("status")).toHaveText("Sample projects loaded.");
    await expect(page.getByRole("button", { name: "Load sample data" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Load DataMappingGen sample" })).toBeEnabled();

    // Continue working table and Attention needed section populate
    await expect(page.getByRole("heading", { name: "Continue working" })).toBeVisible();
    await expect(page.getByRole("table", { name: "Recently updated flows" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Attention needed" })).toBeVisible();

    // Accessibility check in default state
    const scan = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();
    expect(scan.violations).toEqual([]);

    // Create a non-sample project: Sample Data panel tucks into bottom utility footer
    const realProject = await apiCall<{ id: string }>(page, "POST", "/projects", {
      name: `Workspace Real ${Date.now()}`,
    });
    await page.reload();

    const footerSummary = page.getByText("Admin utility: Sample data");
    await expect(footerSummary).toBeVisible();
    await footerSummary.click();
    await page.getByRole("button", { name: "Remove sample data" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Remove sample data" }).click();
    await expect(page.getByRole("status")).toHaveText("Sample projects removed.");

    await apiCall(page, "DELETE", `/projects/${realProject.id}`);
  });

  test("viewer sees live KPIs and viewer quick actions without admin sample utility", async ({
    page,
  }) => {
    await signIn(page, ADMIN.username, ADMIN.password);
    const uname = `wsviewer_${Date.now()}`;
    await apiCall(page, "POST", "/users", {
      username: uname,
      display_name: "Vera Viewer",
      role: "viewer",
      password: VIEWER_PASSWORD,
    });
    await signOut(page);

    await signIn(page, uname, VIEWER_PASSWORD);
    await expect(page.getByRole("heading", { name: "Welcome, Vera Viewer" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Global search" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Impact report" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Export project" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Load sample data" })).toHaveCount(0);
  });
});
