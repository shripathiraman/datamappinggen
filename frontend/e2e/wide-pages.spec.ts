import { expect, test, type Page } from "@playwright/test";
import { ADMIN, apiCall, signIn, unique } from "./helpers";

// US-2002 (#205): work pages use the whole screen; reading pages keep a comfortable measure;
// nothing scrolls sideways from tablet (768px) to desktop (1920px).

const TABLET = { width: 768, height: 1024 };
const LAPTOP = { width: 1366, height: 768 };
const DESKTOP = { width: 1920, height: 1080 };
const RAIL = 248; // expanded sidebar width on screens over 900px

interface Created {
  id: string;
}
interface FlowOut extends Created {
  nodes: Created[];
}

async function dataset(page: Page, kind: string, name: string, dsKind: string, paths: string[]) {
  const s = await apiCall<Created>(page, "POST", "/systems", { name: unique("Wide"), kind });
  const d = await apiCall<Created>(page, "POST", `/systems/${s.id}/datasets`, { name, kind: dsKind });
  for (const path of paths) await apiCall(page, "POST", `/datasets/${d.id}/fields`, { path, data_type: "VARCHAR(255)" });
  return d;
}

/** A DB → DB flow with both nodes filled in, so the mapping grid shows. */
async function seedFlow(page: Page) {
  const project = await apiCall<Created>(page, "POST", "/projects", { name: unique("Wide screens") });
  const flow = await apiCall<FlowOut>(page, "POST", `/projects/${project.id}/flows`, { name: "Customers", scenario: 4 });
  const source = await dataset(page, "database", "customers", "table", ["customer_id", "first_name", "last_name", "email_address"]);
  const target = await dataset(page, "api", "Customer event", "message", ["customer.id", "customer.full_name", "customer.contact.email", "status"]);
  for (const [i, d] of [source, target].entries()) await apiCall(page, "PATCH", `/nodes/${flow.nodes[i].id}`, { dataset_id: d.id });
  return { flow, source, target };
}

const main = (page: Page) => page.locator("#main");
const width = async (page: Page, selector: string) => (await page.locator(selector).first().boundingBox())!.width;
const sidewaysOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const grid = (page: Page) => page.getByRole("table", { name: /^Mappings from/ });

test.describe("US-2002 work pages use the whole screen", () => {
  test("AC1: at 1920px the flow page and its mapping grid fill the width; Projects stays narrower", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await signIn(page, ADMIN.username, ADMIN.password);
    const { flow } = await seedFlow(page);

    await page.goto(`/flows/${flow.id}`);
    await expect(grid(page)).toBeVisible();
    const available = DESKTOP.width - RAIL;
    // Only the page padding is left over: no fixed cap wasting the right half of the screen.
    expect(await width(page, "#main")).toBeGreaterThan(available - 4);
    const gridBox = (await grid(page).locator("xpath=ancestor::*[contains(@class,'table-wrap')][1]").boundingBox())!;
    expect(gridBox.width).toBeGreaterThan(available - 120);

    for (const url of ["/catalogue", "/import", "/impact"]) {
      await page.goto(url);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      expect(await width(page, "#main"), `${url} uses the full width`).toBeGreaterThan(available - 4);
    }

    // Reading pages keep their 1120px measure.
    await page.goto("/projects");
    await expect(page.getByRole("heading", { level: 1, name: "Projects" })).toBeVisible();
    expect(await width(page, "#main")).toBeLessThanOrEqual(1120);
  });

  test("AC1: the dataset field list fills the width at 1920px", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await signIn(page, ADMIN.username, ADMIN.password);
    const { source } = await seedFlow(page);
    await page.goto(`/datasets/${source.id}`);
    await expect(page.getByRole("heading", { level: 1, name: "customers" })).toBeVisible();
    expect(await width(page, "#main")).toBeGreaterThan(DESKTOP.width - RAIL - 4);
  });

  for (const viewport of [TABLET, LAPTOP, DESKTOP]) {
    test(`AC2: no work page scrolls sideways at ${viewport.width}px`, async ({ page }) => {
      await signIn(page, ADMIN.username, ADMIN.password); // signIn checks the rail, so size the screen after
      await page.setViewportSize(viewport);
      const { flow, source } = await seedFlow(page);

      for (const url of [`/flows/${flow.id}`, `/datasets/${source.id}`, "/catalogue", "/import", "/impact", "/projects"]) {
        await page.goto(url);
        await expect(main(page).getByRole("heading", { level: 1 })).toBeVisible();
        if (url.startsWith("/flows/")) await expect(grid(page)).toBeVisible();
        await expect.poll(() => sidewaysOverflow(page), { message: `${url} scrolls sideways at ${viewport.width}px` }).toBeLessThanOrEqual(0);
      }
    });
  }
});
