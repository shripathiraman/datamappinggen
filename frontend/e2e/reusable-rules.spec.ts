import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, apiCall, editRow, settleAnimations, signIn, unique } from "./helpers";

// US-1701 (#173): reusable transformation rules of a project. US-1702 (#174): reusable lookups.

interface Seed {
  projectId: string;
  flowId: string;
  hop: string;
  sources: string[];
  targets: string[];
}

async function seed(page: Page): Promise<Seed> {
  await signIn(page, ADMIN.username, ADMIN.password);
  const name = unique("Rules");
  const project = await apiCall<{ id: string }>(page, "POST", "/projects", { name });
  const flow = await apiCall<{ id: string; nodes: { id: string }[] }>(page, "POST", `/projects/${project.id}/flows`, { name: "Load", scenario: 4 });
  const system = await apiCall<{ id: string }>(page, "POST", "/systems", { name, kind: "database" });
  const fields: string[][] = [];
  for (const [i, paths] of [["first_name", "last_name"], ["full_name", "label", "created_by"]].entries()) {
    const ds = await apiCall<{ id: string }>(page, "POST", `/systems/${system.id}/datasets`, { name: `t${i}`, kind: "table" });
    fields.push([]);
    for (const path of paths) fields[i]!.push((await apiCall<{ id: string }>(page, "POST", `/datasets/${ds.id}/fields`, { path, data_type: "TEXT" })).id);
    await apiCall(page, "PATCH", `/nodes/${flow.nodes[i]!.id}`, { dataset_id: ds.id });
  }
  return { projectId: project.id, flowId: flow.id, hop: `/flows/${flow.id}/hops/${flow.nodes[0]!.id}/${flow.nodes[1]!.id}`, sources: fields[0]!, targets: fields[1]! };
}

const addRule = (page: Page, s: Seed, name = "Full name", transform_type = "concat", rule = "first + ' ' + last") =>
  apiCall<{ id: string }>(page, "POST", `/projects/${s.projectId}/rules`, { name, transform_type, rule });
const linkRow = (page: Page, s: Seed, target: string, ruleId: string) =>
  apiCall(page, "PUT", `${s.hop}/mappings`, { rows: [{ target_field_id: target, source_field_ids: s.sources, rule_id: ruleId }] });
const panel = (page: Page, path: string) => page.getByRole("complementary", { name: `Edit mapping for ${path}` });
const gridRow = (page: Page, path: string) => page.getByRole("table", { name: /^Mappings from/ }).locator(`tr[data-path="${path}"]`);

async function noAxeViolations(page: Page) {
  await settleAnimations(page);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
}

