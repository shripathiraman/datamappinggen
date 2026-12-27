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
    const flow = await apiCall<Id & { name: string; nodes: Id[] }>(page, "POST", `/projects/${project.id}/flows`, { name: unique(`${from} to ${to}`), scenario: 4 });
    await apiCall(page, "PATCH", `/nodes/${flow.nodes[0]!.id}`, { dataset_id: datasets[from]!.id });
    await apiCall(page, "PATCH", `/nodes/${flow.nodes[1]!.id}`, { dataset_id: datasets[to]!.id });
    if (rows.length > 0) await apiCall(page, "PUT", `/flows/${flow.id}/hops/${flow.nodes[0]!.id}/${flow.nodes[1]!.id}/mappings`, { rows });
    return flow;
  };
  return { name, system, project, datasets, map };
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
  await page.getByRole("main").getByRole("link", { name: "Lineage", exact: true }).click();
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
  await page.getByRole("main").getByRole("link", { name: "Lineage", exact: true }).click();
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
  await expect(page.locator(".lin-line__label", { hasText: "Cycle" })).toHaveCount(2);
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
  await expect(page.locator(".lin-viewport [data-path]")).toHaveCount(0);
  await column("mart", "total").click();
  await expect(page.locator('[data-line][data-path="on"]')).toHaveCount(5);
  await page.keyboard.press("Tab");
  await expect(page.locator('[data-line][data-path="on"]')).toHaveCount(5);
  await page.keyboard.press("Escape");
  await expect(page.locator(".lin-viewport [data-path]")).toHaveCount(0);
  await column("mart", "total").click();
  await card(page, "mart").getByText("Table", { exact: true }).click();
  await expect(page.locator('[data-line][data-path="on"]')).toHaveCount(5);
  await page.getByRole("region", { name: "Lineage diagram" }).click({ position: { x: 5, y: 5 } });
  await expect(page.locator(".lin-viewport [data-path]")).toHaveCount(0);

  // The column survives the Table view and a shared link, also when it is further down.
  await page.goto(`/datasets/${stage!.id}/lineage?column=${raw!.fields.c17}`);
  await expect(column("raw", "c17")).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Table" }).click();
  await page.getByRole("button", { name: "Diagram" }).click();
  await expect(column("raw", "c17")).toHaveAttribute("aria-pressed", "true");
  await page.goto(`/datasets/${stage!.id}/lineage?column=${crypto.randomUUID()}`);
  await expect(page.locator("[data-line]")).toHaveCount(22);
  await expect(page.locator(".lin-viewport [data-path]")).toHaveCount(0);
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
  const panel = page.getByRole("complementary", { name: "first to full_name" });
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

test("US-2307: all flows on one page, narrowed to a project, a flow, a dataset or a column", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { name, project, datasets, map } = await seed(page, {
    raw: [{ path: "id" }, { path: "note" }],
    stage: [{ path: "id" }],
    mart: [{ path: "id" }],
    audit: [{ path: "at" }],
  });
  const { raw, stage, mart, audit } = datasets as Required<typeof datasets>;
  const load = await map("raw", "stage", [{ source_field_ids: [raw!.fields.id!], target_field_id: stage!.fields.id! }]);
  const publish = await map("stage", "mart", [{ source_field_ids: [stage!.fields.id!], target_field_id: mart!.fields.id! }]);
  await map("raw", "audit", []);
  const line = (from: Id, to: Id) => page.locator(`[data-line="${from.id}:${to.id}"]`);
  const columnLine = page.locator(`[data-line="${stage!.fields.id}:${mart!.fields.id}"]`);
  const scope = page.getByRole("combobox", { name: "Scope" });

  // From the menu: every flow of the app.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Lineage" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Lineage" })).toBeVisible();
  await expect(line(raw!, stage!)).toBeAttached();
  await expect(scope).toHaveValue("/lineage");

  // One project: closed cards, a line per hop, also where nothing is mapped yet.
  await scope.selectOption({ label: name });
  await expect(page).toHaveURL(new RegExp(`/lineage\\?project=${project.id}$`));
  await expect(page.getByRole("article")).toHaveCount(4);
  await expect(scope).toBeFocused();
  await expect(page.getByRole("article").getByRole("listitem")).toHaveCount(0);
  await expect(page.locator("[data-line]")).toHaveCount(3);
  await expect(line(raw!, audit!)).toBeAttached();
  await expect(card(page, "audit").getByText("None mapped")).toBeVisible();
  await expect(page.locator(".lin-viewport [data-outside]")).toHaveCount(0);
  expect(await left(page, "raw")).toBeLessThan(await left(page, "stage"));
  expect(await left(page, "stage")).toBeLessThan(await left(page, "mart"));
  await expect(card(page, "stage").getByText("Shared (2 flows)")).toBeVisible();
  await expect(card(page, "mart").getByText("Shared")).toHaveCount(0);

  // Opening a card swaps its hop lines for column lines; a column opens the cards on its path.
  const toggle = card(page, "mart").getByRole("button", { name: "1 column of mart" });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(columnLine).toBeAttached();
  await expect(line(stage!, mart!)).toHaveCount(0);
  await expect(line(raw!, stage!)).toBeAttached();
  await card(page, "mart").getByRole("button", { name: /^id/ }).click();
  await expect(card(page, "raw").getByRole("listitem")).toHaveCount(1);
  await expect(card(page, "audit").getByRole("listitem")).toHaveCount(0);
  await expect(columnLine).toHaveAttribute("data-path", "on");
  await page.reload();
  await expect(card(page, "raw").getByRole("listitem")).toHaveCount(1);
  await card(page, "mart").getByRole("button", { name: /^id/ }).click();
  await expect(page.locator(".lin-viewport [data-path]")).toHaveCount(0);
  await toggle.click();
  await expect(card(page, "mart").getByRole("listitem")).toHaveCount(0);
  await settleAnimations(page);
  expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze()).violations).toEqual([]);

  await page.getByRole("button", { name: "Table" }).click();
  await expect(page.getByRole("table", { name: "Mapped columns" }).getByRole("row")).toHaveCount(3);
  await expect(page.getByText("Hop 0")).toHaveCount(0);

  // One flow, from its own page: what feeds it is dashed, a flow beside it is left out.
  await page.goto(`/flows/${publish.id}`);
  await page.getByRole("link", { name: "Lineage graph" }).click();
  await expect(page).toHaveURL(new RegExp(`/lineage\\?flow=${publish.id}$`));
  await expect(page.getByRole("article")).toHaveCount(3);
  await expect(line(raw!, stage!)).toHaveAttribute("data-outside", "true");
  await expect(line(stage!, mart!)).not.toHaveAttribute("data-outside");
  await expect(scope).toHaveValue(`/lineage?flow=${publish.id}`);
  await expect(page.getByText("Hop of another flow")).toBeVisible();

  // A dataset, one of its columns, and another flow.
  await scope.selectOption({ label: `${name} › stage` });
  await expect(page.getByRole("heading", { level: 1, name: "Lineage: stage" })).toBeVisible();
  await scope.selectOption({ label: "id" });
  await expect(page).toHaveURL(new RegExp(`/fields/${stage!.fields.id}/lineage$`));
  await expect(scope).toHaveValue(`/fields/${stage!.fields.id}/lineage`);
  await scope.selectOption(`/lineage?flow=${load.id}`);
  await expect(line(stage!, mart!)).toHaveAttribute("data-outside", "true");
});

