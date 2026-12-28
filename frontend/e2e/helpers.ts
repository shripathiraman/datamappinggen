import { expect, request, type Locator, type Page } from "@playwright/test";

export const ADMIN = {
  username: process.env.ADMIN_USERNAME ?? "admin",
  password: process.env.ADMIN_PASSWORD ?? "admin-password-123",
};

// Unique test usernames. crypto.randomUUID keeps CodeQL happy (no Math.random near credentials).
export const unique = (prefix: string) => `${prefix}-${crypto.randomUUID().slice(0, 8)}`;

/** Submits the login form. Use signIn for the happy path; this one doesn't wait for success. */
export async function submitLogin(page: Page, username: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

/** US-1202: the button at the bottom of the rail (name, username, role) that opens the user menu. */
export const userMenuButton = (page: Page) => page.getByRole("button", { name: /user menu$/ });
export const userMenu = (page: Page) => page.getByRole("group", { name: "User menu" });

/** US-2001: under 900px the links and user menu sit behind one "Menu" button in the top bar. */
export const mainMenuButton = (page: Page) => page.getByRole("button", { name: "Menu", exact: true });

export async function openMainMenuIfFolded(page: Page) {
  const menu = mainMenuButton(page);
  if ((await menu.isVisible()) && (await menu.getAttribute("aria-expanded")) !== "true") await menu.click();
}

export async function openUserMenu(page: Page) {
  await openMainMenuIfFolded(page);
  const button = userMenuButton(page);
  if ((await button.getAttribute("aria-expanded")) !== "true") await button.click();
  await expect(userMenu(page)).toBeVisible();
  return userMenu(page);
}

export async function signIn(page: Page, username: string, password: string) {
  await submitLogin(page, username, password);
  await expect(userMenuButton(page)).toBeVisible();
}

/** Sign out lives in the user menu (US-1202). */
export async function signOut(page: Page) {
  const menu = await openUserMenu(page);
  await menu.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
}

/** US-903: the person sees every project, unless `allProjects` is false: then only their own. */
export async function createUser(
  page: Page,
  opts: { username: string; name: string; password: string; role: "Admin" | "Editor" | "Viewer"; allProjects?: boolean },
) {
  const temporary = `temp-${opts.password}`;
  await page.goto("/users");
  await page.getByRole("button", { name: "Add user" }).click();
  const dialog = page.getByRole("dialog", { name: "Add user" });
  await dialog.getByLabel("Username").fill(opts.username);
  await dialog.getByLabel("Full name").fill(opts.name);
  await dialog.getByLabel("Temporary password").fill(temporary);
  await dialog.getByRole("radio", { name: new RegExp(`^${opts.role}`) }).check();
  if (opts.role !== "Admin" && opts.allProjects !== false) await dialog.getByLabel("Access to all projects").check();
  await dialog.getByRole("button", { name: "Add user" }).click();
  await expect(page.getByRole("status").getByText(`Added ${opts.username}.`)).toBeVisible();
  await replaceTemporaryPassword(page, opts.username, temporary, opts.password);
}

/** US-905: a new account must replace its temporary password first. Done outside the browser. */
async function replaceTemporaryPassword(page: Page, username: string, temporary: string, password: string) {
  const theirs = await request.newContext({ baseURL: new URL(page.url()).origin });
  await theirs.post("/api/auth/login", { data: { username, password: temporary } });
  const csrf = (await theirs.storageState()).cookies.find((c) => c.name === "dmg_csrf")?.value ?? "";
  const res = await theirs.post("/api/auth/change-password", {
    headers: { "X-CSRF-Token": csrf },
    data: { current_password: temporary, new_password: password },
  });
  expect(res.status()).toBe(200);
  await theirs.dispose();
}

/** Leaves the admin session and signs in as a new Viewer who sees every project. */
export async function signInAsViewer(page: Page) {
  const viewer = { username: unique("viewer"), name: "Vera Viewer", password: "viewer-password-1", role: "Viewer" as const };
  await createUser(page, viewer);
  await signOut(page);
  await signIn(page, viewer.username, viewer.password);
}

/** US-903: `project` is the project it belongs to, by name. Only an admin may leave it out. */
export async function addSystem(page: Page, name: string, project?: string) {
  await page.goto("/systems");
  await page.getByRole("button", { name: "Add system" }).click();
  const dialog = page.getByRole("dialog", { name: "Add system" });
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByLabel("Kind").selectOption({ label: "Database" });
  if (project) await dialog.getByLabel("Project").selectOption({ label: project });
  await dialog.getByRole("button", { name: "Add system" }).click();
  await expect(page.getByRole("status").getByText(`Added ${name}.`)).toBeVisible();
}

export async function openSystem(page: Page, name: string) {
  await page.goto("/systems");
  await page.getByRole("link", { name, exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
}

export async function addDataset(page: Page, opts: { name: string; kind: string; physical?: string }) {
  await page.getByRole("button", { name: "Add dataset" }).click();
  const dialog = page.getByRole("dialog", { name: "Add dataset" });
  await dialog.getByLabel("Name", { exact: true }).fill(opts.name);
  await dialog.getByLabel("Kind").selectOption({ label: opts.kind });
  if (opts.physical) await dialog.getByLabel("Physical name").fill(opts.physical);
  await dialog.getByRole("button", { name: "Add dataset" }).click();
  return dialog;
}

/** US-301: add a project from the Projects page; returns the (still open on error) dialog. */
export async function addProject(page: Page, opts: { name: string; description?: string }) {
  await page.goto("/projects");
  await page.getByRole("button", { name: "Add project" }).click();
  const dialog = page.getByRole("dialog", { name: "Add project" });
  await dialog.getByLabel("Name").fill(opts.name);
  if (opts.description) await dialog.getByLabel("Description").fill(opts.description);
  await dialog.getByRole("button", { name: "Add project" }).click();
  return dialog;
}

/**
 * Wait until no entry animation or transition is running, so axe measures final colours.
 * A transition that gets replaced mid-way (e.g. a :has(:checked) style flipping as a dialog
 * opens) rejects its `finished` promise with AbortError; that's not a failure, so wait again.
 */
export async function settleAnimations(page: Page) {
  await page.evaluate(async () => {
    for (let i = 0; i < 10; i++) {
      const running = document.getAnimations().filter((a) => a.playState === "running" || a.pending);
      if (running.length === 0) return;
      await Promise.allSettled(running.map((a) => a.finished));
    }
  });
}

/** US-302/303: sign in as admin, add a project and open it. Returns the project name. */
export async function openNewProject(page: Page, { signedIn = false } = {}) {
  const name = unique("Retail");
  if (!signedIn) await signIn(page, ADMIN.username, ADMIN.password);
  await addProject(page, { name });
  await expect(page.getByRole("status").getByText(`Added ${name}.`)).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  return name;
}

/** US-302: on a project page, create a flow from a template (or "Blank"). */
export async function newFlow(page: Page, name: string, template: RegExp | string) {
  await page.getByRole("button", { name: "New flow" }).click();
  const dialog = page.getByRole("dialog", { name: "New flow" });
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByRole("radio", { name: template }).check();
  await dialog.getByRole("button", { name: "Create flow" }).click();
  return dialog;
}

/** The node cards of the open flow, in position order. */
export const flowNodes = (page: Page) => page.getByRole("list", { name: "Nodes in order" }).getByRole("listitem");

/** Calls the API from the signed-in page (session cookie + CSRF header), for fast test setup. */
export async function apiCall<T>(page: Page, method: string, path: string, body?: unknown): Promise<T> {
  const res = await page.evaluate(
    async ({ method, path, body }) => {
      const csrf = document.cookie.split("; ").find((c) => c.startsWith("dmg_csrf="))?.split("=")[1] ?? "";
      const r = await fetch(`/api${path}`, {
        method,
        headers: { "Content-Type": "application/json", "X-CSRF-Token": decodeURIComponent(csrf) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: r.status, text: await r.text() };
    },
    { method, path, body },
  );
  if (res.status >= 400) throw new Error(`${method} ${path} -> ${res.status}: ${res.text}`);
  return (res.text ? JSON.parse(res.text) : undefined) as T;
}

/**
 * US-2003: a mapping row's transformation, rule, sources and note are edited in the side panel of
 * the selected grid row. Selects the row (by its target path) unless its panel is already open.
 */
export async function editRow(page: Page, path: string) {
  const panel = page.getByRole("complementary", { name: `Edit mapping for ${path}`, exact: true });
  if (await panel.count()) return;
  // Click the row header (target field name on the left) so an already-open right-side drawer never intercepts the click.
  await page.getByRole("table", { name: /^Mappings from/ }).locator(`tr[data-path="${path}"]`).getByRole("rowheader").click();
  await expect(panel).toBeVisible();
}

/** US-2006: one project, flow, two systems with datasets and fields, so every key page has content. */
interface Created {
  id: string;
}

interface FlowOut extends Created {
  nodes: Created[];
}

export interface SeededIds {
  projectId: string;
  flowId: string;
  systemId: string;
  datasetId: string;
  targetDatasetId: string;
  fieldId: string;
}

export async function seedKeyPages(page: Page): Promise<SeededIds> {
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
    targetDatasetId: targetDataset.id,
    fieldId: sourceField.id,
  };
}

export function keyRoutes(ids: SeededIds): string[] {
  return [
    "/",
    "/projects",
    `/projects/${ids.projectId}`,
    `/flows/${ids.flowId}`,
    "/systems",
    `/systems/${ids.systemId}`,
    `/datasets/${ids.datasetId}`,
    `/lineage?project=${ids.projectId}`,
    `/datasets/${ids.datasetId}/lineage`,
    `/fields/${ids.fieldId}/lineage`,
    "/catalogue",
    "/import",
    "/impact",
    "/questions",
    "/search?q=customer",
    "/users",
    "/account",
  ];
}

/** Adds someone to the project whose page is open. */
export async function addMember(page: Page, person: string, role = "Editor") {
  await page.getByRole("button", { name: "Add member" }).click();
  const drawer = page.getByRole("dialog", { name: "Add member" });
  await drawer.getByLabel("Person").selectOption({ label: person });
  await drawer.getByLabel("Role in this project").selectOption({ label: role });
  await drawer.getByRole("button", { name: "Add member" }).click();
  await expect(drawer).toBeHidden();
  await expect(page.getByText(`${person} is now ${role} of this project.`)).toBeInViewport();
}

/** Opens a member's drawer on the open project page. */
export async function editMember(page: Page, person: string): Promise<Locator> {
  await page.getByRole("button", { name: `Edit ${person}`, exact: true }).click();
  return page.getByRole("dialog", { name: `Edit ${person}` });
}

export async function changeMemberRole(page: Page, person: string, role: string) {
  const drawer = await editMember(page, person);
  await drawer.getByLabel("Role in this project").selectOption({ label: role });
  await drawer.getByRole("button", { name: "Save role" }).click();
}

export const PERSON_PASSWORD = "editor-viewer-1";

/** A new account that sees only its own projects, with a role in this one (null: none). */
export async function addPerson(page: Page, projectId: string, role: "editor" | "viewer" | null, account: "Editor" | "Viewer" = "Editor") {
  const username = unique("person");
  await createUser(page, { username, name: "Pat Person", password: PERSON_PASSWORD, role: account, allProjects: false });
  const { id } = (await apiCall<(Created & { username: string })[]>(page, "GET", "/users")).find((u) => u.username === username)!;
  const member = `/projects/${projectId}/members/${id}`;
  if (role) await apiCall(page, "PUT", member, { role });
  return { username, id, member };
}
