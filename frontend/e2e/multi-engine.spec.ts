import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { ADMIN, apiCall, signIn } from "./helpers";

test("US-603: hides unavailable engine with message and supports MySQL/Oracle/SQL Server", async ({
  page,
}) => {
  const tok = crypto.randomUUID().replaceAll("-", "").slice(0, 10);
  await signIn(page, ADMIN.username, ADMIN.password);

  const sys = await apiCall<{ id: string }>(page, "POST", "/systems", {
    name: `MultiEngineSys ${tok}`,
    kind: "database",
  });

  await page.route("**/api/connections/engines", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([
        { engine: "postgres", label: "PostgreSQL", default_port: 5432, available: true, message: null },
        { engine: "mysql", label: "MySQL", default_port: 3306, available: true, message: null },
        {
          engine: "sqlserver",
          label: "SQL Server",
          default_port: 1433,
          available: false,
          message: "Driver 'pytds' is unavailable; SQL Server is hidden.",
        },
        { engine: "oracle", label: "Oracle", default_port: 1521, available: true, message: null },
      ]),
    }),
  );

  await page.goto(`/systems/${sys.id}`);
  await page.getByRole("button", { name: "Add connection" }).click();

  const dialog = page.getByRole("dialog", { name: "Add database connection" });
  await expect(dialog).toBeVisible();

  const engineSelect = dialog.getByLabel("Engine");
  await expect(engineSelect.locator("option[value='mysql']")).toHaveCount(1);
  await expect(engineSelect.locator("option[value='oracle']")).toHaveCount(1);
  await expect(engineSelect.locator("option[value='sqlserver']")).toHaveCount(0);
  await expect(
    dialog.getByText("Driver 'pytds' is unavailable; SQL Server is hidden."),
  ).toBeVisible();

  await engineSelect.selectOption("mysql");
  await expect(dialog.getByLabel("Port")).toHaveValue("3306");

  const scan = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(scan.violations).toEqual([]);

  await dialog.getByLabel("Connection name").fill(`MySQL ${tok}`);
  await dialog.getByLabel("Host").fill("mysql.internal");
  await dialog.getByLabel("Database").fill("shop");
  await dialog.getByLabel("Username").fill("ro_user");
  await dialog.getByRole("button", { name: "Save connection" }).click();

  await expect(page.getByRole("status").getByText(`Saved connection MySQL ${tok}.`)).toBeVisible();
});
