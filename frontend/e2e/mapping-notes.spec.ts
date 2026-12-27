import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, apiCall, createUser, settleAnimations, signIn, signOut, unique, editRow } from "./helpers";

// US-405 (#27): notes and open questions on mapping rows, and the flow's Open questions list.
// Setup goes through the API.

interface Created {
  id: string;
}
interface Field extends Created {
  path: string;
}
interface FlowOut extends Created {
  nodes: Created[];
}

async function dataset(page: Page, system: string, kind: string, name: string, paths: string[]) {
  const s = await apiCall<Created>(page, "POST", "/systems", { name: unique(system), kind });
  const d = await apiCall<Created>(page, "POST", `/systems/${s.id}/datasets`, { name, kind: "table" });
  for (const path of paths) await apiCall(page, "POST", `/datasets/${d.id}/fields`, { path, data_type: "VARCHAR" });
  const fields = await apiCall<Field[]>(page, "GET", `/datasets/${d.id}/fields`);
  return { id: d.id, field: (path: string) => fields.find((f) => f.path === path)!.id };
}

/** Scenario-4 flow (DB → DB): 3 target fields, 1 of them mapped. */
async function seedFlow(page: Page) {
  const project = await apiCall<Created>(page, "POST", "/projects", { name: unique("Retail") });
  const flow = await apiCall<FlowOut>(page, "POST", `/projects/${project.id}/flows`, { name: "Customers", scenario: 4 });
  const src = await dataset(page, "CRM", "database", "customers", ["id", "email", "fax"]);
  const dst = await dataset(page, "Hub", "database", "dim_customer", ["customer_id", "email", "segment"]);
  const [n1, n2] = flow.nodes.map((n) => n.id) as [string, string];
  await apiCall(page, "PATCH", `/nodes/${n1}`, { dataset_id: src.id });
  await apiCall(page, "PATCH", `/nodes/${n2}`, { dataset_id: dst.id });
  const hopUrl = `/flows/${flow.id}/hops/${n1}/${n2}/mappings`;
  await apiCall(page, "PUT", hopUrl, {
    rows: [{ target_field_id: dst.field("customer_id"), source_field_ids: [src.field("id")] }],
  });
  return { flow, hopUrl, dst };
}

const flag = (page: Page, target: string) => page.getByRole("button", { name: `Open question on ${target}`, exact: true });
const note = (page: Page, target: string) => page.getByRole("textbox", { name: `Note for ${target}`, exact: true });
const askInput = (page: Page) => page.getByRole("textbox", { name: "Ask a question", exact: true });
const askBtn = (page: Page) => page.getByRole("button", { name: "Ask question", exact: true });
const rowQuestions = (page: Page) => page.getByRole("list", { name: "Questions on this row" });
const openList = (page: Page) => page.getByRole("list", { name: "Open questions in this flow" });
// US-2004: open questions are a count badge in the flow header that opens a drawer with the list.
const badge = (page: Page) => page.getByRole("button", { name: /^Open questions \S+$/ });
const drawer = (page: Page) => page.getByRole("dialog", { name: "Open questions" });
async function showQuestions(page: Page) {
  await badge(page).click();
  await expect(drawer(page)).toBeVisible();
}
async function hideQuestions(page: Page) {
  await page.keyboard.press("Escape");
  await expect(drawer(page)).toBeHidden();
}
const gridStatus = (page: Page) => page.getByRole("status").last();
const hop = (page: Page) => page.getByRole("button", { name: /^Hop 1 to 2:/ });