test("US-2307: loops, a hop within one dataset, and nothing to show", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { project, datasets, map } = await seed(page, { ping: [{ path: "a" }], pong: [{ path: "b" }] });
  const { ping, pong } = datasets as Required<typeof datasets>;
  await map("ping", "pong", [{ source_field_ids: [ping!.fields.a!], target_field_id: pong!.fields.b! }]);
  await map("pong", "ping", [{ source_field_ids: [pong!.fields.b!], target_field_id: ping!.fields.a! }]);
  await map("ping", "ping", []);
  await page.goto(`/lineage?project=${project.id}`);
  await expect(page.getByText("Cycle detected")).toBeVisible();
  await expect(page.getByRole("article")).toHaveCount(2);
  await expect(page.locator("[data-line]")).toHaveCount(2);

  // Too much to show, and the Scope list out of reach: the page still works.
  await page.route("**/api/lineage/flows", (route) => route.fulfill({ status: 500, json: { detail: "Down" } }));
  await page.route("**/api/lineage/graph?*", async (route) => {
    const json = await (await route.fetch()).json();
    await route.fulfill({ json: { ...json, truncated: true } });
  });
  await page.reload();
  await expect(page.getByText("Only the first 2 steps are here.")).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Scope" }).locator("option:checked")).toHaveText("Current scope");
  await page.unroute("**/api/lineage/graph?*");

  const empty = await apiCall<Id>(page, "POST", "/projects", { name: unique("Empty") });
  const flow = await apiCall<Id>(page, "POST", `/projects/${empty.id}/flows`, { name: "Bare", scenario: 4 });
  await page.goto(`/lineage?flow=${flow.id}`);
  await expect(page.getByText("This flow uses no dataset yet")).toBeVisible();
  await page.goto(`/lineage?project=${empty.id}`);
  await expect(page.getByText("This project has no flows with a dataset yet")).toBeVisible();
  await page.route("**/api/lineage/graph?*", (route) =>
    route.fulfill({ json: { datasets: [], hops: [], steps: [], has_cycles: false, truncated: false } }),
  );
  await page.goto("/lineage");
  await expect(page.getByText("There are no flows with a dataset yet")).toBeVisible();
  await page.getByRole("link", { name: "Open Projects" }).click();
  await expect(page).toHaveURL(/\/projects$/);
});

