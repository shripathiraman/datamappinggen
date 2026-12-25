import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, mainMenuButton, openUserMenu, signIn, signOut, userMenu, userMenuButton } from "./helpers";

// US-1202 (#66): Light / Dark / System theme, chosen in the user menu at the bottom of the rail.

const THEME_KEY = "dmg.theme";
const html = (page: Page) => page.locator("html");
const themeRadio = (page: Page, name: "Light" | "Dark" | "System") =>
  userMenu(page).getByRole("group", { name: "Theme" }).getByRole("radio", { name });
const cssVar = (page: Page, name: string) =>
  page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name);

/** The theme on <html> at the moment <body> is first inserted, i.e. before anything could paint. */
async function recordThemeAtFirstBody(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __themeAtBody?: string | null };
    const observer = new MutationObserver(() => {
      if (document.body) {
        w.__themeAtBody = document.documentElement.getAttribute("data-theme");
        observer.disconnect();
      }
    });
    observer.observe(document, { childList: true, subtree: true });
  });
}
const themeAtFirstBody = (page: Page) =>
  page.evaluate(() => (window as unknown as { __themeAtBody?: string | null }).__themeAtBody);

// WCAG relative luminance contrast of two CSS colours (rgb()/hex as the browser resolves them).
async function contrast(page: Page, a: string, b: string) {
  return page.evaluate(
    ([x, y]) => {
      const probe = document.createElement("div");
      document.body.append(probe);
      const rgb = (c: string) => {
        probe.style.color = c;
        return getComputedStyle(probe).color.match(/[\d.]+/g)!.slice(0, 3).map(Number);
      };
      const lum = (c: string) => {
        const [r, g, bl] = rgb(c).map((v) => {
          const s = v / 255;
          return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
      };
      const [hi, lo] = [lum(x), lum(y)].sort((m, n) => n - m);
      probe.remove();
      return (hi + 0.05) / (lo + 0.05);
    },
    [a, b],
  );
}

test.describe("theme", () => {
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await signIn(page, ADMIN.username, ADMIN.password);
  });

  test("user menu holds a Theme radio group and Sign out, with System selected by default", async ({ page }) => {
    await expect(userMenuButton(page)).toHaveAttribute("aria-expanded", "false");
    const menu = await openUserMenu(page);
    await expect(userMenuButton(page)).toHaveAttribute("aria-expanded", "true");

    const group = menu.getByRole("group", { name: "Theme" });
    await expect(group.getByRole("radio")).toHaveCount(3);
    for (const name of ["Light", "Dark", "System"] as const) await expect(themeRadio(page, name)).toBeVisible();
    await expect(themeRadio(page, "System")).toBeChecked();
    await expect(menu.getByRole("button", { name: "Sign out" })).toBeVisible();
    expect(await page.evaluate((k) => localStorage.getItem(k), THEME_KEY)).toBeNull();

    // Escape closes it and gives focus back to the button; so does a click outside.
    await page.keyboard.press("Escape");
    await expect(userMenu(page)).toBeHidden();
    await expect(userMenuButton(page)).toBeFocused();
    await openUserMenu(page);
    await page.locator("#main").click({ position: { x: 5, y: 5 } });
    await expect(userMenu(page)).toBeHidden();
  });

  test("Light and Dark switch every surface and the focus ring at once, without a reload", async ({ page }) => {
    await page.goto("/users"); // table + role badges
    await page.evaluate(() => ((window as unknown as { __noReload: boolean }).__noReload = true));
    const light = {
      bg: await page.locator("body").evaluate((el) => getComputedStyle(el).backgroundColor),
      table: await page.locator(".table-wrap").evaluate((el) => getComputedStyle(el).backgroundColor),
      badge: await page.locator(".table .role").first().evaluate((el) => getComputedStyle(el).color),
    };

    await openUserMenu(page);
    await themeRadio(page, "Dark").check();
    await expect(html(page)).toHaveAttribute("data-theme", "dark");
    await expect(page.locator("body")).not.toHaveCSS("background-color", light.bg);
    await expect(page.locator(".table-wrap")).not.toHaveCSS("background-color", light.table);
    await expect(page.locator(".table .role").first()).not.toHaveCSS("color", light.badge);
    expect(await page.evaluate(() => (window as unknown as { __noReload?: boolean }).__noReload)).toBe(true);
    expect(await page.evaluate((k) => localStorage.getItem(k), THEME_KEY)).toBe("dark");

    // Focus ring and dialogs follow too.
    await page.keyboard.press("Escape");
    const addUser = page.getByRole("button", { name: "Add user" });
    await addUser.focus();
    await expect(addUser).toHaveCSS("outline-color", "rgb(45, 212, 191)"); // dark --focus
    await addUser.click();
    const dialog = page.getByRole("dialog", { name: "Add user" });
    await expect(dialog).toHaveCSS("background-color", "rgb(22, 29, 40)"); // dark --surface
    await expect(dialog.getByLabel("Username")).toHaveCSS("color-scheme", "dark"); // native controls
    await dialog.getByRole("button", { name: "Close" }).click();

    await openUserMenu(page);
    await themeRadio(page, "Light").check();
    await expect(html(page)).toHaveAttribute("data-theme", "light");
    await expect(page.locator("body")).toHaveCSS("background-color", light.bg);
    await expect(page.locator("body")).toHaveCSS("color-scheme", "light");
    expect(await page.evaluate((k) => localStorage.getItem(k), THEME_KEY)).toBe("light");
  });

  test("System follows the OS setting live, without a reload", async ({ page }) => {
    await expect(html(page)).toHaveAttribute("data-theme", "light");
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(html(page)).toHaveAttribute("data-theme", "dark");
    await expect(page.locator("body")).toHaveCSS("color-scheme", "dark");
    await page.emulateMedia({ colorScheme: "light" });
    await expect(html(page)).toHaveAttribute("data-theme", "light");

    // An explicit choice wins over the OS.
    await openUserMenu(page);
    await themeRadio(page, "Dark").check();
    await page.emulateMedia({ colorScheme: "light" });
    await expect(html(page)).toHaveAttribute("data-theme", "dark");
    // Back to System: the stored choice is cleared and the OS rules again.
    await themeRadio(page, "System").check();
    await expect(html(page)).toHaveAttribute("data-theme", "light");
    expect(await page.evaluate((k) => localStorage.getItem(k), THEME_KEY)).toBeNull();
  });

  test("the choice is applied before first paint after a reload and on the login page", async ({ page }) => {
    await openUserMenu(page);
    await themeRadio(page, "Dark").check();
    await recordThemeAtFirstBody(page);

    await page.reload();
    await expect(userMenuButton(page)).toBeVisible();
    expect(await themeAtFirstBody(page)).toBe("dark");

    await signOut(page);
    await page.goto("/login");
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
    expect(await themeAtFirstBody(page)).toBe("dark");
    await expect(page.locator("body")).toHaveCSS("background-color", "rgb(14, 19, 27)"); // dark --bg
    await expect(page.getByLabel("Username")).toHaveCSS("color-scheme", "dark");

    // Signing in again on this browser keeps it, and the menu shows it.
    await signIn(page, ADMIN.username, ADMIN.password);
    await openUserMenu(page);
    await expect(themeRadio(page, "Dark")).toBeChecked();
  });

  test("the user menu is reachable by keyboard in the collapsed rail", async ({ page }) => {
    await page.getByRole("button", { name: "Collapse sidebar" }).click();
    const button = userMenuButton(page);
    await button.focus();
    await page.keyboard.press("Enter");
    await expect(userMenu(page)).toBeVisible();
    await expect(themeRadio(page, "System")).toBeFocused(); // lands on the current choice

    await page.keyboard.press("ArrowUp"); // native radio group: arrows move and select
    await expect(themeRadio(page, "Dark")).toBeChecked();
    await expect(html(page)).toHaveAttribute("data-theme", "dark");

    // The panel pops out beside the 64px rail, fully on screen.
    const box = (await userMenu(page).boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);

    await page.keyboard.press("Tab"); // radio group is one tab stop
    await expect(userMenu(page).getByRole("link", { name: "My account" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(userMenu(page).getByRole("button", { name: "Sign out" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(button).toBeFocused();
  });

  test("below 900px the user menu opens from the folded Menu by mouse and keyboard", async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 700 });
    await page.reload();
    await mainMenuButton(page).click(); // US-2001: the user menu sits behind the Menu button
    const button = userMenuButton(page);
    await button.click();
    const box = (await userMenu(page).boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(800);
    await themeRadio(page, "Dark").check();
    await expect(html(page)).toHaveAttribute("data-theme", "dark");
    await page.keyboard.press("Escape");
    await expect(userMenu(page)).toBeHidden();

    await page.keyboard.press("Space"); // focus is back on the button
    await expect(userMenu(page)).toBeVisible();
    await expect(themeRadio(page, "Dark")).toBeFocused();
  });

  for (const theme of ["light", "dark"] as const) {
    test(`axe finds no WCAG AA violations in the ${theme} theme`, async ({ page }) => {
      await page.evaluate(([k, v]) => localStorage.setItem(k, v), [THEME_KEY, theme]);
      const check = async (where: string) => {
        await expect(html(page)).toHaveAttribute("data-theme", theme);
        // Let entry animations (dialog fade-in, wire draw) finish: mid-fade text is semi-transparent
        // and axe would measure that blended colour instead of the real one.
        await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
        const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
        expect(results.violations.map((v) => `${where}: ${v.id} (${v.nodes.length})`)).toEqual([]);
      };

      // Non-text contrast (WCAG 1.4.11) isn't in axe: check the UI tokens directly.
      await page.reload();
      const v = async (n: string) => cssVar(page, n);
      for (const [fg, bg] of [["--border-strong", "--surface"], ["--border-strong", "--bg"], ["--focus", "--bg"], ["--focus", "--surface"], ["--accent", "--surface"], ["--wire", "--rail-bg"]]) {
        expect(await contrast(page, await v(fg), await v(bg)), `${fg} on ${bg}`).toBeGreaterThanOrEqual(3);
      }

      await page.goto("/");
      await check("workspace");
      await openUserMenu(page);
      await check("user menu");
      await page.keyboard.press("Escape");

      await page.goto("/users");
      await expect(page.locator(".table")).toBeVisible();
      await check("users table");
      await page.getByRole("button", { name: "Add user" }).click();
      await expect(page.getByRole("dialog", { name: "Add user" })).toBeVisible();
      await check("add user dialog");
      await page.keyboard.press("Escape");

      for (const path of ["/projects", "/systems", "/catalogue"]) {
        await page.goto(path);
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        await check(path);
      }

      await signOut(page);
      await check("login");
      await page.getByLabel("Username").fill(ADMIN.username);
      await page.getByLabel("Password").fill("not-the-password");
      await page.getByRole("button", { name: "Sign in" }).click();
      await expect(page.getByText("Invalid username or password")).toBeVisible();
      await check("login error");
    });
  }
});
