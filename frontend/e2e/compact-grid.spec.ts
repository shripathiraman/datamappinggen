import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, apiCall, settleAnimations, signIn, unique } from "./helpers";

// US-2003 (#206): a compact, spreadsheet-like mapping grid. One short line per row, the selected
// row is edited in a side panel, keyboard and Excel paste work on rows, the header stays put,
// and the flow page never scrolls sideways from tablet (768px) to desktop (1920px).

const TABLET = { width: 768, height: 1024 };
const LAPTOP = { width: 1366, height: 768 };
const DESKTOP = { width: 1920, height: 1080 };

interface Created {
  id: string;
}
interface FlowOut extends Created {
  nodes: Created[];
}
interface Hop {
  target_fields: { id: string; path: string }[];
  source_fields: { id: string; path: string }[];
}

const TARGETS = Array.from({ length: 30 }, (_, i) => `order.line_item_${String(i + 1).padStart(2, "0")}_with_a_rather_long_descriptive_name`);
const SOURCES = Array.from({ length: 30 }, (_, i) => `src_column_${String(i + 1).padStart(2, "0")}_also_quite_long`);

async function dataset(page: Page, kind: string, name: string, dsKind: string, paths: string[]) {
  const s = await apiCall<Created>(page, "POST", "/systems", { name: unique("Compact"), kind });
  const d = await apiCall<Created>(page, "POST", `/systems/${s.id}/datasets`, { name, kind: dsKind });
  for (const path of paths) await apiCall(page, "POST", `/datasets/${d.id}/fields`, { path, data_type: "VARCHAR(255)" });
  return d;
}

/** A DB → API flow with 30 long-named target fields; a few rows mapped, one with three sources. */
async function seedFlow(page: Page) {
  const project = await apiCall<Created>(page, "POST", "/projects", { name: unique("Compact grid") });
  const flow = await apiCall<FlowOut>(page, "POST", `/projects/${project.id}/flows`, { name: "Orders", scenario: 4 });
  const source = await dataset(page, "database", "orders_staging", "table", SOURCES);
  const target = await dataset(page, "api", "Order event", "message", TARGETS);
  for (const [i, d] of [source, target].entries()) await apiCall(page, "PATCH", `/nodes/${flow.nodes[i].id}`, { dataset_id: d.id });
  const hopUrl = `/flows/${flow.id}/hops/${flow.nodes[0].id}/${flow.nodes[1].id}`;
  const hop = await apiCall<Hop>(page, "GET", hopUrl);
  const t = (p: string) => hop.target_fields.find((f) => f.path === p)!.id;
  const s = (p: string) => hop.source_fields.find((f) => f.path === p)!.id;
  const saved = await apiCall<{ mappings: Array<{ id: string; target_field_id: string }> }>(
    page,
    "PUT",
    `${hopUrl}/mappings`,
    {
      rows: [
        { target_field_id: t(TARGETS[0]), source_field_ids: [s(SOURCES[0])] },
        {
          target_field_id: t(TARGETS[1]),
          source_field_ids: [s(SOURCES[1]), s(SOURCES[2]), s(SOURCES[3])],
          transform_type: "concat",
          rule: "a very long concatenation rule that would wrap onto several lines in the old grid",
          note: "Checked with the order team, and this note is long enough to wrap as well",
        },
      ],
    },
  );
  const flagged = saved.mappings.find((m) => m.target_field_id === t(TARGETS[1]))!;
  await apiCall(page, "POST", `/mappings/${flagged.id}/questions`, {
    text: "Checked with the order team, and this note is long enough to wrap as well",
  });
  return { flow };
}

