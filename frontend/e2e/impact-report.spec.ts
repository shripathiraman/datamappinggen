import { readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { ADMIN, apiCall, signIn } from "./helpers";
import { readXlsx } from "./xlsx";

test("US-703: field and dataset impact reports show affected mappings and export matching .xlsx", async ({
  page,
}) => {
  const tok = crypto.randomUUID().replaceAll("-", "").slice(0, 10);
  await signIn(page, ADMIN.username, ADMIN.password);

  const sys = await apiCall<{ id: string }>(page, "POST", "/systems", {
    name: `ImpSys ${tok}`,
    kind: "database",
  });
  const dsSrc = await apiCall<{ id: string }>(page, "POST", `/systems/${sys.id}/datasets`, {
    name: `ImpSrc ${tok}`,
    kind: "table",
  });
  const dsDst = await apiCall<{ id: string }>(page, "POST", `/systems/${sys.id}/datasets`, {
    name: `ImpDst ${tok}`,
    kind: "table",
  });

  const fSrc = await apiCall<{ id: string }>(page, "POST", `/datasets/${dsSrc.id}/fields`, {
    path: `email_${tok}`,
    data_type: "VARCHAR(120)",
  });
  const fDst = await apiCall<{ id: string }>(page, "POST", `/datasets/${dsDst.id}/fields`, {
    path: `contact_email_${tok}`,
    data_type: "VARCHAR(120)",
  });

  const proj = await apiCall<{ id: string }>(page, "POST", "/projects", {
    name: `ImpProj ${tok}`,
  });
  const flow = await apiCall<{ id: string }>(page, "POST", `/projects/${proj.id}/flows`, {
    name: `ImpFlow ${tok}`,
  });
  const n1 = await apiCall<{ nodes: Array<{ id: string }> }>(page, "POST", `/flows/${flow.id}/nodes`, {
    node_type: "DB",
    dataset_id: dsSrc.id,
    label: `ImpSrc ${tok}`,
  });
  const n2 = await apiCall<{ nodes: Array<{ id: string }> }>(page, "POST", `/flows/${flow.id}/nodes`, {
    node_type: "DB",
    dataset_id: dsDst.id,
    label: `ImpDst ${tok}`,
  });
  const saved = await apiCall<{ mappings: Array<{ id: string; target_field_id: string }> }>(
    page,
    "PUT",
    `/flows/${flow.id}/hops/${n1.nodes[0].id}/${n2.nodes[1].id}/mappings`,
    {
      rows: [
        {
          source_field_ids: [fSrc.id],
          target_field_id: fDst.id,
          transform_type: "expression",
          rule: "LOWER(email)",
          note: "Confirm email format",
        },
      ],
    },
  );
  await apiCall(page, "POST", `/mappings/${saved.mappings[0]!.id}/questions`, {
    text: "Confirm email format",
  });

  // 1. Field Impact tab inside the field dialog.
  await page.goto(`/datasets/${dsSrc.id}?field=${fSrc.id}`);
  const dialog = page.getByRole("dialog", { name: `email_${tok}` });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("tab", { name: "Impact" }).click();
  await expect(dialog.getByText(`ImpProj ${tok}`, { exact: true })).toBeVisible();
  await expect(dialog.getByRole("link", { name: `ImpFlow ${tok}` })).toBeVisible();
  await expect(dialog.getByText("LOWER(email)")).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();

  // 2. Open Impact from the main navigation rail, verify mixed picker, pick the dataset, and verify report + axe.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Impact" }).click();
  await expect(page).toHaveURL(/\/impact$/);
  const picker = page.getByRole("list", { name: "Datasets, fields, and flows" });
  await expect(picker.getByText("Dataset").first()).toBeVisible();
  await expect(picker.getByText("Field").first()).toBeVisible();
  await expect(picker.getByText("Flow").first()).toBeVisible();
  await page.getByLabel("Find an impact target").fill(tok);
  await expect(picker.getByRole("button", { name: new RegExp(`ImpProj ${tok} › ImpFlow ${tok}`) })).toBeVisible();
  await page.getByRole("button", { name: new RegExp(`ImpSys ${tok} › ImpSrc ${tok} Dataset$`) }).click();
  await expect(page.getByRole("button", { name: "Change target" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name: new RegExp(`ImpSys ${tok} › ImpSrc ${tok}`) })).toBeVisible();
  await expect(page.getByText(`ImpProj ${tok}`, { exact: true })).toBeVisible();
  await expect(page.getByText("LOWER(email)")).toBeVisible();
  await expect(page.getByText("Open question", { exact: true })).toBeVisible();
  await expect(page.getByText("Confirm email format")).toBeVisible();
  await page.getByLabel("Open questions only").check();
  await expect(page.getByText("Showing 1 of 1 rows")).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  const hopStyle = await page.locator(".hop-inline").first().evaluate((el) => {
    const cs = getComputedStyle(el);
    return { borderStyle: cs.borderTopStyle, cursor: cs.cursor, display: cs.display };
  });
  expect(hopStyle.borderStyle).toBe("none");
  expect(hopStyle.cursor).toBe("pointer");
  expect(hopStyle.display).toBe("inline-flex");

  const hubScan = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(hubScan.violations).toEqual([]);

  // 3. Open full dataset impact report page + download .xlsx.
  await page.goto(`/datasets/${dsSrc.id}/impact`);
  await expect(page.getByRole("heading", { level: 1, name: new RegExp(`ImpSrc ${tok}`) })).toBeVisible();
  await expect(page.getByText(`ImpProj ${tok}`, { exact: true })).toBeVisible();
  await expect(page.getByText("LOWER(email)")).toBeVisible();

  const scan = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(scan.violations).toEqual([]);

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("link", { name: "Export .xlsx" }).click(),
  ]);
  const filePath = await download.path();
  const sheets = readXlsx(readFileSync(filePath!));
  const rows = sheets.get("Impact report");
  expect(rows).toBeDefined();
  expect(rows).toHaveLength(2);
  expect(rows![1]).toContain(`ImpProj ${tok}`);
  expect(rows![1]).toContain(`ImpFlow ${tok}`);
  expect(rows![1]).toContain("LOWER(email)");

  // 4. US-706: Flow-level impact report from the flow page shows external flows sharing datasets.
  const proj2 = await apiCall<{ id: string }>(page, "POST", "/projects", {
    name: `ImpProj2 ${tok}`,
  });
  const flow2 = await apiCall<{ id: string }>(page, "POST", `/projects/${proj2.id}/flows`, {
    name: `ImpFlow2 ${tok}`,
  });
  const m1 = await apiCall<{ nodes: Array<{ id: string }> }>(page, "POST", `/flows/${flow2.id}/nodes`, {
    node_type: "DB",
    dataset_id: dsSrc.id,
    label: `ImpSrc ${tok}`,
  });
  const m2 = await apiCall<{ nodes: Array<{ id: string }> }>(page, "POST", `/flows/${flow2.id}/nodes`, {
    node_type: "DB",
    dataset_id: dsDst.id,
    label: `ImpDst ${tok}`,
  });
  await apiCall(page, "PUT", `/flows/${flow2.id}/hops/${m1.nodes[0].id}/${m2.nodes[1].id}/mappings`, {
    rows: [{ source_field_ids: [fSrc.id], target_field_id: fDst.id, transform_type: "direct" }],
  });

  await page.goto(`/flows/${flow.id}`);
  await page.getByRole("link", { name: "Impact report" }).click();
  await expect(page).toHaveURL(new RegExp(`/flows/${flow.id}/impact$`));
  await expect(page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: `ImpProj ${tok}` })).toBeVisible();
  await expect(page.getByRole("link", { name: "← Impact hub" })).toBeVisible();
  await expect(page.getByText(`ImpProj2 ${tok}`, { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("link", { name: `ImpFlow2 ${tok}` }).first()).toBeVisible();

  // Verify flow impact semantics note on /impact.
  await page.goto(`/impact?kind=flow&id=${flow.id}`);
  await expect(page.getByText(/excluding this flow's own mappings/i)).toBeVisible();
});

test("US-703: the report follows the path past the next step and says what it covers", async ({ page }) => {
  const tok = crypto.randomUUID().replaceAll("-", "").slice(0, 10);
  await signIn(page, ADMIN.username, ADMIN.password);
  const sys = await apiCall<{ id: string }>(page, "POST", "/systems", { name: `PathSys ${tok}`, kind: "database" });
  const proj = await apiCall<{ id: string }>(page, "POST", "/projects", { name: `PathProj ${tok}` });
  const end = async (name: string) => {
    const ds = await apiCall<{ id: string }>(page, "POST", `/systems/${sys.id}/datasets`, { name: `${name} ${tok}`, kind: "table" });
    const field = await apiCall<{ id: string }>(page, "POST", `/datasets/${ds.id}/fields`, { path: `email_${tok}`, data_type: "VARCHAR(120)" });
    return { dataset: ds.id, field: field.id };
  };
  const screen = await end("Screen");
  const customer = await end("Customer");
  const file = await end("Partner file");
  for (const [from, to, name] of [[screen, customer, "Sign-up"], [customer, file, "Partner feed"]] as const) {
    await apiCall(page, "POST", `/projects/${proj.id}/connections`, {
      source_dataset_id: from.dataset,
      target_dataset_id: to.dataset,
      name: `${name} ${tok}`,
      mappings: [{ source_field_id: from.field, target_field_id: to.field }],
    });
  }

  await page.goto(`/fields/${screen.field}/impact`);
  await expect(page.getByText("2 mappings, 1 of them further down the path")).toBeVisible();
  await expect(page.getByText("Covers only projects you can access.")).toBeVisible();
  await expect(page.getByRole("row", { name: new RegExp(`^1 .*Sign-up ${tok}`) })).toBeVisible();
  await expect(page.getByRole("row", { name: new RegExp(`^2 .*Partner feed ${tok}`) })).toBeVisible();
  const scan = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(scan.violations).toEqual([]);

  // Nothing reads the last field; the mapping that writes it is step 1.
  await page.goto(`/fields/${file.field}/impact`);
  await expect(page.getByRole("row", { name: new RegExp(`^1 .*Partner feed ${tok}`) })).toBeVisible();
  await expect(page.getByText("further down the path")).toHaveCount(0);

  // A path that is cut says so.
  await page.route(`**/api/fields/${file.field}/impact`, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), truncated: true } });
  });
  await page.reload();
  await expect(page.getByText("The nearest steps are listed and the rest is left out.")).toBeVisible();
});
