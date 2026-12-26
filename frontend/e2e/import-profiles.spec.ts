import { expect, test } from "@playwright/test";
import { ADMIN, apiCall, createUser, signIn, signOut, unique } from "./helpers";

interface Created {
  id: string;
}

interface ProfileOut extends Created {
  name: string;
  scope: "project" | "global";
  project_id: string | null;
}

test("US-1802: save project-scoped import profile, isolate across projects, detect header drift, and promote to Global", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const projectA = await apiCall<Created>(page, "POST", "/projects", { name: unique("ProjA") });
  const projectB = await apiCall<Created>(page, "POST", "/projects", { name: unique("ProjB") });
  const profileName = unique("VendorCRM");

  await page.goto("/import");
  await page.getByRole("button", { name: "Import catalogue fields" }).click();
  await page.getByLabel("Project (for new systems and import profiles)").selectOption(projectA.id);

  const initialFile = Buffer.from(
    [
      "Vendor Export",
      "Generated",
      "",
      "Source System,Table Name,AttrCode,SQL Type",
      "CRM,orders,order_id,uuid",
      "CRM,orders,status,varchar",
    ].join("\r\n") + "\r\n",
    "utf8",
  );
  await page.getByLabel("Fields file").setInputFiles({ name: "vendor_v1.csv", mimeType: "text/csv", buffer: initialFile });
  await page.getByLabel("Header row").fill("4");
  await page.getByLabel("Map column AttrCode").selectOption("path");
  await expect(page.getByRole("button", { name: "Preview" })).toBeEnabled();

  // Save as project-scoped Import Profile in Project A.
  await page.getByRole("button", { name: "Save as Import Profile" }).click();
  await page.getByLabel("Profile name").fill(profileName);
  await page.getByRole("button", { name: "Save profile" }).click();
  await expect(page.getByRole("status").filter({ hasText: `Saved import profile "${profileName}".` })).toBeVisible();

  // Verify isolation: Project B does NOT see Project A's private profile.
  const listA = await apiCall<ProfileOut[]>(page, "GET", `/imports/profiles?kind=fields&project_id=${projectA.id}`);
  const listB = await apiCall<ProfileOut[]>(page, "GET", `/imports/profiles?kind=fields&project_id=${projectB.id}`);
  const saved = listA.find((p) => p.name === profileName);
  expect(saved?.scope).toBe("project");
  expect(listB.some((p) => p.name === profileName)).toBe(false);

  // Reuse saved profile on a drifted file with an extra column `Is_PII`.
  const driftedFile = Buffer.from(
    [
      "Vendor Export v2",
      "Generated",
      "",
      "Source System,Table Name,AttrCode,SQL Type,Is_PII",
      "CRM,orders,email,varchar,yes",
    ].join("\r\n") + "\r\n",
    "utf8",
  );
  await page.getByLabel("Fields file").setInputFiles({ name: "vendor_v2.csv", mimeType: "text/csv", buffer: driftedFile });
  await page.getByLabel("Import profile", { exact: true }).selectOption(saved!.id);
  await expect(page.getByRole("status").filter({ hasText: "Is_PII" })).toBeVisible();
  const mapper = page.getByRole("table", { name: /Map incoming spreadsheet columns/ });
  await expect(mapper.getByRole("row", { name: /AttrCode/ })).toContainText("Profile match");
  await expect(mapper.getByRole("row", { name: /Is_PII/ })).toContainText("Unmapped");

  // Non-admin editor receives 403 on Promote to Global.
  const editor = { username: unique("editor"), name: "Ed Itor", password: "editor-password-123" };
  await createUser(page, { ...editor, role: "Editor" });
  await signOut(page);
  await signIn(page, editor.username, editor.password);
  const csrf = await page.evaluate(() => document.cookie.match(/dmg_csrf=([^;]+)/)?.[1] ?? "");
  const forbidden = await page.request.post(`/api/imports/profiles/${saved!.id}/promote`, {
    headers: { "X-CSRF-Token": decodeURIComponent(csrf) },
  });
  expect(forbidden.status()).toBe(403);

  // Admin promotes profile to Global -> visible in Project B too.
  await signOut(page);
  await signIn(page, ADMIN.username, ADMIN.password);
  await page.goto("/import");
  await page.getByRole("button", { name: "Import catalogue fields" }).click();
  await page.getByLabel("Project (for new systems and import profiles)").selectOption(projectA.id);
  await page.getByLabel("Fields file").setInputFiles({ name: "vendor_v2.csv", mimeType: "text/csv", buffer: driftedFile });
  await page.getByLabel("Import profile", { exact: true }).selectOption(saved!.id);
  await page.getByRole("button", { name: "Promote to Global" }).click();
  await expect(page.getByRole("status").filter({ hasText: `Promoted "${profileName}" to Global.` })).toBeVisible();

  const listBAfter = await apiCall<ProfileOut[]>(page, "GET", `/imports/profiles?kind=fields&project_id=${projectB.id}`);
  expect(listBAfter.find((p) => p.name === profileName)?.scope).toBe("global");
});
