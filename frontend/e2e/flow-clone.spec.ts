import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import {
  ADMIN,
  apiCall,
  createUser,
  flowNodes,
  settleAnimations,
  signIn,
  signOut,
  unique,
  editRow,
} from "./helpers";

// US-305 (#21): clone a flow (nodes, dataset links, mappings) into the same or another project.
// Setup goes through the API; the API tests cover the copy in depth.

interface Created {
  id: string;
}
interface FlowOut extends Created {
  nodes: Created[];
}

async function seed(page: Page) {
  const project = await apiCall<Created & { name: string }>(
    page,
    "POST",
    "/projects",
    { name: unique("Retail") },
  );
  const other = await apiCall<Created & { name: string }>(
    page,
    "POST",
    "/projects",
    { name: unique("Wholesale") },
  );
  const flow = await apiCall<FlowOut>(
    page,
    "POST",
    `/projects/${project.id}/flows`,
    { name: "Checkout", scenario: 4 },
  );
  const s = await apiCall<Created>(page, "POST", "/systems", {
    name: unique("Orders DB"),
    kind: "database",
  });
  const ids: string[] = [];
  for (const name of ["orders_src", "orders_dst"]) {
    const d = await apiCall<Created>(
      page,
      "POST",
      `/systems/${s.id}/datasets`,
      { name, kind: "table" },
    );
    for (const path of ["email", "amount"])
      await apiCall(page, "POST", `/datasets/${d.id}/fields`, {
        path,
        data_type: "VARCHAR",
      });
    ids.push(d.id);
  }
  const [n1, n2] = flow.nodes.map((n) => n.id) as [string, string];
  await apiCall(page, "PATCH", `/nodes/${n1}`, { dataset_id: ids[0] });
  await apiCall(page, "PATCH", `/nodes/${n2}`, { dataset_id: ids[1] });
  const fields = async (d: string) =>
    apiCall<{ id: string; path: string }[]>(
      page,
      "GET",
      `/datasets/${d}/fields`,
    );
  const [src, dst] = [await fields(ids[0]!), await fields(ids[1]!)];
  const id = (fs: { id: string; path: string }[], p: string) =>
    fs.find((f) => f.path === p)!.id;
  await apiCall(page, "PUT", `/flows/${flow.id}/hops/${n1}/${n2}/mappings`, {
    rows: [
      {
        target_field_id: id(dst, "email"),
        source_field_ids: [id(src, "email")],
      },
      {
        target_field_id: id(dst, "amount"),
        source_field_ids: [id(src, "amount")],
        transform_type: "expression",
        rule: "amount * 100",
      },
    ],
  });
  return { project, other, flow };
}

const hop = (page: Page) => page.getByRole("button", { name: /^Hop 1 to 2:/ });

test("US-305 AC1: clone into the same project copies nodes and mappings; default name avoids the clash", async ({
  page,
}) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { project, flow } = await seed(page);
  await page.goto(`/flows/${flow.id}`);
  await expect(hop(page)).toContainText("2 / 2");

  await page.getByRole("button", { name: "Clone flow" }).click();
  const dialog = page.getByRole("dialog", { name: "Clone Checkout" });
  await expect(
    dialog.getByText("Copies 2 nodes with their datasets and 2 mappings"),
  ).toBeVisible();
  await expect(dialog.getByLabel("Project")).toHaveValue(project.id);
  await settleAnimations(page);
  expect(
    (await new AxeBuilder({ page }).include("dialog[open]").analyze())
      .violations,
  ).toEqual([]);
  await dialog.getByRole("button", { name: "Clone flow" }).click();

  await expect(
    page.getByRole("heading", { level: 1, name: "Checkout (copy)" }),
  ).toBeVisible();
  await expect(page).not.toHaveURL(new RegExp(flow.id));
  await expect(page.getByRole("status").first()).toContainText(
    `Cloned Checkout as Checkout (copy) in ${project.name}.`,
  );
  await expect(flowNodes(page)).toHaveCount(2);
  await expect(hop(page)).toContainText("2 / 2");
  // The transformation came along.
  await editRow(page, "amount");
  await expect(
    page.getByRole("combobox", { name: "Transformation for amount" }),
  ).toHaveValue("expression");
  await expect(
    page.getByRole("textbox", { name: "Rule for amount" }),
  ).toHaveValue("amount * 100");
});

test("US-305: clone into another project with a new name; a taken name is refused", async ({
  page,
}) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { other, flow } = await seed(page);
  await page.goto(`/flows/${flow.id}`);

  await page.getByRole("button", { name: "Clone flow" }).click();
  const dialog = page.getByRole("dialog", { name: "Clone Checkout" });
  await dialog.getByLabel("Name").fill("checkout");
  await dialog.getByRole("button", { name: "Clone flow" }).click();
  await expect(dialog.getByRole("alert")).toContainText(
    "already has a flow with that name",
  );

  await dialog.getByLabel("Project").selectOption({ label: other.name });
  await dialog.getByLabel("Name").fill("Wholesale checkout");
  await dialog.getByRole("button", { name: "Clone flow" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Wholesale checkout" }),
  ).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "Breadcrumb" }),
  ).toContainText(other.name);
  await expect(hop(page)).toContainText("2 / 2");
});

test("BUG-5: cloning falls back to the current project when the project list fails", async ({
  page,
}) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { project, flow } = await seed(page);
  await page.goto(`/flows/${flow.id}`);
  await page.route("**/api/projects", async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ detail: "Project list unavailable" }),
      });
    } else {
      await route.continue();
    }
  });

  await page.getByRole("button", { name: "Clone flow" }).click();
  const dialog = page.getByRole("dialog", { name: "Clone Checkout" });
  await expect(dialog.getByRole("alert")).toContainText(
    "Project list unavailable",
  );
  await expect(dialog.getByLabel("Project")).toBeEnabled();
  await expect(dialog.getByLabel("Project")).toHaveValue(project.id);
  await expect(
    dialog.getByRole("button", { name: "Clone flow" }),
  ).toBeEnabled();

  await dialog.getByRole("button", { name: "Clone flow" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Checkout (copy)" }),
  ).toBeVisible();
  await expect(page.getByRole("status").first()).toContainText(
    `Cloned Checkout as Checkout (copy) in ${project.name}.`,
  );
});

test("US-305: viewers don't see Clone flow", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { flow } = await seed(page);
  const viewer = {
    username: unique("viewer"),
    name: "View Only",
    password: "viewer-password-1",
    role: "Viewer" as const,
  };
  await createUser(page, viewer);
  await signOut(page);
  await signIn(page, viewer.username, viewer.password);
  await page.goto(`/flows/${flow.id}`);
  await expect(
    page.getByRole("heading", { level: 1, name: "Checkout" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Clone flow" })).toHaveCount(0);
});
