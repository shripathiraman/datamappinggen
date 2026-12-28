import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, addPerson, apiCall, createUser, PERSON_PASSWORD, seedKeyPages, settleAnimations, signIn, signOut, unique } from "./helpers";

// UX #330: what the app tells an Editor and a Viewer about their access.

interface Created {
  id: string;
}

const expectNoAxeViolations = async (page: Page) => {
  for (const colorScheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme });
    // The colours start to fade on the next frame.
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    await settleAnimations(page);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  }
};
const switchTo = async (page: Page, username: string, password = PERSON_PASSWORD) => {
  await signOut(page);
  await signIn(page, username, password);
};
const main = (page: Page) => page.getByRole("main");
const answer = (page: Page, url: string | RegExp, json: unknown, status = 200) => page.route(url, (route) => route.fulfill({ status, json }));

test.beforeEach(async ({ page }) => signIn(page, ADMIN.username, ADMIN.password));

test("#330: a project and its flows show my role, and how to get more", async ({ page }) => {
  test.slow();
  const { projectId, flowId } = await seedKeyPages(page);
  const editor = await addPerson(page, projectId, "editor");
  const reader = await addPerson(page, projectId, "viewer");
  const viewer = await addPerson(page, projectId, "viewer", "Viewer");
  const everything = { username: unique("all"), name: "Al All", password: PERSON_PASSWORD, role: "Viewer" as const };
  await createUser(page, everything);

  const pages = [`/projects/${projectId}`, `/flows/${flowId}`];
  const more = page.getByText("You can only read this project. Its Owner can make you an Editor.");
  const expectRole = async (text: string, canAskForMore = false) => {
    for (const url of pages) {
      await page.goto(url);
      await expect(main(page).getByText(text, { exact: true })).toBeVisible();
      await expect(more).toHaveCount(canAskForMore ? 1 : 0);
    }
  };
  await expectRole("You see this project as an admin");
  await switchTo(page, everything.username);
  await expectRole("You have access to all projects");
  await switchTo(page, editor.username);
  await expectRole("Your role: Editor");
  await switchTo(page, viewer.username);
  await expectRole("Your role: Viewer");
  await switchTo(page, reader.username);
  await expectRole("Your role: Viewer", true);
  for (const url of pages) {
    await page.goto(url);
    await expect(more).toBeVisible();
    await expectNoAxeViolations(page);
  }
});

test("#330: a hidden and a missing record give the same page", async ({ page }) => {
  test.slow();
  const seeded = await seedKeyPages(page);
  const own = await apiCall<Created>(page, "POST", "/projects", { name: unique("Own") });
  const people = [await addPerson(page, own.id, "editor"), await addPerson(page, own.id, "viewer", "Viewer")];
  const nobody = crypto.randomUUID();
  const links = (ids: typeof seeded) => [
    `/projects/${ids.projectId}`,
    `/flows/${ids.flowId}`,
    `/systems/${ids.systemId}`,
    `/datasets/${ids.datasetId}`,
    `/datasets/${ids.datasetId}?field=${ids.fieldId}`,
    `/fields/${ids.fieldId}/lineage`,
    `/fields/${ids.fieldId}/impact`,
    `/lineage?project=${ids.projectId}`,
  ];
  const missing = { projectId: nobody, flowId: nobody, systemId: nobody, datasetId: nobody, targetDatasetId: nobody, fieldId: nobody };
  for (const { username } of people) {
    await switchTo(page, username);
    // The last one is a link that was cut off.
    for (const url of [...links(seeded), ...links(missing), "/projects/123"]) {
      await page.goto(url);
      await expect(page.getByRole("heading", { level: 1, name: "You can't open this page" })).toBeVisible();
      await expect(page).toHaveTitle("Page not found · DataMappingGen");
      await expect(main(page).locator(".page")).toHaveText(
        "You can't open this pageIt doesn't exist, or you don't have access to it. If you need it, ask an Owner of its project or an admin to add you.Back to workspace",
      );
    }
    await expectNoAxeViolations(page);
    await page.getByRole("link", { name: "Back to workspace" }).click();
    await expect(page).toHaveURL("/");
  }

  // Another problem keeps its own message.
  await switchTo(page, ADMIN.username, ADMIN.password);
  await answer(page, /:\d+\/api\/(projects|flows|systems|datasets|fields|lineage|impact)\b/, { detail: "The server is down" }, 500);
  for (const url of links(seeded)) {
    await page.goto(url);
    await expect(main(page).getByRole("alert").first()).toHaveText("The server is down");
    await expect(page.getByRole("heading", { name: "You can't open this page" })).toHaveCount(0);
  }
});

