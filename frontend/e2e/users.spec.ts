import { expect, test } from "@playwright/test";
import { ADMIN, createUser, signIn, signOut, submitLogin, unique } from "./helpers";

const PASSWORD = "correct-horse-battery";

test("admin creates an editor who can sign in and sees audit stamps", async ({ page }) => {
  const username = unique("editor");
  await signIn(page, ADMIN.username, ADMIN.password);
  await createUser(page, { username, name: "Eve Editor", password: PASSWORD, role: "Editor" });

  const row = page.getByRole("row", { name: new RegExp(username) });
  await expect(row.getByText("Editor", { exact: true })).toBeVisible();
  await row.getByRole("button", { name: `Manage ${username}` }).click();
  const history = page.getByRole("dialog").getByLabel("Record history");
  await expect(history).toContainText("Created");
  await expect(history).toContainText(`by ${ADMIN.username}`);
  await page.keyboard.press("Escape");

  await signOut(page);
  await signIn(page, username, PASSWORD);
  await expect(page.getByRole("heading", { name: "Welcome, Eve Editor" })).toBeVisible();
  // Editors don't manage users: no nav link, and the page itself refuses.
  await expect(page.getByRole("link", { name: "Users" })).toHaveCount(0);
  await page.goto("/users");
  await expect(page.getByRole("heading", { name: "You don't have access to this page" })).toBeVisible();
});

test("viewer is read-only: no user management, API write gives 403", async ({ page }) => {
  const username = unique("viewer");
  await signIn(page, ADMIN.username, ADMIN.password);
  await createUser(page, { username, name: "Val Viewer", password: PASSWORD, role: "Viewer" });
  await signOut(page);

  await signIn(page, username, PASSWORD);
  await expect(page.getByText("You have read-only access")).toBeVisible();
  await expect(page.getByRole("link", { name: "Users" })).toHaveCount(0);

  const status = await page.evaluate(async () => {
    const csrf = document.cookie.split("; ").find((c) => c.startsWith("dmg_csrf="))?.split("=")[1] ?? "";
    const res = await fetch("/api/users", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
      body: JSON.stringify({ username: "sneaky", display_name: "S", password: "x".repeat(12), role: "admin" }),
    });
    return res.status;
  });
  expect(status).toBe(403);
});

test("deactivating a user signs them out and blocks sign-in", async ({ page, browser }) => {
  const username = unique("leaver");
  await signIn(page, ADMIN.username, ADMIN.password);
  await createUser(page, { username, name: "Lee Leaver", password: PASSWORD, role: "Editor" });

  // The user is signed in elsewhere.
  const other = await browser.newContext();
  const theirPage = await other.newPage();
  await signIn(theirPage, username, PASSWORD);
  await expect(theirPage.getByRole("heading", { name: /^Welcome/ })).toBeVisible();

  await page.getByRole("button", { name: `Manage ${username}` }).click();
  await page.getByRole("button", { name: "Deactivate user" }).click();
  await page.getByRole("button", { name: "Yes, deactivate" }).click();
  await expect(page.getByRole("status").getByText(`Deactivated ${username}.`)).toBeVisible();

  await theirPage.reload();
  await expect(theirPage).toHaveURL(/\/login$/);
  await submitLogin(theirPage, username, PASSWORD);
  await expect(theirPage.getByRole("alert")).toHaveText("Invalid username or password");

  await page.getByRole("button", { name: "Reactivate user" }).click();
  await expect(page.getByRole("status").getByText(`Reactivated ${username}.`)).toBeVisible();
  await signIn(theirPage, username, PASSWORD);
  await other.close();
});

test("admin resets a password", async ({ page }) => {
  const username = unique("forgetful");
  await signIn(page, ADMIN.username, ADMIN.password);
  await createUser(page, { username, name: "Fran Forgetful", password: PASSWORD, role: "Viewer" });
  await page.getByRole("button", { name: `Manage ${username}` }).click();
  // Each dialog is announced by its own title (not the hidden "Add user" one).
  const manage = page.getByRole("dialog", { name: `Manage ${username}` });
  await manage.getByLabel("New password").fill("a-brand-new-password");
  await page.getByRole("button", { name: "Reset password" }).click();
  await expect(page.getByRole("status").getByText(`Password reset for ${username}.`)).toBeVisible();
  await page.keyboard.press("Escape");
  await signOut(page);
  // US-905: the reset password is temporary, so it opens only the page that replaces it.
  await submitLogin(page, username, "a-brand-new-password");
  await expect(page.getByRole("heading", { name: "Choose a new password" })).toBeVisible();
});

test("admin can't deactivate their own account", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  await page.goto("/users");
  await page.getByRole("button", { name: `Manage ${ADMIN.username}` }).click();
  await expect(page.getByRole("button", { name: "Deactivate user" })).toBeDisabled();
  // US-905: their own password is changed where the current one is checked.
  await expect(page.getByRole("button", { name: "Reset password" })).toHaveCount(0);
  await page.getByRole("link", { name: "Change your own password in My account" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "My account" })).toBeVisible();
});
