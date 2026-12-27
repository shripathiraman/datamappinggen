import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, apiCall, settleAnimations, signIn, unique } from "./helpers";

// US-2005 (#208): one way to draw a flow. Every flow, linear or branching, is node cards with
// arrows; dragging from a card's dot onto another card connects them; a node's connections
// live in its right-hand drawer; a connection that would loop back is never offered.
// Checked at tablet, laptop and desktop sizes.

const SIZES = [
  { name: "tablet", width: 768, height: 1024 },
  { name: "laptop", width: 1366, height: 768 },
  { name: "desktop", width: 1920, height: 1080 },
] as const;

interface Created {
  id: string;
}
interface FlowOut extends Created {
  nodes: Created[];
  branching: boolean;
}

async function dataset(page: Page, name: string, paths: string[]) {
  const s = await apiCall<Created>(page, "POST", "/systems", { name: unique("Drag"), kind: "database" });
  const d = await apiCall<Created>(page, "POST", `/systems/${s.id}/datasets`, { name, kind: "table" });
  for (const path of paths) await apiCall(page, "POST", `/datasets/${d.id}/fields`, { path, data_type: "VARCHAR(50)" });
  const fields = await apiCall<{ id: string; path: string }[]>(page, "GET", `/datasets/${d.id}/fields`);
  return { id: d.id, field: (p: string) => fields.find((f) => f.path === p)!.id };
}

/** A linear (MVP1-style) scenario-3 flow: crm → dwh → rpt, with one mapping on the first hop. */
async function seedLinearFlow(page: Page) {
  const project = await apiCall<Created>(page, "POST", "/projects", { name: unique("Drag") });
  const flow = await apiCall<FlowOut>(page, "POST", `/projects/${project.id}/flows`, { name: "Nightly", scenario: 3 });
  const crm = await dataset(page, "crm", ["id", "name"]);
  const dwh = await dataset(page, "dwh", ["id", "name"]);
  const rpt = await dataset(page, "rpt", ["id", "name"]);
  const [n1, n2, n3] = flow.nodes.map((n) => n.id) as [string, string, string];
  for (const [node, d] of [[n1, crm], [n2, dwh], [n3, rpt]] as const) await apiCall(page, "PATCH", `/nodes/${node}`, { dataset_id: d.id });
  await apiCall(page, "PUT", `/flows/${flow.id}/hops/${n1}/${n2}/mappings`, {
    rows: [{ target_field_id: dwh.field("id"), source_field_ids: [crm.field("id")] }],
  });
  return { flow, nodes: [n1, n2, n3] };
}

const canvas = (page: Page) => page.getByRole("group", { name: "Flow diagram" });
const hops = (page: Page) => canvas(page).getByRole("button", { name: /^Hop / });
const card = (page: Page, position: number) => canvas(page).getByRole("listitem").nth(position - 1);
const dot = (page: Page, position: number) => canvas(page).getByRole("button", { name: `Connect from node ${position}` });
const sidewaysOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/**
 * Drags from a node's dot onto another card with real pointer moves. A card off to the right
 * (tablet) is reached by holding the pointer at the diagram's edge until it scrolls into view.
 */
async function drag(page: Page, from: number, to: number, check?: () => Promise<void>) {
  await dot(page, from).scrollIntoViewIfNeeded();
  await dot(page, from).hover();
  await page.mouse.down();
  const area = (await canvas(page).boundingBox())!;
  const inView = async () => {
    const b = (await card(page, to).boundingBox())!;
    return b.x >= area.x && b.x + 80 <= area.x + area.width;
  };
  if (!(await inView())) {
    await page.mouse.move(area.x + area.width - 6, area.y + area.height / 2, { steps: 6 });
    await expect.poll(inView, { timeout: 5000 }).toBe(true);
  }
  const box = (await card(page, to).boundingBox())!;
  await page.mouse.move(box.x + 40, box.y + box.height / 2, { steps: 8 });
  if (check) await check();
  await page.mouse.up();
}

/** Every wire has a chip, and every wire's ends are cards that are drawn inside the diagram. */
async function wiresLandOnCards(page: Page) {
  const wires = await page.locator(".flow-canvas__wire").count();
  await expect(hops(page)).toHaveCount(wires);
  const ok = await page.evaluate(() => {
    const plane = document.querySelector(".flow-canvas__plane")!.getBoundingClientRect();
    return Array.from(document.querySelectorAll<HTMLElement>(".flow-card")).every((c) => {
      const r = c.getBoundingClientRect();
      return r.left >= plane.left - 1 && r.right <= plane.right + 1 && r.top >= plane.top - 1 && r.bottom <= plane.bottom + 1;
    });
  });
  expect(ok).toBe(true);
}

