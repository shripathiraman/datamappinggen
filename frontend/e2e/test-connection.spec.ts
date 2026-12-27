import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { ADMIN, apiCall, signIn, unique } from "./helpers";

test("US-605: Test connection shows success with read-only warning or specific error", async ({
  page,
}) => {
  const tok = crypto.randomUUID().replaceAll("-", "").slice(0, 10);
  await signIn(page, ADMIN.username, ADMIN.password);

  const sys = await apiCall<{ id: string }>(page, "POST", "/systems", {
    name: `TestConnSys ${tok}`,
    kind: "database",
  });
  await apiCall(page, "POST", "/connections", {
    system_id: sys.id,
    name: `PG ${tok}`,
    engine: "postgres",
    host: "db",
    port: 5432,
    database: "dmg",
    username: "dmg",
    password: "dmg-password",
    save_password: true,
  });

  let callCount = 0;
  await page.route("**/api/connections/*/test", (route) => {
    callCount += 1;
    if (callCount === 1) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          error_kind: null,
          message: "Connection succeeded.",
          can_write: true,
          warning:
            "This account has write privileges. We recommend using a read-only account for schema discovery.",
        }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: false,
        error_kind: "auth",
        message: "Authentication failed — check username and password.",
        can_write: null,
        warning: null,
      }),
    });
  });

  await page.goto(`/systems/${sys.id}`);
  const testBtn = page.getByRole("button", { name: `Test connection PG ${tok}` });
  await testBtn.click();

  const status = page.getByRole("status");
  await expect(status.getByText("Connection succeeded.")).toBeVisible();
  await expect(status.getByText(/read-only account/i)).toBeVisible();

  const scan = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(scan.violations).toEqual([]);

  await testBtn.click();
  await expect(status.getByText("Authentication failed — check username and password.")).toBeVisible();
});

test("a changed host needs the password again", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const system = await apiCall<{ id: string }>(page, "POST", "/systems", { name: unique("ERP"), kind: "database" });
  const connection = { system_id: system.id, name: "ERP", host: "erp.db", database: "erp", username: "reader", password: "secret-1" };
  await apiCall(page, "POST", "/connections", connection);
  await page.goto(`/systems/${system.id}`);
  await page.getByRole("button", { name: "Edit connection ERP" }).click();
  const drawer = page.getByRole("dialog", { name: "ERP" });
  await expect(drawer).toContainText("Leave blank to keep it, unless you change the engine, host or port.");
  await drawer.getByLabel("Host").fill("new.db");
  await drawer.getByRole("button", { name: "Save changes" }).click();
  await expect(drawer.getByRole("alert")).toContainText("Enter the password again");
  // What was typed is still there.
  await expect(drawer.getByLabel("Host")).toHaveValue("new.db");
  await drawer.getByLabel("Password", { exact: true }).fill("secret-2");
  await drawer.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Updated connection ERP.")).toBeVisible();
});