test("#330: a report opens again after one that is missing", async ({ page }) => {
  const { flowId } = await seedKeyPages(page);
  await page.goto(`/flows/${flowId}/impact`);
  await expect(page).toHaveTitle("Impact report: Customer sync · DataMappingGen");
  // Within the app, as a link does.
  await page.evaluate((id) => {
    history.pushState(null, "", `/flows/${id}/impact`);
    dispatchEvent(new PopStateEvent("popstate"));
  }, crypto.randomUUID());
  await expect(page).toHaveTitle("Page not found · DataMappingGen");
  await page.goBack();
  await expect(page.getByRole("heading", { level: 1, name: "Impact report: Customer sync" })).toBeVisible();
  await expect(page).toHaveTitle("Impact report: Customer sync · DataMappingGen");
});

test("#330: without a project, every empty page says how to get one", async ({ page }) => {
  test.slow();
  const project = await apiCall<Created>(page, "POST", "/projects", { name: unique("Empty") });
  const viewer = await addPerson(page, project.id, null, "Viewer");
  const editor = await addPerson(page, project.id, null);
  const lists = ["/", "/projects", "/systems", "/catalogue", "/catalogue?view=list", "/lineage"];

  await switchTo(page, viewer.username);
  for (const url of lists) {
    await page.goto(url);
    await expect(page.getByText("You aren't in a project yet. Ask an Owner or an admin to add you to one.")).toBeVisible();
    await expect(main(page).getByText(/\b(add a system|add one|create)\b/i)).toHaveCount(0);
    await expectNoAxeViolations(page);
  }
  await switchTo(page, editor.username);
  for (const url of lists) {
    await page.goto(url);
    await expect(page.getByText("You aren't in a project yet. Create one, or ask an Owner or an admin to add you to theirs.")).toBeVisible();
  }
  await expectNoAxeViolations(page);

  // Nor can they import mappings.
  await page.goto("/import");
  await page.getByRole("button", { name: "Import mappings" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("You can't change any project")).toBeVisible();
  await expect(dialog.getByRole("combobox")).toHaveCount(0);
  await expectNoAxeViolations(page);
  await dialog.getByRole("link", { name: "Open Projects" }).click();
  await expect(page).toHaveURL("/projects");
});

test("#330: a project without systems or flows says who can add them", async ({ page }) => {
  test.slow();
  const project = await apiCall<Created>(page, "POST", "/projects", { name: unique("Empty") });
  const viewer = await addPerson(page, project.id, "viewer", "Viewer");
  const editor = await addPerson(page, project.id, "editor");
  const add = main(page).getByRole("link", { name: "Add system" });

  await switchTo(page, viewer.username);
  for (const url of ["/systems", "/catalogue"]) {
    await page.goto(url);
    await expect(page.getByText("No systems yet. An Editor needs to add them.")).toBeVisible();
    await expect(add).toHaveCount(0);
  }
  await expectNoAxeViolations(page);
  await page.goto("/");
  await expect(page.getByText("Flows will appear here once an editor creates them.")).toBeVisible();
  await page.goto("/lineage");
  await expect(page.getByText("There are no flows with a dataset yet")).toBeVisible();

  await switchTo(page, editor.username);
  await page.goto("/");
  await expect(page.getByText("Pick a scenario below or create a project")).toBeVisible();
  await page.goto("/catalogue");
  await expect(page.getByText("No systems yet. Add the first application")).toBeVisible();
  await expect(add.last()).toBeVisible();
  await page.getByLabel("Name, path or description").fill("nothing-like-this");
  await expect(page.getByText("Nothing in the catalogue matches.")).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).last().click();
  await expect(page.getByText("No systems yet.")).toBeVisible();

  // The list of projects doesn't load.
  await answer(page, "**/api/projects", { detail: "Projects are down" }, 500);
  await page.goto("/catalogue");
  await expect(main(page).getByRole("alert")).toHaveText("Projects are down");
  await page.unrouteAll();

  // With access to all projects there is none to be added to.
  await switchTo(page, ADMIN.username, ADMIN.password);
  const all = (role: "Editor" | "Viewer") => ({ username: unique("all"), name: "Al All", password: PERSON_PASSWORD, role });
  const [allEditor, allViewer] = [all("Editor"), all("Viewer")];
  for (const person of [allEditor, allViewer]) await createUser(page, person);
  for (const [{ username }, text] of [[allEditor, "Add one for the initiative you're mapping."], [allViewer, "An Editor needs to add one."]] as const) {
    await switchTo(page, username);
    await answer(page, "**/api/projects", []);
    await page.goto("/projects");
    await expect(page.getByText(`No projects yet. ${text}`)).toBeVisible();
    await page.unrouteAll();
  }

  // An admin needs nobody's help.
  await switchTo(page, ADMIN.username, ADMIN.password);
  await answer(page, "**/api/projects", []);
  await answer(page, "**/api/systems", []);
  await page.goto("/projects");
  await expect(page.getByText("No projects yet. Add one for the initiative you're mapping.")).toBeVisible();
  await page.goto("/systems");
  await expect(page.getByText("No systems yet. Add the first application")).toBeVisible();
});