test("US-2309: the side panel explains the picture, a dataset, a hop and a column", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { name, project, datasets, map } = await seed(page, {
    crm: [{ path: "first" }, { path: "last" }],
    hub: [{ path: "full_name" }, { path: "legacy_id" }, { path: "source" }, { path: "phone" }],
    app: [{ path: "nick" }],
    bare: [],
  });
  const { crm, hub, app } = datasets as Required<typeof datasets>;
  const load = await map("crm", "hub", [
    { source_field_ids: [crm!.fields.first!, crm!.fields.last!], target_field_id: hub!.fields.full_name!, transform_type: "concat", rule: "first + last" },
    { source_field_ids: [], target_field_id: hub!.fields.source!, transform_type: "constant", rule: "'CRM'" },
    { source_field_ids: [], target_field_id: hub!.fields.legacy_id!, transform_type: "not_needed", rule: "Retired in 2020" },
  ]);
  await apiCall(page, "POST", `/flows/${load.id}/hops/${load.nodes[0]!.id}/${load.nodes[1]!.id}/questions`, { text: "Which rows?" });
  const publish = await map("hub", "app", [{ source_field_ids: [hub!.fields.full_name!], target_field_id: app!.fields.nick! }]);
  await map("app", "bare", []);

  const panel = page.getByRole("complementary");
  const heading = panel.getByRole("heading", { level: 2 });
  const section = (title: string) => panel.locator(".cat-inspector__section").filter({ has: page.getByRole("heading", { level: 3, name: title }) });
  const axe = async () => {
    await settleAnimations(page);
    expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze()).violations).toEqual([]);
  };

  // Nothing chosen: the whole picture in numbers.
  await page.goto(`/lineage?project=${project.id}`);
  await expect(heading).toHaveText("Overview");
  await expect(panel.locator("dl")).toHaveText("Datasets4Hops3Shared2Mappings3");
  await expect(section("Lines").getByRole("listitem")).toHaveCount(4);
  await expect(section("Flows in view (3)").getByRole("listitem")).toHaveCount(3);
  await axe();

  // A shared dataset, from the list. Escape gives the overview back.
  await section("Shared datasets (2)").getByRole("button", { name: "hub" }).click();
  await expect(heading).toHaveText("hub");
  await expect(heading).toBeFocused();
  await expect(card(page, "hub").getByRole("button", { name: "hub", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(section("Flows (2)").getByRole("listitem")).toHaveCount(2);
  await expect(section("Hops before (1)")).toContainText("75% complete");
  await expect(section("Hops after (1)")).toContainText("100% complete");
  await expect(panel.getByRole("link", { name: "Open dataset" })).toHaveAttribute("href", `/datasets/${hub!.id}`);
  await expect(panel.getByRole("link", { name: "Impact report" })).toHaveAttribute("href", `/datasets/${hub!.id}/impact`);
  await axe();
  await page.keyboard.press("Escape");
  await expect(heading).toHaveText("Overview");

  // From a card, the focus goes back to it.
  const title = card(page, "bare").getByRole("button", { name: "bare", exact: true });
  await title.click();
  await expect(section("Hops before (1)")).toContainText("no target fields yet");
  await expect(section("Hops after (0)")).toContainText("None");
  await panel.getByRole("button", { name: "Close" }).click();
  await expect(title).toBeFocused();

  // A hop, from a dataset: its rules, what is left out and why, and what is still asked.
  await card(page, "hub").getByRole("button", { name: "hub", exact: true }).click();
  await section("Hops before (1)").getByRole("button", { name: "crm to hub" }).click();
  await expect(heading).toHaveText("crm to hub");
  await expect(panel.locator("dl")).toContainText("Progress3 of 4 fields, 75% complete");
  await expect(panel.locator("dl")).toContainText("Questions1 open");
  await expect(section("Mappings (2)").getByRole("listitem").filter({ hasText: "full_name" })).toHaveText("full_nameconcat from first, lastfirst + last");
  await expect(section("Mappings (2)").getByRole("listitem").filter({ hasText: "constant" })).toHaveText("sourceconstant'CRM'");
  await expect(section("Not needed (1)")).toContainText("legacy_idRetired in 2020");
  await axe();
  await panel.getByRole("link", { name: "Open mapping" }).click();
  await expect(page).toHaveURL(new RegExp(`/flows/${load.id}\\?hop=${load.nodes[1]!.id}`));
  await page.goBack();

  // The same hop from its line; a click on the background closes it.
  await clickLine(page, `${crm!.id}:${hub!.id}`);
  await expect(heading).toHaveText("crm to hub");
  await page.getByRole("region", { name: "Lineage diagram" }).click({ position: { x: 5, y: 5 } });
  await expect(heading).toHaveText("Overview");
  await page.route("**/api/flows/*/open-questions", (route) => route.fulfill({ status: 500, json: { detail: "Down for a moment" } }));
  await clickLine(page, `${crm!.id}:${hub!.id}`);
  await expect(panel.getByRole("alert")).toContainText("Down for a moment");

  // A column of the dataset: its steps both ways, counted from the column.
  await card(page, "app").getByRole("button", { name: "app", exact: true }).click();
  await section("Mapped columns (1)").getByRole("button", { name: "nick" }).click();
  await expect(heading).toHaveText("nick");
  const up = section("Upstream (3)").getByRole("listitem");
  await expect(up.first()).toHaveText(new RegExp(`^Hop 1 hub › full_name.*direct$`));
  await expect(up.filter({ hasText: "Hop 2" })).toHaveCount(2);
  await expect(up.filter({ hasText: "crm › last" })).toContainText("first + last");
  await expect(section("Downstream (0)")).toContainText("None");
  await axe();

  // A dataset looked at on the way leaves the trace as it was.
  await card(page, "crm").getByRole("button", { name: "crm", exact: true }).click();
  await panel.getByRole("button", { name: "Close" }).click();
  await expect(heading).toHaveText("nick");
  await panel.getByRole("button", { name: "Clear trace" }).click();
  await expect(heading).toHaveText("Overview");
  await expect(page.locator(".lin-viewport [data-path]")).toHaveCount(0);
  await expect(heading).toBeFocused();

  // One flow in scope, on a tablet: the panel is under the diagram and nothing runs off the page.
  await section("Flows in view (3)").getByRole("link", { name: publish.name }).click();
  await expect(page).toHaveURL(new RegExp(`flow=${publish.id}$`));
  await expect(section("Lines").getByRole("listitem")).toHaveCount(5);
  await page.setViewportSize({ width: 768, height: 1024 });
  const [below, picture] = [await panel.boundingBox(), await page.getByRole("region", { name: "Lineage diagram" }).boundingBox()];
  expect(below!.y).toBeGreaterThanOrEqual(picture!.y + picture!.height);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  await page.goto(`/datasets/${hub!.id}/lineage`);
  await page.getByRole("button", { name: "Overview panel" }).click(); // starts folded at this width
  await expect(panel.locator("dl")).toHaveText("Datasets3Hops2Shared2Mappings3");
  await expect(page.getByText(name).first()).toBeVisible();
});

test("US-2308: hop labels, transformation types, the sensitive highlight and the Layers menu", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { name, project, datasets, map } = await seed(page, {
    crm: [{ path: "email", sensitive: true }, { path: "city" }],
    hub: [{ path: "contact" }, { path: "town" }, { path: "code" }],
    app: [{ path: "place" }],
  });
  const { crm, hub, app } = datasets as Required<typeof datasets>;
  const load = await map("crm", "hub", [
    { source_field_ids: [crm!.fields.email!], target_field_id: hub!.fields.contact!, transform_type: "expression", rule: "lower(email)" },
    { source_field_ids: [crm!.fields.city!], target_field_id: hub!.fields.town! },
    { source_field_ids: [], target_field_id: hub!.fields.code!, transform_type: "not_needed", rule: "Unused" },
  ]);
  const publish = await map("hub", "app", [{ source_field_ids: [hub!.fields.town!], target_field_id: app!.fields.place! }]);
  await map("app", "hub", []);
  const hop = (from: Id, to: Id) => page.locator(`[data-hop="${from.id}:${to.id}"]`);
  const line = (from: string, to: string) => page.locator(`[data-line="${from}:${to}"]`);
  const heading = page.getByRole("complementary").getByRole("heading", { level: 2 });
  const layer = (text: string) => page.getByRole("group", { name: "Layers" }).getByRole("checkbox", { name: text });
  const email = line(crm!.fields.email!, hub!.fields.contact!);

  // Flow and progress on each hop, also on one without mappings; there and back don't overlap.
  await page.goto(`/lineage?project=${project.id}`);
  await expect(hop(crm!, hub!)).toHaveText(`${load.name} 3/3`);
  await expect(hop(app!, hub!)).toContainText("0/3");
  const [there, back] = [await hop(hub!, app!).boundingBox(), await hop(app!, hub!).boundingBox()];
  expect(back!.y).toBeGreaterThanOrEqual(there!.y + there!.height);
  await hop(crm!, hub!).click();
  await expect(heading).toHaveText("crm to hub");
  await page.keyboard.press("Escape");

  // An open question takes its field out of the count, as on the flow page.
  await apiCall(page, "POST", `/flows/${load.id}/hops/${load.nodes[0]!.id}/${load.nodes[1]!.id}/targets/${hub!.fields.town}/questions`, { text: "City or region?" });
  await page.reload();
  await expect(hop(crm!, hub!)).toHaveText(`${load.name} 2/3`);

  // Closed cards show which hop carries sensitive data, in words too.
  await page.getByText("Layers", { exact: true }).click();
  await expect(page.getByRole("checkbox", { name: "Links of other flows" })).toHaveCount(0);
  await expect(page.locator(".lin-viewport [data-sensitive]")).toHaveCount(0);
  await layer("Highlight sensitive (PII)").check();
  await expect(line(crm!.id, hub!.id)).toHaveAttribute("data-sensitive", "true");
  await expect(hop(crm!, hub!)).toContainText("Sensitive");
  await expect(line(hub!.id, app!.id)).not.toHaveAttribute("data-sensitive");

  // Columns opens every card; the hop keeps its label.
  await page.getByRole("button", { name: "Columns", exact: true }).click();
  await expect(email).toHaveAttribute("data-sensitive", "true");
  await expect(line(crm!.fields.city!, hub!.fields.town!)).not.toHaveAttribute("data-sensitive");
  await expect(page.locator(".lin-line__label", { hasText: /^expression, Sensitive$/ })).toHaveCount(1);
  await expect(line(crm!.id, hub!.id)).toHaveCount(0);
  await expect(hop(crm!, hub!)).toBeVisible();
  await card(page, "crm").getByRole("button", { name: /^email/ }).click();
  await expect(hop(crm!, hub!)).toHaveAttribute("data-path", "on");
  await expect(hop(hub!, app!)).toHaveAttribute("data-path", "off");
  await settleAnimations(page);
  expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze()).violations).toEqual([]);
  await page.keyboard.press("Escape");
  await page.getByText("Layers", { exact: true }).click();
  await layer("Transformation types").uncheck();
  await expect(page.locator(".lin-line__label", { hasText: "expression" })).toHaveCount(0);
  await layer("Flow names and progress").uncheck();
  await expect(hop(hub!, app!)).toHaveCount(0);

  // The choice outlives the Table view and another scope.
  await page.getByRole("button", { name: "Table" }).click();
  await page.getByRole("button", { name: "Diagram" }).click();
  await expect(email).toHaveAttribute("data-sensitive", "true");
  await page.getByRole("combobox", { name: "Scope" }).selectOption({ label: `${name} › hub` });
  await expect(page.getByRole("heading", { level: 1, name: "Lineage: hub" })).toBeVisible();
  await expect(email).toHaveAttribute("data-sensitive", "true");
  await page.getByRole("button", { name: "Columns", exact: true }).click();
  await expect(page.getByRole("article").getByRole("listitem")).toHaveCount(0);

  // With one flow in scope, the links of the others can go.
  await page.getByRole("combobox", { name: "Scope" }).selectOption(`/lineage?flow=${publish.id}`);
  await expect(line(crm!.id, hub!.id)).toHaveAttribute("data-outside", "true");
  await page.getByText("Layers", { exact: true }).click();
  await layer("Links of other flows").uncheck();
  await expect(line(crm!.id, hub!.id)).toHaveCount(0);
  await expect(line(hub!.id, app!.id)).toBeAttached();
});