const grid = (page: Page) => page.getByRole("table", { name: /^Mappings from/ });
const gridBox = (page: Page) => page.locator(".mapping-grid-wrap");
const row = (page: Page, path: string) => grid(page).locator(`tr[data-path="${path}"]`);
const panel = (page: Page) => page.getByRole("complementary", { name: /^Edit mapping for/ });
const source = (page: Page, path: string) => page.getByRole("combobox", { name: `Source for ${path}`, exact: true });
const chips = (page: Page, path: string) => page.getByRole("list", { name: `Sources of ${path}`, exact: true }).getByRole("listitem");
const sidewaysOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** Rows wholly inside both the screen and the grid's own scroll box. */
async function rowsInView(page: Page) {
  return page.evaluate(() => {
    const wrap = document.querySelector(".mapping-grid-wrap")!.getBoundingClientRect();
    const head = document.querySelector(".mapping-grid thead")!.getBoundingClientRect();
    const top = Math.max(head.bottom, 0);
    const bottom = Math.min(wrap.bottom, window.innerHeight);
    return Array.from(document.querySelectorAll(".mapping-grid tbody tr")).filter((tr) => {
      const r = tr.getBoundingClientRect();
      return r.top >= top - 1 && r.bottom <= bottom + 1;
    }).length;
  });
}

test("US-2003 AC1+AC2: at 1366x768 at least 15 one-line rows show, and the row is edited on the side", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  await page.setViewportSize(LAPTOP);
  const { flow } = await seedFlow(page);
  await page.goto(`/flows/${flow.id}`);
  await expect(row(page, TARGETS[29])).toBeVisible();

  // Every row is one short line, the three-source concat with a long rule and note included.
  const heights = await grid(page).locator("tbody tr").evaluateAll((trs) => trs.map((tr) => tr.getBoundingClientRect().height));
  expect(Math.max(...heights)).toBeLessThanOrEqual(36);
  expect(Math.min(...heights)).toBe(Math.max(...heights));

  // The grid's scroll box fits the screen: bring it up and count whole rows.
  await gridBox(page).evaluate((el) => el.scrollIntoView({ block: "start" }));
  expect(await rowsInView(page)).toBeGreaterThanOrEqual(15);

  // AC2: target, type, transformation, sources and a status marker, on the row itself.
  const busy = row(page, TARGETS[1]);
  await expect(busy.getByRole("rowheader")).toHaveText(TARGETS[1].split(".")[1]);
  await expect(busy).toContainText("VARCHAR(255)");
  await expect(busy).toContainText("Concat");
  await expect(chips(page, TARGETS[1])).toHaveText([SOURCES[1], SOURCES[2], SOURCES[3]]);
  await expect(busy.locator(".row-status")).toContainText("Mapped");
  await expect(busy.locator(".row-status")).toContainText("open question");
  await expect(busy.locator(".row-status")).toContainText("has a note");
  await expect(row(page, TARGETS[2]).locator(".row-status")).toHaveText("Not mapped");
  // Rule, sources and note are not edited in the grid.
  await expect(grid(page).getByRole("textbox")).toHaveCount(0);
  await expect(grid(page).getByRole("combobox")).toHaveCount(0);

  // Selecting the row opens its editor on the side, with all three.
  await busy.click();
  await expect(panel(page)).toBeVisible();
  await expect(panel(page).getByRole("heading")).toContainText(TARGETS[1]);
  await expect(panel(page).getByRole("textbox", { name: `Rule for ${TARGETS[1]}` })).toHaveValue(/concatenation rule/);
  await expect(panel(page).getByRole("list", { name: `Picked sources of ${TARGETS[1]}` }).getByRole("listitem")).toHaveCount(3);
  await expect(panel(page).getByRole("textbox", { name: `Note for ${TARGETS[1]}` })).toHaveValue(/order team/);
  // The right-side detail drawer opens docked to the right edge without squeezing the grid.
  await settleAnimations(page);
  const [gBefore, p] = [(await gridBox(page).boundingBox())!, (await panel(page).boundingBox())!];
  expect(Math.round(p.x + p.width)).toBe(LAPTOP.width);
  expect(gBefore.width).toBeGreaterThan(600);
  await page.getByRole("button", { name: "Close row editor" }).click();
  await expect(panel(page)).toHaveCount(0);
  await expect(busy).toBeFocused();
});

