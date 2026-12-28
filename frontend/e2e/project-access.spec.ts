import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, addMember, addProject, apiCall, changeMemberRole, createUser, editMember, settleAnimations, signIn, signOut, unique } from "./helpers";

const PASSWORD = "member-password-1";

interface Created {
  id: string;
}

/** Answers a GET with a server message until it is unrouted. */
const refuse = (page: Page, url: string, detail: string) => page.route(url, (route) => route.fulfill({ status: 500, json: { detail } }));

const members = (page: Page) => page.getByRole("region", { name: "Members" });
const systemProjects = (page: Page) => page.getByRole("region", { name: "Projects", exact: true });

test.beforeEach(async ({ page }) => signIn(page, ADMIN.username, ADMIN.password));

test("US-903: people see only their own projects and systems, by role", async ({ page }) => {
  test.slow();
  const person = unique("member");
  const [mine, hidden] = [unique("Mine"), unique("Hidden")];
  const [mySystem, hiddenSystem] = [unique("MySys"), unique("HiddenSys")];
  await createUser(page, { username: person, name: "Mia Member", password: PASSWORD, role: "Editor", allProjects: false });
  const project = await apiCall<Created>(page, "POST", "/projects", { name: mine });
  const other = await apiCall<Created>(page, "POST", "/projects", { name: hidden });
  await apiCall(page, "POST", "/systems", { name: mySystem, kind: "database", project_id: project.id });
  const secret = await apiCall<Created>(page, "POST", "/systems", { name: hiddenSystem, kind: "database", project_id: other.id });

  // The admin adds them as a Viewer of one project.
  await page.goto(`/projects/${project.id}`);
  await addMember(page, person, "Viewer");
  await expect(members(page).getByRole("status")).toHaveText(`${person} is now Viewer of this project.`);
  await settleAnimations(page);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await signOut(page);

  await signIn(page, person, PASSWORD);
  await page.goto("/projects");
  await expect(page.getByRole("button", { name: `View ${mine}` })).toBeVisible();
  await expect(page.getByText(hidden)).toHaveCount(0);
  await page.goto("/systems");
  await expect(page.getByRole("button", { name: `View ${mySystem}` })).toBeVisible();
  await expect(page.getByText(hiddenSystem)).toHaveCount(0);
  await page.goto(`/systems/${secret.id}`);
  await expect(page.getByRole("alert")).toContainText("you don't have access to it");
  // A Viewer reads who is in the project, and changes nothing.
  await page.goto(`/projects/${project.id}`);
  await expect(members(page).getByRole("row", { name: new RegExp(`Mia Member ${person} Viewer`) })).toBeVisible();
  await expect(members(page).getByRole("button")).toHaveCount(0);
  await expect(members(page).getByRole("combobox")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^(New flow|New rule|Add member)$/ })).toHaveCount(0);
  // Nothing they may add a system to yet.
  await page.goto("/systems");
  await page.getByRole("button", { name: "Add system" }).click();
  await expect(page.getByRole("dialog", { name: "Add system" })).toContainText("A system belongs to a project.");
  await page.getByRole("button", { name: "Close" }).click();
  await signOut(page);

  // As an Editor they can add flows and systems.
  await signIn(page, ADMIN.username, ADMIN.password);
  await page.goto(`/projects/${project.id}`);
  await changeMemberRole(page, person, "Editor");
  await expect(members(page).getByRole("status")).toHaveText(`${person} is now Editor of this project.`);
  await signOut(page);
  await signIn(page, person, PASSWORD);
  await page.goto(`/projects/${project.id}`);
  await expect(page.getByRole("button", { name: "New flow" }).first()).toBeVisible();
  await page.goto("/systems");
  await page.getByRole("button", { name: "Add system" }).click();
  const dialog = page.getByRole("dialog", { name: "Add system" });
  const added = unique("Added");
  // The only project they can change is already chosen.
  await expect(dialog.getByLabel("Project")).toHaveValue(project.id);
  await dialog.getByLabel("Name").fill(added);
  await dialog.getByRole("button", { name: "Add system" }).click();
  await page.getByRole("link", { name: added }).click();
  await expect(systemProjects(page).getByRole("link", { name: mine })).toBeVisible();
  await expect(systemProjects(page).getByRole("button")).toHaveCount(0);
});

