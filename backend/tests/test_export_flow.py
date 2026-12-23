"""US-801: export a flow's mappings to Excel (.xlsx) with one sheet per hop + summary."""

import io
import uuid

from httpx import AsyncClient
from openpyxl import Workbook, load_workbook

from src.imports.templates import MAPPINGS
from tests.conftest import LoginAs
from tests.mapping_fixtures import chain, save

EXPECTED_HEADER = (*(c.name for c in MAPPINGS.columns), *MAPPINGS.export_only)


def _extract_sheet_xlsx(source_wb, sheet_name: str) -> bytes:
    """Copy a single sheet from an exported workbook into a standalone .xlsx for US-503."""
    out_wb = Workbook()
    dst = out_wb.active
    assert dst is not None
    dst.title = sheet_name
    for row in source_wb[sheet_name].iter_rows(values_only=True):
        dst.append(list(row))
    buf = io.BytesIO()
    out_wb.save(buf)
    return buf.getvalue()


async def test_export_flow_xlsx_sheets_summary_and_formula_safety(admin: AsyncClient) -> None:
    """AC1: one sheet per hop with MAPPINGS columns + Summary sheet, and '=...' stored as text."""
    c = await chain(admin, name="Order Export")
    ui, api, db = c.fields[0], c.fields[1], c.fields[2]

    hop0 = await save(
        admin,
        c.hop(0),
        {
            api["order.email"]: {
                "source_field_ids": [ui["customer.email"]],
                "transform_type": "expression",
                "rule": "=LOWER(customer.email)",
                "note": "Normalize email",
            },
            api["order.amount"]: {
                "source_field_ids": [ui["total"]],
                "transform_type": "direct",
            },
        },
    )
    email_m = next(m for m in hop0["mappings"] if m["target_field_id"] == api["order.email"])
    assert (
        await admin.post(f"/api/mappings/{email_m['id']}/questions", json={"text": "Normalize?"})
    ).status_code == 201
    await save(
        admin,
        c.hop(1),
        {
            db["email"]: [api["order.email"]],
            db["status"]: {
                "source_field_ids": [],
                "transform_type": "constant",
                "rule": "NEW",
                "note": "Default order status",
            },
        },
    )

    resp = await admin.get(f"/api/flows/{c.flow['id']}/export.xlsx")
    assert resp.status_code == 200, resp.text
    assert "spreadsheetml" in resp.headers["content-type"]
    assert 'filename="Order-Export.xlsx"' in resp.headers["content-disposition"]

    wb = load_workbook(io.BytesIO(resp.content))
    assert len(wb.sheetnames) == 4
    assert wb.sheetnames[-2:] == ["Unused source fields", "Summary"]
    hop1_name, hop2_name = wb.sheetnames[0], wb.sheetnames[1]
    assert len(hop1_name) <= 31
    assert len(hop2_name) <= 31
    assert "/" not in hop1_name and "/" not in hop2_name

    # Hop 1 sheet has exact MAPPINGS header and '=...' stored as text.
    ws1 = wb[hop1_name]
    rows1 = list(ws1.iter_rows(values_only=True))
    assert rows1[0] == EXPECTED_HEADER
    by_target1 = {r[1]: r for r in rows1[1:]}
    email_row = by_target1["order.email"]
    assert email_row[0] == "customer.email"
    assert email_row[2] == "expression"
    assert email_row[3] == "=LOWER(customer.email)"
    assert email_row[4] == "Normalize email"
    assert email_row[5] == "yes"

    # Verify the formula-like cell is text-typed (data_type == 's', number_format == '@').
    rule_col = EXPECTED_HEADER.index("rule") + 1
    email_row_idx = next(i for i, r in enumerate(rows1[1:], start=2) if r[1] == "order.email")
    rule_cell = ws1.cell(row=email_row_idx, column=rule_col)
    assert rule_cell.data_type == "s"
    assert rule_cell.number_format == "@"

    # Hop 2 sheet has constant rule and unmapped target rows.
    ws2 = wb[hop2_name]
    rows2 = list(ws2.iter_rows(values_only=True))
    assert rows2[0] == EXPECTED_HEADER
    by_target2 = {r[1]: r for r in rows2[1:]}
    assert by_target2["status"][2] == "constant"
    assert by_target2["status"][3] == "NEW"
    assert by_target2["status"][4] == "Default order status"
    assert by_target2["amount"][2] in (None, "")

    # Summary sheet contains flow metadata and hop counts.
    summary_rows = list(wb["Summary"].iter_rows(values_only=True))
    kv = {r[0]: r[1] for r in summary_rows if len(r) >= 2 and r[0] is not None}
    assert kv["Flow"] == "Order Export"
    assert kv["Hops"] == "2"
    # US-2104: order.email has an Open question, so 3 of the 4 mapped rows count as mapped.
    assert kv["Total mapped"] == "3"


