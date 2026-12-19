import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { ADMIN, apiCall, settleAnimations, signIn, unique } from "./helpers";

test("US-1601: N:1 and 1:N branching flows are drawn as a canvas, keep the linear chain and open branch mappings", async ({ page }) => {
  const tok = unique("branch");
  await signIn(page, ADMIN.username, ADMIN.password);

  const sys = await apiCall<{ id: string }>(page, "POST", "/systems", { name: `BranchSys ${tok}`, kind: "database" });
  const dsCrm = await apiCall<{ id: string }>(page, "POST", `/systems/${sys.id}/datasets`, { name: `Customers ${tok}`, kind: "table" });
  const dsBill = await apiCall<{ id: string }>(page, "POST", `/systems/${sys.id}/datasets`, { name: `Accounts ${tok}`, kind: "table" });
  const dsDim = await apiCall<{ id: string }>(page, "POST", `/systems/${sys.id}/datasets`, { name: `DimCustomer ${tok}`, kind: "table" });
  const dsAudit = await apiCall<{ id: string }>(page, "POST", `/systems/${sys.id}/datasets`, { name: `AuditLog ${tok}`, kind: "table" });

  await apiCall(page, "POST", `/datasets/${dsCrm.id}/fields`, { path: "cust_id", data_type: "VARCHAR(40)" });
  await apiCall(page, "POST", `/datasets/${dsBill.id}/fields`, { path: "acct_id", data_type: "VARCHAR(40)" });
  await apiCall(page, "POST", `/datasets/${dsDim.id}/fields`, { path: "dim_id", data_type: "VARCHAR(40)" });
  await apiCall(page, "POST", `/datasets/${dsAudit.id}/fields`, { path: "audit_id", data_type: "VARCHAR(40)" });

  const proj = await apiCall<{ id: string }>(page, "POST", "/projects", { name: `BranchProj ${tok}` });
  const flow = await apiCall<{ id: string }>(page, "POST", `/projects/${proj.id}/flows`, { name: `BranchFlow ${tok}` });

  // Linear chain: Customers -> Accounts -> DimCustomer -> AuditLog
  await apiCall(page, "POST", `/flows/${flow.id}/nodes`, { node_type: "DB", dataset_id: dsCrm.id });
  await apiCall(page, "POST", `/flows/${flow.id}/nodes`, { node_type: "DB", dataset_id: dsBill.id });
  await apiCall(page, "POST", `/flows/${flow.id}/nodes`, { node_type: "DB", dataset_id: dsDim.id });
  await apiCall(page, "POST", `/flows/${flow.id}/nodes`, { node_type: "DB", dataset_id: dsAudit.id });

  await page.goto(`/flows/${flow.id}`);
  // MVP1 linear flow: the chain renders as before.
  await expect(page.getByRole("list", { name: "Nodes in order" })).toBeVisible();

  // Fan out Customers -> AuditLog (1:N) from the Connections dialog's checklist.
  await page.getByRole("button", { name: "Connect nodes" }).click();
  const dialog = page.getByRole("dialog", { name: "Connections" });
  await dialog.getByLabel("Node").selectOption({ label: `1. DB · BranchSys ${tok} › Customers ${tok}` });
  await expect(dialog.getByRole("checkbox", { name: new RegExp(`Accounts ${tok}`) })).toBeChecked();
  await dialog.getByRole("checkbox", { name: new RegExp(`AuditLog ${tok}`) }).click();
  await expect(dialog.getByRole("checkbox", { name: new RegExp(`AuditLog ${tok}`) })).toBeChecked();

  // The rest of the chain was kept, so a loop back to Customers is greyed out.
  await dialog.getByLabel("Node").selectOption({ label: `4. DB · BranchSys ${tok} › AuditLog ${tok}` });
  await expect(dialog.getByRole("checkbox", { name: new RegExp(`Customers ${tok}`) })).toBeDisabled();
  await expect(dialog.getByText("Would loop back to this node").first()).toBeVisible();
  await dialog.getByRole("button", { name: "Done" }).click();

  // Now drawn as a canvas with four wires: the kept chain plus the fan-out.
  const canvas = page.getByLabel("Branching flow diagram");
  await expect(canvas).toBeVisible();
  await expect(canvas.getByRole("button", { name: /^Hop / })).toHaveCount(4);
  await expect(page.getByText(/nodes? (isn't|aren't) connected/)).toHaveCount(0);

  // N:1: drag Customers' handle onto DimCustomer, so Customers and Accounts both feed it.
  const handle = canvas.getByRole("button", { name: new RegExp(`Drag to connect from BranchSys ${tok} › Customers ${tok}`) });
  const target = canvas.locator("[data-node-id]", { hasText: `DimCustomer ${tok}` });
  await handle.hover();
  await page.mouse.down();
  const box = (await target.boundingBox())!;
  await page.mouse.move(box.x + 60, box.y + box.height / 2, { steps: 8 });
  await expect(target).toHaveAttribute("data-over", "true");
  await page.mouse.up();
  await expect(canvas.getByRole("button", { name: /^Hop / })).toHaveCount(5);
  // Connecting opens the new branch's grid.
  await expect(page.getByRole("heading", { name: /Mappings/ })).toContainText(`DimCustomer ${tok}`);
  await expect(page).toHaveURL(/src=/);

  // Clicking the 1:N branch's chip opens that branch's grid.
  await canvas.getByRole("button", { name: new RegExp(`Hop BranchSys ${tok} › Customers ${tok} to BranchSys ${tok} › AuditLog ${tok}`) }).click();
  await expect(page.getByRole("heading", { name: /Mappings/ })).toContainText(`AuditLog ${tok}`);

  // A new node in a branching flow starts unconnected and is called out.
  await apiCall(page, "POST", `/flows/${flow.id}/nodes`, { node_type: "DB", dataset_id: dsAudit.id, label: "Archive" });
  await page.reload();
  await expect(page.getByRole("status").filter({ hasText: "1 node isn't connected." })).toBeVisible();

  await settleAnimations(page);
  const results = await new AxeBuilder({ page }).include(".flow-canvas").analyze();
  expect(results.violations).toEqual([]);
});