test("US-903: an Owner manages the members, and can't leave the project without one", async ({ page }) => {
  test.slow();
  const [owner, helper] = [unique("owner"), unique("helper")];
  await createUser(page, { username: owner, name: "Olu Owner", password: PASSWORD, role: "Editor", allProjects: false });
  await createUser(page, { username: helper, name: "Hal Helper", password: PASSWORD, role: "Editor", allProjects: false });
  await signOut(page);
  await signIn(page, owner, PASSWORD);
  const name = unique("Owned");
  await addProject(page, { name });

  // Refused: the drawer stays open and says why. Closing asks, as the role isn't saved.
  await changeMemberRole(page, owner, "Viewer");
  let drawer = page.getByRole("dialog", { name: `Edit ${owner}` });
  await expect(drawer.getByRole("alert")).toContainText("Owner");
  await expect(drawer.getByRole("link")).toHaveCount(0); // the Users page is for admins
  await page.keyboard.press("Escape");
  await drawer.getByRole("button", { name: "Discard changes" }).click();
  await expect(members(page).getByRole("row", { name: new RegExp(owner) })).toContainText("Owner");

  await addMember(page, helper);
  drawer = await editMember(page, helper);
  await expect(drawer.getByRole("alert")).toHaveCount(0);
  await expect(drawer.getByLabel("Role in this project")).toHaveValue("editor");
  await expect(drawer.getByRole("button", { name: "Save role" })).toBeDisabled(); // nothing changed yet
  await settleAnimations(page);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await drawer.getByRole("button", { name: "Remove from project" }).click();
  await drawer.getByRole("button", { name: "Yes, remove" }).click();
  await expect(drawer).toBeHidden();
  await expect(members(page).getByRole("status")).toHaveText(`Removed ${helper} from this project.`);

  // Handing over: once someone else owns it, stepping down takes the buttons away at once.
  await addMember(page, helper, "Owner");
  await changeMemberRole(page, owner, "Viewer");
  await expect(members(page).getByRole("button")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Add member" })).toHaveCount(0);
  await signOut(page);

  // The new Owner may remove themselves only when another Owner is left.
  await signIn(page, helper, PASSWORD);
  await page.goto("/projects");
  await page.getByRole("link", { name, exact: true }).click();
  await changeMemberRole(page, owner, "Owner");
  await expect(members(page).getByRole("status")).toHaveText(`${owner} is now Owner of this project.`);
  drawer = await editMember(page, helper);
  await drawer.getByRole("button", { name: "Remove from project" }).click();
  await drawer.getByRole("button", { name: "Yes, remove" }).click();
  await expect(page).toHaveURL(/\/projects$/);
  await expect(page.getByText(name)).toHaveCount(0);
});

test("US-903: an admin shares a system with a project, and stops", async ({ page }) => {
  const [first, second, system] = [unique("First"), unique("Second"), unique("Shared")];
  const a = await apiCall<Created>(page, "POST", "/projects", { name: first });
  await apiCall(page, "POST", "/projects", { name: second });

  await page.goto("/systems");
  await page.getByRole("button", { name: "Add system" }).click();
  const dialog = page.getByRole("dialog", { name: "Add system" });
  await dialog.getByLabel("Name").fill(system);
  await dialog.getByRole("button", { name: "Add system" }).click();
  await page.getByRole("link", { name: system }).click();
  await expect(systemProjects(page)).toContainText("Only admins and people with access to all projects see this system.");

  for (const name of [first, second]) {
    await systemProjects(page).getByLabel("Share with a project").selectOption({ label: name });
    await systemProjects(page).getByRole("button", { name: "Share", exact: true }).click();
    await expect(systemProjects(page).getByRole("status")).toHaveText(`Shared with ${name}.`);
  }
  await settleAnimations(page);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await systemProjects(page).getByRole("button", { name: `Stop sharing with ${second}` }).click();
  await systemProjects(page).getByRole("button", { name: "Yes, stop sharing" }).click();
  await expect(systemProjects(page).getByRole("status")).toHaveText(`No longer shared with ${second}.`);

  // A project that uses the system keeps it.
  const systemId = page.url().split("/").pop();
  const dataset = await apiCall<Created>(page, "POST", `/systems/${systemId}/datasets`, { name: "orders", kind: "table" });
  const flow = await apiCall<Created & { nodes: Created[] }>(page, "POST", `/projects/${a.id}/flows`, { name: "Nightly", scenario: 4 });
  await apiCall(page, "PATCH", `/nodes/${flow.nodes[0]!.id}`, { dataset_id: dataset.id });
  await systemProjects(page).getByRole("button", { name: `Stop sharing with ${first}` }).click();
  await systemProjects(page).getByRole("button", { name: "Yes, stop sharing" }).click();
  await expect(systemProjects(page).getByRole("alert")).toBeVisible();
  await expect(systemProjects(page).getByRole("link", { name: first })).toBeVisible();
});

test('US-903: an admin gives and takes away "All projects"', async ({ page }) => {
  const person = unique("wide");
  await createUser(page, { username: person, name: "Wil Wide", password: PASSWORD, role: "Viewer", allProjects: false });
  await page.getByRole("button", { name: `Manage ${person}` }).click();
  const dialog = page.getByRole("dialog", { name: `Manage ${person}` });
  await dialog.getByRole("tab", { name: "Projects" }).click();
  await expect(dialog).toContainText("Sees only the projects that they are a member of.");
  await dialog.getByRole("button", { name: "Give access to all projects" }).click();
  await dialog.getByRole("button", { name: "Yes, give access" }).click();
  await expect(dialog).toContainText("Sees every project, new ones too.");
  await dialog.getByRole("button", { name: "Limit to their own projects" }).click();
  await dialog.getByRole("button", { name: "Yes, limit access" }).click();
  await expect(dialog).toContainText("Sees only the projects that they are a member of.");
  await page.goto("/users");
  await page.getByRole("button", { name: `Manage ${ADMIN.username}` }).click();
  await page.getByRole("tab", { name: "Projects" }).click();
  await expect(page.getByRole("dialog")).toContainText("Admins see every project.");
});

test("US-906: an admin sees and corrects someone's projects on the Users page", async ({ page }) => {
  const person = unique("scoped");
  const [first, second] = [unique("Alpha with a much longer name"), unique("Beta")];
  await createUser(page, { username: person, name: "Sam Scoped", password: PASSWORD, role: "Editor", allProjects: false });
  await createUser(page, { username: `${person}-2`, name: "Nia Next", password: PASSWORD, role: "Editor", allProjects: false }); // next in the list
  await apiCall(page, "POST", "/projects", { name: first });
  const beta = await apiCall<Created>(page, "POST", "/projects", { name: second });
  await page.goto("/users");
  const row = page.getByRole("row").filter({ has: page.getByRole("button", { name: `Manage ${person}`, exact: true }) });
  const cell = row.getByRole("cell").nth(3);
  await expect(cell).toHaveText("0");
  await expect(page.getByRole("row").filter({ has: page.getByRole("button", { name: `Manage ${ADMIN.username}` }) }).getByRole("cell").nth(3)).toHaveText("All projects");

  await page.getByRole("button", { name: `Manage ${person}`, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: `Manage ${person}`, exact: true });
  await dialog.getByRole("tab", { name: "Projects" }).click();
  const save = dialog.getByRole("button", { name: "Save", exact: true });
  await dialog.getByLabel("Add to a project").selectOption({ label: second });
  await save.click();
  await expect(dialog.getByLabel(`Role in ${second}`)).toHaveValue("editor");
  // A changed role and a new project go in one Save.
  await dialog.getByLabel(`Role in ${second}`).selectOption({ label: "Owner" });
  await dialog.getByLabel("Add to a project").selectOption({ label: first });
  await save.click();
  await expect(page.getByText(`Saved 2 project roles of ${person}.`)).toBeVisible();
  await expect(dialog.getByLabel(`Role in ${first}`)).toHaveValue("editor");
  await expect(dialog.getByLabel("Add to a project")).toHaveValue("");
  await expect(dialog.getByRole("list", { name: `Projects of ${person}` }).getByRole("link")).toHaveText([first, second]);
  // The roles line up under each other, whatever the length of the project's name.
  const boxes = await Promise.all([first, second].map((n) => dialog.getByLabel(`Role in ${n}`).boundingBox()));
  expect(boxes[0]!.x).toBe(boxes[1]!.x);
  await settleAnimations(page);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await dialog.getByRole("button", { name: `Remove from ${first}` }).click();
  await dialog.getByRole("button", { name: "Yes, remove" }).click();
  await expect(dialog.getByLabel(`Role in ${first}`)).toHaveCount(0);
  // Added and removed again: it isn't chosen by itself.
  await expect(dialog.getByLabel("Add to a project")).toHaveValue("");
  await expect(save).toBeDisabled();
  // A choice that wasn't added doesn't move to the next person.
  await dialog.getByLabel("Add to a project").selectOption({ label: first });
  await dialog.getByLabel("Role in it").selectOption({ label: "Owner" });
  await page.getByRole("button", { name: "Next record" }).click();
  await dialog.getByRole("button", { name: "Discard & continue" }).click();
  const next = page.getByRole("dialog");
  await expect(next).toHaveAccessibleName(`Manage ${person}-2`);
  await next.getByRole("tab", { name: "Projects" }).click();
  await expect(next.getByLabel("Add to a project")).toHaveValue("");
  await expect(next.getByLabel("Role in it")).toHaveValue("editor");
  await page.getByRole("button", { name: "Previous record" }).click();
  // Everything is saved already, so closing asks nothing.
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(cell).toHaveText("1");
  const saved = await apiCall<{ username: string; role: string }[]>(page, "GET", `/projects/${beta.id}/members`);
  expect(saved.find((m) => m.username === person)?.role).toBe("owner");

  await refuse(page, "**/api/projects", "Projects are down");
  await page.getByRole("button", { name: `Manage ${person}`, exact: true }).click();
  await dialog.getByRole("tab", { name: "Projects" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Projects are down");
  await dialog.getByRole("link", { name: second }).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${beta.id}$`));
});

test("BUG-232: a Viewer account can only be a Viewer of a project", async ({ page }) => {
  test.slow();
  const [viewer, editor] = [unique("reader"), unique("writer")];
  const [first, second] = [unique("First"), unique("Second")];
  await createUser(page, { username: viewer, name: "Rea Reader", password: PASSWORD, role: "Viewer", allProjects: false });
  await createUser(page, { username: editor, name: "Wes Writer", password: PASSWORD, role: "Editor", allProjects: false });
  const project = await apiCall<Created>(page, "POST", "/projects", { name: first });
  await apiCall(page, "POST", "/projects", { name: second });

  // The project page: the choice of roles follows the person.
  await page.goto(`/projects/${project.id}`);
  await page.getByRole("button", { name: "Add member" }).click();
  const drawer = page.getByRole("dialog", { name: "Add member" });
  const role = drawer.getByLabel("Role in this project");
  await expect(role).toHaveValue("editor");
  await drawer.getByLabel("Person").selectOption({ label: viewer });
  await expect(role.getByRole("option")).toHaveText(["Viewer"]);
  await expect(role).toHaveAccessibleDescription("This is a Viewer account, so it can only be a Viewer of a project.");
  await drawer.getByLabel("Person").selectOption({ label: editor });
  await expect(role.getByRole("option")).toHaveText(["Viewer", "Editor", "Owner"]);
  await expect(role).toHaveValue("editor");
  await settleAnimations(page);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await drawer.getByLabel("Person").selectOption({ label: viewer });
  await drawer.getByRole("button", { name: "Add member" }).click();
  await expect(members(page).getByRole("status")).toHaveText(`${viewer} is now Viewer of this project.`);
  await expect(members(page).getByRole("row", { name: new RegExp(viewer) })).toContainText("Viewer (Viewer account)");
  // The form is ready for the next person.
  await page.getByRole("button", { name: "Add member" }).click();
  await expect(drawer.getByLabel("Person")).toHaveValue("");
  await expect(role).toHaveValue("editor");
  await page.keyboard.press("Escape");
  // No other role to save for them. An admin goes on to their account from here.
  const edit = await editMember(page, viewer);
  await expect(edit.getByRole("button", { name: "Save role" })).toHaveCount(0);
  await expect(edit).toContainText("Rea Reader Active");
  const opened = page.waitForEvent("popup");
  await edit.getByRole("link", { name: /Manage or deactivate this account on the Users page/ }).click();
  await expect((await opened).getByRole("dialog", { name: `Manage ${viewer}` })).toBeVisible();
  const { user_id } = (await apiCall<{ username: string; user_id: string }[]>(page, "GET", `/projects/${project.id}/members`)).find((m) => m.username === viewer)!;
  await apiCall(page, "PATCH", `/users/${user_id}`, { is_active: false });
  await page.goto(`/projects/${project.id}`);
  await expect(await editMember(page, viewer)).toContainText("Rea Reader Deactivated");
  await apiCall(page, "PATCH", `/users/${user_id}`, { is_active: true });
  await settleAnimations(page);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  // The Users page: the same.
  await page.goto("/users");
  await page.getByRole("button", { name: `Manage ${viewer}` }).click();
  let dialog = page.getByRole("dialog", { name: `Manage ${viewer}` });
  await dialog.getByRole("tab", { name: "Projects" }).click();
  await expect(dialog.getByRole("list", { name: `Projects of ${viewer}` })).toContainText("Viewer (Viewer account)");
  await expect(dialog.getByLabel("Role in it").getByRole("option")).toHaveText(["Viewer"]);
  await dialog.getByLabel("Add to a project").selectOption({ label: second });
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText(`Saved the project role of ${viewer}.`)).toBeVisible();
  await page.keyboard.press("Escape");

  // An Editor account that becomes a Viewer: the admin is told what it costs first.
  await page.getByRole("button", { name: `Manage ${editor}` }).click();
  dialog = page.getByRole("dialog", { name: `Manage ${editor}` });
  const save = dialog.getByRole("button", { name: "Save role", exact: true });
  for (const [name, projects] of [
    [first, "1 project"],
    [second, "2 projects"],
  ] as const) {
    await dialog.getByRole("tab", { name: "Projects" }).click();
    await dialog.getByLabel("Add to a project").selectOption({ label: name });
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog.getByLabel(`Role in ${name}`)).toHaveValue("editor");
    await dialog.getByRole("tab", { name: "Account" }).click();
    await dialog.getByRole("radio", { name: /^Viewer/ }).check();
    await expect(save).toHaveAccessibleDescription(new RegExp(`a Viewer of ${projects} where`));
    await dialog.getByRole("radio", { name: /^Editor/ }).check();
    await expect(save).toHaveAccessibleDescription("");
  }
  await dialog.getByRole("radio", { name: /^Viewer/ }).check();
  await settleAnimations(page);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await save.click();
  await dialog.getByRole("tab", { name: "Projects" }).click();
  await expect(dialog.getByRole("list", { name: `Projects of ${editor}` }).getByText("(Viewer account)")).toHaveCount(2);
  await expect(dialog.getByText("Saving also makes")).toHaveCount(0);
});

test("US-903: load errors are shown where they happen", async ({ page }) => {
  const project = await apiCall<Created>(page, "POST", "/projects", { name: unique("Errors") });
  const system = await apiCall<Created>(page, "POST", "/systems", { name: unique("Errors"), kind: "database" });
  await refuse(page, `**/api/projects/${project.id}/members`, "Members are down");
  await page.goto(`/projects/${project.id}`);
  await expect(members(page).getByRole("alert")).toHaveText("Members are down");
  await page.getByRole("button", { name: "Add member" }).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toHaveText("Members are down");
  await page.unrouteAll();
  // The list of people failed: that is no problem of the Edit drawer.
  await refuse(page, "**/api/questions/owners", "People are down");
  await page.goto(`/projects/${project.id}`);
  await expect(members(page).getByRole("alert")).toHaveText("People are down");
  await expect((await editMember(page, ADMIN.username)).getByRole("alert")).toHaveCount(0);
  await page.unrouteAll();

  await refuse(page, "**/api/projects", "Projects are down");
  await page.goto(`/systems/${system.id}`);
  await expect(systemProjects(page).getByRole("alert")).toHaveText("Projects are down");

  await page.goto("/systems");
  await page.getByRole("button", { name: "Add system" }).click();
  await expect(page.getByRole("dialog", { name: "Add system" }).getByRole("alert")).toHaveText("Projects are down");

  await page.unrouteAll();

  // What a drawer couldn't do is said in it, and is gone the next time.
  await page.goto(`/projects/${project.id}`);
  await page.getByRole("button", { name: "New flow" }).click();
  await page.keyboard.press("Escape");
  await refuse(page, `**/api/projects/${project.id}/members/*`, "Members are down");
  await changeMemberRole(page, ADMIN.username, "Editor");
  const drawer = page.getByRole("dialog", { name: `Edit ${ADMIN.username}` });
  await expect(drawer.getByRole("alert")).toHaveText("Members are down");
  await page.keyboard.press("Escape");
  await drawer.getByRole("button", { name: "Discard changes" }).click();
  await editMember(page, ADMIN.username);
  await expect(drawer.getByRole("alert")).toHaveCount(0);
  await page.unrouteAll();
  await refuse(page, "**/api/users", "Users are down");
  await page.goto("/users");
  await expect(page.getByRole("alert")).toHaveText("Users are down");
  await page.unrouteAll();

  // Nothing left to choose is said, on both screens.
  const only = await apiCall<{ user_id: string }[]>(page, "GET", `/projects/${project.id}/members`);
  await page.route("**/api/questions/owners", (route) => route.fulfill({ json: [{ id: only[0]!.user_id, username: ADMIN.username, read_only: false }] }));
  await page.goto(`/projects/${project.id}`);
  await page.getByRole("button", { name: "Add member" }).click();
  await expect(page.getByRole("dialog")).toContainText("Everyone is already a member of this project.");
  await page.route("**/api/projects", (route) => route.fulfill({ json: [] }));
  await page.goto(`/users?user=${only[0]!.user_id}`);
  await page.getByRole("tab", { name: "Projects" }).click();
  await expect(page.getByRole("dialog")).toContainText("There are no projects yet.");
  const mine = await apiCall<{ projects: Created[] }>(page, "GET", `/users/${only[0]!.user_id}`);
  await page.unroute("**/api/projects");
  await page.route("**/api/projects", (route) => route.fulfill({ json: mine.projects }));
  await page.goto(`/users?user=${only[0]!.user_id}`);
  await page.getByRole("tab", { name: "Projects" }).click();
  await expect(page.getByRole("dialog")).toContainText(`${ADMIN.username} is already a member of every project.`);
  await page.unrouteAll();

  // Nobody but admins: the creator was removed.
  const everyone = await apiCall<{ user_id: string }[]>(page, "GET", `/projects/${project.id}/members`);
  for (const m of everyone) await apiCall(page, "DELETE", `/projects/${project.id}/members/${m.user_id}`);
  await page.goto(`/projects/${project.id}`);
  await expect(members(page)).toContainText("No members yet. Only admins and people with access to all projects see this project.");
});
