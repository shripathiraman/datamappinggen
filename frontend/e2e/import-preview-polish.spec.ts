import { expect, test } from "@playwright/test";
import { ADMIN, apiCall, signIn, unique } from "./helpers";

interface Created {
  id: string;
}

test("US-1804: sticky commit bar, clickable status filter tabs, Re-check preview prompt, and table polish", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const sysName = unique("PolishSys");
  const sys = await apiCall<Created>(page, "POST", "/systems", { name: sysName, kind: "database" });
  const ds = await apiCall<Created>(page, "POST", `/systems/${sys.id}/datasets`, { name: "orders", kind: "table" });
  await apiCall(page, "POST", `/datasets/${ds.id}/fields`, { name: "existing_id", data_type: "uuid" });

  await page.goto("/import");
  // Empty optional examples display "—" instead of "None".
  await expect(page.getByRole("cell", { name: "None", exact: true })).toHaveCount(0);
  await expect(page.getByRole("cell", { name: "—", exact: true }).first()).toBeVisible();

  await page.getByRole("button", { name: "Import catalogue fields" }).click();
  const dialog = page.getByRole("dialog", { name: "Import catalogue fields" });

  const previewBtn = dialog.getByRole("button", { name: "Preview" });
  const file = Buffer.from(
    [
      "system,dataset,path,data_type",
      `${sysName},orders,new_field,varchar`,
      `${sysName},orders,existing_id,uuid`,
      `${sysName},orders,bad name,varchar`,
    ].join("\r\n") + "\r\n",
    "utf8",
  );
  await dialog.getByLabel("Fields file").setInputFiles({ name: "polish.csv", mimeType: "text/csv", buffer: file });
  await expect(previewBtn).toHaveClass(/btn--primary/);
  await previewBtn.click();

  // After preview runs: button demotes to secondary "Re-check preview", sticky commit bar appears above table.
  await expect(dialog.getByRole("button", { name: "Re-check preview" })).toHaveClass(/btn--secondary/);
  await expect(dialog.locator(".import-commit-bar").getByRole("button", { name: "Import 1 row" })).toBeVisible();

  // Clickable status filter tabs filter immediately.
  const rows = dialog.getByRole("table", { name: /^Import preview/ }).locator("tbody tr");
  await expect(rows).toHaveCount(3);
  await dialog.getByRole("tab", { name: /^New 1/ }).click();
  await expect(rows).toHaveCount(1);
  await dialog.getByRole("tab", { name: /^Errors 1/ }).click();
  await expect(rows).toHaveCount(1);
  await dialog.getByRole("tab", { name: /^All 3/ }).click();
  await expect(rows).toHaveCount(3);

  // Toggling Create missing shows inline stale-setting prompt instead of clearing preview.
  await dialog.getByLabel("Create missing systems and datasets").check();
  await expect(dialog.getByRole("status").filter({ hasText: "Setting changed — click Re-check preview" })).toBeVisible();
});
