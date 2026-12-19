import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, apiCall, settleAnimations, signIn, unique } from "./helpers";

// US-2006 (#209): layout and accessibility checks across tablet (768px),
// laptop (1366px), and desktop (1920px) viewports.

const VIEWPORTS = [
  { name: "tablet", width: 768, height: 1024 },
  { name: "laptop", width: 1366, height: 768 },
  { name: "desktop", width: 1920, height: 1080 },
] as const;

const TABLET = VIEWPORTS[0];

interface Created {
  id: string;
}

interface FlowOut extends Created {
  nodes: Created[];
}

interface SeededIds {
  projectId: string;
  flowId: string;
  systemId: string;
  datasetId: string;
  fieldId: string;
}

async function seedKeyPages(page: Page): Promise<SeededIds> {
  const project = await apiCall<Created>(page, "POST", "/projects", { name: unique("Layout") });
  const flow = await apiCall<FlowOut>(page, "POST", `/projects/${project.id}/flows`, {
    name: "Customer sync",
    scenario: 4,
  });
  const sourceSystem = await apiCall<Created>(page, "POST", "/systems", {
    name: unique("LayoutSrc"),
    kind: "database",
  });
  const sourceDataset = await apiCall<Created>(page, "POST", `/systems/${sourceSystem.id}/datasets`, {
    name: "customers",
    kind: "table",
  });
  const sourceField = await apiCall<Created>(page, "POST", `/datasets/${sourceDataset.id}/fields`, {
    path: "customer_id",
    data_type: "VARCHAR(64)",
  });

  const targetSystem = await apiCall<Created>(page, "POST", "/systems", {
    name: unique("LayoutTgt"),
    kind: "api",
  });
  const targetDataset = await apiCall<Created>(page, "POST", `/systems/${targetSystem.id}/datasets`, {
    name: "Customer event",
    kind: "api_endpoint",
  });
  await apiCall<Created>(page, "POST", `/datasets/${targetDataset.id}/fields`, {
    path: "customer.id",
    data_type: "string",
  });

  const sourceNode = flow.nodes[0];
  const targetNode = flow.nodes[1];
  if (sourceNode && targetNode) {
    await apiCall(page, "PATCH", `/nodes/${sourceNode.id}`, { dataset_id: sourceDataset.id });
    await apiCall(page, "PATCH", `/nodes/${targetNode.id}`, { dataset_id: targetDataset.id });
  }

  return {
    projectId: project.id,
    flowId: flow.id,
    systemId: sourceSystem.id,
    datasetId: sourceDataset.id,
    fieldId: sourceField.id,
  };
}

function keyRoutes(ids: SeededIds): string[] {
  return [
    "/",
    "/projects",
    `/projects/${ids.projectId}`,
    `/flows/${ids.flowId}`,
    "/systems",
    `/systems/${ids.systemId}`,
    `/datasets/${ids.datasetId}`,
    `/fields/${ids.fieldId}/lineage`,
    "/catalogue",
    "/import",
    "/impact",
    "/search?q=customer",
    "/users",
  ];
}

const sidewaysOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test.describe("US-2006 layout tests at three screen sizes", () => {
  test("login page has no sideways scroll at 768, 1366 and 1920 px and passes axe at 768 px", async ({ page }) => {
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto("/login");
      await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
      await expect
        .poll(() => sidewaysOverflow(page), { message: `/login scrolls sideways at ${vp.width}px` })
        .toBeLessThanOrEqual(0);
    }

    await page.setViewportSize({ width: TABLET.width, height: TABLET.height });
    await settleAnimations(page);
    const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    expect(axe.violations.map((v) => `${v.id} (${v.nodes.length})`)).toEqual([]);
  });

  for (const vp of VIEWPORTS) {
    test(`AC1: key pages do not scroll sideways at ${vp.width}px (${vp.name})`, async ({ page }) => {
      test.setTimeout(60_000);
      await signIn(page, ADMIN.username, ADMIN.password);
      const ids = await seedKeyPages(page);
      await page.setViewportSize({ width: vp.width, height: vp.height });

      for (const route of keyRoutes(ids)) {
        await page.goto(route);
        await expect(page.locator("#main").getByRole("heading", { level: 1 })).toBeVisible();
        await expect
          .poll(() => sidewaysOverflow(page), { message: `${route} scrolls sideways at ${vp.width}px` })
          .toBeLessThanOrEqual(0);
      }
    });
  }

  test("AC2: key pages pass axe accessibility checks at 768px", async ({ page }) => {
    test.setTimeout(90_000);
    await signIn(page, ADMIN.username, ADMIN.password);
    const ids = await seedKeyPages(page);
    await page.setViewportSize({ width: TABLET.width, height: TABLET.height });

    for (const route of keyRoutes(ids)) {
      await page.goto(route);
      await expect(page.locator("#main").getByRole("heading", { level: 1 })).toBeVisible();
      await settleAnimations(page);
      const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
      expect(
        results.violations.map((v) => `${v.id} (${v.nodes.length})`),
        `${route} failed axe at ${TABLET.width}px`,
      ).toEqual([]);
    }
  });
});
