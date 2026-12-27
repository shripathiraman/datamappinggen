import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, apiCall, settleAnimations, signIn, unique } from "./helpers";

// US-2004 (#207): the flow page puts the mapping grid first. The header is tight, the diagram
// is a compact strip that can be folded away, and open questions are a count badge that opens a
// list instead of a full section above the grid. Checked at tablet, laptop and desktop sizes.

const SIZES = [
  { name: "tablet", width: 768, height: 1024 },
  { name: "laptop", width: 1366, height: 768 },
  { name: "desktop", width: 1920, height: 1080 },
] as const;
const LAPTOP = SIZES[1];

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

const FIELDS = Array.from({ length: 20 }, (_, i) => `column_${String(i + 1).padStart(2, "0")}`);

async function dataset(page: Page, name: string) {
  const s = await apiCall<Created>(page, "POST", "/systems", { name: unique("GridFirst"), kind: "database" });
  const d = await apiCall<Created>(page, "POST", `/systems/${s.id}/datasets`, { name, kind: "table" });
  for (const path of FIELDS) await apiCall(page, "POST", `/datasets/${d.id}/fields`, { path, data_type: "VARCHAR(50)" });
  return d;
}

/**
 * Scenario 3 (DB → DWH → DB) with a long description, 20 fields per node, one mapped row on
 * the first hop flagged as an open question.
 */
async function seedFlow(page: Page) {
  const project = await apiCall<Created>(page, "POST", "/projects", { name: unique("Grid first") });
  const flow = await apiCall<FlowOut>(page, "POST", `/projects/${project.id}/flows`, {
    name: "Nightly load",
    scenario: 3,
    description:
      "Loads the CRM customers into the warehouse every night, then publishes the cleaned rows to the reporting database. This text is long enough to need more than one line on any screen.",
  });
  const sets = [await dataset(page, "crm_customers"), await dataset(page, "dwh_customer"), await dataset(page, "rpt_customer")];
  for (const [i, d] of sets.entries()) await apiCall(page, "PATCH", `/nodes/${flow.nodes[i]!.id}`, { dataset_id: d.id });
  const hopUrl = `/flows/${flow.id}/hops/${flow.nodes[0]!.id}/${flow.nodes[1]!.id}`;
  const hop = await apiCall<Hop>(page, "GET", hopUrl);
  const id = (list: Hop["target_fields"], p: string) => list.find((f) => f.path === p)!.id;
  const saved = await apiCall<{ mappings: Array<{ id: string; target_field_id: string }> }>(
    page,
    "PUT",
    `${hopUrl}/mappings`,
    {
      rows: [
        {
          target_field_id: id(hop.target_fields, FIELDS[0]!),
          source_field_ids: [id(hop.source_fields, FIELDS[0]!)],
          note: "Is this the CRM id or the legacy id?",
        },
      ],
    },
  );
  await apiCall(page, "POST", `/mappings/${saved.mappings[0]!.id}/questions`, {
    text: "Is this the CRM id or the legacy id?",
  });
  return { flow };
}

const badge = (page: Page) => page.getByRole("button", { name: /^Open questions \S+$/ });
const drawer = (page: Page) => page.getByRole("dialog", { name: "Open questions" });
const toggle = (page: Page) => page.getByRole("button", { name: /^(Hide|Show) diagram$/ });
const diagram = (page: Page) => page.locator("#flow-diagram");
const sidewaysOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** Top of the grid's header row and how many body rows are wholly on screen, without scrolling. */
function gridFold(page: Page) {
  return page.evaluate(() => {
    const head = document.querySelector(".mapping-grid thead")!.getBoundingClientRect();
    const wrap = document.querySelector(".mapping-grid-wrap")!.getBoundingClientRect();
    const bottom = Math.min(wrap.bottom, window.innerHeight);
    const rows = Array.from(document.querySelectorAll(".mapping-grid tbody tr")).filter((tr) => {
      const r = tr.getBoundingClientRect();
      return r.top >= head.bottom - 1 && r.bottom <= bottom + 1;
    }).length;
    return { headTop: head.top, rows };
  });
}

async function openFlow(page: Page, size: { width: number; height: number }, flowId: string) {
  await page.setViewportSize({ width: size.width, height: size.height });
  await page.goto(`/flows/${flowId}`);
  await expect(page.locator(".mapping-grid tbody tr").first()).toBeVisible();
  await expect(badge(page)).toHaveAccessibleName("Open questions 1");
}

test.beforeEach(async ({ page }) => {
  // The fold is a per-browser choice: every test starts with the diagram shown.
  await page.addInitScript(() => {
    if (!sessionStorage.getItem("us2004-init")) {
      localStorage.removeItem("dmg.flow.diagramHidden");
      sessionStorage.setItem("us2004-init", "1");
    }
  });
});

