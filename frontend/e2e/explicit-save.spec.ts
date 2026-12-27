import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { ADMIN, apiCall, createUser, editRow, seedKeyPages, settleAnimations, signIn, signOut, unique } from "./helpers";

// BUG-233: nothing is saved without a Save click, and what takes effect at once asks first.

interface Created {
  id: string;
}

const PASSWORD = "explicit-save-1";
const expectNoAxeViolations = async (page: Page) => {
  await settleAnimations(page);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
};

/** Every request that changes something, from now on. */
function recordWrites(page: Page) {
  const writes: string[] = [];
  page.on("request", (r) => {
    if (r.method() !== "GET") writes.push(`${r.method()} ${new URL(r.url()).pathname}`);
  });
  return writes;
}

test.beforeEach(async ({ page }) => signIn(page, ADMIN.username, ADMIN.password));

test("BUG-233: a user's project roles wait for one Save, and access changes ask first", async ({ page }) => {
  test.slow();
  const person = unique("careful");
  const names = [unique("Careful-A"), unique("Careful-B")] as const;
  await createUser(page, { username: person, name: "Cara Careful", password: PASSWORD, role: "Editor", allProjects: false });
  const user = (await apiCall<(Created & { username: string })[]>(page, "GET", "/users")).find((u) => u.username === person)!;
  const urls: string[] = [];
  for (const name of names) {
    const project = await apiCall<Created>(page, "POST", "/projects", { name });
    urls.push(`/projects/${project.id}/members/${user.id}`);
    await apiCall(page, "PUT", urls.at(-1)!, { role: "editor" });
  }
  await page.goto("/users");
  await page.getByRole("button", { name: `Manage ${person}` }).click();
  const dialog = page.getByRole("dialog", { name: `Manage ${person}` });
  const [first, second] = names.map((n) => dialog.getByLabel(`Role in ${n}`, { exact: true })) as [Locator, Locator];
  const save = dialog.getByRole("button", { name: "Save roles" });
  const keepEditing = dialog.getByRole("button", { name: "Keep editing" });
  const tab = (name: string) => dialog.getByRole("tab", { name }).click();
  const writes = recordWrites(page);
  const asksFirst = async (button: string, yes: string) => {
    await dialog.getByRole("button", { name: button }).click();
    await expect(dialog.getByRole("button", { name: yes })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    await expectNoAxeViolations(page);
    await page.keyboard.press("Enter");
    await expect(dialog.getByRole("button", { name: button })).toBeFocused();
  };

  // Account tab: the role warns before it is dropped, also from the other tab.
  await dialog.getByRole("radio", { name: /^Admin/ }).check();
  await tab("Projects");
  await page.keyboard.press("Escape");
  await keepEditing.click();
  await tab("Account");
  await dialog.getByRole("radio", { name: /^Editor/ }).check();
  await asksFirst("Deactivate user", "Yes, deactivate");

  // Projects tab: one Save, however many roles are picked. Unsaved ones warn too.
  await tab("Projects");
  await expect(save).toHaveCount(1);
  await expect(save).toBeDisabled();
  await save.click({ force: true });
  await first.selectOption({ label: "Owner" });
  await second.selectOption({ label: "Viewer" });
  await expect(save).toBeEnabled();
  await page.keyboard.press("Escape");
  await keepEditing.click();
  await expect(first).toHaveValue("owner");
  await asksFirst(`Remove from ${names[0]}`, "Yes, remove");
  await asksFirst("Give access to all projects", "Yes, give access");
  expect(writes).toEqual([]);

  // Picked back: nothing to save for that one.
  await second.selectOption({ label: "Editor" });
  await first.selectOption({ label: "Editor" });
  await expect(save).toBeDisabled();
  await first.selectOption({ label: "Owner" });
  await second.selectOption({ label: "Owner" });
  // The first one is refused, and named. The second is saved all the same; Save tries the first again.
  await page.route(`**/api${urls[0]}`, (route) => route.fulfill({ status: 500, json: { detail: "Members are down" } }));
  await save.focus();
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("alert")).toHaveText(`${names[0]}: Members are down`);
  await expect(page.getByText(`Saved the project role of ${person}.`)).toBeVisible();
  await expect(first).toHaveValue("owner");
  await save.press("Enter");
  await expect(page.getByText(`Saved the project role of ${person}.`)).toHaveCount(0);
  await page.unrouteAll();
  await save.press("Enter");
  await expect(page.getByText(`Saved the project role of ${person}.`)).toBeVisible();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await expect(save).toBeDisabled();
  await expect(save).toBeFocused();
  expect(writes).toEqual([urls[0], urls[1], urls[0], urls[0]].map((u) => `PUT /api${u}`));
  await first.selectOption({ label: "Editor" });
  await second.selectOption({ label: "Editor" });
  await save.click();
  await expect(page.getByText(`Saved 2 project roles of ${person}.`)).toBeVisible();

  // While they are being saved, the drawer stays: they can't be dropped any more. A saved role shows at once.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(`**/api${urls[1]}`, async (route) => {
    await held;
    await route.continue();
  });
  await first.selectOption({ label: "Viewer" });
  await second.selectOption({ label: "Viewer" });
  await save.click();
  await expect.poll(() => writes.length).toBe(8);
  await page.keyboard.press("Escape");
  await dialog.getByRole("button", { name: /^(Next|Previous) record$/ }).and(page.locator(":enabled")).first().click();
  await dialog.evaluate((d: HTMLDialogElement) => d.requestClose()); // the back gesture
  await expect(dialog.getByRole("button", { name: /^Discard/ })).toHaveCount(0);
  await expect(first).toHaveValue("viewer");
  release();
  await expect(page.getByText(`Saved 2 project roles of ${person}.`)).toBeVisible();
  await page.unrouteAll();

  // Picked, then the account becomes a Viewer: the pick is gone, also when it is an Editor again.
  await second.selectOption({ label: "Owner" });
  await dialog.evaluate((d: HTMLDialogElement) => d.requestClose());
  await keepEditing.click();
  for (const account of ["Viewer", "Editor"]) {
    await tab("Account");
    await dialog.getByRole("radio", { name: new RegExp(`^${account}`) }).check();
    await dialog.getByRole("button", { name: "Save role", exact: true }).click();
    await expect(dialog.getByRole("button", { name: "Save role", exact: true })).toBeDisabled();
    await tab("Projects");
    if (account === "Viewer") await expect(dialog.getByText("(Viewer account)")).toHaveCount(2);
  }
  await expect(second).toHaveValue("viewer");
  await expect(save).toBeDisabled();

  // A role picked for a project that they are then removed from is dropped with it.
  await first.selectOption({ label: "Owner" });
  await dialog.getByRole("button", { name: `Remove from ${names[0]}` }).click();
  await dialog.getByRole("button", { name: "Yes, remove" }).click();
  await expect(first).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("BUG-233: Escape clears a search in a drawer before it closes the drawer", async ({ page }) => {
  const { flowId } = await seedKeyPages(page);
  await page.goto(`/flows/${flowId}`);
  await page.getByRole("button", { name: "Add node" }).first().click();
  const drawer = page.getByRole("dialog");
  const search = drawer.getByRole("searchbox");
  await search.fill("cust");
  await search.press("Escape");
  await expect(search).toHaveValue("");
  await search.press("Escape");
  await expect(drawer).toBeHidden();
});

