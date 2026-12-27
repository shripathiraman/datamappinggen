import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, apiCall, editRow, settleAnimations, signIn, unique } from "./helpers";

// US-2201 (#227): flag fields that hold personal or sensitive data, see the flag wherever the
// field shows, and filter the catalogue down to them. Also BUG-219 (#237) and BUG-220 (#235) on
// the mapping grid's rows and side panel.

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

/** The full paths of the catalogue list rows, as `system › dataset › path`. */
const shownPaths = (page: Page) => page.getByTestId("hit-path").evaluateAll((els) => els.map((e) => e.getAttribute("data-path")));

async function dataset(page: Page, opts: { system: string; kind: string; name: string; dsKind: string; paths: string[] }) {
  const s = await apiCall<Created>(page, "POST", "/systems", { name: opts.system, kind: opts.kind });
  const d = await apiCall<Created>(page, "POST", `/systems/${s.id}/datasets`, { name: opts.name, kind: opts.dsKind });
  for (const path of opts.paths) await apiCall(page, "POST", `/datasets/${d.id}/fields`, { path, data_type: "VARCHAR(255)" });
  return d;
}

test("US-2201: an editor flags a field as sensitive; the catalogue shows the badge and filters by it", async ({ page }) => {
  const tok = crypto.randomUUID().replaceAll("-", "").slice(0, 10);
  const system = `PII CRM ${tok}`;
  const ds = `Customers ${tok}`;
  await signIn(page, ADMIN.username, ADMIN.password);
  const d = await dataset(page, { system, kind: "database", name: ds, dsKind: "table", paths: [`email_${tok}`, `status_${tok}`] });

  // AC1: the field dialog has a Sensitive (PII) setting, off by default.
  await page.goto(`/datasets/${d.id}`);
  await page.getByRole("button", { name: `Edit email_${tok}` }).click();
  const dialog = page.getByRole("dialog", { name: `email_${tok}` });
  const box = dialog.getByRole("checkbox", { name: "Sensitive (PII)" });
  await expect(box).not.toBeChecked();
  await box.check();
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("status").getByText(`Saved email_${tok}.`)).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(page.getByRole("row", { name: new RegExp(`email_${tok}`) }).getByText("Sensitive")).toBeVisible();
  await expect(page.getByRole("row", { name: new RegExp(`status_${tok}`) }).getByText("Sensitive")).toHaveCount(0);

  // AC5: "Sensitive only" keeps flagged fields only, and lives in the URL.
  await page.goto(`/catalogue?view=list&q=${tok}`);
  await expect.poll(() => shownPaths(page)).toHaveLength(4);
  // The filter lines up with the selects beside it, and the whole box can be clicked.
  const filter = page.locator(".filter-switch");
  const [box1, box2] = [(await filter.boundingBox())!, (await page.getByLabel("Data type").boundingBox())!];
  expect([box1.y, box1.height]).toEqual([box2.y, box2.height]);
  // The box follows the URL, which updates a moment after the click: click, then wait for both.
  await filter.click({ position: { x: box1.width - 4, y: 4 } });
  await expect(page).toHaveURL(/sensitive=true/);
  await settleAnimations(page);
  expect((await new AxeBuilder({ page }).include(".filters").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()).violations).toEqual([]);
  await filter.click();
  await expect(page).not.toHaveURL(/sensitive=/);
  await page.getByRole("checkbox", { name: "Sensitive only" }).click();
  await expect(page).toHaveURL(/sensitive=true/);
  await expect(page.getByRole("checkbox", { name: "Sensitive only" })).toBeChecked();
  await expect.poll(() => shownPaths(page)).toEqual([`${system} › ${ds} › email_${tok}`]);
  // AC4: the badge in the list view.
  await expect(page.getByRole("row", { name: new RegExp(`email_${tok}`) }).getByText("Sensitive")).toBeVisible();

  await page.reload();
  await expect(page.getByRole("checkbox", { name: "Sensitive only" })).toBeChecked();
  await expect.poll(() => shownPaths(page)).toEqual([`${system} › ${ds} › email_${tok}`]);

  // AC4: the tree view and its side inspector show the badge too.
  await page.getByRole("button", { name: "Tree" }).click();
  const fieldRow = page.getByRole("treeitem", { name: new RegExp(`email_${tok}`) });
  await expect(fieldRow.getByText("Sensitive")).toBeVisible();
  await fieldRow.click();
  await expect(page.locator(".cat-inspector").getByText("Sensitive", { exact: true })).toBeVisible();

  await page.getByRole("checkbox", { name: "Sensitive only" }).click();
  await expect(page).not.toHaveURL(/sensitive=/);
  await expect(page.getByRole("checkbox", { name: "Sensitive only" })).not.toBeChecked();
});

