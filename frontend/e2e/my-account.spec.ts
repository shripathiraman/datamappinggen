import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, apiCall, createUser, openUserMenu, settleAnimations, signIn, signOut, submitLogin, unique } from "./helpers";

const PASSWORD = "correct-horse-battery";
const NEW = "my-own-new-password";

async function fillPasswords(page: Page, current: string, next: string, repeat = next) {
  await page.getByLabel(/^(Current|Temporary) password$/).fill(current);
  await page.getByLabel("New password", { exact: true }).fill(next);
  await page.getByLabel("Repeat new password").fill(repeat);
  await page.getByRole("button", { name: "Change password" }).click();
}

async function expectAccessible(page: Page) {
  await settleAnimations(page);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
}

test("US-905: change your own password from the user menu", async ({ page }) => {
  const username = unique("priya");
  await signIn(page, ADMIN.username, ADMIN.password);
  await createUser(page, { username, name: "Priya Analyst", password: PASSWORD, role: "Viewer" });
  await signOut(page);
  await signIn(page, username, PASSWORD);

  await (await openUserMenu(page)).getByRole("link", { name: "My account" }).click();
  await expect(page.getByRole("group", { name: "User menu" })).toBeHidden();
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { level: 1, name: "My account" })).toBeVisible();
  await expect(main).toContainText(`Priya Analyst, signed in as ${username}`);
  await expect(main.getByText("Viewer", { exact: true })).toBeVisible();
  await expectAccessible(page);

  await fillPasswords(page, PASSWORD, NEW, "something-different");
  await expect(page.getByRole("alert")).toHaveText("The new passwords don't match. Type the same one twice.");
  await fillPasswords(page, "not-my-password", NEW);
  await expect(page.getByRole("alert")).toHaveText("Your current password is wrong");
  await fillPasswords(page, PASSWORD, PASSWORD);
  await expect(page.getByRole("alert")).toHaveText("Choose a password that differs from your current one");

  await fillPasswords(page, PASSWORD, NEW);
  await expect(page.getByRole("status").getByText("Password changed. You were signed out everywhere else.")).toBeVisible();
  await expect(page.getByLabel("Current password")).toHaveValue("");

  await signOut(page);
  await submitLogin(page, username, PASSWORD);
  await expect(page.getByRole("alert")).toHaveText("Invalid username or password");
  await signIn(page, username, NEW);
});

test("US-905: a temporary password must be replaced before the app opens", async ({ page }) => {
  const username = unique("newbie");
  await signIn(page, ADMIN.username, ADMIN.password);
  await apiCall(page, "POST", "/users", { username, display_name: "Nia Newbie", password: PASSWORD, role: "editor" });
  await signOut(page);

  const heading = page.getByRole("heading", { level: 1, name: "Choose a new password" });
  await submitLogin(page, username, PASSWORD);
  await expect(heading).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Main" })).toHaveCount(0);
  await expectAccessible(page);

  // Signing out instead leaves it temporary, and no link gets around it.
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await submitLogin(page, username, PASSWORD);
  await expect(heading).toBeVisible();
  await page.goto("/projects");
  await expect(heading).toBeVisible();
  // The next person on this browser isn't sent to the link this one was on.
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  expect(await page.evaluate(() => (window.history.state as { usr?: unknown } | null)?.usr ?? null)).toBeNull();
  await submitLogin(page, username, PASSWORD);
  await expect(heading).toBeVisible();
  await page.goto("/projects");

  await fillPasswords(page, PASSWORD, NEW);
  await expect(page.getByRole("heading", { level: 1, name: "Projects" })).toBeVisible();
});