test("BUG-233: the last Owner hands over and steps down with one Save", async ({ page }) => {
  const [owner, helper, third] = [unique("a-owner"), unique("b-helper"), unique("c-third")];
  for (const username of [owner, helper, third]) await createUser(page, { username, name: username, password: PASSWORD, role: "Editor", allProjects: false });
  const users = await apiCall<(Created & { username: string })[]>(page, "GET", "/users");
  const idOf = (name: string) => users.find((u) => u.username === name)!.id;
  await signOut(page);
  await signIn(page, owner, PASSWORD);
  const project = await apiCall<Created>(page, "POST", "/projects", { name: unique("Handover") });
  for (const name of [helper, third]) await apiCall(page, "PUT", `/projects/${project.id}/members/${idOf(name)}`, { role: "editor" });
  await page.goto(`/projects/${project.id}`);
  const members = page.getByRole("region", { name: "Members" });
  const writes = recordWrites(page);
  // Saved top to bottom this would be refused: the project would be without an Owner for a moment.
  await members.getByLabel(`Role of ${owner}`).selectOption({ label: "Editor" });
  await members.getByLabel(`Role of ${helper}`).selectOption({ label: "Owner" });
  await members.getByLabel(`Role of ${third}`).selectOption({ label: "Viewer" });
  const save = members.getByRole("button", { name: "Save roles" });

  // One is refused: my own role waits, as I couldn't try the refused one again.
  const urlOf = (name: string) => `/api/projects/${project.id}/members/${idOf(name)}`;
  await page.route(`**${urlOf(helper)}`, (route) => route.fulfill({ status: 500, json: { detail: "Members are down" } }));
  await save.click();
  await expect(members.getByRole("alert")).toHaveText(`${helper}: Members are down ${owner}: Not changed, because another role wasn't saved.`);
  await expect(members.getByRole("status")).toHaveText("Saved the role.");
  await page.unrouteAll();
  await save.click();
  await expect(members.getByRole("status")).toHaveText("Saved 2 roles.");
  await expect(members.getByRole("combobox")).toHaveCount(0);
  expect(writes).toEqual([helper, third, helper, owner].map((n) => `PUT ${urlOf(n)}`));
});