test("US-2310: Depth limits how far the picture reaches, and Focus here moves it", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const names = ["one", "two", "three", "four", "five"];
  const { project, datasets, map } = await seed(page, Object.fromEntries(names.map((n) => [n, [{ path: "x" }]])));
  const flows = [];
  for (const [i, from] of names.slice(0, -1).entries()) {
    const to = names[i + 1]!;
    flows.push(await map(from, to, [{ source_field_ids: [datasets[from]!.fields.x!], target_field_id: datasets[to]!.fields.x! }]));
  }
  const cards = page.getByRole("article");
  const depth = page.getByRole("combobox", { name: "Depth" });
  const more = "More lineage beyond this depth";

  // Two hops of the start's four are hidden: the last cards say so.
  await page.goto(`/datasets/${datasets.three!.id}/lineage`);
  await expect(cards).toHaveCount(5);
  await expect(depth).toHaveValue("");
  await expect(page.getByText(more)).toHaveCount(0);
  await depth.focus();
  await depth.selectOption("1 hop");
  await expect(page).toHaveURL(/\/lineage\?depth=1$/);
  await expect(cards).toHaveCount(3);
  await expect(depth).toBeFocused();
  await expect(card(page, "two")).toContainText(more);
  await expect(card(page, "four")).toContainText(more);
  await expect(card(page, "three")).not.toContainText(more);
  await settleAnimations(page);
  expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze()).violations).toEqual([]);

  // Cards that a greater depth adds are open, like the others.
  await depth.selectOption("2 hops");
  await expect(card(page, "one").getByRole("listitem")).toHaveCount(1);
  await expect(page.getByText(more)).toHaveCount(0);

  // Focus here keeps the depth, and Back returns.
  await depth.selectOption("1 hop");
  await expect(cards).toHaveCount(3);
  await card(page, "four").getByRole("button", { name: "four", exact: true }).click();
  await page.getByRole("link", { name: "Focus here" }).click();
  await expect(page).toHaveURL(new RegExp(`/datasets/${datasets.four!.id}/lineage\\?depth=1$`));
  await expect(card(page, "five")).toBeVisible();
  await expect(cards).toHaveCount(3);
  await card(page, "four").getByRole("button", { name: "four", exact: true }).click();
  await expect(page.getByRole("link", { name: "Open dataset" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Focus here" })).toHaveCount(0);
  await page.goBack();
  await expect(page.getByRole("heading", { level: 1, name: "Lineage: three" })).toBeVisible();
  await expect(cards).toHaveCount(3);

  // The same for a column and a flow. A project has no start to count from.
  const scope = page.getByRole("combobox", { name: "Scope" });
  await scope.selectOption({ label: "x" });
  await expect(page).toHaveURL(new RegExp(`/fields/${datasets.three!.fields.x}/lineage\\?depth=1$`));
  await expect(cards).toHaveCount(3);
  await scope.selectOption(`/lineage?flow=${flows[0]!.id}`);
  await expect(page).toHaveURL(new RegExp(`flow=${flows[0]!.id}&depth=1$`));
  await expect(cards).toHaveCount(3);
  await expect(card(page, "three")).toContainText(more);
  await scope.selectOption(`/lineage?project=${project.id}`);
  await expect(cards).toHaveCount(5);
  await expect(depth).toBeDisabled();
  await expect(depth).toHaveValue("");

  // A depth that isn't on offer means all; a depth that can't be loaded says so.
  await page.goto(`/datasets/${datasets.three!.id}/lineage?depth=99`);
  await expect(cards).toHaveCount(5);
  await page.route("**/lineage?depth=3", (route) => route.fulfill({ status: 500, json: { detail: "Down for a moment" } }));
  await depth.selectOption("3 hops");
  await expect(page.getByRole("alert")).toContainText("Down for a moment");
});

test("US-2305: zoom, mini-map and Find a column", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const names = ["one", "two", "three", "four", "five", "six"];
  const columns = Array.from({ length: 20 }, (_, i) => ({ path: `c${i + 1}` }));
  const { name, project, datasets, map } = await seed(page, Object.fromEntries(names.map((n) => [n, columns])));
  for (const [i, from] of names.slice(0, -1).entries()) {
    const to = names[i + 1]!;
    await map(from, to, columns.map(({ path }) => ({ source_field_ids: [datasets[from]!.fields[path]!], target_field_id: datasets[to]!.fields[path]! })));
  }
  const viewport = page.getByRole("region", { name: "Lineage diagram" });
  const percent = page.getByRole("group", { name: "Zoom" }).getByRole("status");
  const zoom = async () => Number((await percent.textContent())!.replace("%", ""));
  const width = async () => (await card(page, "one").boundingBox())!.width;
  const miniMap = page.getByRole("img", { name: "Mini-map" });
  const frame = async () => Number(await miniMap.locator(".lin-map__seen").getAttribute("width"));

  // Six cards don't fit at a readable size: it opens at 80%, on the starting card, and every button is big enough.
  await page.goto(`/datasets/${datasets.three!.id}/lineage`);
  await expect(percent).toHaveText("80%");
  await expect(card(page, "three")).toBeInViewport({ ratio: 0.5 });
  await expect(card(page, "six")).not.toBeInViewport();
  const tooSmall = async () => (await new AxeBuilder({ page }).withRules(["target-size"]).analyze()).violations;
  expect(await tooSmall()).toEqual([]);
  // A starting card taller than the box shows its name.
  await expect(card(page, "three").getByRole("heading")).toBeInViewport({ ratio: 0.99 });
  // A link to a highlighted column opens on that column.
  await page.goto(`/datasets/${datasets.three!.id}/lineage?column=${datasets.six!.fields.c5}`);
  await expect(percent).toHaveText("80%");
  await expect(card(page, "six").getByRole("button", { name: "c5" })).toBeInViewport({ ratio: 0.99 });
  // Without a starting card it opens at the top left.
  await page.goto(`/lineage?project=${project.id}`);
  await expect(percent).toHaveText("80%");
  expect(await viewport.evaluate((el) => [el.scrollLeft, el.scrollTop])).toEqual([0, 0]);
  expect(await tooSmall()).toEqual([]);

  // Fit to screen: every card is in view, and the lines meet their columns.
  await page.goto(`/datasets/${datasets.three!.id}/lineage`);
  await page.getByRole("button", { name: "Fit to screen" }).click();
  for (const n of names) await expect(card(page, n)).toBeInViewport({ ratio: 1 });
  const fitted = await zoom();
  expect(fitted).toBeLessThan(100);
  expect(await viewport.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  const id = `${datasets.one!.fields.c1}:${datasets.two!.fields.c1}`;
  const lineStart = async () => (await page.locator(`[data-line="${id}"]`).boundingBox())!.x;
  const cardEnd = async () => (await card(page, "one").boundingBox())!.x + (await width());
  expect(Math.abs((await lineStart()) - (await cardEnd()))).toBeLessThan(3);
  await expect(miniMap.locator("rect")).toHaveCount(names.length + 1);
  const all = await frame();

  await page.getByRole("button", { name: "Zoom in" }).click();
  await page.getByRole("button", { name: "Zoom in" }).click();
  expect(await zoom()).toBeCloseTo(fitted * 1.44, -1);
  expect(Math.abs((await lineStart()) - (await cardEnd()))).toBeLessThan(3);
  await expect.poll(frame).toBeLessThan(all);
  await page.getByRole("button", { name: "Zoom out" }).click();
  expect(await zoom()).toBeCloseTo(fitted * 1.2, -1);
  await page.getByRole("button", { name: "Fit to screen" }).click();
  await expect(percent).toHaveText(`${fitted}%`);
  await expect.poll(frame).toBe(all);

  // The wheel alone scrolls the page; with Ctrl it zooms on what is under the pointer.
  await page.setViewportSize({ width: 1280, height: 420 });
  const box = (await card(page, "one").boundingBox())!;
  await page.mouse.move(box.x + 5, box.y + 5);
  await page.mouse.wheel(0, 600);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await expect(percent).toHaveText(`${fitted}%`);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByRole("button", { name: "Fit to screen" }).click();
  const before = (await card(page, "six").boundingBox())!;
  await page.mouse.move(before.x, before.y);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -400);
  await expect.poll(zoom).toBeGreaterThan(fitted * 2);
  const after = (await card(page, "six").boundingBox())!;
  expect(Math.abs(after.x - before.x)).toBeLessThan(40);
  await page.mouse.wheel(0, -4000);
  await expect(percent).toHaveText("200%");
  await page.mouse.wheel(0, 9000);
  await expect(percent).toHaveText("10%");
  await page.keyboard.up("Control");
  expect(await page.evaluate(() => window.devicePixelRatio)).toBe(1);

  // The mini-map can be hidden.
  await page.getByText("Layers", { exact: true }).click();
  await page.getByRole("checkbox", { name: "Mini-map" }).uncheck();
  await expect(miniMap).toHaveCount(0);

  // Find: a closed card opens, also past its first 15 columns, and the path is highlighted.
  await page.goto(`/lineage?project=${project.id}`);
  const find = page.getByRole("combobox", { name: "Search dataset or column" });
  await expect(page.locator("#lineage-columns option")).toHaveCount(120);
  await expect(card(page, "five").getByRole("listitem")).toHaveCount(0);
  await find.fill("five");
  await expect(card(page, "five").getByRole("listitem")).toHaveCount(0);
  await find.fill(`five › c19 (${name})`);
  const row = card(page, "five").getByRole("button", { name: "c19" });
  await expect(row).toHaveAttribute("aria-pressed", "true");
  await expect(row).toBeInViewport({ ratio: 0.99 }); // zooming rounds to parts of a pixel
  await expect(find).toHaveValue("");
  expect(await zoom()).toBeGreaterThanOrEqual(80);
  await expect(page.locator(`[data-line="${datasets.one!.fields.c19}:${datasets.two!.fields.c19}"]`)).toHaveAttribute("data-path", "on");
  // Searched for again, it comes back into view and stays highlighted.
  await viewport.evaluate((el) => el.scrollTo(0, 0));
  await expect(row).not.toBeInViewport();
  await find.fill(`five › c19 (${name})`);
  await expect(row).toBeInViewport({ ratio: 0.99 });
  await expect(row).toHaveAttribute("aria-pressed", "true");
  await settleAnimations(page);
  expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze()).violations).toEqual([]);
});

