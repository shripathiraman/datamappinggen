import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { ADMIN, apiCall, settleAnimations, signIn, unique } from "./helpers";

// US-2205 (#231): global search finds text inside mapping rules, notes and hop notes.

test("US-2205: a mapping hit says where it is and opens its row", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const word = unique("fxrate");
  const name = unique("Search");
  const project = await apiCall<{ id: string }>(page, "POST", "/projects", { name });
  const flow = await apiCall<{ id: string; nodes: { id: string }[] }>(page, "POST", `/projects/${project.id}/flows`, { name: "Load", scenario: 3 });
  const system = await apiCall<{ id: string }>(page, "POST", "/systems", { name, kind: "database" });
  const fields: string[] = [];
  for (const [i, table] of ["orders", "stg_orders", "fact_orders"].entries()) {
    const ds = await apiCall<{ id: string }>(page, "POST", `/systems/${system.id}/datasets`, { name: table, kind: "table" });
    fields.push((await apiCall<{ id: string }>(page, "POST", `/datasets/${ds.id}/fields`, { path: "amount", data_type: "INT" })).id);
    await apiCall(page, "PATCH", `/nodes/${flow.nodes[i]!.id}`, { dataset_id: ds.id });
  }
  const hop = `/flows/${flow.id}/hops/${flow.nodes[1]!.id}/${flow.nodes[2]!.id}`;
  await apiCall(page, "PUT", `${hop}/mappings`, {
    rows: [{ target_field_id: fields[2], source_field_ids: [fields[1]], transform_type: "lookup", rule: `multiply by ${word}` }],
  });
  await apiCall(page, "PATCH", `${hop}/notes`, { join: `JOIN ${word} USING (day)` });

  const box = page.getByRole("search", { name: "Global search" }).getByRole("searchbox");
  await box.fill(word);
  const dropdown = page.getByRole("region", { name: "Search results" });
  const links = dropdown.getByRole("region", { name: "Mappings" }).getByRole("link");
  const place = `${name} › Load › stg_orders → fact_orders`;
  await expect(links).toHaveText([`${place}JOIN ${word} USING (day)Join`, `${place} › amountmultiply by ${word}Rule`]);
  await links.nth(1).click();
  await expect(page.getByRole("complementary", { name: "Edit mapping for amount" })).toBeVisible();
  await expect(page.locator("#mappings-heading")).toContainText("3. fact_orders");

  // The full results page: same hits, and a hop note opens the hop without a row.
  await box.fill(word);
  await box.press("Enter");
  const panel = page.getByRole("main").getByRole("region", { name: "Mappings" });
  await expect(panel.getByRole("heading", { name: "Mappings (2)" })).toBeVisible();
  await expect(panel.getByRole("listitem").nth(1)).toContainText(`multiply by ${word}`);
  await settleAnimations(page);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await panel.getByRole("link").first().click();
  await expect(page.getByLabel("Filter and join notes")).toContainText(word);
  await expect(page.getByRole("complementary", { name: /^Edit mapping for/ })).toHaveCount(0);
});

test("US-2205: the results page says when there are more mapping hits", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  await page.route("**/api/search?*", async (route) => {
    const body = await (await route.fetch()).json();
    const hit = {
      id: "m1", kind: "note", snippet: "from the ECB", project_name: "P", flow_id: "f", flow_name: "F", source_node_id: "a",
      source_name: "A", target_node_id: "b", target_name: "B", mapping_id: "m1", target_path: "amount",
    };
    await route.fulfill({ json: { ...body, mappings: { items: [hit], truncated: true } } });
  });
  await page.goto("/search?q=ecb");
  await expect(page.getByRole("region", { name: "Mappings" })).toContainText("Showing top 25");
});