test("BUG-233: a question beside a field is saved as a whole, or not at all", async ({ page }) => {
  const { datasetId, fieldId } = await seedKeyPages(page);
  await apiCall(page, "POST", `/fields/${fieldId}/questions`, { text: "Who owns this?", owner_text: "Data Team" });
  await apiCall(page, "POST", `/fields/${fieldId}/questions`, { text: "Is it unique?" });
  await page.goto(`/datasets/${datasetId}?field=${fieldId}`);
  const drawer = page.getByRole("dialog");
  await drawer.getByRole("tab", { name: "Questions" }).click();
  const list = drawer.getByRole("list", { name: "Questions on this row" }).getByRole("listitem").filter({ hasText: "Who owns this?" });
  const edit = list.getByRole("button", { name: "Answer / Edit" });
  const status = list.getByLabel("Status for question: Who owns this?");
  const due = list.getByLabel("Due date for question: Who owns this?");
  const writes = recordWrites(page);

  // Opening the form changes nothing, so closing the drawer asks nothing.
  await edit.click();
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();

  await page.goto(`/datasets/${datasetId}?field=${fieldId}`);
  await drawer.getByRole("tab", { name: "Questions" }).click();
  await edit.click();
  await due.fill("2030-01-31");
  await status.selectOption("In progress");
  await page.keyboard.press("Escape");
  await drawer.getByRole("button", { name: "Keep editing" }).click();
  await list.getByRole("button", { name: "Cancel" }).click();
  await edit.click();
  await expect(due).toHaveValue("");
  await expect(status).toHaveValue("open");
  expect(writes).toEqual([]);

  // A refused save keeps what was typed; the next one saves everything in one go.
  await due.fill("2030-01-31");
  await status.selectOption("In progress");
  await list.getByLabel("Owner for question: Who owns this?").selectOption({ label: ADMIN.username });
  await page.route("**/api/questions/*", (route) => route.fulfill({ status: 500, json: { detail: "Questions are down" } }));
  await list.getByRole("button", { name: "Save changes" }).click();
  await expect(list.getByRole("alert")).toHaveText("Questions are down");
  await expect(due).toHaveValue("2030-01-31");
  await page.unrouteAll();
  await expectNoAxeViolations(page);
  const sent = page.waitForRequest((r) => r.method() === "PATCH");
  await list.getByRole("button", { name: "Save changes" }).click();
  // Only what was changed goes along: the untouched answer stays out.
  expect(Object.keys((await sent).postDataJSON() as object).sort()).toEqual(["due_date", "owner_text", "owner_user_id", "status"]);
  await expect(edit).toBeFocused();
  await expect(list).toContainText("In progress");
  await expect(list).toContainText(`Owner: ${ADMIN.username}`);
  await expect(list).toContainText("Due: 2030-01-31");
  expect(writes).toHaveLength(2);

  // An answer that comes with a status keeps that status; on its own it answers the question.
  const answer = list.getByLabel("Answer for question: Who owns this?");
  await edit.click();
  await answer.fill("Asked Finance");
  await status.selectOption("Deferred");
  await list.getByRole("button", { name: "Save changes" }).click();
  await expect(list).toContainText("Answer: Asked Finance");
  await expect(list).toContainText("Deferred");
  await edit.click();
  await answer.fill("");
  await due.fill("");
  await list.getByLabel("Owner for question: Who owns this?").selectOption({ label: "Team / other" });
  await list.getByRole("button", { name: "Save changes" }).click();
  await expect(list).toContainText("Owner: Unassigned");
  await expect(list).not.toContainText("Due:");
  await edit.click();
  await list.getByLabel("Owner team or person (optional)").fill("Finance");
  await answer.fill("Finance does");
  await list.getByRole("button", { name: "Save changes" }).click();
  await expect(list).toContainText("Owner: Finance");
  await expect(list).toHaveAttribute("data-status", "answered");
  await expect(drawer.getByText("Is it unique?")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
});

test("BUG-233: an unsaved question in the row panel is not dropped without asking", async ({ page }) => {
  const { flowId, targetDatasetId } = await seedKeyPages(page);
  const { nodes } = await apiCall<{ nodes: Created[] }>(page, "GET", `/flows/${flowId}`);
  const fields = await apiCall<(Created & { path: string })[]>(page, "GET", `/datasets/${targetDatasetId}/fields`);
  const target = fields.find((f) => f.path === "customer.id")!;
  await apiCall(page, "POST", `/flows/${flowId}/hops/${nodes[0]!.id}/${nodes[1]!.id}/targets/${target.id}/questions`, { text: "Which id?" });
  await page.goto(`/flows/${flowId}`);
  await editRow(page, "customer.id");
  const panel = page.getByRole("complementary", { name: "Edit mapping for customer.id" });
  await panel.getByRole("tab", { name: /^Questions/ }).click();
  await panel.getByRole("button", { name: "Answer / Edit" }).click();
  const due = panel.getByLabel("Due date for question: Which id?");
  await due.fill("2030-01-31");

  // Escape on the grid row, the pager and the close button all ask.
  await panel.getByRole("button", { name: "Close row editor" }).click();
  await expect(panel.getByRole("alert")).toContainText("You have unsaved changes.");
  await expect(panel.getByRole("button", { name: "Keep editing" })).toBeFocused();
  await expectNoAxeViolations(page);
  await page.keyboard.press("Enter");
  await expect(due).toHaveValue("2030-01-31");
  await page.locator('tr[data-path="customer.id"]').press("Escape");
  await panel.getByRole("button", { name: "Keep editing" }).click();
  await panel.getByRole("button", { name: "Previous record" }).click();
  await panel.getByRole("button", { name: "Discard & continue" }).click();
  const previous = page.getByRole("complementary", { name: "Edit mapping for customer", exact: true });
  await expect(previous).toBeVisible();
  // The arrow keys ask too, and go on after Discard.
  await page.locator('tr[data-path="customer"]').press("ArrowDown");
  await panel.getByRole("tab", { name: /^Questions/ }).click();
  await panel.getByRole("button", { name: "Answer / Edit" }).click();
  await due.fill("2030-01-31");
  await page.locator('tr[data-path="customer.id"]').press("ArrowUp");
  await panel.getByRole("button", { name: "Discard & continue" }).click();
  await expect(page.locator('tr[data-path="customer"]')).toBeFocused();
  // Nothing unsaved: moving on asks nothing.
  await previous.getByRole("button", { name: "Next record" }).click();
  await expect(panel).toBeVisible();
  await panel.getByRole("button", { name: "Close row editor" }).click();
  await expect(panel).toBeHidden();
});

test("BUG-233: the row panel says whether the mapping row is saved", async ({ page }) => {
  const { flowId, targetDatasetId } = await seedKeyPages(page);
  const [field] = await apiCall<(Created & { path: string })[]>(page, "GET", `/datasets/${targetDatasetId}/fields`);
  const path = field!.path;
  await page.goto(`/flows/${flowId}`);
  await editRow(page, path);
  const panel = page.getByRole("complementary", { name: `Edit mapping for ${path}` });
  const state = panel.locator(".save-state");
  const note = panel.getByLabel(`Note for ${path}`);
  const rule = panel.getByLabel(`Rule for ${path}`);
  await expect(state).toHaveText("Changes to this row are saved as you make them.");

  // A note: typed, dropped with Escape, then saved.
  await note.fill("Check");
  await expect(state).toHaveText("Not saved yet. Press Enter or leave the box to save.");
  await expectNoAxeViolations(page);
  await note.press("Escape");
  await expect(state).toHaveText("Changes to this row are saved as you make them.");
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/mappings", async (route) => {
    await held;
    await route.continue();
  });
  await note.fill("Check");
  await note.press("Enter");
  await expect(state).toHaveText("Saving…");
  release();
  await expect(state).toHaveText("All changes to this row are saved.");
  await expectNoAxeViolations(page);
  await page.unrouteAll();

  // A constant without its value waits; typing it and Undo or Escape drop it again.
  await panel.getByLabel(`Transformation for ${path}`).selectOption("constant");
  await expect(state).toHaveText("Not saved yet. The row isn't complete.");
  await rule.fill("X");
  await expect(state).toHaveText("Not saved yet. Press Enter or leave the box to save.");
  await rule.press("Escape");
  await expect(state).toHaveText("Not saved yet. The row isn't complete.");
  await rule.fill("X");
  await panel.getByRole("button", { name: "Undo" }).click();
  await expect(state).toHaveText("All changes to this row are saved.");

  // Refused: the row goes back, and says so.
  let refuse = () => {};
  const refused = new Promise<void>((resolve) => (refuse = resolve));
  await page.route("**/mappings", async (route) => {
    await refused;
    await route.fulfill({ status: 500, json: { detail: "Mappings are down" } });
  });
  await note.fill("Other");
  await note.press("Enter");
  await note.pressSequentially(" and more");
  await expect(state).toHaveText("Not saved yet. Press Enter or leave the box to save.");
  refuse();
  await expect(state).toHaveText("Save failed. The row is back to how it was.");
  await expect(note).toHaveValue("Check");
});

