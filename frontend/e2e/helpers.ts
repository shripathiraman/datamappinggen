import { expect, type Page } from "@playwright/test";

export const ADMIN = {
  username: process.env.ADMIN_USERNAME ?? "admin",
  password: process.env.ADMIN_PASSWORD ?? "admin-password-123",
};

// Unique test usernames. crypto.randomUUID keeps CodeQL happy (no Math.random near credentials).
export const unique = (prefix: string) => `${prefix}-${crypto.randomUUID().slice(0, 8)}`;

/** Submits the login form. Use signIn for the happy path; this one doesn't wait for success. */
export async function submitLogin(page: Page, username: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

export async function signIn(page: Page, username: string, password: string) {
  await submitLogin(page, username, password);
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
}

export async function signOut(page: Page) {
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
}

export async function createUser(page: Page, opts: { username: string; name: string; password: string; role: "Admin" | "Editor" | "Viewer" }) {
  await page.goto("/users");
  await page.getByRole("button", { name: "Add user" }).click();
  const dialog = page.getByRole("dialog", { name: "Add user" });
  await dialog.getByLabel("Username").fill(opts.username);
  await dialog.getByLabel("Full name").fill(opts.name);
  await dialog.getByLabel("Temporary password").fill(opts.password);
  await dialog.getByRole("radio", { name: new RegExp(`^${opts.role}`) }).check();
  await dialog.getByRole("button", { name: "Add user" }).click();
  await expect(page.getByRole("status").getByText(`Added ${opts.username}.`)).toBeVisible();
}
