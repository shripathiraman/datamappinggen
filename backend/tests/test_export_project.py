"""US-803 Export a whole project to Excel (.xlsx): summary sheet + one sheet per flow hop."""

import io
import uuid

from httpx import AsyncClient
from openpyxl import load_workbook

from tests.conftest import LoginAs


async def _system(client: AsyncClient, name: str, kind: str = "database") -> dict:
    r = await client.post("/api/systems", json={"name": name, "kind": kind})
    assert r.status_code == 201, r.text
    return r.json()


async def _dataset(client: AsyncClient, sys: dict, name: str, kind: str = "table") -> dict:
    r = await client.post(f"/api/systems/{sys['id']}/datasets", json={"name": name, "kind": kind})
    assert r.status_code == 201, r.text
    return r.json()


async def _field(client: AsyncClient, ds: dict, path: str, data_type: str = "VARCHAR(40)") -> dict:
    r = await client.post(
        f"/api/datasets/{ds['id']}/fields", json={"path": path, "data_type": data_type}
    )
    assert r.status_code == 201, r.text
    return r.json()


async def _project(client: AsyncClient, name: str, description: str | None = None) -> dict:
    r = await client.post("/api/projects", json={"name": name, "description": description})
    assert r.status_code == 201, r.text
    return r.json()


async def _flow_with_datasets(
    client: AsyncClient, project: dict, name: str, datasets: list[dict]
) -> tuple[dict, list[dict]]:
    r = await client.post(f"/api/projects/{project['id']}/flows", json={"name": name})
    assert r.status_code == 201, r.text
    flow = r.json()
    nodes: list[dict] = []
    for ds in datasets:
        nr = await client.post(
            f"/api/flows/{flow['id']}/nodes",
            json={"node_type": "DB", "dataset_id": ds["id"], "label": ds["name"]},
        )
        assert nr.status_code == 201, nr.text
        nodes = nr.json()["nodes"]
    return flow, nodes


async def _map(
    client: AsyncClient,
    flow: dict,
    src_node: dict,
    tgt_node: dict,
    src_field: dict,
    tgt_field: dict,
    transform_type: str = "direct",
    rule: str | None = None,
) -> None:
    r = await client.put(
        f"/api/flows/{flow['id']}/hops/{src_node['id']}/{tgt_node['id']}/mappings",
        json={
            "rows": [
                {
                    "source_field_ids": [src_field["id"]],
                    "target_field_id": tgt_field["id"],
                    "transform_type": transform_type,
                    "rule": rule,
                }
            ]
        },
    )
    assert r.status_code == 200, r.text


async def test_export_project_has_summary_and_one_sheet_per_flow_hop(admin: AsyncClient) -> None:
    """US-803 AC1: project export has Summary + one sheet per hop across all flows."""
    sys = await _system(admin, "Core")
    ds_a = await _dataset(admin, sys, "Orders")
    ds_b = await _dataset(admin, sys, "Staging")
    ds_c = await _dataset(admin, sys, "Warehouse")

    fa = await _field(admin, ds_a, "order_id")
    fb = await _field(admin, ds_b, "ord_id")
    fc = await _field(admin, ds_c, "id")

    proj = await _project(admin, "Order Pipeline", description="End-to-end order sync")
    f1, n1 = await _flow_with_datasets(admin, proj, "Ingest", [ds_a, ds_b, ds_c])
    await _map(admin, f1, n1[0], n1[1], fa, fb, "direct")
    await _map(admin, f1, n1[1], n1[2], fb, fc, "expression", "=TRIM(ord_id)")

    f2, n2 = await _flow_with_datasets(admin, proj, "DirectSync", [ds_a, ds_c])
    await _map(admin, f2, n2[0], n2[1], fa, fc, "direct")

    r = await admin.get(f"/api/projects/{proj['id']}/export.xlsx")
    assert r.status_code == 200
    assert "spreadsheetml" in r.headers["content-type"]
    assert 'filename="Order-Pipeline.xlsx"' in r.headers["content-disposition"]

    wb = load_workbook(io.BytesIO(r.content))
    # 2 hops in Ingest + 1 hop in DirectSync + Summary = 4 sheets.
    assert len(wb.sheetnames) == 4
    assert wb.sheetnames[-1] == "Summary"

    summary_rows = list(wb["Summary"].iter_rows(values_only=True))
    summary_kv = {row[0]: row[1] for row in summary_rows if len(row) >= 2 and row[0]}
    assert summary_kv["Project"] == "Order Pipeline"
    assert summary_kv["Flows"] == "2"
    assert summary_kv["Total hops"] == "3"
    assert summary_kv["Total mapped"] == "3"

    # Every hop sheet is <= 31 chars and formula-like rules remain text.
    hop_sheets = [s for s in wb.sheetnames if s != "Summary"]
    assert all(len(s) <= 31 for s in hop_sheets)
    ingest_hop2 = wb[hop_sheets[2]]  # sorted by flow name: DirectSync (1), Ingest (2, 3)
    rows = list(ingest_hop2.iter_rows(values_only=True))
    assert rows[1][3] == "=TRIM(ord_id)"
    assert ingest_hop2["D2"].data_type == "s"


async def test_export_project_auth_and_not_found(
    anon: AsyncClient, admin: AsyncClient, login_as: LoginAs
) -> None:
    proj = await _project(admin, "EmptyProj")

    assert (await anon.get(f"/api/projects/{proj['id']}/export.xlsx")).status_code == 401
    assert (await admin.get(f"/api/projects/{uuid.uuid4()}/export.xlsx")).status_code == 404

    viewer = await login_as("viewer")
    r = await viewer.get(f"/api/projects/{proj['id']}/export.xlsx")
    assert r.status_code == 200
    wb = load_workbook(io.BytesIO(r.content))
    assert wb.sheetnames == ["Summary"]
