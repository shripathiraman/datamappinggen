import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { ADMIN, apiCall, settleAnimations, signIn, unique } from "./helpers";

test("US-1601: N:1 and 1:N branching flows are drawn on the one diagram, keep the linear chain and open branch mappings", async ({ page }) => {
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
  // US-2005: a linear flow is drawn like any other: cards, arrows and one chip per hop.
  const canvas = page.getByRole("group", { name: "Flow diagram" });
  await expect(canvas).toBeVisible();
  await expect(canvas.getByRole("button", { name: /^Hop / })).toHaveCount(3);
  await expect(page.getByRole("button", { name: "Connect nodes" })).toHaveCount(0);

  // Fan out Customers -> AuditLog (1:N) from Customers' drawer, opened by clicking its dot.
  await canvas.getByRole("button", { name: "Connect from node 1" }).click();
  const drawer = page.getByRole("dialog", { name: "Node 1" });
  await expect(drawer.getByRole("heading", { name: "Connections" })).toBeFocused();
  await expect(drawer.getByRole("list", { name: "Sends data to" })).toContainText(`Accounts ${tok}`);
  await drawer.getByLabel("Connect to").selectOption({ label: `4. DB · BranchSys ${tok} › AuditLog ${tok}` });
  await drawer.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(drawer.getByRole("list", { name: "Sends data to" }).getByRole("listitem")).toHaveCount(2);
  await drawer.getByRole("button", { name: "Close" }).click();

  // The rest of the chain was kept, so AuditLog can't send back to anything: no loop is offered.
  await canvas.getByRole("button", { name: "Edit node 4" }).click();
  const last = page.getByRole("dialog", { name: "Node 4" });
  await expect(last.getByLabel("Connect to")).toHaveCount(0);
  await expect(last.getByText("No other node can take data from this one without looping back.")).toBeVisible();
  await expect(last.getByRole("list", { name: "Receives data from" }).getByRole("listitem")).toHaveCount(2);
  await last.getByRole("button", { name: "Close" }).click();

  // Four wires: the kept chain plus the fan-out.
  await expect(canvas.getByRole("button", { name: /^Hop / })).toHaveCount(4);
  await expect(page.getByText(/nodes? (isn't|aren't) connected/)).toHaveCount(0);

  // N:1: drag Customers' dot onto DimCustomer, so Customers and Accounts both feed it.
  const handle = canvas.getByRole("button", { name: "Connect from node 1" });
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
  await canvas.getByRole("button", { name: /^Hop 1 to 4:/ }).click();
  await expect(page.getByRole("heading", { name: /Mappings/ })).toContainText(`AuditLog ${tok}`);

  // A node added without connections starts unconnected and is called out.
  await apiCall(page, "POST", `/flows/${flow.id}/nodes`, { node_type: "DB", dataset_id: dsAudit.id, label: "Archive", receives_from: [] });
  await page.reload();
  await expect(page.getByRole("status").filter({ hasText: "1 node isn't connected." })).toBeVisible();

  await settleAnimations(page);
  const results = await new AxeBuilder({ page }).include(".flow-canvas").analyze();
  expect(results.violations).toEqual([]);
});