test("#330: the mapping panel of a reader is finished", async ({ page }) => {
  test.slow();
  const { projectId, flowId, fieldId, targetDatasetId } = await seedKeyPages(page);
  const { nodes } = await apiCall<{ nodes: Created[] }>(page, "GET", `/flows/${flowId}`);
  const target = (await apiCall<(Created & { path: string })[]>(page, "GET", `/datasets/${targetDatasetId}/fields`)).find((f) => f.path === "customer.id");
  const save = (note: string | null) =>
    apiCall(page, "PUT", `/flows/${flowId}/hops/${nodes[0]!.id}/${nodes[1]!.id}/mappings`, {
      rows: [{ target_field_id: target!.id, source_field_ids: [fieldId], note }],
    });
  await save(null);
  const readers = [await addPerson(page, projectId, "viewer"), await addPerson(page, projectId, "viewer", "Viewer")];
  const panel = page.getByRole("complementary", { name: /customer\.id$/ });
  const notes = panel.locator(".mapping-panel__group", { hasText: "Notes" });
  for (const { username } of readers) {
    await switchTo(page, username);
    await page.goto(`/flows/${flowId}`);
    await page.locator('tr[data-path="customer.id"]').getByRole("rowheader").click();
    const tag = panel.getByText("Direct", { exact: true });
    await expect(tag).toBeVisible();
    // As wide as its text: the word is about 40 pixels.
    expect((await tag.boundingBox())!.width).toBeLessThan(80);
    await expect(notes).toHaveText("NotesNone");
    await expectNoAxeViolations(page);
  }
  await switchTo(page, ADMIN.username, ADMIN.password);
  await save("Agreed with the team");
  await switchTo(page, readers[0]!.username);
  await page.goto(`/flows/${flowId}`);
  await page.locator('tr[data-path="customer.id"]').getByRole("rowheader").click();
  await expect(notes).toHaveText("NotesAgreed with the team");
});
