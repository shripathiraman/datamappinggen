import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { ADMIN, apiCall, createUser, settleAnimations, signIn, signOut, unique } from "./helpers";

// US-2302 (#272): lineage as dataset cards, for a whole dataset and for one field.

interface Id {
  id: string;
}
type Row = { source_field_ids: string[]; target_field_id: string; transform_type?: string; rule?: string };

/** Datasets by name, each with `fields` (path to id), and a helper that maps them in a new flow. */
async function seed(page: Page, tables: Record<string, { path: string; sensitive?: boolean }[]>) {
  const name = unique("Lineage");
  const system = await apiCall<Id>(page, "POST", "/systems", { name, kind: "database" });
  const project = await apiCall<Id>(page, "POST", "/projects", { name });
  const datasets: Record<string, Id & { fields: Record<string, string> }> = {};
  for (const [table, columns] of Object.entries(tables)) {
    const ds = await apiCall<Id>(page, "POST", `/systems/${system.id}/datasets`, { name: table, kind: "table" });
    const fields: Record<string, string> = {};
    for (const c of columns) {
      fields[c.path] = (await apiCall<Id>(page, "POST", `/datasets/${ds.id}/fields`, { data_type: "INT", ...c })).id;
    }
    datasets[table] = { ...ds, fields };
  }
  const map = async (from: string, to: string, rows: Row[]) => {
    const flow = await apiCall<Id & { nodes: Id[] }>(page, "POST", `/projects/${project.id}/flows`, { name: unique(`${from} to ${to}`), scenario: 4 });
    await apiCall(page, "PATCH", `/nodes/${flow.nodes[0]!.id}`, { dataset_id: datasets[from]!.id });
    await apiCall(page, "PATCH", `/nodes/${flow.nodes[1]!.id}`, { dataset_id: datasets[to]!.id });
    await apiCall(page, "PUT", `/flows/${flow.id}/hops/${flow.nodes[0]!.id}/${flow.nodes[1]!.id}/mappings`, { rows });
  };
  return { name, system, datasets, map };
}

const card = (page: Page, name: string) => page.getByRole("article", { name });
const left = async (page: Page, name: string) => (await card(page, name).boundingBox())!.x;