test("US-1701: the Rules Library creates, edits with a confirm, and blocks deleting a used rule", async ({ page }) => {
  const s = await seed(page);
  await page.goto(`/projects/${s.projectId}`);
  const library = page.getByRole("region", { name: "Rules Library" });
  await expect(library.getByText("No reusable rules yet.")).toBeVisible();

  // AC1: create; a taken name is explained.
  await library.getByRole("button", { name: "New rule" }).click();
  let dialog = page.getByRole("dialog", { name: "New rule" });
  await expect(dialog.getByLabel("Type").getByRole("option")).toHaveText(["Concat", "Lookup", "Constant", "Expression"]);
  await dialog.getByLabel("Name").fill("Loaded by");
  await dialog.getByLabel("Type").selectOption("constant");
  await dialog.getByLabel("Rule", { exact: true }).fill("'ETL'");
  await dialog.getByRole("button", { name: "Save rule" }).click();
  await expect(library.getByText("Saved Loaded by.")).toBeVisible();
  await expect(library.getByRole("row", { name: /Loaded by Constant 'ETL' 0 mappings/ })).toBeVisible();
  await library.getByRole("button", { name: "New rule" }).click();
  await dialog.getByLabel("Name").fill("LOADED BY");
  await dialog.getByLabel("Rule", { exact: true }).fill("x");
  await dialog.getByRole("button", { name: "Save rule" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("This project already has a reusable rule with that name");
  await dialog.getByRole("button", { name: "Close" }).click();
  await dialog.getByRole("button", { name: "Discard" }).click();

  const rule = await addRule(page, s);
  await linkRow(page, s, s.targets[0]!, rule.id);
  await page.goto(`/projects/${s.projectId}`);
  await expect(library.getByRole("row", { name: /Full name Concat .* 1 mapping / })).toBeVisible();
  await noAxeViolations(page);

  // AC7: a used rule can't be deleted, and the mappings are listed.
  await library.getByRole("button", { name: "Edit Full name" }).click();
  dialog = page.getByRole("dialog", { name: "Full name" });
  await dialog.getByRole("button", { name: "Delete rule" }).click();
  await dialog.getByRole("button", { name: "Yes, delete rule" }).click();
  await expect(dialog.getByRole("list", { name: "Mappings using this rule" }).getByRole("listitem")).toHaveText([/Load → full_name/]);

  // AC6: the affected mappings are listed before anything changes.
  await dialog.getByLabel("Rule", { exact: true }).fill("last, first");
  await dialog.getByRole("button", { name: "Save rule" }).click();
  await expect(dialog.getByRole("list", { name: "Mappings this changes" }).getByRole("listitem")).toHaveText([/Load → full_name/]);
  await noAxeViolations(page);
  const saved = () => apiCall<{ mappings: { rule: string }[] }>(page, "GET", s.hop).then((h) => h.mappings[0]!.rule);
  expect(await saved()).toBe("first + ' ' + last");
  await dialog.getByRole("button", { name: "Save and change 1 mapping" }).click();
  await expect(library.getByText("Saved Full name.")).toBeVisible();
  expect(await saved()).toBe("last, first");

  // An unused rule goes.
  await library.getByRole("button", { name: "Edit Loaded by" }).click();
  dialog = page.getByRole("dialog", { name: "Loaded by" });
  await dialog.getByRole("button", { name: "Delete rule" }).click();
  await dialog.getByRole("button", { name: "Yes, delete rule" }).click();
  await expect(library.getByText("Deleted Loaded by.")).toBeVisible();
  await expect(library.getByRole("button", { name: "Edit Loaded by" })).toHaveCount(0);
});

test("US-1701: a long list of affected mappings says how many more there are", async ({ page }) => {
  const s = await seed(page);
  await addRule(page, s);
  const mapping = { id: "m1", target_path: "full_name", flow: { id: "f1", name: "Load", project_id: s.projectId, project_name: "Retail" } };
  await page.route("**/api/rules/*", (route) => route.fulfill({ status: 409, json: { detail: { message: "This rule is used by 51 mappings.", count: 51, mappings: [mapping] } } }));
  await page.goto(`/projects/${s.projectId}`);
  await page.getByRole("button", { name: "Edit Full name" }).click();
  const dialog = page.getByRole("dialog", { name: "Full name" });
  await dialog.getByRole("button", { name: "Save rule" }).click();
  await expect(dialog.getByText("…and 50 more")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Save and change 51 mappings" })).toBeVisible();
});

test("US-1701: a row's rule is saved for reuse, picked on another row, and detached", async ({ page }) => {
  const s = await seed(page);
  await apiCall(page, "PUT", `${s.hop}/mappings`, {
    rows: [{ target_field_id: s.targets[0], source_field_ids: s.sources, transform_type: "concat", rule: "first + ' ' + last" }],
  });
  await addRule(page, s, "Taken", "constant", "'ETL'");
  await page.goto(`/flows/${s.flowId}`);

  // AC2: save the row's own rule.
  await editRow(page, "full_name");
  let edit = panel(page, "full_name");
  await edit.getByRole("button", { name: "Save as reusable rule" }).click();
  await edit.getByRole("button", { name: "Cancel" }).click();
  await edit.getByRole("button", { name: "Save as reusable rule" }).click();
  const name = edit.getByRole("textbox", { name: "Name of the reusable rule" });
  await expect(name).toBeFocused();
  await name.fill("taken");
  await edit.getByRole("button", { name: "Save rule" }).click();
  await expect(edit.getByRole("alert")).toHaveText("This project already has a reusable rule with that name");
  await name.fill("Full name");
  await edit.getByRole("button", { name: "Save rule" }).click();
  let linked = edit.getByRole("group", { name: "Reusable rule of full_name" });
  await expect(linked).toContainText("first + ' ' + last");
  await expect(linked.getByRole("button", { name: "Detach" })).toBeFocused();
  // AC5: name and text in the grid. AC8: no editable rule box.
  await expect(gridRow(page, "full_name").getByRole("cell", { name: "Concat Full name first + ' ' + last" })).toBeVisible();
  await expect(edit.getByRole("textbox", { name: "Rule for full_name" })).toHaveCount(0);
  await noAxeViolations(page);

  // AC3: pick it on an unmapped row; it waits for a source, and Undo drops it.
  await editRow(page, "label");
  edit = panel(page, "label");
  const picker = edit.getByRole("combobox", { name: "Reusable rule for label" });
  await picker.selectOption({ label: "Full name (Concat)" });
  await edit.getByRole("button", { name: "Use rule" }).click();
  linked = edit.getByRole("group", { name: "Reusable rule of label" });
  await expect(linked).toContainText("Not saved: a concat mapping needs at least one source field.");
  await linked.getByRole("button", { name: "Undo" }).click();
  await expect(linked).toHaveCount(0);
  await picker.selectOption({ label: "Full name (Concat)" });
  await edit.getByRole("button", { name: "Use rule" }).click();
  await edit.getByRole("combobox", { name: "Source for label" }).fill("first_name");
  await edit.getByRole("option", { name: /first_name/ }).click();
  await expect(gridRow(page, "label").locator(".row-status")).toHaveAttribute("data-state", "mapped");
  await expect(linked).not.toContainText("Not saved");

  // AC8: detach copies the text to the row, which can then differ.
  await linked.getByRole("button", { name: "Detach" }).click();
  const text = edit.getByRole("textbox", { name: "Rule for label" });
  await expect(text).toHaveValue("first + ' ' + last");
  await expect(text).toBeFocused();
  await text.fill("mine");
  await text.press("Enter");
  await expect(page.getByRole("status").getByText("Saved label as concat.")).toBeVisible();

  // Removing a linked row's last source unmaps it and ends the link.
  await editRow(page, "full_name");
  edit = panel(page, "full_name");
  const source = edit.getByRole("combobox", { name: "Source for full_name" });
  await source.press("Backspace");
  await expect(edit.getByRole("list", { name: "Picked sources of full_name" }).getByRole("listitem")).toHaveCount(1);
  await source.press("Backspace");
  await expect(edit.getByRole("textbox", { name: "Rule for full_name" })).toBeVisible();
  await expect.poll(async () => (await apiCall<{ mapping_count: number }[]>(page, "GET", `/projects/${s.projectId}/rules`)).map((r) => r.mapping_count)).toEqual([0, 0]);
});

test("US-1701: linking keeps the row's latest sources and takes the rule as it is", async ({ page }) => {
  const s = await seed(page);
  await addRule(page, s, "Unknown", "constant", "N/A");
  await apiCall(page, "PUT", `${s.hop}/mappings`, {
    rows: [
      { target_field_id: s.targets[0], source_field_ids: [s.sources[0]], transform_type: "concat", rule: "a\nb" },
      { target_field_id: s.targets[1], source_field_ids: [], transform_type: "not_needed", rule: "N/A" },
    ],
  });
  await page.goto(`/flows/${s.flowId}`);

  // A source picked while the rule is still being created is kept.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/projects/*/rules", async (route) => {
    await held;
    await route.continue();
  });
  await editRow(page, "full_name");
  let edit = panel(page, "full_name");
  await edit.getByRole("button", { name: "Save as reusable rule" }).click();
  await edit.getByRole("textbox", { name: "Name of the reusable rule" }).fill("Two lines");
  await edit.getByRole("button", { name: "Save rule" }).click();
  await expect(edit.getByRole("button", { name: "Cancel" })).toBeDisabled();
  await edit.getByRole("combobox", { name: "Source for full_name" }).fill("last_name");
  await edit.getByRole("option", { name: /last_name/ }).click();
  release();
  await expect(edit.getByRole("group", { name: "Reusable rule of full_name" })).toBeVisible();
  const row = async (i: number) => {
    const hop = await apiCall<{ mappings: { target_field_id: string; source_field_ids: string[]; rule: string; reusable_rule: { name: string } | null }[] }>(page, "GET", s.hop);
    return hop.mappings.find((m) => m.target_field_id === s.targets[i]);
  };
  await expect.poll(() => row(0)).toMatchObject({ source_field_ids: s.sources, reusable_rule: { name: "Two lines" } });

  // Detached, the text keeps its line break when it is edited.
  await edit.getByRole("button", { name: "Detach" }).click();
  await edit.getByRole("textbox", { name: "Rule for full_name" }).press("End");
  await edit.getByRole("textbox", { name: "Rule for full_name" }).fill("a\nc");
  await edit.getByRole("textbox", { name: "Rule for full_name" }).press("Enter");
  await expect.poll(() => row(0)).toMatchObject({ rule: "a\nc", reusable_rule: null });

  // The rule's text equals the "not needed" reason: it is still the rule's text.
  await editRow(page, "label");
  edit = panel(page, "label");
  await edit.getByRole("combobox", { name: "Reusable rule for label" }).selectOption({ label: "Unknown (Constant)" });
  await edit.getByRole("button", { name: "Use rule" }).click();
  await expect.poll(() => row(1)).toMatchObject({ rule: "N/A", reusable_rule: { name: "Unknown" } });
});

test("US-1701: an old copy of the screen can't undo someone else's change", async ({ page }) => {
  const s = await seed(page);
  const rule = await addRule(page, s);
  await apiCall(page, "PUT", `${s.hop}/mappings`, { rows: [{ target_field_id: s.targets[0], source_field_ids: [s.sources[0]], rule_id: rule.id }] });
  await page.goto(`/flows/${s.flowId}`);
  await editRow(page, "full_name");
  const edit = panel(page, "full_name");
  await expect(edit.getByRole("group", { name: "Reusable rule of full_name" })).toBeVisible();
  // Meanwhile someone detaches the row and writes their own text.
  await apiCall(page, "PUT", `${s.hop}/mappings`, { rows: [{ target_field_id: s.targets[0], rule_id: null, rule: "mine" }] });
  await edit.getByRole("combobox", { name: "Source for full_name" }).fill("last_name");
  await edit.getByRole("option", { name: /last_name/ }).click();
  await expect(edit.getByRole("textbox", { name: "Rule for full_name" })).toHaveValue("mine");

  // A rename in the library leaves a text that changed since the page loaded.
  await page.goto(`/projects/${s.projectId}`);
  await page.getByRole("button", { name: "Edit Full name" }).click();
  await apiCall(page, "PATCH", `/rules/${rule.id}`, { rule: "theirs" });
  const dialog = page.getByRole("dialog", { name: "Full name" });
  await dialog.getByLabel("Name").fill("Whole name");
  await dialog.getByRole("button", { name: "Save rule" }).click();
  await expect(page.getByRole("row", { name: /Whole name Concat theirs/ })).toBeVisible();
});

test("US-1701: a viewer reads the rules but can't change them", async ({ page }) => {
  const s = await seed(page);
  await linkRow(page, s, s.targets[0]!, (await addRule(page, s)).id);
  await page.route("**/api/auth/me", async (route) => {
    const r = await route.fetch();
    await route.fulfill({ response: r, json: { ...(await r.json()), role: "viewer" } });
  });
  await page.goto(`/projects/${s.projectId}`);
  const library = page.getByRole("region", { name: "Rules Library" });
  await expect(library.getByRole("row", { name: /Full name/ })).toBeVisible();
  await expect(library.getByRole("button")).toHaveCount(0);
  await page.goto(`/flows/${s.flowId}`);
  await editRow(page, "full_name");
  const linked = panel(page, "full_name").getByRole("group", { name: "Reusable rule of full_name" });
  await expect(linked).toContainText("Full name");
  await expect(linked.getByRole("button")).toHaveCount(0);
});

test("US-1701: a failed rules request is explained on both screens", async ({ page }) => {
  const s = await seed(page);
  await page.route("**/api/projects/*/rules", (route) => route.fulfill({ status: 503, json: { detail: "Down for a moment" } }));
  await page.goto(`/projects/${s.projectId}`);
  await expect(page.getByRole("region", { name: "Rules Library" }).getByRole("alert")).toHaveText("Down for a moment");
  await page.goto(`/flows/${s.flowId}`);
  await editRow(page, "label");
  await expect(panel(page, "label").getByText("Reusable rules are unavailable: Down for a moment")).toBeVisible();
});

/** A reference dataset `Countries-…` and, with `rule`, a reusable lookup on it. */
async function seedLookup(page: Page, s: Seed, rule = true) {
  const system = await apiCall<{ id: string; name: string }>(page, "POST", "/systems", { name: unique("Ref"), kind: "database" });
  const dataset = async (name: string, ...paths: string[]) => {
    const ds = await apiCall<{ id: string }>(page, "POST", `/systems/${system.id}/datasets`, { name, kind: "table" });
    const ids: string[] = [];
    for (const path of paths) ids.push((await apiCall<{ id: string }>(page, "POST", `/datasets/${ds.id}/fields`, { path, data_type: "TEXT" })).id);
    return { id: ds.id, name, fields: ids };
  };
  const countries = await dataset(unique("Countries"), "iso2", "name", "region");
  const lookup = { reference_dataset_id: countries.id, match_key_field_id: countries.fields[0], return_field_id: countries.fields[1], default_value: "Unknown" };
  const created = rule ? await apiCall<{ id: string }>(page, "POST", `/projects/${s.projectId}/rules`, { name: "Country name", transform_type: "lookup", lookup }) : { id: "" };
  return { system, countries, dataset, ruleId: created.id };
}

test("US-1702: a lookup is made in the Rules Library and edited with a confirm", async ({ page }) => {
  const s = await seed(page);
  const { system, countries, dataset } = await seedLookup(page, s, false);
  const empty = await dataset(unique("Empty"));
  await page.goto(`/projects/${s.projectId}`);
  const library = page.getByRole("region", { name: "Rules Library" });
  await library.getByRole("button", { name: "New rule" }).click();
  let dialog = page.getByRole("dialog", { name: "New rule" });
  await dialog.getByLabel("Name", { exact: true }).fill("Country name");
  await dialog.getByLabel("Type").selectOption("lookup");
  await expect(dialog.getByLabel("Rule", { exact: true })).toHaveCount(0);
  const picker = dialog.getByRole("group", { name: "Reference dataset" });
  const key = dialog.getByLabel("Match key");
  // Without a dataset the form isn't sent: its fields are required.
  await expect(key.getByRole("option")).toHaveText(["Pick a reference dataset first"]);
  await dialog.getByRole("button", { name: "Save rule" }).click();
  await expect(key).toBeFocused();
  await picker.getByLabel("Search datasets").fill(empty.name);
  await picker.getByLabel("Search datasets").press("Enter"); // searches, doesn't save
  await picker.getByRole("button", { name: `${system.name} › ${empty.name}` }).click();
  await expect(key.getByRole("option")).toHaveText(["This dataset has no fields yet"]);
  await picker.getByLabel("Search datasets").fill(countries.name);
  await picker.getByRole("button", { name: `${system.name} › ${countries.name}` }).click();
  await expect(key.getByRole("option")).toHaveText(["Pick a field", "iso2", "name", "region"]);
  await key.selectOption("iso2");
  await dialog.getByLabel("Return field").selectOption("name");
  await dialog.getByLabel("Default value (optional)").fill("Unknown");
  await noAxeViolations(page);
  await dialog.getByRole("button", { name: "Save rule" }).click();
  const text = `${system.name}.${countries.name} by iso2 → name`;
  await expect(library.getByRole("row", { name: `Country name Lookup ${text}, else Unknown 0 mappings` })).toBeVisible();

  // A row uses it like any other rule.
  await page.goto(`/flows/${s.flowId}`);
  await editRow(page, "label");
  const edit = panel(page, "label");
  await edit.getByRole("combobox", { name: "Source for label" }).fill("first_name");
  await edit.getByRole("option", { name: /first_name/ }).click();
  await edit.getByRole("combobox", { name: "Reusable rule for label" }).selectOption({ label: "Country name (Lookup)" });
  await edit.getByRole("button", { name: "Use rule" }).click();
  await expect(gridRow(page, "label").getByRole("cell", { name: `Lookup Country name ${text}, else Unknown` })).toBeVisible();

  // Opening and closing it is no edit; an edit lists the mapping first.
  await page.goto(`/projects/${s.projectId}`);
  await library.getByRole("button", { name: "Edit Country name" }).click();
  dialog = page.getByRole("dialog", { name: "Country name" });
  await expect(dialog.getByLabel("Return field").locator("option:checked")).toHaveText("name");
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();
  await library.getByRole("button", { name: "Edit Country name" }).click();
  await dialog.getByLabel("Return field").selectOption("region");
  await dialog.getByLabel("Default value (optional)").fill("");
  await dialog.getByRole("button", { name: "Save rule" }).click();
  await expect(dialog.getByRole("list", { name: "Mappings this changes" }).getByRole("listitem")).toHaveText([/Load → label/]);
  await dialog.getByRole("button", { name: "Save and change 1 mapping" }).click();
  await expect(library.getByRole("row", { name: `Country name Lookup ${system.name}.${countries.name} by iso2 → region 1 mapping` })).toBeVisible();
});

test("US-1702: a rename keeps someone else's edit, and failed fields are explained", async ({ page }) => {
  const s = await seed(page);
  const { countries, ruleId } = await seedLookup(page, s);
  await page.goto(`/projects/${s.projectId}`);
  await page.getByRole("button", { name: "Edit Country name" }).click();
  const theirs = { reference_dataset_id: countries.id, match_key_field_id: countries.fields[0], return_field_id: countries.fields[2], default_value: null };
  await apiCall(page, "PATCH", `/rules/${ruleId}`, { lookup: theirs });
  let dialog = page.getByRole("dialog", { name: "Country name" });
  await dialog.getByLabel("Name", { exact: true }).fill("Land");
  await dialog.getByRole("button", { name: "Save rule" }).click();
  await expect(page.getByRole("row", { name: /^Land Lookup .* → region 0 mappings/ })).toBeVisible();

  await page.route("**/api/datasets/*/fields", (route) => route.fulfill({ status: 503, json: { detail: "Down for a moment" } }));
  await page.getByRole("button", { name: "Edit Land" }).click();
  dialog = page.getByRole("dialog", { name: "Land" });
  await expect(dialog.getByRole("alert")).toHaveText("Down for a moment");
});

test("US-1702: the reference dataset shows the flows that look it up", async ({ page }) => {
  const s = await seed(page);
  const { countries, ruleId } = await seedLookup(page, s);
  await linkRow(page, s, s.targets[0]!, ruleId);
  await apiCall(page, "PATCH", `/fields/${countries.fields[1]}`, { sensitive: true });
  await page.goto(`/flows/${s.flowId}`);
  await expect(gridRow(page, "full_name").getByRole("cell", { name: /Country name Sensitive/ })).toBeVisible();

  // AC2: the impact report, with its filter kept in the address.
  await page.goto(`/datasets/${countries.id}/impact`);
  const rows = page.getByRole("table").locator("tbody tr");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText(`.${countries.name} by iso2 → name, else Unknown`);
  await expect(rows.first()).toContainText("Looks up");
  await expect(rows.first()).toContainText("Load");
  await page.getByLabel("Side", { exact: true }).selectOption({ label: "Writes to" });
  await expect(page.getByText("No impact rows match the selected filters.")).toBeVisible();
  await page.getByLabel("Side", { exact: true }).selectOption({ label: "Looks up" });
  await expect(page).toHaveURL(/side=lookup/);
  await expect(rows).toHaveCount(2);
  await noAxeViolations(page);
  await page.goto(`/datasets/${countries.id}/impact?side=nonsense`);
  await expect(page.getByLabel("Side", { exact: true })).toHaveValue("");
  await page.goto(`/datasets/${countries.id}/impact?side=lookup`);
  await expect(page.getByLabel("Side", { exact: true })).toHaveValue("lookup");
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(page.getByLabel("Side", { exact: true })).toHaveValue("");

  // "Used in" on the dataset page and in the catalogue.
  await page.goto(`/datasets/${countries.id}`);
  await expect(page.getByRole("row", { name: /Load .* iso2 Lookup/ })).toBeVisible();
  const renamed = unique("Lands");
  await apiCall(page, "PATCH", `/datasets/${countries.id}`, { name: renamed });
  await page.goto(`/catalogue?view=tree&q=${renamed}`);
  await page.getByRole("treeitem", { name: new RegExp(renamed) }).last().click();
  await expect(page.locator(".cat-ref-item__side").first()).toHaveText("Lookup");

  // A field that the lookup reads can't be deleted, and the lookup is named.
  await page.goto(`/datasets/${countries.id}?field=${countries.fields[0]}`);
  await apiCall(page, "PUT", `${s.hop}/mappings`, { rows: [{ target_field_id: s.targets[0], rule_id: null }] });
  const field = page.getByRole("dialog", { name: "iso2" });
  await field.getByRole("button", { name: "Delete field" }).click();
  await field.getByRole("button", { name: "Yes, delete field" }).click();
  await expect(field.getByRole("list", { name: "Lookups reading this field" }).getByRole("listitem")).toHaveText([/› Country name$/]);
});
