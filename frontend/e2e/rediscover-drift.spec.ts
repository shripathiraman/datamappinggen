import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { ADMIN, apiCall, signIn } from "./helpers";

test("US-604: re-discover previews added, removed, and changed columns before applying", async ({
  page,
}) => {
  const tok = crypto.randomUUID().replaceAll("-", "").slice(0, 10);
  await signIn(page, ADMIN.username, ADMIN.password);

  const sys = await apiCall<{ id: string }>(page, "POST", "/systems", {
    name: `DriftSys ${tok}`,
    kind: "database",
  });
  await apiCall(page, "POST", "/connections", {
    system_id: sys.id,
    name: `DriftConn ${tok}`,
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
          tables: [{ schema_name: "sales", name: `orders_${tok}`, kind: "table" }],
        },
      ]),
    }),
  );

  await page.route("**/api/connections/*/discover/preview", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        tables: [
          {
            schema_name: "sales",
            name: `orders_${tok}`,
            kind: "table",
            dataset_id: "00000000-0000-0000-0000-000000000001",
            is_new_dataset: false,
            unchanged_count: 1,
            added: [
              {
                name: "created_at",
                data_type: "timestamp",
                length: null,
                precision: null,
                scale: null,
                nullable: true,
                is_key: false,
              },
            ],
            changed: [
              {
                field_id: "00000000-0000-0000-0000-000000000002",
                name: "email",
                old_data_type: "varchar",
                new_data_type: "varchar",
                old_length: 255,
                new_length: 500,
                old_precision: null,
                new_precision: null,
                old_scale: null,
                new_scale: null,
                old_nullable: false,
                new_nullable: false,
                old_is_key: false,
                new_is_key: false,
              },
            ],
            removed: [
              {
                field_id: "00000000-0000-0000-0000-000000000003",
                name: "legacy_note",
                data_type: "text",
                length: null,
                precision: null,
                scale: null,
                is_mapped: true,
              },
            ],
          },
        ],
      }),
    }),
  );

  await page.route("**/api/connections/*/discover/import", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        datasets_created: 0,
        datasets_updated: 1,
        fields_created: 1,
        fields_updated: 2,
        fields_removed: 0,
        fields_flagged_missing: 1,
        datasets: [],
      }),
    }),
  );

  await page.goto(`/systems/${sys.id}`);
  await page.getByRole("button", { name: `Discover tables from DriftConn ${tok}` }).click();

  const dialog = page.getByRole("dialog", { name: `Discover tables: DriftConn ${tok}` });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel(`orders_${tok} (table)`).check();
  await dialog.getByRole("button", { name: "Preview changes" }).click();

  await expect(dialog.getByText("Added (1)")).toBeVisible();
  await expect(dialog.getByText("created_at")).toBeVisible();
  await expect(dialog.getByText("Changed (1)")).toBeVisible();
  await expect(dialog.getByText("varchar(255) → varchar(500)")).toBeVisible();
  await expect(dialog.getByText("Removed (1)")).toBeVisible();
  await expect(dialog.getByText("Mapped — will be flagged missing in source")).toBeVisible();

  const scan = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(scan.violations).toEqual([]);

  await dialog.getByRole("button", { name: "Apply changes" }).click();
  await expect(
    page
      .getByRole("status")
      .getByText("Imported 1 datasets and 3 fields (1 flagged missing in source)."),
  ).toBeVisible();
});