for (const size of SIZES) {
  test(`US-2005 at ${size.width}px: a linear flow is drawn like any other, connects by drag, never loops, keeps its mappings`, async ({ page }) => {
    await signIn(page, ADMIN.username, ADMIN.password);
    const { flow, nodes } = await seedLinearFlow(page);
    await page.setViewportSize({ width: size.width, height: size.height });
    await page.goto(`/flows/${flow.id}`);

    // AC1: cards and arrows, one chip per hop, no mode switch or Connections dialog.
    await expect(canvas(page)).toBeVisible();
    await expect(hops(page)).toHaveText([/^Hop 1 to 2:/, /^Hop 2 to 3:/]);
    await expect(hops(page).first()).toContainText("1 / 2");
    await expect(page.getByRole("button", { name: "Connect nodes" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Move node/ })).toHaveCount(0);
    await wiresLandOnCards(page);

    // AC3: at any width the diagram scrolls inside its own box; the page never scrolls sideways.
    expect(await sidewaysOverflow(page)).toBeLessThanOrEqual(0);
    const box = (await canvas(page).boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(size.width);

    // A drag that would loop back (node 2 onto node 1) is refused on the card and does nothing.
    await drag(page, 2, 1, async () => {
      await expect(card(page, 1)).toHaveAttribute("data-drop", "loop");
      await expect(card(page, 1)).toContainText("Can't connect: would loop back");
    });
    await expect(hops(page)).toHaveCount(2);

    // Drag node 1 onto node 3: a new connection, and the new hop's grid opens.
    await drag(page, 1, 3, async () => {
      await expect(card(page, 3)).toHaveAttribute("data-over", "true");
    });
    await expect(page.getByRole("status").first()).toContainText("Connected");
    await expect(hops(page)).toHaveText([/^Hop 1 to 2:/, /^Hop 1 to 3:/, /^Hop 2 to 3:/]);
    await expect(page).toHaveURL(new RegExp(`hop=${nodes[2]}.*src=${nodes[0]}|src=${nodes[0]}.*hop=${nodes[2]}`));
    // AC2: the first hop's mapping survived the switch to explicit connections.
    await expect(hops(page).first()).toContainText("1 / 2");
    await wiresLandOnCards(page);
    expect(await sidewaysOverflow(page)).toBeLessThanOrEqual(0);

    // The saved flow agrees.
    const saved = await apiCall<{ hops: { source_node_id: string; target_node_id: string; mapped: number }[] }>(page, "GET", `/flows/${flow.id}`);
    expect(saved.hops.map((h) => [h.source_node_id, h.target_node_id, h.mapped])).toEqual([
      [nodes[0], nodes[1], 1],
      [nodes[0], nodes[2], 0],
      [nodes[1], nodes[2], 0],
    ]);
  });
}

test("US-2005: a node's connections live in its right-hand drawer; loops are never offered", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await signIn(page, ADMIN.username, ADMIN.password);
  const { flow } = await seedLinearFlow(page);
  await page.goto(`/flows/${flow.id}`);

  // Clicking a dot (no drag), or pressing Enter on it, opens that node's drawer at Connections.
  await dot(page, 3).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Node 3" })).toBeVisible();
  await page.getByRole("dialog", { name: "Node 3" }).getByRole("button", { name: "Close" }).click();
  await dot(page, 3).click();
  const last = page.getByRole("dialog", { name: "Node 3" });
  await expect(last).toHaveClass(/dialog--drawer/);
  await expect(last.getByRole("heading", { name: "Connections" })).toBeFocused();
  await expect(card(page, 3)).toHaveAttribute("data-open", "true");
  // rpt receives from dwh, and everything upstream would loop: nothing to offer.
  await expect(last.getByRole("list", { name: "Receives data from" })).toContainText("2. DB");
  await expect(last.getByLabel("Connect to")).toHaveCount(0);
  await expect(last.getByText("No other node can take data from this one without looping back.")).toBeVisible();
  await last.getByRole("button", { name: "Close" }).click();

  // Node 1 is offered only node 3 (it already sends to 2), and connects with a branch label.
  await card(page, 1).getByRole("button", { name: "Edit node 1" }).click();
  const first = page.getByRole("dialog", { name: "Node 1" });
  const options = first.getByLabel("Connect to").getByRole("option");
  await expect(options).toHaveCount(1);
  await expect(options).toHaveText([/^3\. DB/]);
  await first.getByLabel("Branch label (optional)").fill("fallback");
  await first.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(page.getByRole("status").first()).toContainText("Connected");
  await expect(first.getByRole("list", { name: "Sends data to" }).getByRole("listitem")).toHaveCount(2);
  await expect(first.getByText("No other node can take data from this one without looping back.")).toBeVisible();
  await expect(hops(page).filter({ hasText: "fallback" })).toHaveCount(1);

  // Rename the label from the drawer; the chip follows.
  const row = first.getByRole("list", { name: "Sends data to" }).getByRole("listitem").filter({ hasText: "3. DB" });
  await row.getByRole("textbox").fill("primary");
  await row.getByRole("button", { name: "Save label" }).click();
  await expect(page.getByRole("status").first()).toContainText('Labelled the connection "primary".');
  await expect(hops(page).filter({ hasText: "primary" })).toHaveCount(1);

  // Remove it again; nothing is mapped on it, so a short question is enough.
  await row.getByRole("button", { name: /^Remove connection with 3\./ }).click();
  await row.getByRole("button", { name: "Yes, remove" }).click();
  await expect(page.getByRole("status").first()).toContainText("Removed the connection");
  await expect(hops(page)).toHaveCount(2);
  await expect(first.getByLabel("Connect to").getByRole("option")).toHaveText([/^3\. DB/]);

  await settleAnimations(page);
  const scan = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(scan.violations).toEqual([]);
});