test("US-2201 + BUG-219 + BUG-220: the mapping grid flags sensitive fields, expression rows and long names read right", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 900 });
  await signIn(page, ADMIN.username, ADMIN.password);
  const project = await apiCall<Created>(page, "POST", "/projects", { name: unique("PII grid") });
  const flow = await apiCall<FlowOut>(page, "POST", `/projects/${project.id}/flows`, { name: "Customers", scenario: 4 });
  // BUG-220: a long unbroken source dataset name.
  const longName = `PUT_/api/flows/{flow_id}/hops/{source_node_id}/{target_node_id}/mappings_${crypto.randomUUID().slice(0, 6)}`;
  const source = await dataset(page, { system: unique("PII src"), kind: "database", name: longName, dsKind: "table", paths: ["email", "status"] });
  const target = await dataset(page, { system: unique("PII dst"), kind: "database", name: "customer_copy", dsKind: "table", paths: ["email_address", "row_id", "status"] });
  for (const [i, d] of [source, target].entries()) await apiCall(page, "PATCH", `/nodes/${flow.nodes[i].id}`, { dataset_id: d.id });
  const hopUrl = `/flows/${flow.id}/hops/${flow.nodes[0].id}/${flow.nodes[1].id}`;
  const hop = await apiCall<Hop>(page, "GET", hopUrl);
  const t = (p: string) => hop.target_fields.find((f) => f.path === p)!.id;
  const s = (p: string) => hop.source_fields.find((f) => f.path === p)!.id;
  await apiCall(page, "PATCH", `/fields/${s("email")}`, { sensitive: true });
  await apiCall(page, "PATCH", `/fields/${t("email_address")}`, { sensitive: true });
  await apiCall(page, "PUT", `${hopUrl}/mappings`, {
    rows: [
      { target_field_id: t("email_address"), source_field_ids: [s("email")] },
      { target_field_id: t("row_id"), source_field_ids: [], transform_type: "expression", rule: "uuid.uuid4()" },
    ],
  });

  await page.goto(`/flows/${flow.id}`);
  const grid = page.getByRole("table", { name: /^Mappings from/ });
  const row = (path: string) => grid.locator(`tr[data-path="${path}"]`);

  // AC4: the badge on the sensitive target row and on its sensitive source.
  await expect(row("email_address").locator("th").getByText("Sensitive")).toBeVisible();
  await expect(page.getByRole("list", { name: "Sources of email_address", exact: true }).getByText("Sensitive")).toBeVisible();
  await expect(row("status").getByText("Sensitive")).toHaveCount(0);

  // BUG-219: an expression row with no source is mapped, and never says "Not mapped".
  await expect(row("row_id").locator(".row-status")).toHaveText("Mapped");
  await expect(row("row_id").getByText("Not mapped")).toHaveCount(0);
  await expect(row("row_id").getByText("No source: an expression")).toHaveAttribute("title", "uuid.uuid4()");
  await expect(row("status").locator(".mapping-grid__source")).toHaveText("Not mapped");

  // AC4: the side panel shows the badge on the field and its picked source.
  await editRow(page, "email_address");
  const panel = page.getByRole("complementary", { name: "Edit mapping for email_address", exact: true });
  await expect(panel.locator(".mapping-panel__title").getByText("Sensitive")).toBeVisible();
  await expect(panel.getByRole("list", { name: "Picked sources of email_address" }).getByText("Sensitive")).toBeVisible();

  // BUG-220: the long source dataset name wraps; nothing in the panel overflows sideways.
  await expect(panel.getByText(longName)).toBeVisible();
  const overflow = await panel.evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const box = await panel.boundingBox();
  for (const control of [panel.getByRole("combobox", { name: "Source for email_address" }), panel.getByRole("textbox", { name: "Note for email_address" })]) {
    const c = await control.boundingBox();
    expect(c!.x + c!.width).toBeLessThanOrEqual(box!.x + box!.width);
  }
});
