import { expect, test } from "@playwright/test";
import { ADMIN, apiCall, createUser, seedKeyPages, signIn, signOut, submitLogin, unique } from "./helpers";

// WCAG 2.4.2: every page has its own title, so tabs, history and screen readers can tell them apart.

test("every page names the browser tab", async ({ page }) => {
  await page.goto("/login");
  await expect(page).toHaveTitle("Sign in · DataMappingGen");
  await signIn(page, ADMIN.username, ADMIN.password);
  const ids = await seedKeyPages(page);
  const project = await apiCall<{ name: string }>(page, "GET", `/projects/${ids.projectId}`);
  const system = await apiCall<{ name: string }>(page, "GET", `/systems/${ids.systemId}`);

  const titles: [string, string][] = [
    ["/", "Workspace"],
    ["/projects", "Projects"],
    [`/projects/${ids.projectId}`, project.name],
    [`/flows/${ids.flowId}`, "Customer sync"],
    [`/flows/${ids.flowId}/impact`, "Impact report: Customer sync"],
    ["/systems", "Systems"],
    [`/systems/${ids.systemId}`, system.name],
    [`/datasets/${ids.datasetId}`, "customers"],
    ["/lineage", "Lineage"],
    [`/datasets/${ids.datasetId}/lineage`, "Lineage: customers"],
    [`/fields/${ids.fieldId}/lineage`, "Lineage: customer_id"],
    ["/catalogue", "Catalogue"],
    ["/import", "Import"],
    ["/impact", "Impact report"],
    ["/questions", "Questions"],
    ["/search", "Search"],
    ["/search?q=customer", "Search: customer"],
    ["/users", "Users"],
    ["/account", "My account"],
    ["/forbidden", "No access"],
  ];
  for (const [url, name] of titles) {
    await page.goto(url);
    await expect(page, url).toHaveTitle(`${name} · DataMappingGen`);
  }

  // Following a link renames it too; a record that can't be opened says so.
  await page.getByRole("link", { name: "Systems", exact: true }).click();
  await expect(page).toHaveTitle("Systems · DataMappingGen");
  await page.goto("/projects/00000000-0000-4000-8000-000000000000");
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page).toHaveTitle("Page not found · DataMappingGen");
});

test("the page for a temporary password has its own title", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const username = unique("titled");
  await createUser(page, { username, name: "Tessa Title", password: "titled-password-1", role: "Viewer" });
  const users = await apiCall<{ id: string; username: string }[]>(page, "GET", "/users");
  await apiCall(page, "POST", `/users/${users.find((u) => u.username === username)!.id}/reset-password`, { password: "temporary-again-1" });
  await signOut(page);
  await submitLogin(page, username, "temporary-again-1");
  await expect(page).toHaveTitle("Choose a new password · DataMappingGen");
});