test("US-2005: adding a node picks where its data comes from; the flow keeps its hops", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await signIn(page, ADMIN.username, ADMIN.password);
  const { flow } = await seedLinearFlow(page);
  await page.goto(`/flows/${flow.id}`);

  await page.getByRole("button", { name: "Add node" }).click();
  const dialog = page.getByRole("dialog", { name: "Add node" });
  await expect(dialog.getByLabel("Receives data from")).toHaveValue(flow.nodes[2]!.id);
  await dialog.getByLabel("Type").selectOption("File");
  await dialog.getByLabel("Receives data from").selectOption({ label: "Nothing yet (not connected)" });
  await dialog.getByRole("button", { name: "Add node" }).click();
  await expect(page.getByRole("status").first()).toContainText("Added a File node.");
  await expect(hops(page)).toHaveCount(2);
  await expect(page.getByRole("status").filter({ hasText: "1 node isn't connected." })).toBeVisible();
  await expect(card(page, 4)).toHaveAttribute("data-unconnected", "true");
  await expect(hops(page).first()).toContainText("1 / 2");
});

test("US-2005: with the diagram folded, every node's drawer is still one pick away", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { flow } = await seedLinearFlow(page);
  await page.goto(`/flows/${flow.id}`);
  await page.getByRole("button", { name: "Hide diagram" }).click();
  await page.getByRole("combobox", { name: "Edit a node" }).selectOption({ index: 2 });
  const drawer = page.getByRole("dialog", { name: "Node 2" });
  await expect(drawer.getByRole("heading", { name: "Connections" })).toBeVisible();
  await expect(drawer.getByRole("list", { name: "Receives data from" }).getByRole("listitem")).toHaveCount(1);
  await expect(page.getByRole("combobox", { name: "Edit a node" })).toHaveValue("");
  await drawer.getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: "Show diagram" }).click();
});

test("US-2005: two unconnected nodes sit in a tray that is fully inside the diagram", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { flow } = await seedLinearFlow(page);
  await apiCall(page, "PUT", `/flows/${flow.id}/edges?confirm=1`, { edges: [] });
  await page.goto(`/flows/${flow.id}`);
  await expect(page.getByRole("status").filter({ hasText: "3 nodes aren't connected." })).toBeVisible();
  const tray = page.locator(".flow-canvas__tray");
  const plane = page.locator(".flow-canvas__plane");
  const t = (await tray.boundingBox())!;
  const p = (await plane.boundingBox())!;
  expect(t.y).toBeGreaterThanOrEqual(p.y);
  await expect(tray.getByText("Not connected")).toBeVisible();
});