/** The answer for 50 datasets of 20 columns and 500 lines, without filling a database. */
function bigLineage(startId: string) {
  const flow = { id: "big", name: "Big flow", project_id: "p", project_name: "Big project" };
  const node = (i: number) => ({ id: `n${i}`, name: `table_${i}` });
  const datasets = Array.from({ length: 50 }, (_, i) => ({
    id: i === 0 ? startId : `d${i}`, name: `table_${i}`, kind: "table", system_id: "s", system_name: "Big", flows: [flow], has_more: false,
  }));
  const field = (i: number, c: number) => ({
    id: `f${i}-${c}`, name: `c${c}`, path: `c${c}`, data_type: "INT", sensitive: false, missing_in_source: false,
    dataset_id: datasets[i]!.id, dataset_name: `table_${i}`, dataset_kind: "table", system_id: "s", system_name: "Big",
  });
  // Table 0 feeds tables 1 to 5, those feed 6 to 10, and so on.
  const pairs = Array.from({ length: 49 }, (_, i) => [Math.max(0, i - 4), i + 1] as const);
  const lines = Array.from({ length: 500 }, (_, i) => ({ pair: pairs[i % 49]!, c: Math.floor(i / 49) }));
  return {
    dataset: { id: startId, name: "table_0", system_id: "s", system_name: "Big" },
    datasets,
    hops: pairs.map(([a, b]) => ({
      flow, source_node: node(a), target_node: node(b), source_dataset_id: datasets[a]!.id, target_dataset_id: datasets[b]!.id, mapped: 10, not_needed: 0, total: 20, percent: 50,
    })),
    upstream: [],
    downstream: lines.map(({ pair: [a, b], c }, i) => ({
      hop: 1, mapping_id: `m${i}`, flow, source_node: node(a), target_node: node(b), source_field: field(a, c), target_field: field(b, c), transform_type: "direct", rule: null, is_cycle: false,
    })),
    has_cycles: false,
    truncated: true,
  };
}

