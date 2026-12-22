import { expect, test } from "@playwright/test";
import { ADMIN, apiCall, editRow, signIn, unique } from "./helpers";

// US-2204 (#230): the source fields a hop never uses, next to its completeness.

test("US-2204: a hop lists its unused source fields and follows edits", async ({ page }) => {
  await signIn(page, ADMIN.username, ADMIN.password);
  const project = await apiCall<{ id: string }>(page, "POST", "/projects", { name: unique("Unused") });
  const flow = await apiCall<{ id: string; nodes: { id: string }[] }>(page, "POST", `/projects/${project.id}/flows`, { name: "Load", scenario: 4 });
  const system = await apiCall<{ id: string }>(page, "POST", "/systems", { name: unique("Unused"), kind: "database" });
  const ids: Record<string, string> = {};
  for (const [i, paths] of [["cust.id", "cust.fax"], ["customer_key", "fax_number"]].entries()) {
    const ds = await apiCall<{ id: string }>(page, "POST", `/systems/${system.id}/datasets`, { name: unique("customers"), kind: "file" });
    for (const path of paths) ids[path] = (await apiCall<{ id: string }>(page, "POST", `/datasets/${ds.id}/fields`, { path, data_type: "VARCHAR", length: 20 })).id;
    await apiCall(page, "PATCH", `/nodes/${flow.nodes[i]!.id}`, { dataset_id: ds.id });
  }
  await page.goto(`/flows/${flow.id}`);

  // The parent object `cust` isn't counted.
  await page.getByText("2 source fields not used").click();
  const list = page.getByRole("list", { name: "Source fields not used" });
  await expect(list.getByRole("listitem")).toHaveText(["cust.id VARCHAR(20)", "cust.fax VARCHAR(20)"]);

  const pick = async (target: string, source: string) => {
    await editRow(page, target);
    const box = page.getByRole("combobox", { name: `Source for ${target}` });
    await box.fill(source);
    await box.press("Enter");
  };
  await pick("customer_key", "cust.id");
  await expect(page.getByText("1 source field not used")).toBeVisible();
  await expect(list.getByRole("listitem")).toHaveText(["cust.fax VARCHAR(20)"]);
  await expect(page.getByText("1 of 2 target fields mapped. 50% complete.")).toBeVisible();

  await pick("fax_number", "cust.fax");
  await expect(page.getByText(/not used/)).toHaveCount(0);
});
