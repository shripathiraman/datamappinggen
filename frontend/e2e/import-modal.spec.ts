import { expect, test } from "@playwright/test";
import { ADMIN, createUser, signIn, signOut, unique } from "./helpers";

test("US-1803: /import opens wide modal with dropzone, clear button, no false dirty prompt, and updated copy", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  await page.goto("/import");

  // Templates visible immediately with updated copy (no stale "under Import mappings above").
  await expect(page.getByRole("link", { name: /Excel template for catalogue fields/ })).toBeVisible();
  await expect(page.getByText(/under Import mappings above/)).toHaveCount(0);

  // Open centered wide modal for Catalogue Fields.
  await page.getByRole("button", { name: "Import catalogue fields" }).click();
  const dialog = page.getByRole("dialog", { name: "Import catalogue fields" });
  await expect(dialog).toBeVisible();

  // Dropzone shows filename, size vs 20 MB / 50,000 rows limit, and Clear button.
  await dialog.getByLabel("Fields file").setInputFiles({
    name: "sample.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("system,dataset,path,data_type\r\nCRM,orders,id,uuid\r\n", "utf8"),
  });
  await expect(dialog.getByText("sample.csv")).toBeVisible();
  await expect(dialog.getByText(/20 MB \/ 50,000 rows/)).toBeVisible();
  await dialog.getByRole("button", { name: "Clear" }).click();
  await expect(dialog.getByText("sample.csv")).toHaveCount(0);

  // Toggling controls and closing while idle must NOT trigger false unsaved-changes prompt.
  await dialog.getByLabel("Create missing systems and datasets").check();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("You have unsaved changes.")).toHaveCount(0);

  // Viewer sees read-only notice and NO Import buttons.
  const viewer = { username: unique("viewer"), name: "Vi Ewer", password: "viewer-password-123" };
  await createUser(page, { ...viewer, role: "Viewer" });
  await signOut(page);
  await signIn(page, viewer.username, viewer.password);
  await page.goto("/import");
  await expect(page.getByText(/Read-only access:/)).toBeVisible();
  await expect(page.getByRole("button", { name: /^Import/ })).toHaveCount(0);
});