test("US-2306: 50 datasets and 500 lines are drawn quickly and pan smoothly", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { datasets } = await seed(page, { start: [{ path: "x" }] });
  const answer = bigLineage(datasets.start!.id);
  await page.route("**/api/datasets/*/lineage", (route) => route.fulfill({ json: answer }));
  const code: string[] = [];
  page.on("request", (r) => /LineageDiagram/.test(r.url()) && code.push(r.url()));

  // The Table view and other pages do without the diagram's code.
  await page.goto("/catalogue");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.goto(`/datasets/${datasets.start!.id}/lineage?view=table`);
  await expect(page.getByText("Only the 500 nearest steps are here.")).toBeVisible();
  await expect(page.getByRole("status").getByRole("link", { name: "Catalogue" })).toHaveAttribute("href", "/catalogue");
  expect(code).toEqual([]);

  // Longer than the answer takes to draw, as it includes fetching the code.
  const start = Date.now();
  await page.getByRole("button", { name: "Diagram" }).click();
  await page.waitForFunction(() => document.querySelectorAll("[data-line]").length >= 500);
  const drawn = Date.now() - start;
  expect(code.length).toBeGreaterThan(0);
  await expect(page.getByRole("article")).toHaveCount(50);
  expect(drawn).toBeLessThan(3000);

  await page.getByRole("button", { name: "Zoom in" }).click({ clickCount: 5 });
  const frame = await page.getByRole("region", { name: "Lineage diagram" }).evaluate(async (el) => {
    const times: number[] = [];
    for (let i = 0; i < 40; i++) {
      el.scrollBy(12, 4);
      times.push(await new Promise<number>((done) => requestAnimationFrame(done)));
    }
    return times.slice(1).map((t, i) => t - times[i]!).sort((a, b) => a - b)[20]!;
  });
  test.info().annotations.push({ type: "measured", description: `drawn in ${drawn} ms, ${frame} ms per frame` });
  expect(frame).toBeLessThan(50);
});

test("US-2306: columns, lines and hops work by keyboard, on every screen size and theme", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { datasets, map } = await seed(page, { raw: [{ path: "a" }, { path: "b" }], mart: [{ path: "a" }, { path: "b" }] });
  const { raw, mart } = datasets as Required<typeof datasets>;
  await map("raw", "mart", ["a", "b"].map((p) => ({ source_field_ids: [raw!.fields[p]!], target_field_id: mart!.fields[p]! })));
  await page.goto(`/datasets/${mart!.id}/lineage`);
  const lineA = page.getByRole("button", { name: "Mapping from raw › a to mart › a" });
  const lineB = page.getByRole("button", { name: "Mapping from raw › b to mart › b" });
  const hop = page.getByRole("button", { name: "Hop from raw to mart" });
  const drawnLine = lineA.locator("[data-line]");

  await card(page, "raw").getByRole("button", { name: "a", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(drawnLine).toHaveAttribute("data-path", "on");
  // Only the highlighted line is a stop for the Tab key.
  await expect(lineB).toHaveAttribute("tabindex", "-1");
  await card(page, "mart").getByRole("button", { name: "Show all columns" }).focus();
  const width = () => drawnLine.evaluate((el) => parseFloat(getComputedStyle(el).strokeWidth));
  const plain = await width();
  await page.keyboard.press("Tab");
  await expect(lineA).toBeFocused();
  expect(await width()).toBeGreaterThan(plain);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 2, name: "a to a" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(lineA).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(hop).toBeFocused();
  await page.keyboard.press("a"); // any other key does nothing
  await page.keyboard.press("Space");
  await expect(page.getByRole("heading", { level: 2, name: "raw to mart" })).toBeFocused();

  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    for (const width of [768, 1366, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
      await settleAnimations(page);
      expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze()).violations).toEqual([]);
    }
  }

  // After an update of the app, the old code may be gone.
  await page.route(/LineageDiagram/, (route) => route.abort());
  await page.goto(`/datasets/${mart!.id}/lineage`);
  await expect(page.getByRole("alert")).toContainText("The diagram could not be loaded");
  await page.getByRole("button", { name: "Table" }).click();
  await expect(page.getByRole("region", { name: "Upstream lineage" })).toBeVisible();
});

test("BUG-229: one toolbar above the diagram, and the zoom bar at its bottom left", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { project, datasets, map } = await seed(page, { raw: [{ path: "a" }], mart: [{ path: "a" }] });
  const { raw, mart } = datasets as Required<typeof datasets>;
  await map("raw", "mart", [{ source_field_ids: [raw!.fields.a!], target_field_id: mart!.fields.a! }]);
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto(`/lineage?project=${project.id}`);
  const scope = page.getByRole("combobox", { name: "Scope" });
  const search = page.getByRole("combobox", { name: "Search dataset or column" });
  const columns = page.getByRole("button", { name: "Columns", exact: true });
  const layers = page.locator("summary", { hasText: "Layers" });
  const zoomBar = page.getByRole("group", { name: "Zoom" });
  const box = async (of: Locator) => (await of.boundingBox())!;

  // Left to right on one line, and wide enough for a laptop.
  await expect(columns).toBeVisible();
  const row: Awaited<ReturnType<typeof box>>[] = [];
  for (const control of [scope, page.getByRole("combobox", { name: "Depth" }), search, columns, layers]) row.push(await box(control));
  row.slice(1).forEach((b, i) => {
    expect(b.x).toBeGreaterThan(row[i]!.x + row[i]!.width);
    expect(Math.abs(b.y + b.height / 2 - row[i]!.y - row[i]!.height / 2)).toBeLessThan(3);
  });
  const diagram = await box(page.getByRole("region", { name: "Lineage diagram" }));
  const bar = await box(zoomBar);
  expect(row[0]!.y).toBeLessThan(diagram.y);
  expect(bar.x - diagram.x).toBeLessThan(20);
  expect(diagram.y + diagram.height - bar.y - bar.height).toBeLessThan(20);
  expect(diagram.y + diagram.height).toBeLessThanOrEqual(768);

  // Columns is a switch; Reset undoes what was opened or closed by hand, and the zoom.
  const rows = page.getByRole("article").getByRole("listitem");
  await expect(columns).toHaveAttribute("aria-pressed", "false");
  await columns.click();
  await expect(columns).toHaveAttribute("aria-pressed", "true");
  await expect(rows).toHaveCount(2);
  await zoomBar.getByRole("button", { name: "Reset layout" }).click();
  const start = await zoomBar.getByRole("status").textContent();
  await card(page, "raw").getByRole("button", { name: "1 column of raw" }).click();
  await zoomBar.getByRole("button", { name: "Zoom out" }).click();
  await expect(rows).toHaveCount(1);
  await expect(zoomBar.getByRole("status")).not.toHaveText(start!);
  await zoomBar.getByRole("button", { name: "Reset layout" }).click();
  await expect(rows).toHaveCount(2);
  await expect(zoomBar.getByRole("status")).toHaveText(start!);

  // The Layers menu closes with Escape, which keeps the highlighted path, and with a click elsewhere.
  await card(page, "raw").getByRole("button", { name: "a", exact: true }).click();
  await layers.click();
  const menu = page.getByRole("group", { name: "Layers" });
  // Columns is in the menu too, and both are on as long as one card shows its columns.
  const columnsBox = menu.getByRole("checkbox", { name: "Columns and schema mappings" });
  const shown = async (on: boolean, count: number) => {
    await expect(columnsBox).toBeChecked({ checked: on });
    await expect(columns).toHaveAttribute("aria-pressed", String(on));
    await expect(rows).toHaveCount(count);
  };
  await shown(true, 2);
  await columnsBox.click();
  await shown(false, 0);
  await columnsBox.click();
  await shown(true, 2);
  await columnsBox.click();
  await page.keyboard.press("Escape");
  await card(page, "raw").getByRole("button", { name: "1 column of raw" }).click();
  await layers.click();
  await shown(true, 1);
  await menu.getByText("Mini-map").click();
  await expect(menu.getByRole("checkbox", { name: "Mini-map" })).not.toBeChecked();
  await settleAnimations(page);
  expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze()).violations).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(layers).toBeFocused();
  await expect(page).toHaveURL(/column=/);
  await page.keyboard.press("Escape");
  await expect(page).not.toHaveURL(/column=/);
  await layers.click();
  await expect(menu).toBeVisible();
  await page.getByRole("heading", { level: 1 }).click();
  await expect(menu).toBeHidden();

  // At tablet size the menu stays on the page; the Table view has no use for the diagram's controls.
  await page.setViewportSize({ width: 768, height: 1024 });
  await layers.click();
  expect((await box(menu)).x).toBeGreaterThanOrEqual(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  await page.getByRole("button", { name: "Table" }).click();
  await expect(scope).toBeVisible();
  await expect(search).toHaveCount(0);
  await expect(columns).toHaveCount(0);
  await expect(zoomBar).toHaveCount(0);
});