test("US-405/US-2101: questions are recorded on rows, shown in the Open questions list, and kept as history", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { flow } = await seedFlow(page);
  await page.goto(`/flows/${flow.id}`);
  await expect(badge(page)).toHaveAccessibleName("Open questions 0");
  await showQuestions(page);
  await expect(drawer(page).getByText("No open questions.")).toBeVisible();
  await hideQuestions(page);
  await expect(page.getByText("1 of 3 target fields mapped. 33% complete.")).toBeVisible();

  // A mapped row: add a note and ask a real question.
  await editRow(page, "customer_id");
  await note(page, "customer_id").fill("Check with CRM");
  await note(page, "customer_id").press("Enter");
  await expect(gridStatus(page).getByText("Saved the note on customer_id.")).toBeVisible();
  await page.getByRole("tab", { name: /^Questions/ }).click();
  await askBtn(page).click();
  await askInput(page).fill("Is CRM id stable after merges?");
  await askBtn(page).click();
  await expect(rowQuestions(page).getByText("Is CRM id stable after merges?")).toBeVisible();

  // An unmapped row ("where does this come from?"): save a note first, then ask a question.
  await editRow(page, "segment");
  await note(page, "segment").fill("Who owns the segment rules?");
  await note(page, "segment").press("Tab");
  await expect(gridStatus(page).getByText("Saved the note on segment.")).toBeVisible();
  await page.getByRole("tab", { name: /^Questions/ }).click();
  await askBtn(page).click();
  await askInput(page).fill("Which team defines segment codes?");
  await askBtn(page).click();
  await expect(rowQuestions(page).getByText("Which team defines segment codes?")).toBeVisible();
  // US-2104: customer_id has an Open question, so it does not count as mapped until resolved.
  await expect(page.getByText("0 of 3 target fields mapped. 0% complete.")).toBeVisible();
  await expect(hop(page)).toContainText("0 / 3");

  await expect(badge(page)).toHaveAccessibleName("Open questions 2");
  await showQuestions(page);
  const items = openList(page).getByRole("listitem");
  await expect(items).toHaveCount(2);
  await expect(items.nth(0)).toContainText("customer_id");
  await expect(items.nth(0)).toContainText("Is CRM id stable after merges?");
  await expect(items.nth(1)).toContainText("segment");
  await expect(items.nth(1)).toContainText("Which team defines segment codes?");
  await expect(items.nth(1)).toContainText("not mapped yet");
  await hideQuestions(page);

  // The server agrees, and a list entry opens its row in the grid (and closes the drawer).
  await page.reload();
  await expect(badge(page)).toHaveAccessibleName("Open questions 2");
  await editRow(page, "segment");
  await expect(note(page, "segment")).toHaveValue("Who owns the segment rules?");
  await page.getByRole("tab", { name: /^Questions/ }).click();
  await expect(rowQuestions(page).getByText("Which team defines segment codes?")).toBeVisible();
  await expect(hop(page)).toContainText("0 / 3");
  await showQuestions(page);
  await expect(openList(page).getByRole("listitem")).toHaveCount(2);
  await openList(page).getByRole("link", { name: "segment" }).click();
  await expect(drawer(page)).toBeHidden();
  await expect(page).toHaveURL(/[?&]mapping=/);
  await expect(page.locator("tr.is-highlighted")).toContainText("segment");

  // Answered & closed: leaves the open list, kept as history on the row.
  await editRow(page, "segment");
  await page.getByRole("tab", { name: /^Questions/ }).click();
  await rowQuestions(page).getByRole("button", { name: "Answer / Edit" }).click();
  const answerBox = page.getByRole("textbox", { name: "Answer for question: Which team defines segment codes?" });
  await answerBox.fill("Analytics owns the segment taxonomy.");
  await page.getByRole("combobox", { name: "Status for question: Which team defines segment codes?" }).selectOption("closed");
  await rowQuestions(page).getByRole("button", { name: "Save changes" }).click();
  await expect(badge(page)).toHaveAccessibleName("Open questions 1");
  await showQuestions(page);
  await expect(openList(page).getByRole("listitem")).toHaveCount(1);
  await hideQuestions(page);
  await expect(rowQuestions(page).getByText("Which team defines segment codes?")).toBeVisible();
  await expect(rowQuestions(page).locator('[data-status="closed"]')).toHaveCount(1);
  await expect(rowQuestions(page)).toContainText("Answer: Analytics owns the segment taxonomy.");
  await page.getByRole("tab", { name: "Mapping" }).click();
  await expect(note(page, "segment")).toHaveValue("Who owns the segment rules?");

  await settleAnimations(page);
  const scan = await new AxeBuilder({ page }).include("main").analyze();
  expect(scan.violations).toEqual([]);
});

test("US-405: viewers see flags and notes but can't change them", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const { flow, hopUrl, dst } = await seedFlow(page);
  const saved = await apiCall<{ mappings: Array<{ id: string; target_field_id: string }> }>(
    page,
    "PUT",
    hopUrl,
    {
      rows: [{ target_field_id: dst.field("segment"), source_field_ids: [], note: "Ask the CRM team" }],
    },
  );
  const segMapping = saved.mappings.find((m) => m.target_field_id === dst.field("segment"))!;
  await apiCall(page, "POST", `/mappings/${segMapping.id}/questions`, {
    text: "Ask the CRM team",
  });
  const viewer = { username: unique("viewer"), name: "View Only", password: "viewer-password-1", role: "Viewer" as const };
  await createUser(page, viewer);
  await signOut(page);
  await signIn(page, viewer.username, viewer.password);
  await page.goto(`/flows/${flow.id}`);

  await showQuestions(page);
  await expect(openList(page).getByRole("listitem")).toHaveCount(1);
  await hideQuestions(page);
  const row = page.getByRole("row", { name: /segment/ });
  // US-2003: the row marks the question and the note; the side panel shows them in full.
  await expect(row.locator(".row-status")).toContainText("open question");
  await expect(row.locator(".row-status")).toContainText("has a note");
  await editRow(page, "segment");
  const panel = page.getByRole("complementary", { name: "Edit mapping for segment" });
  await expect(panel.getByText("Open question", { exact: true })).toBeVisible();
  await expect(panel.getByText("Ask the CRM team")).toBeVisible();
  await panel.getByRole("tab", { name: /^Questions/ }).click();
  await expect(rowQuestions(page).getByText("Ask the CRM team")).toBeVisible();
  await expect(flag(page, "segment")).toHaveCount(0);
  await expect(note(page, "segment")).toHaveCount(0);
});
