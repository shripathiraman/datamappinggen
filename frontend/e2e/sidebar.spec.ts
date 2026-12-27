import { expect, test, type Page } from "@playwright/test";
import { ADMIN, apiCall, createUser, openMainMenuIfFolded, signIn, signOut, unique, userMenuButton } from "./helpers";

// US-1201 (#64): collapse the sidebar into a 64px icon-only rail, remembered per browser.

const NAV = ["Workspace", "Projects", "Systems", "Catalogue", "Users"];

const rail = (page: Page) => page.locator("#app-rail");
const nav = (page: Page) => page.getByRole("navigation", { name: "Main" });
const width = async (page: Page, selector: string) =>
  (await page.locator(selector).boundingBox())!.width;

test.describe("collapsible sidebar", () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page, ADMIN.username, ADMIN.password);
  });

  test("collapse shrinks the rail to icons, widens main, keeps every link reachable", async ({ page }) => {
    const toggle = page.getByRole("button", { name: "Collapse sidebar" });
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    const mainBefore = await width(page, "#main");
    expect(Math.round(await width(page, "#app-rail"))).toBe(248);

    await toggle.click();

    const expand = page.getByRole("button", { name: "Expand sidebar" });
    await expect(expand).toHaveAttribute("aria-expanded", "false");
    await expect.poll(() => width(page, "#app-rail")).toBe(64);
    expect(await width(page, "#main")).toBeGreaterThan(mainBefore);
    await expect(rail(page).getByText("DataMappingGen")).toBeHidden();

    // Every nav link is still there with its name, and navigates.
    for (const name of NAV) await expect(nav(page).getByRole("link", { name, exact: true })).toBeVisible();
    await nav(page).getByRole("link", { name: "Systems", exact: true }).click();
    await expect(page).toHaveURL(/\/systems$/);

    await expand.click();
    await expect.poll(() => width(page, "#app-rail")).toBe(248);
    await expect(nav(page).getByText("Catalogue")).toBeVisible();
  });

  test("collapsed icons show their label as a tooltip on hover and keyboard focus", async ({ page }) => {
    await page.getByRole("button", { name: "Collapse sidebar" }).click();
    const link = nav(page).getByRole("link", { name: "Catalogue", exact: true });
    const label = link.locator(".rail__label");
    await expect(label).toHaveCSS("clip", "rect(0px, 0px, 0px, 0px)"); // visually hidden at rest

    await link.hover();
    await expect(label).toHaveCSS("clip", "auto");
    expect((await label.boundingBox())!.x).toBeGreaterThan(64); // pops out beside the rail, not over it

    // The pointer can travel onto the tooltip without it closing (WCAG 1.4.13 hoverable).
    const box = (await label.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 });
    await expect(label).toHaveCSS("clip", "auto");

    // Escape hides it until the pointer comes back (WCAG 1.4.13 dismissible); other keys don't.
    await page.keyboard.press("Shift");
    await expect(label).toHaveCSS("clip", "auto");
    await page.keyboard.press("Escape");
    await expect(label).toHaveCSS("clip", "rect(0px, 0px, 0px, 0px)");
    await page.mouse.move(800, 400);
    await link.hover();
    await expect(label).toHaveCSS("clip", "auto");

    // With both the pointer and the focus on the link, it stays hidden until both have left.
    await page.getByRole("link", { name: "Systems", exact: true }).focus();
    await page.keyboard.press("Tab");
    await expect(link).toBeFocused();
    await page.keyboard.press("Escape");
    await page.mouse.move(800, 400);
    await expect(label).toHaveCSS("clip", "rect(0px, 0px, 0px, 0px)");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    await expect(label).toHaveCSS("clip", "auto");
    await page.keyboard.press("Tab");

    await expect(label).toHaveCSS("clip", "rect(0px, 0px, 0px, 0px)");

    await link.focus(); // programmatic focus after a keyboard interaction matches :focus-visible
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(link).toBeFocused();
    await expect(label).toHaveCSS("clip", "auto");
    await expect(link).toHaveAccessibleName("Catalogue");
  });

  test("toggle is a labelled button that works from the keyboard with a focus ring", async ({ page }) => {
    const toggle = page.getByRole("button", { name: "Collapse sidebar" });
    await expect(toggle).toHaveAttribute("aria-controls", "app-rail");
    expect((await toggle.boundingBox())!.width).toBeGreaterThanOrEqual(44);

    await toggle.focus();
    await page.keyboard.press("Enter");
    const expand = page.getByRole("button", { name: "Expand sidebar" });
    await expect(expand).toHaveAttribute("aria-expanded", "false");
    await expect(expand).toBeFocused();
    await expect(expand).toHaveCSS("outline-style", "solid");
    await expect(expand).toHaveCSS("outline-width", "3px");

    await page.keyboard.press("Space");
    await expect(page.getByRole("button", { name: "Collapse sidebar" })).toHaveAttribute("aria-expanded", "true");
  });

  test("collapsed state survives reload and signing in again on the same browser", async ({ page }) => {
    await page.getByRole("button", { name: "Collapse sidebar" }).click();
    await page.reload();
    await expect(page.getByRole("button", { name: "Expand sidebar" })).toBeVisible();
    await expect.poll(() => width(page, "#app-rail")).toBe(64);

    await signOut(page);
    await signIn(page, ADMIN.username, ADMIN.password);
    await expect(page.getByRole("button", { name: "Expand sidebar" })).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("dmg.sidebar.collapsed"))).toBe("1");
  });

  test("collapsed user block shows only the avatar button, which still opens the menu and signs out", async ({ page }) => {
    await page.getByRole("button", { name: "Collapse sidebar" }).click();
    const me = page.locator(".rail__me");
    await expect(me.locator(".rail__who")).toHaveCSS("clip", "rect(0px, 0px, 0px, 0px)"); // name is visually hidden
    await expect(me.getByRole("button")).toHaveCount(1); // only the user menu button until it opens
    await expect(userMenuButton(page)).toHaveAccessibleName(/Admin/); // ...and keeps the user's name for screen readers
    await signOut(page);
  });

  test("below 900px the toggle is hidden and the links fold into the Menu button", async ({ page }) => {
    // Even with a collapsed preference stored, narrow screens get the top bar, not the 64px rail.
    await page.evaluate(() => localStorage.setItem("dmg.sidebar.collapsed", "1"));
    await page.setViewportSize({ width: 800, height: 700 });
    await page.reload();
    await expect(page.getByRole("button", { name: /sidebar/ })).toBeHidden();
    expect(await width(page, "#app-rail")).toBeGreaterThan(700);
    await page.getByRole("button", { name: "Menu", exact: true }).click();
    for (const name of NAV) await expect(nav(page).getByText(name, { exact: true })).toBeVisible();
  });

  test("with reduced motion the width change is not animated", async ({ page }) => {
    const shell = page.locator(".shell");
    await expect(shell).toHaveCSS("transition-duration", "0.15s");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(shell).toHaveCSS("transition-duration", "0s");
  });
});