test("US-2312: the diagram opens in full screen and keeps its state", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { name, datasets, map } = await seed(page, { raw: [{ path: "a" }, { path: "b" }], mart: [{ path: "a" }, { path: "b" }] });
  const { raw, mart } = datasets as Required<typeof datasets>;
  await map("raw", "mart", ["a", "b"].map((p) => ({ source_field_ids: [raw!.fields[p]!], target_field_id: mart!.fields[p]! })));
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto(`/datasets/${mart!.id}/lineage?depth=2`);
  const modal = page.getByRole("dialog", { name: "Lineage: mart" });
  const button = page.getByRole("button", { name: "Full screen" });
  const percent = page.getByRole("group", { name: "Zoom" }).getByRole("status");
  const column = card(page, "raw").getByRole("button", { name: /^a( on the highlighted path)?$/ });
  const diagram = page.getByRole("region", { name: "Lineage diagram" });

  // Zoom, opened cards, depth and the highlighted column are the same inside.
  await column.click();
  await card(page, "mart").getByRole("button", { name: "2 columns of mart" }).click();
  await page.getByRole("button", { name: "Zoom out" }).click();
  const zoom = (await percent.textContent())!;
  const small = (await diagram.boundingBox())!;
  const same = async () => {
    await expect(percent).toHaveText(zoom);
    await expect(column).toHaveAttribute("aria-pressed", "true");
    await expect(card(page, "mart").getByRole("listitem")).toHaveCount(0);
    await expect(page.getByRole("combobox", { name: "Depth" })).toHaveValue("2");
  };
  await button.click();
  await expect(modal).toBeVisible();
  await same();
  const large = (await diagram.boundingBox())!;
  expect(large.width * large.height).toBeGreaterThan(small.width * small.height * 1.4);
  expect(large.y + large.height).toBeLessThanOrEqual(768);

  // Only the modal can be reached.
  const locked = () => page.getByRole("link", { name: "Projects", exact: true }).evaluate((el) => el.closest("[inert]") !== null);
  expect(await locked()).toBe(true);
  const outside = () => page.evaluate(() => document.activeElement !== document.body && !document.activeElement!.closest("[role=dialog]"));
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press("Tab");
    expect(await outside()).toBe(false);
  }

  // Escape clears the search, then the column, and only then closes; the focus goes back to the button.
  await page.getByRole("combobox", { name: "Search dataset or column" }).fill("no such column");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("combobox", { name: "Search dataset or column" })).toHaveValue("");
  await expect(page).toHaveURL(/column=/);
  await page.keyboard.press("Escape");
  await expect(column).toHaveAttribute("aria-pressed", "false");
  await expect(modal).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(modal).toHaveCount(0);
  await expect(button).toBeFocused();
  await expect(percent).toHaveText(zoom);
  expect(await locked()).toBe(false);
  await column.click();
  await button.click();
  await modal.getByRole("button", { name: "Close full screen" }).click();
  await expect(modal).toHaveCount(0);
  await expect(button).toBeFocused();
  await expect(column).toHaveAttribute("aria-pressed", "true");

  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    for (const width of [768, 1366, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      if ((await modal.count()) === 0) await button.click();
      expect(await modal.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
      await settleAnimations(page);
      expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze()).violations).toEqual([]);
    }
  }

  // Another scope stays in full screen; another page does not.
  await page.getByRole("combobox", { name: "Scope" }).selectOption({ label: `${name} › raw` });
  await expect(page.getByRole("dialog", { name: "Lineage: raw" })).toBeVisible();
  await card(page, "raw").getByRole("button", { name: "raw", exact: true }).click();
  await page.getByRole("link", { name: "Open dataset" }).click();
  await expect(page).toHaveURL(new RegExp(`/datasets/${raw!.id}$`));
  expect(await locked()).toBe(false);
});