for (const size of SIZES) {
  test(`US-2004 AC1+AC2 at ${size.width}px: grid above the fold, compact diagram, questions as a badge`, async ({ page }) => {
    await signIn(page, ADMIN.username, ADMIN.password);
    const { flow } = await seedFlow(page);
    await openFlow(page, size, flow.id);

    // The diagram is a short strip, and the grid starts on the first screen with rows to work on.
    await expect(diagram(page)).toBeVisible();
    const strip = (await diagram(page).boundingBox())!;
    expect(strip.height).toBeLessThanOrEqual(120);
    const fold = await gridFold(page);
    expect(fold.headTop).toBeLessThan(size.height * 0.75);
    expect(fold.rows).toBeGreaterThanOrEqual(size.height >= 1000 ? 10 : 6);
    expect(await sidewaysOverflow(page)).toBeLessThanOrEqual(0);

    // Every flow action sits in one row, in this order.
    const actions = page.locator(".flow-head .actions > *");
    await expect(actions).toHaveText(["Lineage graph", "Impact report", /^Export/, "Clone flow", "Edit flow"]);
    const tops = await actions.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
    expect(new Set(tops).size, `button tops: ${tops.join()}`).toBe(1);

    // Open questions: a badge, not a section; it opens the list and a link closes it.
    await expect(page.getByRole("heading", { name: /^Open questions/ })).toHaveCount(0);
    await expect(page.getByRole("list", { name: "Open questions in this flow" })).toHaveCount(0);
    await badge(page).click();
    const items = drawer(page).getByRole("list", { name: "Open questions in this flow" }).getByRole("listitem");
    await expect(items).toHaveCount(1);
    await expect(items.first()).toContainText(FIELDS[0]!);
    await expect(items.first()).toContainText("Is this the CRM id or the legacy id?");
    await items.first().getByRole("link").click();
    await expect(drawer(page)).toBeHidden();
    await expect(page).toHaveURL(/[?&]mapping=/);
    await expect(page.locator("tr.is-highlighted")).toContainText(FIELDS[0]!);
    // Keyboard users land on the row, not back on the badge.
    await expect(page.locator("tr.is-highlighted")).toBeFocused();
  });
}

test("US-2004 AC1: the diagram folds away, the choice is remembered, and the grid moves up", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { flow } = await seedFlow(page);
  await openFlow(page, LAPTOP, flow.id);
  const shown = await gridFold(page);

  await expect(toggle(page)).toHaveAccessibleName("Hide diagram");
  await expect(toggle(page)).toHaveAttribute("aria-expanded", "true");
  await toggle(page).click();
  await expect(toggle(page)).toHaveAccessibleName("Show diagram");
  await expect(toggle(page)).toHaveAttribute("aria-expanded", "false");
  await expect(diagram(page)).toBeHidden();
  await expect(page.getByText("3 nodes, 0 of 2 hops complete.")).toBeVisible();
  const hidden = await gridFold(page);
  expect(hidden.headTop).toBeLessThan(shown.headTop - 60);
  expect(hidden.rows).toBeGreaterThan(shown.rows);

  // With the hop buttons folded away, every hop is still one pick away.
  const hopPick = page.getByRole("combobox", { name: "Hop" });
  await expect(hopPick.getByRole("option")).toHaveText([
    "1. crm_customers → 2. dwh_customer (0 of 20 done)",
    "2. dwh_customer → 3. rpt_customer (0 of 20 done)",
  ]);
  await hopPick.selectOption({ label: "2. dwh_customer → 3. rpt_customer (0 of 20 done)" });
  await expect(page.getByRole("heading", { name: /^Mappings/ })).toContainText("2. dwh_customer");
  await expect(page.getByRole("heading", { name: /^Mappings/ })).toContainText("3. rpt_customer");
  await expect(hopPick).toHaveValue(new RegExp(`^${flow.nodes[1]!.id}>${flow.nodes[2]!.id}$`));

  // Kept per browser: still folded after a reload, and showing it again brings the hops back.
  await page.reload();
  await expect(toggle(page)).toHaveAccessibleName("Show diagram");
  await expect(diagram(page)).toBeHidden();
  await toggle(page).click();
  await expect(diagram(page)).toBeVisible();
  await expect(page.getByRole("button", { name: /^Hop 1 to 2:/ })).toBeVisible();
  await page.reload();
  await expect(toggle(page)).toHaveAccessibleName("Hide diagram");

  await settleAnimations(page);
  const scan = await new AxeBuilder({ page }).include("main").analyze();
  expect(scan.violations).toEqual([]);
});

test("US-2004 AC1: a branching diagram scrolls inside its own short box", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { flow } = await seedFlow(page);
  // Node 1 also sends straight to node 3: the flow becomes a branching diagram with a bent wire.
  await apiCall(page, "POST", `/flows/${flow.id}/edges`, { source_node_id: flow.nodes[0]!.id, target_node_id: flow.nodes[2]!.id });
  await openFlow(page, LAPTOP, flow.id);

  await expect(page.locator(".flow-canvas")).toBeVisible();
  const box = (await page.locator(".flow-canvas").boundingBox())!;
  expect(box.height).toBeLessThanOrEqual(222);
  const fold = await gridFold(page);
  expect(fold.headTop).toBeLessThan(LAPTOP.height - 40);
  expect(await sidewaysOverflow(page)).toBeLessThanOrEqual(0);
});