test("BUG-231: a viewer's menu leaves out Projects, Systems and Import, and the user box lines up", async ({ page }) => {
  const username = unique("a-very-long-username");
  const name = "Maximiliana Longname-Featherstone";
  await signIn(page, ADMIN.username, ADMIN.password);
  const project = unique("Orders");
  await apiCall(page, "POST", "/projects", { name: project });
  await createUser(page, { username, name, password: "viewer-password-1", role: "Viewer" });
  await signOut(page);
  await signIn(page, username, "viewer-password-1");

  const viewerNav = ["Workspace", "Catalogue", "Impact", "Lineage", "Questions"];
  await expect(nav(page).getByRole("link")).toHaveText(viewerNav);

  // The icon and the text start where the menu's do; long text is cut before the arrow, the role stays whole.
  const box = async (selector: string) => (await rail(page).locator(selector).first().boundingBox())!;
  const link = { icon: await box(".rail__link svg"), label: await box(".rail__label") };
  const me = { icon: await box(".rail__avatar"), name: await box(".rail__name"), role: await box(".rail__meta .role"), arrow: await box(".rail__chev") };
  expect(me.icon.x).toBeCloseTo(link.icon.x, 0);
  expect(me.name.x).toBeCloseTo(link.label.x, 0);
  for (const text of [me.name, me.role]) expect(text.x + text.width).toBeLessThanOrEqual(me.arrow.x);
  expect(await rail(page).locator(".rail__meta .role").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expect(userMenuButton(page)).toHaveAttribute("title", `${name} (${username})`);

  // Projects are still one click away on Workspace.
  await page.getByRole("link", { name: /^Projects & Flows/ }).click();
  await expect(page.getByRole("link", { name: project, exact: true })).toBeVisible();

  await page.setViewportSize({ width: 800, height: 700 });
  await openMainMenuIfFolded(page);
  await expect(nav(page).getByRole("link")).toHaveText(viewerNav);
});
