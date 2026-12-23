import { expect, test, type Page } from "@playwright/test";
import { ADMIN, keyRoutes, seedKeyPages, settleAnimations, signIn } from "./helpers";

// BUG-221 (#236): action bars (Save, Apply, Cancel, Import...) sit on the right everywhere:
// on pages, in drawers and in modal dialogs, at 768, 1366 and 1920 px.

const VIEWPORTS = [
  { width: 768, height: 1024 },
  { width: 1366, height: 768 },
  { width: 1920, height: 1080 },
] as const;

// Buttons that open a drawer or dialog holding a form.
const OPENERS = /^(Add |New |Edit |Import schema$|Start from)/;

/** Every visible action bar whose last button doesn't end at the bar's right edge. */
function misalignedActionBars(page: Page) {
  return page.evaluate(() => {
    const bad: string[] = [];
    for (const bar of Array.from(document.querySelectorAll<HTMLElement>(".actions, .dialog__foot"))) {
      if (bar.classList.contains("actions--start") || bar.offsetParent === null) continue;
      const kids = Array.from(bar.children).filter((k) => (k as HTMLElement).offsetParent !== null);
      if (kids.length === 0) continue;
      const box = bar.getBoundingClientRect();
      const inner = box.right - parseFloat(getComputedStyle(bar).paddingRight);
      const right = Math.max(...kids.map((k) => k.getBoundingClientRect().right));
      if (inner - right > 2) {
        const names = kids.map((k) => (k.textContent ?? "").trim()).join(" | ");
        bad.push(`${bar.className}: [${names}] ends ${Math.round(inner - right)}px short of the right edge`);
      }
    }
    return bad;
  });
}

test("BUG-221: action bars on key pages and in their dialogs are right-aligned at 768, 1366 and 1920 px", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, ADMIN.username, ADMIN.password);
  const ids = await seedKeyPages(page);

  for (const vp of VIEWPORTS) {
    await page.setViewportSize(vp);
    for (const route of keyRoutes(ids)) {
      await page.goto(route);
      await expect(page.locator("#main").getByRole("heading", { level: 1 })).toBeVisible();
      // The heading is there while the lineage still loads; its bar comes after.
      if (route.includes("/lineage")) await expect(page.getByRole("combobox", { name: "Scope" })).toBeVisible();
      expect(await misalignedActionBars(page), `${route} at ${vp.width}px`).toEqual([]);

      // One opener per kind (one "Edit ..." row button is enough).
      const byKind = new Map<string, string>();
      for (const b of await page.locator("#main").getByRole("button").all()) {
        const name = ((await b.getAttribute("aria-label")) ?? (await b.innerText())).trim();
        const kind = OPENERS.exec(name)?.[1];
        if (kind && !byKind.has(kind) && (await b.isVisible()) && (await b.isEnabled())) byKind.set(kind, name);
      }
      for (const name of byKind.values()) {
        await page.locator("#main").getByRole("button", { name, exact: true }).first().click();
        const dialog = page.getByRole("dialog");
        if (!(await dialog.isVisible())) continue;
        await settleAnimations(page);
        expect(await misalignedActionBars(page), `"${name}" dialog on ${route} at ${vp.width}px`).toEqual([]);
        await page.keyboard.press("Escape");
        await expect(dialog).toBeHidden();
      }
    }
  }
});

test("BUG-221: API schema import puts Cancel and Apply schema on the right", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const ids = await seedKeyPages(page);
  await page.goto(`/datasets/${ids.targetDatasetId}`);
  await page.getByRole("button", { name: "Import schema" }).click();
  const dialog = page.getByRole("dialog", { name: "Import API schema" });
  await dialog.getByLabel("Sample JSON payload").fill(JSON.stringify({ customer: { id: "c-1", tier: "gold" } }));
  await dialog.getByRole("button", { name: "Preview fields" }).click();
  const apply = dialog.getByRole("button", { name: "Apply schema" });
  await expect(apply).toBeVisible();

  const foot = dialog.locator(".dialog__foot");
  const footBox = await foot.boundingBox();
  const applyBox = await apply.boundingBox();
  const cancelBox = await dialog.getByRole("button", { name: "Cancel" }).boundingBox();
  expect(footBox && applyBox && cancelBox).toBeTruthy();
  // Cancel then Apply schema, with Apply schema ending at the right edge.
  expect(Math.abs(footBox!.x + footBox!.width - (applyBox!.x + applyBox!.width))).toBeLessThanOrEqual(2);
  expect(cancelBox!.x).toBeLessThan(applyBox!.x);
  expect(await misalignedActionBars(page)).toEqual([]);
});
