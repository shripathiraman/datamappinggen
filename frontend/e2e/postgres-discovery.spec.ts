import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { ADMIN, apiCall, signIn } from "./helpers";

test("US-602: discover Postgres schemas and tables from a saved connection and import them", async ({
  page,
}) => {
  const tok = crypto.randomUUID().replaceAll("-", "").slice(0, 10);
  await signIn(page, ADMIN.username, ADMIN.password);

  const sys = await apiCall<{ id: string }>(page, "POST", "/systems", {
    name: `DiscSys ${tok}`,
    kind: "database",
  });
  await apiCall(page, "POST", "/connections", {
    system_id: sys.id,
    name: `PG Conn ${tok}`,
    engine: "postgres",
    host: "db",
    port: 5432,
    database: "dmg",
    username: "dmg",
    password: "dmg-password",
    save_password: true,
  });

  await page.route("**/api/connections/*/discover/tables", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([
        {
          schema_name: "sales",
          tables: [
            { schema_name: "sales", name: `orders_${tok}`, kind: "table" },
            { schema_name: "sales", name: `v_orders_${tok}`, kind: "view" },
          ],
        },
      ]),
    }),
  );

  await page.route("**/api/connections/*/discover/import", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        datasets_created: 1,
        datasets_updated: 0,
        fields_created: 3,
        fields_updated: 0,
        datasets: [],
      }),
    }),
  );

  await page.goto(`/systems/${sys.id}`);
  await page.getByRole("button", { name: `Discover tables from PG Conn ${tok}` }).click();

  const dialog = page.getByRole("dialog", { name: `Discover tables: PG Conn ${tok}` });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("sales", { exact: true })).toBeVisible();
  await expect(dialog.getByLabel(`orders_${tok} (table)`)).toBeVisible();

  const scan = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(scan.violations).toEqual([]);

  await dialog.getByLabel(`orders_${tok} (table)`).check();
  await dialog.getByRole("button", { name: "Import 1 table" }).click();

  await expect(page.getByRole("status").getByText("Imported 1 datasets and 3 fields.")).toBeVisible();
});