test("US-2302: a dataset's lineage opens as cards from left to right", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const wide = Array.from({ length: 17 }, (_, i) => ({ path: `c${i + 1}` }));
  const { datasets, map } = await seed(page, {
    raw_orders: [...wide, { path: "extra.note" }],
    stg_orders: [...wide.map((c, i) => ({ ...c, sensitive: i === 0 })), { path: "loaded_at" }],
    fact_orders: [{ path: "order.total" }],
  });
  const { raw_orders: raw, stg_orders: stg, fact_orders: fact } = datasets as Required<typeof datasets>;
  await map("raw_orders", "stg_orders", wide.map(({ path }) => ({ source_field_ids: [raw!.fields[path]!], target_field_id: stg!.fields[path]! })));
  await map("stg_orders", "fact_orders", [{ source_field_ids: [stg!.fields.c1!], target_field_id: fact!.fields["order.total"]! }]);
  // A shortcut around stg_orders: fact_orders still belongs to the right of it.
  await map("raw_orders", "fact_orders", [{ source_field_ids: [raw!.fields.c2!], target_field_id: fact!.fields["order.total"]! }]);

  await page.goto(`/datasets/${stg!.id}`);
  await page.getByRole("link", { name: "Lineage", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/datasets/${stg!.id}/lineage$`));
  await expect(page.getByRole("heading", { level: 1, name: "Lineage: stg_orders" })).toBeVisible();
  await expect(page.getByRole("article")).toHaveCount(3);
  await expect(card(page, "stg_orders").getByText("Start", { exact: true })).toBeVisible();
  await expect(page.getByText("Start", { exact: true })).toHaveCount(1);
  expect(await left(page, "raw_orders")).toBeLessThan(await left(page, "stg_orders"));
  expect(await left(page, "stg_orders")).toBeLessThan(await left(page, "fact_orders"));
  await expect(card(page, "fact_orders").getByText("order.total")).toBeVisible();

  // The first 15 columns in natural order, then the rest, then the ones outside this lineage.
  const start = card(page, "stg_orders");
  await expect(start.getByText("17 columns")).toBeVisible();
  await expect(start.getByRole("listitem")).toHaveCount(15);
  await expect(start.getByRole("listitem").nth(1)).toHaveText("c2");
  await expect(start.getByRole("listitem").first()).toContainText("Sensitive");
  await start.getByRole("button", { name: "Show 2 more" }).click();
  await expect(start.getByRole("listitem")).toHaveCount(17);
  const showAll = start.getByRole("button", { name: "Show all columns" });
  await showAll.click();
  await expect(start.getByRole("listitem").last()).toHaveText("loaded_atnot in this lineage");
  await expect(showAll).toHaveAttribute("aria-pressed", "true");
  await showAll.click();
  await expect(start.getByRole("listitem")).toHaveCount(17);
  const source = card(page, "raw_orders");
  await source.getByRole("button", { name: "Show all columns" }).click();
  await expect(source.getByRole("listitem").last()).toContainText("extra.note");
  await expect(source.getByRole("listitem")).toHaveCount(18);

  await settleAnimations(page);
  expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze()).violations).toEqual([]);

  // The view is part of the address.
  await page.getByRole("button", { name: "Table" }).click();
  await expect(page).toHaveURL(/\/lineage\?view=table$/);
  await page.reload();
  await expect(page.getByRole("region", { name: "Upstream lineage" }).getByRole("row")).toHaveCount(18);
  await expect(page.getByRole("region", { name: "Lineage diagram" })).toHaveCount(0);
  await page.getByRole("button", { name: "Diagram" }).click();
  await expect(page).toHaveURL(/\/lineage$/);
  await expect(page.getByRole("region", { name: "Lineage diagram" })).toBeVisible();

  await page.goto(`/fields/${fact!.fields["order.total"]}/lineage?view=table`);
  await expect(page.getByText("No downstream mappings found.")).toBeVisible();
  await page.goto(`/datasets/${stg!.id}/lineage`);

  // The diagram scrolls in its own box, never the page.
  await page.setViewportSize({ width: 768, height: 1024 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);

  // Opened again on a narrow screen, the start is in view.
  await page.reload();
  await expect(card(page, "stg_orders")).toBeInViewport();
});

test("US-2302: a viewer sees one field's lineage, with loops, drift and errors spelled out", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { system, datasets, map } = await seed(page, { alpha: [{ path: "a" }, { path: "a_other" }], beta: [{ path: "b" }], lonely: [{ path: "x" }] });
  const { alpha, beta, lonely } = datasets as Required<typeof datasets>;
  await map("alpha", "beta", [{ source_field_ids: [alpha!.fields.a!], target_field_id: beta!.fields.b! }]);
  await map("beta", "alpha", [{ source_field_ids: [beta!.fields.b!], target_field_id: alpha!.fields.a! }]);
  const viewer = { username: unique("viewer"), name: "Vera Viewer", password: "viewer-password-1", role: "Viewer" as const };
  await createUser(page, viewer);
  await signOut(page);
  await signIn(page, viewer.username, viewer.password);

  // Only a database discovery can set "missing in source", and only a huge lineage is cut.
  await page.route(`**/api/datasets/${alpha!.id}/lineage`, async (route) => {
    const json = await (await route.fetch()).json();
    json.truncated = true;
    json.upstream[0].source_field.missing_in_source = true;
    await route.fulfill({ json });
  });
  await page.goto(`/datasets/${alpha!.id}/lineage`);
  await expect(page.getByText("Only the 4 nearest steps are here.")).toBeVisible();
  await expect(card(page, "beta").getByText("Missing in source")).toBeVisible();

  await page.goto(`/fields/${alpha!.fields.a}/lineage`);
  await expect(page.getByRole("heading", { level: 1, name: "Lineage: a" })).toBeVisible();
  await expect(page.getByText("Cycle detected")).toBeVisible();
  await expect(page.getByRole("article")).toHaveCount(2);
  await expect(card(page, "alpha").getByText("1 column", { exact: true })).toBeVisible();
  expect(await left(page, "beta")).toBeLessThan(await left(page, "alpha"));

  await page.route(`**/api/datasets/${alpha!.id}/fields`, (route) => route.fulfill({ status: 500, json: { detail: "Down for a moment" } }));
  await card(page, "alpha").getByRole("button", { name: "Show all columns" }).click();
  await expect(card(page, "alpha").getByRole("alert")).toBeVisible();
  await page.unroute(`**/api/datasets/${alpha!.id}/fields`);
  await card(page, "alpha").getByRole("button", { name: "Show all columns" }).click();
  await expect(card(page, "alpha").getByText("a_other")).toBeVisible();
  await expect(card(page, "alpha").getByRole("alert")).toHaveCount(0);

  // Arriving from the catalogue, the way back stays on the page.
  await page.goto("/catalogue?q=alpha&view=list&entity=dataset");
  await page.locator(`a[href^="/datasets/${alpha!.id}"]`).first().click();
  await page.getByRole("link", { name: "Lineage", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Lineage: alpha" })).toBeVisible();
  await page.getByRole("button", { name: "Table" }).click();
  await page.getByRole("link", { name: "Back to Catalogue" }).click();
  await expect(page).toHaveURL(/\/catalogue\?/);

  await page.goto(`/fields/${lonely!.fields.x}/lineage`);
  await expect(page.getByText("No mappings use this field yet")).toBeVisible();
  await page.goto(`/datasets/${lonely!.id}/lineage`);
  await expect(page.getByText("No mappings use this dataset yet")).toBeVisible();
  await expect(page.getByRole("button", { name: "Diagram" })).toHaveCount(0);
  await page.getByRole("link", { name: "Open lonely" }).click();
  await expect(page).toHaveURL(new RegExp(`/datasets/${lonely!.id}$`));

  await page.goto(`/datasets/${system.id}/lineage`);
  await expect(page.getByRole("alert")).toBeVisible();
});

/** Clicks a line halfway, as a person would. */
async function clickLine(page: Page, line: string) {
  const [x, y] = await page.locator(`[data-line="${line}"]`).evaluate((el) => {
    const path = el as unknown as SVGPathElement;
    const p = path.getPointAtLength(path.getTotalLength() / 2).matrixTransform(path.getScreenCTM()!);
    return [p.x, p.y];
  });
  await page.mouse.click(x!, y!);
}

/** Vertical gap in pixels between a line's end and the middle of the row it should touch. */
async function gap(page: Page, line: string, end: "start" | "end", row: Locator) {
  const y = await page.locator(`[data-line="${line}"]`).evaluate((el, at) => {
    const path = el as unknown as SVGPathElement;
    return path.getPointAtLength(at === "start" ? 0 : path.getTotalLength()).matrixTransform(path.getScreenCTM()!).y;
  }, end);
  const box = (await row.boundingBox())!;
  return Math.abs(y - (box.y + box.height / 2));
}

test("US-2303: lines join the columns, and a click on a column highlights its path", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const wide = Array.from({ length: 17 }, (_, i) => ({ path: `c${i + 1}` }));
  const { datasets, map } = await seed(page, { raw: wide, stage: wide, mart: [{ path: "total" }, { path: "total_eur" }], back: [{ path: "z" }] });
  const { raw, stage, mart, back } = datasets as Required<typeof datasets>;
  const pair = (from: string, to: string): Row => ({ source_field_ids: [from], target_field_id: to });
  await map("raw", "stage", wide.map(({ path }) => pair(raw!.fields[path]!, stage!.fields[path]!)));
  await map("raw", "stage", [pair(raw!.fields.c1!, stage!.fields.c1!)]);
  await map("stage", "mart", [{ source_field_ids: [stage!.fields.c1!, stage!.fields.c2!], target_field_id: mart!.fields.total! }].map((r) => ({ ...r, transform_type: "concat", rule: "c1 + c2" })));
  await map("mart", "mart", [pair(mart!.fields.total!, mart!.fields.total_eur!)]);
  // back.z and stage.c3 feed each other.
  await map("stage", "back", [pair(stage!.fields.c3!, back!.fields.z!)]);
  await map("back", "stage", [pair(back!.fields.z!, stage!.fields.c3!)]);

  const line = (from: string, to: string) => `${from}:${to}`;
  const first = line(raw!.fields.c1!, stage!.fields.c1!);
  const hidden = line(raw!.fields.c17!, stage!.fields.c17!);
  const column = (ds: string, name: string) => card(page, ds).getByRole("button", { name: new RegExp(`^${name}( |$)`) });
  await page.goto(`/datasets/${stage!.id}/lineage`);

  // One line per pair: 17 + 2 + 1 inside mart + the loop's 2, with the pair mapped by two flows counted.
  await expect(page.locator("[data-line]")).toHaveCount(22);
  await expect(page.getByText("2 mappings", { exact: true })).toHaveCount(1);
  await expect(page.getByText("Cycle", { exact: true })).toHaveCount(2);
  await expect(page.locator("[data-line][data-cycle]")).toHaveCount(2);
  expect(await gap(page, first, "start", column("raw", "c1"))).toBeLessThan(2);
  expect(await gap(page, first, "end", column("stage", "c1"))).toBeLessThan(2);

  // The line back into the loop, and the one inside mart, touch their rows too.
  const [z, c3] = [back!.fields.z!, stage!.fields.c3!];
  expect(await gap(page, line(c3, z), "end", column("back", "z"))).toBeLessThan(2);
  expect(await gap(page, line(mart!.fields.total!, mart!.fields.total_eur!), "end", column("mart", "total_eur"))).toBeLessThan(2);

  // A hidden column's line ends at "Show 2 more", and moves to the column once it shows.
  const more = card(page, "stage").getByRole("button", { name: "Show 2 more" });
  expect(await gap(page, hidden, "end", more)).toBeLessThan(2);
  await more.click();
  await expect.poll(() => gap(page, hidden, "end", column("stage", "c17"))).toBeLessThan(2);
  expect(await gap(page, hidden, "start", card(page, "raw").getByRole("button", { name: "Show 2 more" }))).toBeLessThan(2);

  // The whole path of stage.c1, but not its neighbour stage.c2, which feeds the same target.
  await column("stage", "c1").click();
  await expect(page).toHaveURL(new RegExp(`\\?column=${stage!.fields.c1}$`));
  await expect(column("stage", "c1")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator('[data-line][data-path="on"]')).toHaveCount(3);
  await expect(page.locator('button[data-path="on"]')).toHaveCount(4);
  await expect(column("raw", "c1")).toContainText("on the highlighted path");
  await expect(column("stage", "c2")).toHaveAttribute("data-path", "off");
  await settleAnimations(page);
  expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze()).violations).toEqual([]);

  // The three ways to clear it.
  await column("stage", "c1").click();
  await expect(page).toHaveURL(/\/lineage$/);
  await expect(page.locator("[data-path]")).toHaveCount(0);
  await column("mart", "total").click();
  await expect(page.locator('[data-line][data-path="on"]')).toHaveCount(5);
  await page.keyboard.press("Tab");
  await expect(page.locator('[data-line][data-path="on"]')).toHaveCount(5);
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-path]")).toHaveCount(0);
  await column("mart", "total").click();
  await card(page, "mart").getByText("Table", { exact: true }).click();
  await expect(page.locator('[data-line][data-path="on"]')).toHaveCount(5);
  await page.getByRole("region", { name: "Lineage diagram" }).click({ position: { x: 5, y: 5 } });
  await expect(page.locator("[data-path]")).toHaveCount(0);

  // The column survives the Table view and a shared link, also when it is further down.
  await page.goto(`/datasets/${stage!.id}/lineage?column=${raw!.fields.c17}`);
  await expect(column("raw", "c17")).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Table" }).click();
  await page.getByRole("button", { name: "Diagram" }).click();
  await expect(column("raw", "c17")).toHaveAttribute("aria-pressed", "true");
  await page.goto(`/datasets/${stage!.id}/lineage?column=${crypto.randomUUID()}`);
  await expect(page.locator("[data-line]")).toHaveCount(22);
  await expect(page.locator("[data-path]")).toHaveCount(0);
});

test("US-2304: a click on a line shows every mapping behind it", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { name, datasets, map } = await seed(page, { crm: [{ path: "first" }, { path: "last" }], hub: [{ path: "full_name" }], app: [{ path: "nick" }] });
  const { crm, hub, app } = datasets as Required<typeof datasets>;
  const full = hub!.fields.full_name!;
  await map("crm", "hub", [
    { source_field_ids: [crm!.fields.first!, crm!.fields.last!], target_field_id: full, transform_type: "concat", rule: "first + ' ' + last" },
  ]);
  await map("crm", "hub", [{ source_field_ids: [crm!.fields.first!], target_field_id: full }]);
  await map("hub", "app", [{ source_field_ids: [full], target_field_id: app!.fields.nick! }]);

  // From crm.first alone, the diagram doesn't know that the same rule also uses crm.last.
  await page.goto(`/fields/${crm!.fields.first}/lineage`);
  await card(page, "crm").getByRole("button", { name: "first" }).click();
  await expect(page.locator("[data-line]")).toHaveCount(2);
  const line = `${crm!.fields.first}:${full}`;
  await clickLine(page, line);
  const panel = page.getByRole("dialog", { name: "first to full_name" });
  const mappings = panel.getByRole("region", { name: /^Mapping in crm to hub/ });
  await expect(mappings).toHaveCount(2);
  const concat = mappings.filter({ hasText: "concat" });
  await expect(concat.getByText(`${name} › crm › last`)).toBeVisible();
  await expect(concat.getByText(`${name} › crm › first`)).toBeVisible();
  await expect(concat).toContainText("first + ' ' + last");
  await expect(concat.getByRole("definition").filter({ hasText: "hub › full_name" })).toBeVisible();
  const direct = mappings.filter({ hasText: "direct" });
  await expect(direct).toContainText("RuleNone");
  await expect(direct.getByText("› last")).toHaveCount(0);
  await settleAnimations(page);
  expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze()).violations).toEqual([]);

  // Escape closes the panel and keeps the highlight.
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(page.locator('button[aria-pressed="true"].lin-col')).toHaveText(/^first/);

  // To the mapping, and back to the same picture.
  await clickLine(page, line);
  await concat.getByRole("link", { name: "Open mapping" }).click();
  await expect(page).toHaveURL(/\/flows\/.+&mapping=/);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("crm to hub");
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/fields/${crm!.fields.first}/lineage\\?column=${crm!.fields.first}$`));
  await expect(page.locator('[data-line][data-path="on"]')).toHaveCount(2);

  // Without the full list, the panel still shows what the diagram knows.
  await page.route(`**/api/fields/${full}/lineage`, (route) => route.fulfill({ status: 500, json: { detail: "Down for a moment" } }));
  await clickLine(page, line);
  await expect(panel.getByRole("alert")).toContainText("Other sources of the same mapping can't be shown.");
  await expect(concat.getByText(`${name} › crm › first`)).toBeVisible();
});
