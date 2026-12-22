import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, apiCall, createUser, settleAnimations, signIn, signOut, unique } from "./helpers";

// US-2203 (#229): a filter and a join note on every hop, shown above its mapping grid.

interface Flow {
  id: string;
  nodes: { id: string }[];
}

const FILTER = "status = 'PAID'\nAND deleted_at IS NULL";
const JOIN = "orders o JOIN customers c ON c.id = o.customer_id";

/** A DB → DWH → DB flow, opened on its second hop. */
async function openFlow(page: Page): Promise<Flow> {
  await signIn(page, ADMIN.username, ADMIN.password);
  const project = await apiCall<{ id: string }>(page, "POST", "/projects", { name: unique("Hop notes") });
  const flow = await apiCall<Flow>(page, "POST", `/projects/${project.id}/flows`, { name: "Nightly load", scenario: 3 });
  await page.goto(`/flows/${flow.id}?hop=${flow.nodes[2]!.id}`);
  return flow;
}

const notes = (page: Page) => page.getByLabel("Filter and join notes");
const drawer = (page: Page) => page.getByRole("dialog", { name: /^Filter and join: / });

test("US-2203: an editor writes, changes and clears a hop's notes", async ({ page }) => {
  await openFlow(page);
  await expect(notes(page)).toHaveCount(0);

  await page.getByRole("button", { name: "Add filter and join" }).click();
  await drawer(page).getByLabel("Filter").fill(FILTER);
  await drawer(page).getByLabel("Join").fill(JOIN);
  await drawer(page).getByRole("button", { name: "Save notes" }).click();
  await expect(drawer(page)).toBeHidden();
  await expect(page.getByRole("status").getByText("Saved the filter and join notes.")).toBeVisible();
  await expect(notes(page).getByRole("definition")).toHaveText([FILTER, JOIN], { useInnerText: true });

  // They belong to this hop only, and are still there after a reload.
  await page.getByRole("button", { name: /^Hop 1 to 2:/ }).click();
  await expect(page.getByRole("button", { name: "Add filter and join" })).toBeVisible();
  await expect(notes(page)).toHaveCount(0);
  await page.getByRole("button", { name: /^Hop 2 to 3:/ }).click();
  await page.reload();
  await expect(notes(page)).toContainText("status = 'PAID'");

  await page.getByRole("button", { name: "Edit filter and join" }).click();
  await expect(drawer(page).getByLabel("Join")).toHaveValue(JOIN);
  await drawer(page).getByLabel("Filter").fill("");
  await drawer(page).getByRole("button", { name: "Save notes" }).click();
  await expect(notes(page).getByRole("definition")).toHaveText([JOIN]);
});

test("US-2203: removing a node asks before its hops' notes go", async ({ page }) => {
  const flow = await openFlow(page);
  await apiCall(page, "PATCH", `/flows/${flow.id}/hops/${flow.nodes[1]!.id}/${flow.nodes[2]!.id}/notes`, { filter: "a = 1" });
  // One mapping on the same hop, so the question covers both.
  const system = await apiCall<{ id: string }>(page, "POST", "/systems", { name: unique("HopNotes"), kind: "database" });
  const fields: string[] = [];
  for (const node of flow.nodes.slice(1)) {
    const ds = await apiCall<{ id: string }>(page, "POST", `/systems/${system.id}/datasets`, { name: unique("orders"), kind: "table" });
    fields.push((await apiCall<{ id: string }>(page, "POST", `/datasets/${ds.id}/fields`, { path: "id", data_type: "INT" })).id);
    await apiCall(page, "PATCH", `/nodes/${node.id}`, { dataset_id: ds.id });
  }
  await apiCall(page, "PUT", `/flows/${flow.id}/hops/${flow.nodes[1]!.id}/${flow.nodes[2]!.id}/mappings`, {
    rows: [{ target_field_id: fields[1], source_field_ids: [fields[0]] }],
  });
  await page.reload();
  await page.getByRole("button", { name: "Edit node 3" }).click();
  const dialog = page.getByRole("dialog", { name: "Node 3" });
  await dialog.getByRole("button", { name: "Remove node" }).click();
  await dialog.getByRole("button", { name: "Yes, remove node" }).click();
  const warning = dialog.getByRole("alert");
  await expect(warning).toContainText("This change deletes 1 mapping and the filter and join notes of 1 hop.");
  await warning.getByRole("button", { name: "Yes, delete 1 mapping and the notes" }).click();
  await expect(page.getByRole("status").getByText("Removed node 3.")).toBeVisible();

  // Notes alone are asked about too.
  await apiCall(page, "PATCH", `/flows/${flow.id}/hops/${flow.nodes[0]!.id}/${flow.nodes[1]!.id}/notes`, { join: JOIN });
  await page.reload();
  await page.getByRole("button", { name: "Edit node 1" }).click();
  const first = page.getByRole("dialog", { name: "Node 1" });
  await first.getByRole("button", { name: "Remove node" }).click();
  await first.getByRole("button", { name: "Yes, remove node" }).click();
  await first.getByRole("button", { name: "Yes, delete the notes" }).click();
  await expect(page.getByRole("status").getByText("Removed node 1.")).toBeVisible();
  await expect(notes(page)).toHaveCount(0);
});

test("US-2203: a viewer reads the notes; long ones stay in place on a tablet and pass axe", async ({ page }) => {
  const viewer = unique("viewer");
  const password = "correct-horse-battery";
  const flow = await openFlow(page);
  await apiCall(page, "PATCH", `/flows/${flow.id}/hops/${flow.nodes[1]!.id}/${flow.nodes[2]!.id}/notes`, {
    filter: "x".repeat(4000),
    join: JOIN,
  });
  const url = page.url();
  await createUser(page, { username: viewer, name: "View Only", password, role: "Viewer" });
  await signOut(page);
  await signIn(page, viewer, password);
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.goto(url);
  await expect(notes(page)).toContainText(JOIN);
  await expect(page.getByRole("button", { name: /filter and join$/ })).toHaveCount(0);
  expect((await notes(page).boundingBox())!.height).toBeLessThan(150);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  await settleAnimations(page);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test("US-2203: a save that fails says so and keeps the text", async ({ page }) => {
  await openFlow(page);
  await page.route("**/notes", (route) =>
    route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ detail: "Node not found" }) }),
  );
  await page.getByRole("button", { name: "Add filter and join" }).click();
  await drawer(page).getByLabel("Filter").fill(FILTER);
  await drawer(page).getByRole("button", { name: "Save notes" }).click();
  await expect(drawer(page).getByRole("alert")).toHaveText("Node not found");
  await expect(drawer(page).getByLabel("Filter")).toHaveValue(FILTER);
  await expect(drawer(page).getByRole("button", { name: "Save notes" })).toBeEnabled();
});
