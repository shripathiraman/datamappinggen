import { expect, test } from "@playwright/test";
import { ADMIN, signIn, signOut, submitLogin } from "./helpers";

test("@smoke health endpoint reports the database", async ({ request }) => {
  const res = await request.get("/api/health");
  expect(res.status()).toBe(200);
  expect(await res.json()).toMatchObject({ status: "ok", db: "ok" });
});

test("@smoke login page loads", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
});

test("@smoke admin signs in, lands on the workspace and signs out", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  await expect(page.getByRole("heading", { name: /^Welcome/ })).toBeVisible();
  await expect(page.getByRole("link", { name: "Users" })).toBeVisible();
  await signOut(page);
  // Session is gone server-side: the app sends us back to login.
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
});

test("wrong password shows a generic message", async ({ page }) => {
  await submitLogin(page, ADMIN.username, "not-the-password");
  await expect(page.getByRole("alert")).toHaveText("Invalid username or password");
  await submitLogin(page, "no-such-user", "whatever-password");
  await expect(page.getByRole("alert")).toHaveText("Invalid username or password");
});

test("API calls without a session get 401", async ({ request }) => {
  expect((await request.get("/api/users")).status()).toBe(401);
  expect((await request.get("/api/auth/me")).status()).toBe(401);
});

test("deep link survives sign-in", async ({ page }) => {
  await page.goto("/users");
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel("Username").fill(ADMIN.username);
  await page.getByLabel("Password").fill(ADMIN.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Users" })).toBeVisible();
});

test("security headers are sent for pages, assets and the API", async ({ request, page }) => {
  await page.goto("/login");
  const asset = await page.evaluate(() => document.querySelector<HTMLScriptElement>("script[src^='/assets/']")?.getAttribute("src"));
  expect(asset).toBeTruthy();
  // /theme-init.js (US-1202) must be the real script, not the SPA's index.html fallback.
  const init = await request.get("/theme-init.js");
  expect(init.headers()["content-type"]).toContain("javascript");
  for (const path of ["/login", asset!, "/theme-init.js", "/api/health"]) {
    const res = await request.get(path);
    expect(res.headers()["content-security-policy"], path).toContain("default-src 'self'");
    expect(res.headers()["x-frame-options"], path).toBe("DENY");
  }
});
