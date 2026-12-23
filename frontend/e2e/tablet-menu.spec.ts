import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, mainMenuButton, settleAnimations, signIn, signOut, submitLogin, userMenu, userMenuButton } from "./helpers";

// US-2001 (#204): under 900px the menu folds into one "Menu" button and no page scrolls sideways.

const TABLET = { width: 768, height: 1024 };
const LAPTOP = { width: 1366, height: 768 };
const PAGES = [
  { name: "Workspace", url: /\/$/ },
  { name: "Projects", url: /\/projects$/ },
  { name: "Systems", url: /\/systems$/ },
  { name: "Catalogue", url: /\/catalogue/ },
  { name: "Import", url: /\/import$/ },
  { name: "Impact", url: /\/impact/ },
  { name: "Lineage", url: /\/lineage$/ },
  { name: "Questions", url: /\/questions/ },
  { name: "Users", url: /\/users$/ },
];

const nav = (page: Page) => page.getByRole("navigation", { name: "Main" });
const sidewaysOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test.describe("menu on tablet screens", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize(TABLET);
    await submitLogin(page, ADMIN.username, ADMIN.password);
    await expect(mainMenuButton(page)).toBeVisible();
  });

  test("the menu is one button, and every page opened from it fits the screen", async ({ page }) => {
    const button = mainMenuButton(page);
    await expect(button).toHaveAttribute("aria-expanded", "false");
    await expect(nav(page)).toBeHidden();
    await expect(userMenuButton(page)).toBeHidden();
    // The top bar is one slim row, not a wall of links.
    expect((await page.locator("#app-rail").boundingBox())!.height).toBeLessThan(80);

    for (const { name, url } of PAGES) {
      await button.click();
      await expect(button).toHaveAttribute("aria-expanded", "true");
      await nav(page).getByRole("link", { name, exact: true }).click();
      await expect(page).toHaveURL(url);
      await expect(nav(page)).toBeHidden(); // following a link closes the menu
      await expect.poll(() => sidewaysOverflow(page), { message: `${name} scrolls sideways` }).toBeLessThanOrEqual(0);
    }
  });

  test("open menu shows every link and the user menu, all reachable by keyboard", async ({ page }) => {
    const button = mainMenuButton(page);
    await button.focus();
    await page.keyboard.press("Enter");
    await expect(button).toHaveAttribute("aria-expanded", "true");
    await expect(button).toBeFocused();

    for (const { name } of PAGES) {
      await page.keyboard.press("Tab");
      await expect(nav(page).getByRole("link", { name, exact: true })).toBeFocused();
    }
    await page.keyboard.press("Tab");
    await expect(userMenuButton(page)).toBeFocused();
    await expect(userMenuButton(page)).toBeInViewport();

    // User menu opens inside the panel and its Escape closes only itself.
    await page.keyboard.press("Enter");
    await expect(userMenu(page)).toBeVisible();
    await expect(userMenu(page).getByRole("button", { name: "Sign out" })).toBeInViewport();
    await page.keyboard.press("Escape");
    await expect(userMenu(page)).toBeHidden();
    await expect(userMenuButton(page)).toBeFocused();
    await expect(nav(page)).toBeVisible();

    // A second Escape closes the menu and puts focus back on its button.
    await page.keyboard.press("Escape");
    await expect(nav(page)).toBeHidden();
    await expect(button).toBeFocused();
    await expect(button).toHaveAttribute("aria-expanded", "false");
  });

  test("clicking outside or tabbing past the last item closes the menu", async ({ page }) => {
    const button = mainMenuButton(page);
    await button.click();
    await expect(nav(page)).toBeVisible();
    await page.mouse.click(400, 1000); // below the panel, on the page
    await expect(nav(page)).toBeHidden();

    await button.click();
    await userMenuButton(page).focus();
    await page.keyboard.press("Tab"); // leaves the rail for the page
    await expect(nav(page)).toBeHidden();
  });

  test("sign out works from the folded menu", async ({ page }) => {
    await signOut(page);
  });

  test("the sticky top bar never covers content the app scrolls to", async ({ page }) => {
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).scrollPaddingTop)).toBe("72px");
    const bar = (await page.locator("#app-rail").boundingBox())!.height;
    expect(bar).toBeLessThan(72);
  });

  test("open menu passes axe at tablet width", async ({ page }) => {
    await mainMenuButton(page).click();
    await userMenuButton(page).click();
    await settleAnimations(page);
    const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    expect(results.violations.map((v) => `${v.id} (${v.nodes.length})`)).toEqual([]);
  });

  test("widening past 900px shows the full rail and forgets the open state", async ({ page }) => {
    await mainMenuButton(page).click();
    await page.setViewportSize(LAPTOP);
    await expect(mainMenuButton(page)).toBeHidden();
    await expect(nav(page)).toBeVisible();
    await page.setViewportSize(TABLET);
    await expect(mainMenuButton(page)).toHaveAttribute("aria-expanded", "false");
    await expect(nav(page)).toBeHidden();
  });
});

test.describe("menu on laptop and desktop screens", () => {
  for (const size of [LAPTOP, { width: 1920, height: 1080 }]) {
    test(`at ${size.width}px the rail shows every link with no Menu button`, async ({ page }) => {
      await page.setViewportSize(size);
      await signIn(page, ADMIN.username, ADMIN.password);
      await expect(mainMenuButton(page)).toBeHidden();
      for (const { name } of PAGES) await expect(nav(page).getByRole("link", { name, exact: true })).toBeVisible();
      await expect(userMenuButton(page)).toBeVisible();
      expect(await sidewaysOverflow(page)).toBeLessThanOrEqual(0);
    });
  }
});
