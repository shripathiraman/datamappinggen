import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { ADMIN, apiCall, signIn } from "./helpers";

test("US-702: field lineage shows upstream and downstream hops across flows with no axe violations", async ({
  page,
}) => {
  const tok = crypto.randomUUID().replaceAll("-", "").slice(0, 10);
  await signIn(page, ADMIN.username, ADMIN.password);

  const sys = await apiCall<{ id: string }>(page, "POST", "/systems", {
    name: `LinSys ${tok}`,
    kind: "database",
  });
  const dsSrc = await apiCall<{ id: string }>(page, "POST", `/systems/${sys.id}/datasets`, {
    name: `Src ${tok}`,
    kind: "table",
  });
  const dsMid = await apiCall<{ id: string }>(page, "POST", `/systems/${sys.id}/datasets`, {
    name: `Mid ${tok}`,
    kind: "table",
  });
  const dsDst = await apiCall<{ id: string }>(page, "POST", `/systems/${sys.id}/datasets`, {
    name: `Dst ${tok}`,
    kind: "table",
  });

  const fSrc = await apiCall<{ id: string }>(page, "POST", `/datasets/${dsSrc.id}/fields`, {
    path: `src_col_${tok}`,
    data_type: "VARCHAR(40)",
  });
  const fMid = await apiCall<{ id: string }>(page, "POST", `/datasets/${dsMid.id}/fields`, {
    path: `mid_col_${tok}`,
    data_type: "VARCHAR(40)",
  });
  const fDst = await apiCall<{ id: string }>(page, "POST", `/datasets/${dsDst.id}/fields`, {
    path: `dst_col_${tok}`,
    data_type: "VARCHAR(40)",
  });

  const proj = await apiCall<{ id: string }>(page, "POST", "/projects", {
    name: `LinProj ${tok}`,
  });

  const flow1 = await apiCall<{ id: string }>(page, "POST", `/projects/${proj.id}/flows`, {
    name: `Ingest ${tok}`,
  });
  const f1n1 = await apiCall<{ nodes: Array<{ id: string }> }>(
    page,
    "POST",
    `/flows/${flow1.id}/nodes`,
    { node_type: "DB", dataset_id: dsSrc.id, label: `Src ${tok}` },
  );
  const f1n2 = await apiCall<{ nodes: Array<{ id: string }> }>(
    page,
    "POST",
    `/flows/${flow1.id}/nodes`,
    { node_type: "DB", dataset_id: dsMid.id, label: `Mid ${tok}` },
  );
  await apiCall(
    page,
    "PUT",
    `/flows/${flow1.id}/hops/${f1n1.nodes[0].id}/${f1n2.nodes[1].id}/mappings`,
    {
      rows: [
        {
          source_field_ids: [fSrc.id],
          target_field_id: fMid.id,
          transform_type: "direct",
        },
      ],
    },
  );

  const flow2 = await apiCall<{ id: string }>(page, "POST", `/projects/${proj.id}/flows`, {
    name: `Publish ${tok}`,
  });
  const f2n1 = await apiCall<{ nodes: Array<{ id: string }> }>(
    page,
    "POST",
    `/flows/${flow2.id}/nodes`,
    { node_type: "DB", dataset_id: dsMid.id, label: `Mid ${tok}` },
  );
  const f2n2 = await apiCall<{ nodes: Array<{ id: string }> }>(
    page,
    "POST",
    `/flows/${flow2.id}/nodes`,
    { node_type: "DB", dataset_id: dsDst.id, label: `Dst ${tok}` },
  );
  await apiCall(
    page,
    "PUT",
    `/flows/${flow2.id}/hops/${f2n1.nodes[0].id}/${f2n2.nodes[1].id}/mappings`,
    {
      rows: [
        {
          source_field_ids: [fMid.id],
          target_field_id: fDst.id,
          transform_type: "expression",
          rule: "UPPER(mid)",
        },
      ],
    },
  );

  // Open mid_col in dataset page and switch to Lineage tab.
  await page.goto(`/datasets/${dsMid.id}?field=${fMid.id}`);
  const dialog = page.getByRole("dialog", { name: `mid_col_${tok}` });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("tab", { name: "Lineage" }).click();

  const upstream = dialog.getByRole("region", { name: "Upstream lineage" });
  await expect(upstream.getByText(`src_col_${tok}`)).toBeVisible();
  await expect(upstream.getByRole("link", { name: `Ingest ${tok}` })).toBeVisible();

  const downstream = dialog.getByRole("region", { name: "Downstream lineage" });
  await expect(downstream.getByText(`dst_col_${tok}`)).toBeVisible();
  await expect(downstream.getByRole("link", { name: `Publish ${tok}` })).toBeVisible();

  // Open full lineage page and verify axe WCAG AA compliance.
  await dialog.getByRole("link", { name: "Open full lineage page" }).click();
  await expect(page).toHaveURL(new RegExp(`/fields/${fMid.id}/lineage`));
  await expect(page.getByRole("heading", { level: 1, name: new RegExp(`mid_col_${tok}`) })).toBeVisible();

  const scan = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(scan.violations).toEqual([]);
});