async def test_export_flow_round_trip_reimport_us503(admin: AsyncClient) -> None:
    """AC2: exported hop sheets can be re-imported cleanly via US-503."""
    c = await chain(admin, name="Round Trip")
    ui, api, db = c.fields[0], c.fields[1], c.fields[2]

    await save(
        admin,
        c.hop(0),
        {
            api["order.email"]: {
                "source_field_ids": [ui["customer.email"]],
                "transform_type": "expression",
                "rule": "=TRIM(customer.email)",
            },
        },
    )
    await save(
        admin,
        c.hop(1),
        {
            db["email"]: [api["order.email"]],
            db["amount"]: [api["order.amount"]],
        },
    )

    resp = await admin.get(f"/api/flows/{c.flow['id']}/export.xlsx")
    assert resp.status_code == 200
    wb = load_workbook(io.BytesIO(resp.content))

    # Re-importing the workbook directly into hop 1 (first sheet) reports all rows unchanged/skip.
    r1 = await admin.post(
        f"/api/imports/flows/{c.flow['id']}/hops/{c.nodes[0]}/{c.nodes[1]}/mappings",
        content=resp.content,
        headers={"content-type": "application/octet-stream"},
    )
    assert r1.status_code == 200, r1.text
    statuses1 = {row["status"] for row in r1.json()["rows"]}
    assert statuses1 <= {"unchanged", "skip"}, r1.json()
    assert r1.json()["counts"]["error"] == 0

    # Extracting hop 2's sheet and importing into a new flow over the same datasets creates
    # the mappings.
    copy_resp = await admin.post(
        f"/api/projects/{c.flow['project_id']}/flows",
        json={"name": "Round Trip Copy", "scenario": 1},
    )
    assert copy_resp.status_code == 201, copy_resp.text
    copy_flow = copy_resp.json()
    for node, ds in zip(copy_flow["nodes"], c.datasets, strict=True):
        patch_r = await admin.patch(f"/api/nodes/{node['id']}", json={"dataset_id": ds["id"]})
        assert patch_r.status_code == 200, patch_r.text

    hop2_bytes = _extract_sheet_xlsx(wb, wb.sheetnames[1])
    copy_nodes = [n["id"] for n in copy_flow["nodes"]]
    r2 = await admin.post(
        f"/api/imports/flows/{copy_flow['id']}/hops/{copy_nodes[1]}/{copy_nodes[2]}/mappings",
        content=hop2_bytes,
        headers={"content-type": "application/octet-stream"},
    )
    assert r2.status_code == 200, r2.text
    body2 = r2.json()
    assert body2["counts"]["error"] == 0
    assert body2["counts"]["new"] == 2


async def test_export_flow_auth_and_not_found(
    anon: AsyncClient, admin: AsyncClient, login_as: LoginAs
) -> None:
    """Viewers can export; anonymous gets 401; unknown flow gets 404."""
    c = await chain(admin, name="Auth Export")

    assert (await anon.get(f"/api/flows/{c.flow['id']}/export.xlsx")).status_code == 401
    assert (await admin.get(f"/api/flows/{uuid.uuid4()}/export.xlsx")).status_code == 404

    viewer = await login_as("viewer")
    vr = await viewer.get(f"/api/flows/{c.flow['id']}/export.xlsx")
    assert vr.status_code == 200
    assert "spreadsheetml" in vr.headers["content-type"]