test("US-2003 AC3: arrows move between rows, Enter edits, Esc cancels, and an Excel column pastes onto a row", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  await page.setViewportSize(LAPTOP);
  const { flow } = await seedFlow(page);
  await page.goto(`/flows/${flow.id}`);

  await row(page, TARGETS[0]).click();
  await expect(row(page, TARGETS[0])).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(row(page, TARGETS[2])).toBeFocused();
  await expect(panel(page).getByRole("heading")).toContainText(TARGETS[2]);
  await page.keyboard.press("ArrowUp");
  await expect(row(page, TARGETS[1])).toBeFocused();
  await page.keyboard.press("End");
  await expect(row(page, TARGETS[29])).toBeFocused();
  // Home is the first row: the "order" parent object.
  await page.keyboard.press("Home");
  await expect(row(page, "order")).toBeFocused();
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowDown");
  await expect(row(page, TARGETS[2])).toBeFocused();

  // Enter edits: focus goes to the row's source box; Enter picks; Esc goes back to the row.
  await page.keyboard.press("Enter");
  await expect(source(page, TARGETS[2])).toBeFocused();
  await page.keyboard.type("column_05");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status").getByText(`Mapped ${TARGETS[2]}.`)).toBeVisible();
  await expect(chips(page, TARGETS[2])).toHaveText([SOURCES[4]]);
  // Esc while typing drops the text; Esc again goes back to the row.
  await page.keyboard.type("column_0");
  await page.keyboard.press("Escape");
  await expect(source(page, TARGETS[2])).toHaveValue("");
  await page.keyboard.press("Escape");
  await expect(row(page, TARGETS[2])).toBeFocused();

  // Coming back to a row edited before keeps focus on the row, not in its editor.
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowUp");
  await expect(row(page, TARGETS[2])).toBeFocused();

  // Esc on a typed rule cancels it: nothing is saved and focus is back on the row.
  await page.keyboard.press("Enter");
  const rule = panel(page).getByRole("textbox", { name: `Rule for ${TARGETS[2]}` });
  await rule.fill("upper(x)");
  await rule.press("Escape");
  await expect(row(page, TARGETS[2])).toBeFocused();
  await expect(row(page, TARGETS[2]).locator(".row-status")).toHaveText("Mapped");
  await expect(rule).toHaveValue("");
  await page.reload();
  await row(page, TARGETS[2]).click();
  await expect(panel(page).getByRole("textbox", { name: `Rule for ${TARGETS[2]}` })).toHaveValue("");

  // Tab in the source box takes the match and opens the next row's source box.
  await page.keyboard.press("Enter");
  await page.keyboard.type("column_07");
  await page.keyboard.press("Tab");
  await expect(source(page, TARGETS[3])).toBeFocused();
  // A second source makes it a concat, waiting for its rule.
  await expect(chips(page, TARGETS[2])).toHaveText([SOURCES[4], SOURCES[6]]);
  await expect(row(page, TARGETS[2]).locator(".row-status")).toHaveText("Not saved");

  // A column copied from Excel, pasted on a focused row, fills it and the rows below.
  await row(page, TARGETS[5]).click();
  await row(page, TARGETS[5]).evaluate((el, text) => {
    const data = new DataTransfer();
    data.setData("text/plain", text);
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, `${SOURCES[10]}\r\n${SOURCES[11]}\r\n\r\n${SOURCES[13]}\r\n`);
  await expect(page.getByRole("status").getByText("Filled 3 rows from the paste.")).toBeVisible();
  await expect(chips(page, TARGETS[5])).toHaveText([SOURCES[10]]);
  await expect(chips(page, TARGETS[6])).toHaveText([SOURCES[11]]);
  await expect(chips(page, TARGETS[7])).toHaveCount(0);
  await expect(chips(page, TARGETS[8])).toHaveText([SOURCES[13]]);
});

