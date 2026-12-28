import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { ADMIN, apiCall, createUser, editRow, seedKeyPages, settleAnimations, signIn, signOut, unique } from "./helpers";

// BUG-234: what testing the app as Editor and Viewer found.

interface Created {
  id: string;
}
interface FlowOut extends Created {
  project_id: string;
  nodes: Created[];
}

const PASSWORD = "editor-viewer-1";
const expectNoAxeViolations = async (page: Page) => {
  await settleAnimations(page);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
};
const panelOf = (page: Page, path: string) => page.getByRole("complementary", { name: `Edit mapping for ${path}`, exact: true });
const rowOf = (page: Page, path: string) => page.locator(`tr[data-path="${path}"]`);
const refuseSaves = (page: Page) =>
  page.route("**/mappings", (route) => route.fulfill({ status: 403, json: { detail: "You can only read this project." } }));

/** Fills the sign-in form that is on screen, so that the address it came from still counts. */
async function signInHere(page: Page) {
  await page.getByLabel("Username").fill(ADMIN.username);
  await page.getByLabel("Password").fill(ADMIN.password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

/** A flow from `customer_id` to `customer.id`, and a second pair of fields. */
async function openFlow(page: Page) {
  const ids = await seedKeyPages(page);
  for (const [dataset, path] of [[ids.datasetId, "email"], [ids.targetDatasetId, "mail"]]) {
    await apiCall(page, "POST", `/datasets/${dataset}/fields`, { path, data_type: "string" });
  }
  await page.goto(`/flows/${ids.flowId}`);
  return ids;
}

async function addPerson(page: Page, projectId: string, role: "editor" | "viewer" | null, account: "Editor" | "Viewer" = "Editor") {
  const username = unique("person");
  await createUser(page, { username, name: "Pat Person", password: PASSWORD, role: account, allProjects: false });
  const { id } = (await apiCall<(Created & { username: string })[]>(page, "GET", "/users")).find((u) => u.username === username)!;
  const member = `/projects/${projectId}/members/${id}`;
  if (role) await apiCall(page, "PUT", member, { role });
  return { username, id, member };
}

const optionsOf = (select: Locator) => select.locator("option").allTextContents();

test.beforeEach(async ({ page }) => signIn(page, ADMIN.username, ADMIN.password));

test("BUG-234: a mapping save that fails keeps what was entered", async ({ page }) => {
  test.slow();
  await openFlow(page);
  await editRow(page, "mail");
  const panel = panelOf(page, "mail");
  const state = panel.locator(".save-state");
  const type = panel.getByLabel("Transformation for mail");
  const rule = panel.getByLabel("Rule for mail");
  const note = panel.getByLabel("Note for mail");
  const source = panel.getByLabel("Source for mail");
  const chips = panel.getByRole("list", { name: "Picked sources of mail" });
  const status = rowOf(page, "mail").locator(".row-status__label");
  const alert = panel.getByRole("alert");
  const undo = panel.getByRole("button", { name: "Undo" });
  const again = panel.getByRole("button", { name: "Try again" });

  // A source, type, rule and note, each refused.
  await refuseSaves(page);
  await source.fill("email");
  await source.press("Enter");
  await expect(alert).toHaveText("Save failed: You can only read this project.");
  await expect(chips).toContainText("email");
  await expect(status).toHaveText("Save failed");
  await expect(page.getByText("0 of 2 target fields mapped")).toBeVisible();
  await rule.fill("trim(email)");
  await type.selectOption("expression");
  await rule.fill("lower(email)");
  await rule.press("Enter");
  await expect(alert).toBeVisible();
  await expect(rule).toHaveValue("lower(email)");
  await expect(type).toHaveValue("expression");
  await note.fill("Ask Ann");
  await note.press("Enter");
  await expect(alert).toBeVisible();
  await expect(note).toHaveValue("Ask Ann");
  await expect(state).toHaveText("Not saved. What you entered is still here.");
  await expectNoAxeViolations(page);

  // It is still there after another row was open, and after another refusal.
  await editRow(page, "customer.id");
  await expect(panelOf(page, "customer.id").getByRole("alert")).toHaveCount(0);
  await editRow(page, "mail");
  await expect(rule).toHaveValue("lower(email)");
  await again.click();
  await expect(alert).toBeVisible();

  // Undo puts the last saved values back; here there are none.
  await undo.click();
  await expect(alert).toHaveCount(0);
  await expect(type).toHaveValue("direct");
  await expect(rule).toHaveValue("");
  await expect(note).toHaveValue("");
  await expect(chips).toHaveCount(0);
  await expect(status).toHaveText("Not mapped");

  // Try again sends all of it.
  await source.fill("email");
  await source.press("Enter");
  await expect(alert).toBeVisible();
  await note.fill("Ask Ann");
  await note.press("Enter");
  await expect(alert).toBeVisible();
  await page.unroute("**/mappings");
  await again.focus();
  await page.keyboard.press("Enter");
  await expect(state).toHaveText("All changes to this row are saved.");
  await expect(panel.getByRole("heading", { name: "Edit mapping for mail" })).toBeFocused();
  await expect(status).toHaveText("Mapped");
  await page.reload();
  await editRow(page, "mail");
  await expect(note).toHaveValue("Ask Ann");
  await expect(chips).toContainText("email");
});

test("BUG-234: a row with a failed save can still be changed", async ({ page }) => {
  test.slow();
  await openFlow(page);
  await editRow(page, "mail");
  const panel = panelOf(page, "mail");
  const alert = panel.getByRole("alert");
  const type = panel.getByLabel("Transformation for mail");
  const rule = panel.getByLabel("Rule for mail");
  const note = panel.getByLabel("Note for mail");
  const chips = panel.getByRole("list", { name: "Picked sources of mail" });

  // The second save goes out before the first one fails: neither is lost.
  let refuse = () => {};
  const refused = new Promise<void>((resolve) => (refuse = resolve));
  const sent: Record<string, unknown>[] = [];
  await page.route("**/mappings", async (route) => {
    sent.push((route.request().postDataJSON() as { rows: Record<string, unknown>[] }).rows[0]!);
    await refused;
    await route.fulfill({ status: 500, json: { detail: "Mappings are down" } });
  });
  await panel.getByLabel("Source for mail").fill("email");
  await page.keyboard.press("Enter");
  await expect.poll(() => sent.length).toBe(1);
  await note.fill("Ask Ann");
  await note.press("Enter");
  await expect.poll(() => sent.length).toBe(2);
  expect(sent[1]).toMatchObject({ note: "Ask Ann", source_field_ids: sent[0]!.source_field_ids });
  refuse();
  await expect(alert).toHaveText("Save failed: Mappings are down");
  await expect(chips).toContainText("email");
  await expect(note).toHaveValue("Ask Ann");

  // A half-done change waits as before; the note that failed stays, and Undo drops both.
  await type.selectOption("concat");
  await expect(panel.getByText("Not saved: a concat mapping needs a rule.")).toBeVisible();
  await expect(alert).toBeVisible();
  await expect(note).toHaveValue("Ask Ann");
  await panel.locator(".dialog__dirty-bar").getByRole("button", { name: "Undo" }).click();
  await expect(alert).toHaveCount(0);
  await expect(type).toHaveValue("direct");
  await expect(note).toHaveValue("");

  // Typing the saved value back leaves nothing to save.
  await panel.getByLabel("Source for mail").fill("email");
  await page.keyboard.press("Enter");
  await expect(alert).toBeVisible();
  await panel.getByRole("button", { name: "Remove email from mail" }).click();
  await expect(alert).toHaveCount(0);

  // A paste that needs a rule first takes the place of what failed.
  await panel.getByLabel("Source for mail").fill("email");
  await page.keyboard.press("Enter");
  await expect(alert).toBeVisible();
  await rowOf(page, "mail").evaluate((el) => {
    const data = new DataTransfer();
    data.setData("text/plain", "email, customer_id");
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect(alert).toHaveCount(0);
  await expect(type).toHaveValue("concat");
  await page.unrouteAll();
  await rule.fill("email + customer_id");
  await rule.press("Enter");
  await expect(panel.locator(".save-state")).toHaveText("All changes to this row are saved.");
});

test("BUG-234: Undo goes back to a save that worked while a later one was on its way", async ({ page }) => {
  await openFlow(page);
  await editRow(page, "mail");
  const panel = panelOf(page, "mail");
  const releases: (() => void)[] = [];
  // Every save waits for its turn; the second one fails.
  await page.route("**/mappings", async (route) => {
    const n = releases.length;
    await new Promise<void>((resolve) => releases.push(resolve));
    await (n === 1 ? route.fulfill({ status: 500, json: { detail: "Mappings are down" } }) : route.continue());
  });
  const chips = panel.getByRole("list", { name: "Picked sources of mail" });
  const note = panel.getByLabel("Note for mail");
  await panel.getByLabel("Source for mail").fill("email");
  await page.keyboard.press("Enter");
  await expect.poll(() => releases.length).toBe(1);
  await note.fill("Ask Ann");
  await note.press("Enter");
  await expect.poll(() => releases.length).toBe(2);
  const answered = page.waitForResponse((r) => r.url().endsWith("/mappings") && r.ok());
  releases[0]!();
  await answered;
  releases[1]!();
  await panel.getByRole("button", { name: "Undo" }).click();
  await expect(note).toHaveValue("");
  await expect(chips).toContainText("email");
  await expect(rowOf(page, "mail").locator(".row-status__label")).toHaveText("Mapped");

  // The other way round: the older save answers last, and must not win.
  await note.fill("First");
  await note.press("Enter");
  await expect.poll(() => releases.length).toBe(3);
  await note.fill("Second");
  await note.press("Enter");
  await expect.poll(() => releases.length).toBe(4);
  releases[3]!();
  await expect(panel.locator(".save-state")).toHaveText("All changes to this row are saved.");
  const late = page.waitForResponse((r) => r.url().endsWith("/mappings"));
  releases[2]!();
  await late;
  await expect(note).toHaveValue("Second");
});

test("BUG-234: name suggestions that fail to save can be applied again", async ({ page }) => {
  const { flowId, datasetId } = await seedKeyPages(page);
  await apiCall(page, "POST", `/datasets/${datasetId}/fields`, { path: "id", data_type: "string" });
  await page.goto(`/flows/${flowId}`);
  const apply = page.getByRole("button", { name: "Apply all 1 suggestions" });
  await refuseSaves(page);
  await apply.click();
  await expect(rowOf(page, "customer.id")).toContainText("Save failed");
  await expect(apply).toBeVisible();
  // Another source was picked on the row: applying must not replace it.
  await editRow(page, "customer.id");
  const panel = panelOf(page, "customer.id");
  await panel.getByRole("button", { name: "Remove id from customer.id" }).click();
  await panel.getByLabel("Source for customer.id").fill("customer_id");
  await page.keyboard.press("Enter");
  await expect(panel.getByRole("alert")).toBeVisible();
  await expect(apply).toHaveCount(0);
  await panel.getByRole("button", { name: "Undo" }).click();
  await panel.getByRole("button", { name: "Close row editor" }).click();
  await page.unroute("**/mappings");
  await apply.click();
  await expect(rowOf(page, "customer.id")).toContainText("Mapped");
});

test("BUG-234: a link opened while signed out is complete after sign-in", async ({ page, context }) => {
  const { flowId, fieldId, targetDatasetId } = await seedKeyPages(page);
  const { nodes } = await apiCall<FlowOut>(page, "GET", `/flows/${flowId}`);
  const target = (await apiCall<(Created & { path: string })[]>(page, "GET", `/datasets/${targetDatasetId}/fields`)).find((f) => f.path === "customer.id")!;
  const hop = await apiCall<{ mappings: Created[] }>(page, "PUT", `/flows/${flowId}/hops/${nodes[0]!.id}/${nodes[1]!.id}/mappings`, {
    rows: [{ target_field_id: target.id, source_field_ids: [fieldId] }],
  });
  await context.clearCookies();
  await page.goto(`/flows/${flowId}?hop=${nodes[1]!.id}&mapping=${hop.mappings[0]!.id}`);
  await signInHere(page);
  await expect(panelOf(page, "customer.id")).toBeVisible();

  await context.clearCookies();
  await page.goto("/questions?status=unresolved");
  await signInHere(page);
  await expect(page.getByRole("combobox", { name: "Status" })).toHaveValue("unresolved");
  await expect(page).toHaveURL(/\/questions\?status=unresolved$/);

  // Someone who signs out leaves no address behind for the next person.
  await signOut(page);
  await signInHere(page);
  await expect(page).toHaveURL(/\/$/);
});

test("BUG-234: only people who can answer a question can own it", async ({ page }) => {
  test.slow();
  const { projectId, flowId, datasetId, fieldId } = await seedKeyPages(page);
  const { nodes } = await apiCall<FlowOut>(page, "GET", `/flows/${flowId}`);
  const editor = await addPerson(page, projectId, "editor");
  const reader = await addPerson(page, projectId, "viewer");
  const viewer = await addPerson(page, projectId, "viewer", "Viewer");
  const outsider = await addPerson(page, projectId, null);
  const ask = (url: string, text: string) => apiCall<Created>(page, "POST", `${url}/questions`, { text, owner_user_id: editor.id });
  await ask(`/flows/${flowId}`, "Flow question?");
  await ask(`/flows/${flowId}/hops/${nodes[0]!.id}/${nodes[1]!.id}`, "Hop question?");

  // Each kind of question offers them, on the Questions page and beside what it is about.
  const drawer = page.getByRole("dialog");
  for (const text of ["Flow question?", "Hop question?"]) {
    await page.goto(`/questions?flow_id=${flowId}&project_id=${projectId}`);
    await page.getByRole("button", { name: new RegExp(`${text.replace("?", "\\?")}$`) }).click();
    const owner = drawer.getByLabel(`Owner for question: ${text}`);
    await expect(owner.locator("option", { hasText: ADMIN.username }).first()).toBeAttached();
    const names = await optionsOf(owner);
    expect(names).toContain("Team / other");
    expect(names.filter((n) => n === editor.username)).toHaveLength(1);
    for (const { username } of [reader, viewer, outsider]) expect(names).not.toContain(username);
  }
  await page.goto(`/flows/${flowId}`);
  await editRow(page, "customer.id");
  const panel = panelOf(page, "customer.id");
  await panel.getByRole("tab", { name: "Questions" }).click();
  await panel.getByRole("button", { name: "Ask question" }).click();
  const newOwner = panel.getByLabel("Question owner user");
  await expect(newOwner.locator("option", { hasText: editor.username })).toBeAttached();
  expect(await optionsOf(newOwner)).not.toContain(outsider.username);
  await page.goto(`/datasets/${datasetId}?field=${fieldId}`);
  await drawer.getByRole("tab", { name: "Questions" }).click();
  await drawer.getByRole("button", { name: "Ask question" }).click();
  await expect(drawer.getByLabel("Question owner user").locator("option", { hasText: editor.username })).toBeAttached();
  expect(await optionsOf(drawer.getByLabel("Question owner user"))).not.toContain(viewer.username);

  // Someone else can still be named by hand, and adding project members offers everyone.
  await page.goto(`/projects/${projectId}`);
  await page.getByRole("button", { name: "Add member" }).click();
  await expect(page.getByRole("dialog").getByLabel("Person").locator("option", { hasText: outsider.username })).toBeAttached();

  // An owner who can no longer answer stays and is marked; the rest can still be saved.
  await apiCall(page, "DELETE", editor.member);
  // Also when the list of people doesn't load.
  await page.route("**/api/questions/owners?*", (route) => route.fulfill({ status: 500, json: { detail: "People are down" } }));
  await page.goto(`/questions?flow_id=${flowId}&project_id=${projectId}`);
  await page.getByRole("button", { name: /Flow question\?$/ }).click();
  await expect(drawer.getByLabel("Owner for question: Flow question?")).toHaveValue(editor.id);
  await page.unrouteAll();
  await page.reload();
  await expect(page.getByRole("cell", { name: `${editor.username} (can't answer)` })).toHaveCount(2);
  await page.getByRole("button", { name: /Flow question\?$/ }).click();
  const owner = drawer.getByLabel("Owner for question: Flow question?");
  const warning = drawer.getByText(`${editor.username} can't answer this question`);
  await expect(warning).toBeVisible();
  await expect(owner).toHaveValue(editor.id);
  await expectNoAxeViolations(page);
  await drawer.getByLabel("Due date for question: Flow question?").fill("2030-01-31");
  await drawer.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Question saved.")).toBeVisible();
  await expect(owner).toHaveValue(editor.id);
  await owner.selectOption({ label: ADMIN.username });
  await expect(warning).toBeHidden();
  await drawer.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("cell", { name: `${editor.username} (can't answer)` })).toHaveCount(1);

  // A reader of the project sees it too.
  await page.keyboard.press("Escape");
  await signOut(page);
  await signIn(page, viewer.username, PASSWORD);
  await page.goto("/questions");
  await page.getByRole("button", { name: /Hop question\?$/ }).click();
  await expect(drawer.getByText(`${editor.username} (can't answer)`)).toBeVisible();
});

test("BUG-234: a shared system says that hidden projects use it", async ({ page }) => {
  test.slow();
  const [mine, hidden] = [unique("Mine"), unique("Hidden")];
  const project = await apiCall<Created>(page, "POST", "/projects", { name: mine });
  const other = await apiCall<Created>(page, "POST", "/projects", { name: hidden });
  const name = unique("Shared");
  const system = await apiCall<Created>(page, "POST", "/systems", { name, kind: "database", project_id: project.id });
  const datasetName = unique("orders");
  const dataset = await apiCall<Created>(page, "POST", `/systems/${system.id}/datasets`, { name: datasetName, kind: "table" });
  const field = await apiCall<Created>(page, "POST", `/datasets/${dataset.id}/fields`, { path: "status", data_type: "INT" });
  const alone = unique("Alone");
  await apiCall(page, "POST", "/systems", { name: alone, kind: "database", project_id: project.id });
  /** One mapping from the field to itself, in a flow of the project. */
  const use = async (projectId: string) => {
    const flow = await apiCall<FlowOut>(page, "POST", `/projects/${projectId}/flows`, { name: `${hidden} ${unique("flow")}`, scenario: 4 });
    const [from, to] = flow.nodes.map((n) => n.id);
    for (const node of [from, to]) await apiCall(page, "PATCH", `/nodes/${node}`, { dataset_id: dataset.id });
    await apiCall(page, "PUT", `/flows/${flow.id}/hops/${from}/${to}/mappings`, { rows: [{ target_field_id: field.id, source_field_ids: [field.id] }] });
  };
  await use(other.id);
  const editor = await addPerson(page, project.id, "editor");
  await signOut(page);
  await signIn(page, editor.username, PASSWORD);

  const shared = "Also used by 1 project you can't see. A change here also changes it there.";
  const drawer = page.getByRole("dialog");
  await page.goto("/systems");
  await page.getByRole("button", { name: `Edit ${alone}` }).click();
  await expect(drawer.getByLabel("Name")).toBeVisible();
  await expect(drawer.getByText("Also used by")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: `Edit ${name}` }).click();
  await expect(drawer.getByText(shared)).toBeVisible();
  await expectNoAxeViolations(page);
  await page.goto(`/systems/${system.id}`);
  await expect(page.getByRole("region", { name: "Projects", exact: true }).getByText(shared)).toBeVisible();
  await page.getByRole("button", { name: `Edit ${datasetName}` }).click();
  await expect(drawer.getByText(shared)).toBeVisible();

  // Used only where they can't see it: never "you can change it without breaking a mapping".
  const only = (noun: string) => `Used by 1 mapping in 1 flow. 1 mapping is in projects you can't see. Ask an admin before you change or delete this ${noun}.`;
  await page.goto(`/datasets/${dataset.id}`);
  await expect(page.getByText(only("dataset"))).toBeVisible();
  await page.getByRole("button", { name: "Edit status" }).click();
  await expect(drawer.getByText(shared)).toBeVisible();
  await drawer.getByRole("tab", { name: "Used in" }).click();
  await expect(drawer.getByText(only("field"))).toBeVisible();
  await expect(drawer.getByRole("table")).toHaveCount(0);
  await expect(page.getByText("without breaking a mapping")).toHaveCount(0);
  await expectNoAxeViolations(page);
  await expect(page.getByText(hidden)).toHaveCount(0);
  await page.keyboard.press("Escape");

  // With a visible use as well, the total is the one that Delete gives.
  await signOut(page);
  await signIn(page, ADMIN.username, ADMIN.password);
  for (const id of [project.id, other.id]) await use(id);
  await signOut(page);
  await signIn(page, editor.username, PASSWORD);
  await page.goto(`/datasets/${dataset.id}?field=${field.id}`);
  await drawer.getByRole("tab", { name: "Used in" }).click();
  await expect(drawer.getByText("Used by 3 mappings in 3 flows. 2 mappings are in projects you can't see.")).toBeVisible();
  await expect(drawer.getByRole("link", { name: /^Open mapping/ }).first()).toBeVisible();
  await page.goto(`/catalogue?q=${datasetName}`);
  await page.getByRole("treeitem", { name: new RegExp(datasetName) }).first().click();
  const inspector = page.getByRole("complementary", { name: "Catalogue item details" });
  await expect(inspector.getByRole("heading", { name: "Used in (3 mappings · 3 flows)" })).toBeVisible();
  await expect(inspector.getByText("2 mappings are in projects you can't see.")).toBeVisible();
});

test("BUG-234: a question keeps its title after a save", async ({ page }) => {
  const { flowId, projectId, datasetId, fieldId, targetDatasetId } = await seedKeyPages(page);
  const { nodes } = await apiCall<FlowOut>(page, "GET", `/flows/${flowId}`);
  const target = (await apiCall<(Created & { path: string })[]>(page, "GET", `/datasets/${targetDatasetId}/fields`)).find((f) => f.path === "customer.id")!;
  const hop = `/flows/${flowId}/hops/${nodes[0]!.id}/${nodes[1]!.id}`;
  const urls = [`/flows/${flowId}`, hop, `${hop}/targets/${target.id}`, `/fields/${fieldId}`, `/datasets/${datasetId}`];
  for (const [i, url] of urls.entries()) await apiCall(page, "POST", `${url}/questions`, { text: `Question ${i}` });
  await page.goto(`/questions?project_id=${projectId}`);
  const drawer = page.getByRole("dialog");
  for (const i of urls.keys()) {
    const button = page.getByRole("button", { name: new RegExp(`Question ${i}$`) });
    const label = await button.textContent();
    await button.click();
    const title = await drawer.getByRole("heading").first().textContent();
    expect(title).toContain(label!);
    const href = await drawer.getByRole("link", { name: /^Open / }).getAttribute("href");
    await drawer.getByLabel(`Status for question: Question ${i}`).selectOption("in_progress");
    await drawer.getByRole("button", { name: "Save changes" }).click();
    await expect(drawer.getByText("In progress", { exact: true }).first()).toBeVisible();
    await expect(drawer.getByRole("heading").first()).toHaveText(title!);
    await expect(drawer.getByRole("link", { name: /^Open / })).toHaveAttribute("href", href!);
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
    await expect(button).toHaveText(label!);
  }
});
