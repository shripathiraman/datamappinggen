import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { ADMIN, apiCall, createUser, settleAnimations, signIn, signOut, unique } from "./helpers";

// US-2208 (#283): connect two datasets from the lineage page.

interface Id {
  id: string;
}

test("US-2208: an editor connects two datasets, and only ticked columns are mapped", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const name = unique("Connect");
  const system = await apiCall<Id>(page, "POST", "/systems", { name, kind: "database" });
  const project = await apiCall<Id>(page, "POST", "/projects", { name });
  for (const [table, columns] of Object.entries({ orders: ["order_id", "total", "note"], sales: ["OrderId", "Total", "region"], empty: [] })) {
    const ds = await apiCall<Id>(page, "POST", `/systems/${system.id}/datasets`, { name: table, kind: "table" });
    for (const path of columns) await apiCall(page, "POST", `/datasets/${ds.id}/fields`, { path, data_type: "INT" });
  }
  const viewer = { username: unique("viewer"), name: "Viewer", password: "viewer-password-123", role: "Viewer" as const };
  await createUser(page, viewer);

  // Also with nothing to show yet. The project in view is chosen.
  await page.goto(`/lineage?project=${project.id}`);
  await page.getByRole("button", { name: "Connect datasets" }).click();
  const drawer = page.getByRole("dialog", { name: "Connect datasets" });
  const from = drawer.getByLabel("From dataset");
  const to = drawer.getByLabel("To dataset");
  const connect = drawer.getByRole("button", { name: /^Connect/ });
  await expect(drawer.getByLabel("Project")).toHaveValue(project.id);
  await expect(connect).toBeDisabled();
  await from.selectOption({ label: `${name} › orders` });
  await expect(to.getByRole("option", { name: `${name} › orders` })).toHaveCount(0);
  await to.selectOption({ label: `${name} › empty` });
  await expect(drawer.getByText("No columns have the same name")).toBeVisible();
  await expect(connect).toBeEnabled();

  // Suggestions start unticked; one by one or all together.
  await to.selectOption({ label: `${name} › sales` });
  const first = drawer.getByRole("checkbox", { name: "order_id to OrderId" });
  const all = drawer.getByRole("checkbox", { name: "All of them" });
  await expect(first).not.toBeChecked();
  await expect(connect).toHaveText("Connect");
  await all.check();
  await expect(connect).toHaveText("Connect and map 2 columns");
  await all.uncheck();
  await expect(first).not.toBeChecked();
  await first.check();
  await first.uncheck();
  await first.check();
  await expect(connect).toHaveText("Connect and map 1 column");
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    for (const width of [768, 1366]) {
      await page.setViewportSize({ width, height: 900 });
      await settleAnimations(page);
      expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze()).violations).toEqual([]);
    }
  }

  // It opens the new draft flow, with that one mapping.
  await drawer.getByLabel("Connection label (optional)").fill("Nightly load");
  await connect.click();
  await expect(page.getByRole("heading", { level: 1, name: "orders to sales" })).toBeVisible();
  await expect(page.getByText("Created orders to sales.")).toBeVisible();
  await expect(page.getByText("Nightly load").first()).toBeVisible();
  const [flow] = await apiCall<(Id & { status: string })[]>(page, "GET", `/projects/${project.id}/flows`);
  expect(flow!.status).toBe("draft");
  const { hops } = await apiCall<{ hops: { mapped: number }[] }>(page, "GET", `/flows/${flow!.id}`);
  expect(hops.map((h) => h.mapped)).toEqual([1]);

  // Next time, the user is told. A name that is taken is refused, and nothing typed is lost.
  await page.goto("/lineage");
  await page.getByRole("button", { name: "Connect datasets" }).click();
  await from.selectOption({ label: `${name} › orders` });
  await to.selectOption({ label: `${name} › sales` });
  await expect(drawer.getByText("already connected")).toBeVisible();
  await drawer.getByLabel("Project").selectOption({ label: name });
  await drawer.getByLabel("Flow name (optional)").fill("orders to sales");
  await connect.click();
  await expect(drawer.getByRole("alert")).toHaveText("This project already has a flow with that name");
  await expect(drawer.getByLabel("Flow name (optional)")).toHaveValue("orders to sales");
  await drawer.getByRole("link", { name: "orders to sales" }).click();
  await expect(page).toHaveURL(new RegExp(`/flows/${flow!.id}$`));

  await signOut(page);
  await signIn(page, viewer.username, viewer.password);
  await page.goto("/lineage");
  await expect(page.getByRole("combobox", { name: "Scope" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Connect datasets" })).toHaveCount(0);
});

test("US-2208: a long catalogue, no project yet, and failed requests are spelled out", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const hit = (id: string) => ({ id, name: id, system_name: "Shop", entity: "dataset" });
  await page.route("**/api/catalogue/search?entity=dataset*", (route) => route.fulfill({ json: { hits: [hit("a"), hit("b")], truncated: true } }));
  await page.route("**/api/projects", (route) => route.fulfill({ json: [] }));
  await page.goto("/lineage");
  const open = page.getByRole("button", { name: "Connect datasets" });
  const drawer = page.getByRole("dialog", { name: "Connect datasets" });
  await open.click();
  await expect(drawer.getByText("Only the first 500 datasets are listed")).toBeVisible();
  await expect(drawer.getByRole("link", { name: "Add a project" })).toBeVisible();
  await page.route("**/api/lineage/connection?*", (route) => route.fulfill({ status: 404, json: { detail: "Dataset not found" } }));
  await drawer.getByLabel("From dataset").selectOption("a");
  await drawer.getByLabel("To dataset").selectOption("b");
  await expect(drawer.getByRole("alert")).toHaveText("Dataset not found");

  await page.route("**/api/projects", (route) => route.fulfill({ status: 500, json: { detail: "Projects are away" } }));
  await page.goto("/lineage");
  await open.click();
  await expect(drawer.getByRole("alert")).toBeVisible();
});