test("BUG-233: removing a connection asks once, with or without mappings", async ({ page }) => {
  const { flowId, targetDatasetId, fieldId } = await seedKeyPages(page);
  const { nodes } = await apiCall<{ nodes: Created[] }>(page, "GET", `/flows/${flowId}`);
  const target = (await apiCall<(Created & { path: string })[]>(page, "GET", `/datasets/${targetDatasetId}/fields`)).find((f) => f.path === "customer.id")!;
  const mappings = `/flows/${flowId}/hops/${nodes[0]!.id}/${nodes[1]!.id}/mappings`;
  const dialog = page.getByRole("dialog", { name: "Node 1" });
  const remove = dialog.getByRole("button", { name: /^Remove connection with 2\./ });

  // Mapped: straight to the list of what goes with it.
  await apiCall(page, "PUT", mappings, { rows: [{ target_field_id: target.id, source_field_ids: [fieldId] }] });
  await page.goto(`/flows/${flowId}`);
  await page.getByRole("button", { name: "Edit node 1" }).click();
  await remove.click();
  await expect(dialog.getByRole("button", { name: "Yes, delete 1 mapping" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Yes, remove" })).toHaveCount(0);

  // Nothing mapped: a short question, and Cancel keeps the connection.
  await apiCall(page, "PUT", mappings, { rows: [{ target_field_id: target.id, source_field_ids: [] }] });
  await page.goto(`/flows/${flowId}`);
  await page.getByRole("button", { name: "Edit node 1" }).click();
  await remove.click();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(remove).toBeFocused();
  await page.keyboard.press("Escape");

  // From the other end, on a flow that comes without its counts.
  await page.route(`**/api/flows/${flowId}`, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...((await response.json()) as object), hops: [] } });
  });
  await page.goto(`/flows/${flowId}`);
  await page.getByRole("button", { name: "Edit node 2" }).click();
  const other = page.getByRole("dialog", { name: "Node 2" });
  await other.getByRole("button", { name: /^Remove connection with 1\./ }).click();
  await other.getByRole("button", { name: "Yes, remove" }).click();
  await expect(other.getByText("Nothing yet. This node starts the flow.")).toBeVisible();
});
