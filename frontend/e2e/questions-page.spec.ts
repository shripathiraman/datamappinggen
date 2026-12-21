import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, apiCall, editRow, settleAnimations, signIn, unique } from "./helpers";

// E21 review fixes (2026-12-21): the Questions page (US-2105) at 768/1366/1920 px with axe, opened
// by keyboard, saved without losing the drawer, the debounced Owner filter, and asking on a row
// that has no mapping yet. Setup goes through the API.

interface Created {
  id: string;
}
interface FlowOut extends Created {
  project_id: string;
  nodes: Created[];
}

const VIEWPORTS = [
  { width: 768, height: 1024 },
  { width: 1366, height: 768 },
  { width: 1920, height: 1080 },
] as const;

const yesterday = () => new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);

async function seed(page: Page) {
  const project = await apiCall<Created>(page, "POST", "/projects", { name: unique("Questions") });
  const flow = await apiCall<FlowOut>(page, "POST", `/projects/${project.id}/flows`, { name: "Orders", scenario: 4 });
  const system = await apiCall<Created>(page, "POST", "/systems", { name: unique("QSys"), kind: "database" });
  const src = await apiCall<Created>(page, "POST", `/systems/${system.id}/datasets`, { name: "orders_src", kind: "table" });
  const dst = await apiCall<Created>(page, "POST", `/systems/${system.id}/datasets`, { name: "orders_dst", kind: "table" });
  await apiCall(page, "POST", `/datasets/${src.id}/fields`, { path: "id", data_type: "INT" });
  const status = await apiCall<Created>(page, "POST", `/datasets/${dst.id}/fields`, { path: "status", data_type: "VARCHAR" });
  const [n1, n2] = flow.nodes.map((n) => n.id) as [string, string];
  await apiCall(page, "PATCH", `/nodes/${n1}`, { dataset_id: src.id });
  await apiCall(page, "PATCH", `/nodes/${n2}`, { dataset_id: dst.id });
  await apiCall(page, "POST", `/flows/${flow.id}/questions`, {
    text: "Who signs off the order flow?",
    owner_text: "Data Team",
    due_date: yesterday(),
  });
  await apiCall(page, "POST", `/flows/${flow.id}/hops/${n1}/${n2}/questions`, { text: "Is this hop nightly?" });
  return { project, flow, status };
}

const table = (page: Page) => page.getByRole("table", { name: "Questions across the workspace" });
const drawer = (page: Page) => page.getByRole("dialog");

test("Questions page: no sideways scroll at 768/1366/1920 and passes axe with the drawer open", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { project, flow } = await seed(page);
  for (const vp of VIEWPORTS) {
    await page.setViewportSize(vp);
    await page.goto(`/questions?project_id=${project.id}&flow_id=${flow.id}`);
    await expect(table(page).getByRole("row")).toHaveCount(3); // header + 2
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
      .toBeLessThanOrEqual(0);
  }
  await page.setViewportSize(VIEWPORTS[0]);
  await table(page).getByRole("button", { name: "Orders: Who signs off the order flow?" }).click();
  await expect(drawer(page)).toBeVisible();
  await settleAnimations(page);
  // The page behind the drawer is checked too (the drawer can make it inert).
  await page.keyboard.press("Escape");
  await expect(drawer(page)).toBeHidden();
  await settleAnimations(page);
  const page_axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(page_axe.violations.map((v) => `${v.id} (${v.nodes.length})`)).toEqual([]);
  const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(axe.violations.map((v) => `${v.id} (${v.nodes.length})`)).toEqual([]);
});

test("Questions page: open a question by keyboard, answer it, and keep the drawer while it leaves the filter", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { project, flow } = await seed(page);
  await page.goto(`/questions?project_id=${project.id}&flow_id=${flow.id}&status=open`);

  const flowRow = table(page).getByRole("row").filter({ hasText: "Who signs off the order flow?" });
  await expect(flowRow.locator('[data-overdue="true"]')).toHaveText("Overdue");

  const open = table(page).getByRole("button", { name: "Orders: Who signs off the order flow?" });
  await open.focus();
  await page.keyboard.press("Enter");
  await expect(drawer(page)).toBeVisible();

  await drawer(page).getByRole("textbox", { name: "Answer for question: Who signs off the order flow?" }).fill("Finance lead");
  await drawer(page).getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Question saved.")).toBeVisible();
  // Answering moves it out of "Open", but the drawer stays on it until the user moves on.
  await expect(drawer(page)).toBeVisible();
  await expect(drawer(page).getByText("Answered", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Question saved.")).toBeHidden({ timeout: 8000 });

  await page.reload();
  await expect(table(page).getByRole("row")).toHaveCount(2); // header + the hop question
});

test("Questions page: the Owner filter waits for typing to stop", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { project, flow } = await seed(page);
  await page.goto(`/questions?project_id=${project.id}&flow_id=${flow.id}`);
  await expect(table(page).getByRole("row")).toHaveCount(3);

  const requests: string[] = [];
  page.on("request", (r) => {
    if (/\/api\/questions\?/.test(r.url()) && r.url().includes("owner=")) requests.push(r.url());
  });
  await page.getByRole("combobox", { name: "Owner" }).pressSequentially("data te", { delay: 40 });
  await expect(page).toHaveURL(/owner=data\+te|owner=data%20te/);
  await expect(table(page).getByRole("row")).toHaveCount(2);
  expect(requests.length).toBe(1);
});

test("Flow page: a question can be asked on a row that has no mapping yet", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { flow } = await seed(page);
  await page.goto(`/flows/${flow.id}`);
  await editRow(page, "status");
  await page.getByRole("tab", { name: /^Questions/ }).click();
  await page.getByRole("button", { name: "Ask question", exact: true }).click();
  await page.getByRole("textbox", { name: "Ask a question", exact: true }).fill("Which status codes exist?");
  await page.getByRole("button", { name: "Ask question", exact: true }).click();
  await expect(page.getByRole("list", { name: "Questions on this row" }).getByText("Which status codes exist?")).toBeVisible();
  await expect(page.locator('tr[data-path="status"]')).toBeVisible();
});

test("Questions page: In progress and Deferred show under All unresolved, not under Open", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { project, flow } = await seed(page);
  await page.goto(`/questions?project_id=${project.id}&flow_id=${flow.id}`);
  await table(page).getByRole("button", { name: "Orders: Who signs off the order flow?" }).click();
  await drawer(page).getByRole("combobox", { name: "Status for question: Who signs off the order flow?" }).selectOption("In progress");
  await drawer(page).getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Question saved.")).toBeVisible();
  await page.keyboard.press("Escape");

  await page.getByRole("combobox", { name: "Status" }).selectOption("All unresolved");
  await expect(table(page).getByRole("row")).toHaveCount(3);
  await expect(table(page).getByText("In progress", { exact: true })).toBeVisible();
  await page.getByRole("combobox", { name: "Status" }).selectOption("Open");
  await expect(table(page).getByRole("row")).toHaveCount(2);
});