test("US-2313: the overview folds away, and a selection always shows", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { name, datasets, map } = await seed(page, { raw: [{ path: "a" }], stage: [{ path: "a" }], mart: [{ path: "a" }] });
  const { raw, stage, mart } = datasets as Required<typeof datasets>;
  const load = await map("raw", "stage", [{ source_field_ids: [raw!.fields.a!], target_field_id: stage!.fields.a! }]);
  await map("stage", "mart", [{ source_field_ids: [stage!.fields.a!], target_field_id: mart!.fields.a! }]);
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto(`/datasets/${stage!.id}/lineage`);
  const panel = page.locator(".lin-panel");
  const toggle = page.getByRole("button", { name: "Overview panel" });
  const diagram = page.getByRole("region", { name: "Lineage diagram" });
  const width = async () => (await diagram.boundingBox())!.width;
  const column = card(page, "raw").getByRole("button", { name: /^a( on the highlighted path)?$/ });

  // The overview: counts, legend, shared datasets and flows.
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(panel.locator(".lin-counts")).toHaveText("Datasets3Hops2Shared1Mappings2");
  await expect(panel.getByRole("listitem").filter({ hasText: `${name} · 2 flows` })).toHaveCount(1);
  await expect(panel.getByRole("listitem").filter({ hasText: load.name })).toContainText(`${name} · 1 hop`);
  const narrow = await width();

  // One frame with the diagram: side by side without a gap, equally high, and it scrolls by itself.
  const [left, right] = [(await diagram.boundingBox())!, (await panel.boundingBox())!];
  expect(Math.abs(right.x - left.x - left.width)).toBeLessThanOrEqual(1);
  expect([right.y, right.height]).toEqual([left.y, left.height]);
  expect(await panel.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);

  // Folded by keyboard, it leaves its place to the diagram, also in another scope.
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(toggle).toBeFocused();
  await expect(panel.locator(".lin-counts")).toHaveCount(0);
  expect(await width()).toBeGreaterThan(narrow + 200);
  await page.getByRole("combobox", { name: "Scope" }).selectOption({ label: `${name} › raw` });
  await expect(page.getByRole("heading", { level: 1, name: "Lineage: raw" })).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");

  // A selection opens it; without one it folds again, and the focus has a place to go.
  await column.click();
  await expect(panel.getByRole("heading", { level: 2, name: "a", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Clear trace" }).click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(diagram).toBeFocused();
  await card(page, "raw").getByRole("button", { name: "raw", exact: true }).click();
  await expect(panel.getByRole("heading", { level: 2, name: "raw" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect(panel.locator(".lin-counts")).toBeVisible();

  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    for (const width of [768, 1366, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      await page.reload();
      // On a small screen it starts folded.
      await expect(toggle).toHaveAttribute("aria-expanded", String(width > 768));
      for (const open of ["true", "false"]) {
        if ((await toggle.getAttribute("aria-expanded")) !== open) await toggle.click();
        expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
        await settleAnimations(page);
        expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze()).violations).toEqual([]);
      }
    }
  }
});

test("US-2311: cards move by drag or keyboard, stay there in this browser, and Reset puts them back", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { project, datasets, map } = await seed(page, { raw: [{ path: "a" }], side: [{ path: "a" }], mart: [{ path: "a" }] });
  const { raw, side, mart } = datasets as Required<typeof datasets>;
  await map("raw", "mart", [{ source_field_ids: [raw!.fields.a!], target_field_id: mart!.fields.a! }]);
  await map("side", "mart", [{ source_field_ids: [side!.fields.a!], target_field_id: mart!.fields.a! }]);
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto(`/lineage?project=${project.id}`);
  const zoomBar = page.getByRole("group", { name: "Zoom" });
  const heading = page.locator(".lin-panel h2");
  const at = async (name: string) => {
    const [plane, box] = [(await page.locator(".lin-plane").boundingBox())!, (await card(page, name).boundingBox())!];
    const zoom = Number(await page.locator(".lin-plane").evaluate((el) => (el as HTMLElement).style.zoom));
    return [(box.x - plane.x) / zoom, (box.y - plane.y) / zoom].map((n) => Math.round(n) + 0);
  };
  /** To a pixel or two: the zoom rounds. */
  const expectAt = async (name: string, [x, y]: number[]) => {
    const [left, top] = await at(name);
    expect(Math.abs(left! - x!)).toBeLessThanOrEqual(2);
    expect(Math.abs(top! - y!)).toBeLessThanOrEqual(2);
  };
  // One of the two starts at raw.
  const lines = () => page.locator(".lin-wire .lin-line").evaluateAll((all) => all.map((el) => el.getAttribute("d")));
  const drag = async (name: string, dx: number, dy: number, grab = name) => {
    const box = (await card(page, name).getByRole("button", { name: grab, exact: true }).boundingBox())!;
    await page.mouse.move(box.x + 5, box.y + 5);
    await page.mouse.down();
    await page.mouse.move(box.x + 5 + dx / 2, box.y + 5 + dy / 2);
    await expect(card(page, name)).toHaveAttribute("data-dragging", "true");
    await page.mouse.move(box.x + 5 + dx, box.y + 5 + dy);
    await page.mouse.up();
    await expect(card(page, name)).not.toHaveAttribute("data-dragging", "true");
  };
  await expect(card(page, "raw")).toBeVisible();
  await expect.poll(async () => (await lines()).length).toBe(2);
  const [home, others, wires] = [await at("raw"), [await at("side"), await at("mart")], await lines()];
  const zoom = Number(await page.locator(".lin-plane").evaluate((el) => (el as HTMLElement).style.zoom));

  // The card and its line follow the pointer, the others stay; it isn't taken for a click on the name.
  await drag("raw", 60, 200);
  const moved = await at("raw");
  await expectAt("raw", [home[0]! + 60 / zoom, home[1]! + 200 / zoom]);
  expect([await at("side"), await at("mart")]).toEqual(others);
  await expect.poll(async () => (await lines()).filter((d) => wires.includes(d)).length).toBe(1);
  await expect(heading).toHaveText("Overview");

  // Opening a card above it doesn't push it away, and a reload keeps it.
  await card(page, "side").getByRole("button", { name: "1 column of side" }).click();
  expect(await at("raw")).toEqual(moved);
  await page.goto(`/lineage?project=${project.id}`);
  await expect.poll(() => at("raw")).toEqual(moved);
  // Another scope has its own layout.
  await page.goto(`/datasets/${mart!.id}/lineage`);
  await expect.poll(async () => (await at("raw"))[0]).toBe(home[0]);
  await page.goto(`/lineage?project=${project.id}`);

  // Fit to screen reaches a card that was moved far away; it never leaves at the top or the left.
  await expect(card(page, "raw")).toBeVisible();
  for (let i = 0; i < 3; i++) await drag("mart", 0, 300 - i * 40).then(() => zoomBar.getByRole("button", { name: "Fit to screen" }).click());
  const [view, far] = [(await page.getByRole("region", { name: "Lineage diagram" }).boundingBox())!, (await card(page, "mart").boundingBox())!];
  expect(far.y + far.height).toBeLessThanOrEqual(view.y + view.height + 1);
  await drag("raw", -600, -600);
  expect(await at("raw")).toEqual([0, 0]);

  // By keyboard, from its name.
  const name = card(page, "raw").getByRole("button", { name: "raw", exact: true });
  await name.focus();
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Shift+a");
  await expectAt("raw", [20, 20]);
  await settleAnimations(page);
  expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze()).violations).toEqual([]);

  // A click is still a click, and the right button doesn't drag.
  await name.click();
  await expect(heading).toHaveText("raw");
  await page.keyboard.press("Escape");
  const box = (await name.boundingBox())!;
  await page.mouse.move(box.x + 5, box.y + 5);
  await page.mouse.down({ button: "right" });
  await page.mouse.move(box.x + 80, box.y + 80);
  await page.mouse.up({ button: "right" });
  await expectAt("raw", [20, 20]);

  await zoomBar.getByRole("button", { name: "Reset layout" }).click();
  await expect.poll(() => at("raw")).toEqual(home);
  expect([await at("side"), await at("mart")]).toEqual(others);
  await page.goto(`/lineage?project=${project.id}`);
  await expect.poll(() => at("raw")).toEqual(home);

  // A browser that keeps nothing still moves cards.
  await page.addInitScript(() => {
    Storage.prototype.getItem = Storage.prototype.setItem = Storage.prototype.removeItem = () => {
      throw new Error("storage is off");
    };
  });
  await page.goto(`/lineage?project=${project.id}`);
  await name.focus();
  await page.keyboard.press("Shift+ArrowDown");
  await expectAt("raw", [home[0]!, home[1]! + 20]);
});