test("US-2003 AC4: the header row stays visible while the grid scrolls", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  await page.setViewportSize(LAPTOP);
  const { flow } = await seedFlow(page);
  await page.goto(`/flows/${flow.id}`);
  await expect(row(page, TARGETS[29])).toBeAttached();

  await gridBox(page).evaluate((el) => el.scrollIntoView({ block: "start" }));
  const header = grid(page).getByRole("columnheader", { name: "Status" });
  const before = (await header.boundingBox())!;
  await gridBox(page).evaluate((el) => el.scrollBy(0, 400));
  await expect.poll(() => gridBox(page).evaluate((el) => el.scrollTop)).toBeGreaterThan(300);
  const after = (await header.boundingBox())!;
  expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(1);
  await expect(header).toBeInViewport();
  // The first rows have scrolled under the header.
  await expect(row(page, TARGETS[0])).not.toBeInViewport();
});

for (const viewport of [TABLET, LAPTOP, DESKTOP]) {
  test(`US-2003: the flow page doesn't scroll sideways at ${viewport.width}px, with and without the row editor`, async ({ page }) => {
    await signIn(page, ADMIN.username, ADMIN.password); // signIn checks the rail, so size the screen after
    await page.setViewportSize(viewport);
    const { flow } = await seedFlow(page);
    await page.goto(`/flows/${flow.id}`);
    await expect(row(page, TARGETS[1])).toBeVisible();

    expect(await sidewaysOverflow(page)).toBeLessThanOrEqual(0);
    // The grid fits its own box too: no sideways scrollbar inside it.
    expect(await gridBox(page).evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    // Rows stay one line at every width.
    const heights = await grid(page).locator("tbody tr").evaluateAll((trs) => trs.map((tr) => tr.getBoundingClientRect().height));
    expect(Math.max(...heights)).toBeLessThanOrEqual(36);

    await row(page, TARGETS[1]).click();
    await expect(panel(page)).toBeVisible();
    expect(await sidewaysOverflow(page)).toBeLessThanOrEqual(0);
    expect(await gridBox(page).evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    await settleAnimations(page);
    const p = (await panel(page).boundingBox())!;
    // At every viewport width, the right-side detail drawer docks to the right edge of the screen.
    await expect(panel(page)).toBeInViewport({ ratio: 1 });
    expect(Math.round(p.x + p.width)).toBe(viewport.width);
    await page.keyboard.press("Escape");
    await expect(panel(page)).toHaveCount(0);

    await row(page, TARGETS[1]).click();
    await settleAnimations(page);
    const results = await new AxeBuilder({ page }).include("section[aria-labelledby='mappings-heading']").analyze();
    expect(results.violations).toEqual([]);
  });
}

test("WCAG 2.4.11: Escape closes the row panel from anywhere, so focus isn't stuck behind it", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  await page.setViewportSize(LAPTOP);
  const { flow } = await seedFlow(page);
  await page.goto(`/flows/${flow.id}`);
  await row(page, TARGETS[0]).click();
  await expect(panel(page)).toBeVisible();

  // The panel lies over this button.
  const covered = page.getByRole("button", { name: "Clone flow" });
  await covered.focus();
  await page.keyboard.press("Shift");
  await expect(panel(page)).toBeVisible();

  // Escape in a dialog closes only that dialog.
  await page.keyboard.press("Enter");
  await expect(page.locator("dialog[open]")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await expect(panel(page)).toBeVisible();

  // Escape in the search results closes only the results, and on a menu tooltip only the tooltip.
  await page.keyboard.press("Control+k");
  await page.keyboard.type("column");
  const results = page.getByRole("region", { name: "Search results" });
  await expect(results).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(results).toBeHidden();
  await expect(panel(page)).toBeVisible();
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await page.getByRole("link", { name: "Catalogue", exact: true }).hover();
  await page.keyboard.press("Escape");
  await expect(panel(page)).toBeVisible();
  await page.mouse.move(700, 5);

  await covered.focus();
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  await expect(covered).toBeFocused();
});
