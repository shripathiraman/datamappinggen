import { expect, test } from "@playwright/test";
import { ADMIN, apiCall, signIn, unique } from "./helpers";

test("US-1601: N:1 multi-source and 1:N multi-target branching flows render and open branch mappings", async ({ page }) => {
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

  await apiCall(page, "POST", `/flows/${flow.id}/nodes`, { node_type: "DB", dataset_id: dsCrm.id });
  await apiCall(page, "POST", `/flows/${flow.id}/nodes`, { node_type: "DB", dataset_id: dsBill.id });
  await apiCall(page, "POST", `/flows/${flow.id}/nodes`, { node_type: "DB", dataset_id: dsDim.id });
  const nodesRes = await apiCall<{ nodes: Array<{ id: string }> }>(page, "POST", `/flows/${flow.id}/nodes`, {
    node_type: "DB",
    dataset_id: dsAudit.id,
  });
  const [nCrm, nBill, nDim, nAudit] = nodesRes.nodes;

  await page.goto(`/flows/${flow.id}`);

  // Connect CRM.Customers -> DimCustomer and Billing.Accounts -> DimCustomer (N:1) via UI
  await page.getByRole("button", { name: "Connect nodes" }).click();
  let dialog = page.getByRole("dialog", { name: "Connect nodes" });
  await dialog.getByLabel("Source node").selectOption(nCrm!.id);
  await dialog.getByLabel("Target node").selectOption(nDim!.id);
  await dialog.getByRole("button", { name: "Connect" }).click();
  await expect(page.getByRole("list", { name: "Flow connections" })).toBeVisible();

  await page.getByRole("button", { name: "Connect nodes" }).click();
  dialog = page.getByRole("dialog", { name: "Connect nodes" });
  await dialog.getByLabel("Source node").selectOption(nBill!.id);
  await dialog.getByLabel("Target node").selectOption(nDim!.id);
  await dialog.getByRole("button", { name: "Connect" }).click();

  // Also fan out CRM.Customers -> AuditLog (1:N)
  await page.getByRole("button", { name: "Connect nodes" }).click();
  dialog = page.getByRole("dialog", { name: "Connect nodes" });
  await dialog.getByLabel("Source node").selectOption(nCrm!.id);
  await dialog.getByLabel("Target node").selectOption(nAudit!.id);
  await dialog.getByRole("button", { name: "Connect" }).click();

  const conns = page.getByRole("list", { name: "Flow connections" });
  await expect(conns.getByRole("listitem")).toHaveCount(3);

  // Clicking the 1:N target branch opens its mapping grid
  await conns.getByRole("button", { name: new RegExp(`Hop ${nCrm ? "1" : ""} to 4`, "i") }).click();
  await expect(page.getByRole("heading", { name: /Mappings/ })).toContainText(`AuditLog ${tok}`);

  // Clicking the second N:1 source branch opens that specific source -> target grid
  await conns.getByRole("button", { name: /Hop 2 to 3/i }).click();
  await expect(page.getByRole("heading", { name: /Mappings/ })).toContainText(`Accounts ${tok}`);
});
