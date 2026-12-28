"""US-703 Impact report for a field or dataset, plus .xlsx export."""

import io
import uuid

import pytest
from httpx import AsyncClient
from openpyxl import load_workbook

from src.impact import service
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


async def _project(client: AsyncClient, name: str) -> dict:
    r = await client.post("/api/projects", json={"name": name})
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
    src_fields: list[dict],
    tgt_field: dict,
    transform_type: str = "direct",
    rule: str | None = None,
    note: str | None = None,
    open_question: bool = False,
) -> dict:
    r = await client.put(
        f"/api/flows/{flow['id']}/hops/{src_node['id']}/{tgt_node['id']}/mappings",
        json={
            "rows": [
                {
                    "source_field_ids": [f["id"] for f in src_fields],
                    "target_field_id": tgt_field["id"],
                    "transform_type": transform_type,
                    "rule": rule,
                    "note": note,
                    "open_question": open_question,
                }
            ]
        },
    )
    assert r.status_code == 200, r.text
    return r.json()


async def test_field_and_dataset_impact_report_and_xlsx_export(admin: AsyncClient) -> None:
    """AC1 & AC2: field/dataset impact lists projects, flows, hops, mappings and rules,
    and exports matching .xlsx rows.
    """
    crm = await _system(admin, "CRM")
    dw = await _system(admin, "Warehouse")
    api = await _system(admin, "Orders API", "api")

    customers = await _dataset(admin, crm, "Customers")
    dim_cust = await _dataset(admin, dw, "DimCustomer")
    order_api = await _dataset(admin, api, "OrderPayload", "api_endpoint")

    c_email = await _field(admin, customers, "email")
    c_name = await _field(admin, customers, "full_name")
    dw_email = await _field(admin, dim_cust, "email_addr")
    api_email = await _field(admin, order_api, "customer.email")
    api_label = await _field(admin, order_api, "customer.label")

    p1 = await _project(admin, "Alpha Project")
    p2 = await _project(admin, "Beta Project")

    flow1, n1 = await _flow_with_datasets(admin, p1, "CRM to DW", [customers, dim_cust])
    hop1 = await _map(
        admin,
        flow1,
        n1[0],
        n1[1],
        [c_email],
        dw_email,
        transform_type="expression",
        rule="=LOWER(email)",
        note="Normalize email",
    )
    m_id = hop1["mappings"][0]["id"]
    qr = await admin.post(f"/api/mappings/{m_id}/questions", json={"text": "Normalize email?"})
    assert qr.status_code == 201, qr.text

    flow2, n2 = await _flow_with_datasets(admin, p2, "CRM to API", [customers, order_api])
    await _map(admin, flow2, n2[0], n2[1], [c_email], api_email, transform_type="direct")
    await _map(
        admin,
        flow2,
        n2[0],
        n2[1],
        [c_name, c_email],
        api_label,
        transform_type="concat",
        rule="full_name || ' <' || email || '>'",
    )

    # Field impact for c_email: 2 projects, 2 flows, 3 mappings.
    fr = await admin.get(f"/api/fields/{c_email['id']}/impact")
    assert fr.status_code == 200, fr.text
    f_body = fr.json()
    assert f_body["subject_kind"] == "field"
    assert f_body["subject_name"] == "email"
    assert f_body["project_count"] == 2
    assert f_body["flow_count"] == 2
    assert f_body["mapping_count"] == 3
    assert len(f_body["rows"]) == 3
    assert f_body["rows"][0]["rule"] == "=LOWER(email)"

    # Field .xlsx export has the exact same rows (and keeps '=LOWER(email)' as text).
    fx = await admin.get(f"/api/fields/{c_email['id']}/impact.xlsx")
    assert fx.status_code == 200
    assert "spreadsheetml" in fx.headers["content-type"]
    wb = load_workbook(io.BytesIO(fx.content))
    ws = wb["Impact report"]
    xlsx_rows = list(ws.iter_rows(values_only=True))
    assert len(xlsx_rows) == 1 + len(f_body["rows"])
    assert xlsx_rows[1][0] == "Alpha Project"
    assert xlsx_rows[1][1] == "CRM to DW"
    assert xlsx_rows[1][6] is None  # Business name (US-2207)
    assert xlsx_rows[1][7] == "No"  # Sensitive (US-2201)
    assert xlsx_rows[1][10] == "expression"
    assert xlsx_rows[1][11] == "=LOWER(email)"
    assert ws["L2"].data_type == "s"
    assert xlsx_rows[1][13] == "Yes"

    # Dataset impact for customers also includes all 3 mappings across both fields.
    dr = await admin.get(f"/api/datasets/{customers['id']}/impact")
    assert dr.status_code == 200, dr.text
    d_body = dr.json()
    assert d_body["subject_kind"] == "dataset"
    assert d_body["subject_name"] == "Customers"
    assert d_body["project_count"] == 2
    assert d_body["flow_count"] == 2
    assert d_body["mapping_count"] == 3
    # c_name + c_email in the concat mapping produces 1 row per impacted field occurrence = 4 rows.
    assert len(d_body["rows"]) == 4

    dx = await admin.get(f"/api/datasets/{customers['id']}/impact.xlsx")
    assert dx.status_code == 200
    d_wb = load_workbook(io.BytesIO(dx.content))
    d_rows = list(d_wb["Impact report"].iter_rows(values_only=True))
    assert len(d_rows) == 1 + len(d_body["rows"])


async def test_impact_auth_and_not_found(
    anon: AsyncClient, admin: AsyncClient, login_as: LoginAs
) -> None:
    sys = await _system(admin, "AuthSys")
    ds = await _dataset(admin, sys, "AuthTbl")
    f = await _field(admin, ds, "id")

    assert (await anon.get(f"/api/fields/{f['id']}/impact")).status_code == 401
    assert (await anon.get(f"/api/datasets/{ds['id']}/impact.xlsx")).status_code == 401
    assert (await admin.get(f"/api/fields/{uuid.uuid4()}/impact")).status_code == 404
    assert (await admin.get(f"/api/datasets/{uuid.uuid4()}/impact")).status_code == 404

    viewer = await login_as("viewer")
    assert (await viewer.get(f"/api/fields/{f['id']}/impact")).status_code == 200
    assert (await viewer.get(f"/api/datasets/{ds['id']}/impact.xlsx")).status_code == 200


async def test_parent_object_field_aggregates_impact_lineage_and_usage(
    admin: AsyncClient,
) -> None:
    """US-705: impact, .xlsx export, lineage and usage on a parent object/array field
    aggregate all descendant leaf fields.
    """
    api_sys = await _system(admin, "OrdersAPI", "api")
    dw = await _system(admin, "OrdersDW", "database")

    payload = await _dataset(admin, api_sys, "OrderPayload", "api_endpoint")
    fact = await _dataset(admin, dw, "FactOrderLines", "table")

    sku = await _field(admin, payload, "order.items[].sku", "string")
    qty = await _field(admin, payload, "order.items[].qty", "integer")
    dw_sku = await _field(admin, fact, "sku", "VARCHAR(32)")
    dw_qty = await _field(admin, fact, "qty", "INT")

    proj = await _project(admin, "Order Analytics")
    flow, nodes = await _flow_with_datasets(admin, proj, "Orders to DW", [payload, fact])
    await _map(admin, flow, nodes[0], nodes[1], [sku], dw_sku)
    await _map(admin, flow, nodes[0], nodes[1], [qty], dw_qty)

    fields = (await admin.get(f"/api/datasets/{payload['id']}/fields")).json()
    parent_order = next(f for f in fields if f["path"] == "order")
    parent_items = next(f for f in fields if f["path"] == "order.items[]")

    for parent in (parent_order, parent_items):
        imp = await admin.get(f"/api/fields/{parent['id']}/impact")
        assert imp.status_code == 200, imp.text
        body = imp.json()
        assert body["subject_kind"] == "field"
        assert body["subject_name"] == parent["path"]
        assert body["project_count"] == 1
        assert body["flow_count"] == 1
        assert body["mapping_count"] == 2
        assert {r["field_path"] for r in body["rows"]} == {
            "order.items[].sku",
            "order.items[].qty",
        }

        xlsx = await admin.get(f"/api/fields/{parent['id']}/impact.xlsx")
        assert xlsx.status_code == 200
        wb = load_workbook(io.BytesIO(xlsx.content))
        assert len(list(wb["Impact report"].iter_rows(values_only=True))) == 3

        usage = await admin.get(f"/api/fields/{parent['id']}/usage")
        assert usage.status_code == 200
        assert len(usage.json()["usages"]) == 2

        lin = await admin.get(f"/api/fields/{parent['id']}/lineage")
        assert lin.status_code == 200
        assert {e["target_field"]["path"] for e in lin.json()["downstream"]} == {"sku", "qty"}


async def test_flow_impact_report_and_xlsx_export(anon: AsyncClient, admin: AsyncClient) -> None:
    """US-706: flow impact lists external projects/flows sharing datasets and exports .xlsx."""
    crm = await _system(admin, "FlowImpCRM")
    dw = await _system(admin, "FlowImpDW")
    api_sys = await _system(admin, "FlowImpAPI", "api")

    customers = await _dataset(admin, crm, "Customers")
    dim_cust = await _dataset(admin, dw, "DimCust")
    order_api = await _dataset(admin, api_sys, "OrderAPI", "api_endpoint")

    c_email = await _field(admin, customers, "email")
    dw_email = await _field(admin, dim_cust, "email_addr")
    api_email = await _field(admin, order_api, "customer.email")

    p1 = await _project(admin, "FlowImp Alpha")
    p2 = await _project(admin, "FlowImp Beta")

    flow1, n1 = await _flow_with_datasets(admin, p1, "CRM to DW", [customers, dim_cust])
    await _map(admin, flow1, n1[0], n1[1], [c_email], dw_email)

    flow2, n2 = await _flow_with_datasets(admin, p2, "CRM to API", [customers, order_api])
    await _map(admin, flow2, n2[0], n2[1], [c_email], api_email)

    assert (await anon.get(f"/api/flows/{flow1['id']}/impact")).status_code == 401
    assert (await admin.get(f"/api/flows/{uuid.uuid4()}/impact")).status_code == 404

    r = await admin.get(f"/api/flows/{flow1['id']}/impact")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["subject_kind"] == "flow"
    assert body["subject_name"] == "CRM to DW"
    assert body["project_count"] == 1
    assert body["flow_count"] == 1
    assert body["mapping_count"] == 1
    assert [row["flow_name"] for row in body["rows"]] == ["CRM to API"]

    xr = await admin.get(f"/api/flows/{flow1['id']}/impact.xlsx")
    assert xr.status_code == 200
    wb = load_workbook(io.BytesIO(xr.content))
    rows = list(wb["Impact report"].iter_rows(values_only=True))
    assert len(rows) == 2
    assert "CRM to API" in rows[1]


async def test_impact_follows_the_path_to_its_end(
    admin: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Later mappings are listed as further steps, a loop ends, and other sources stay out."""
    sys = await _system(admin, "PathSys")
    names = ["Screen", "Customer", "Export", "Other"]
    screen, customer, export, other = [await _dataset(admin, sys, n) for n in names]
    typed = await _field(admin, screen, "typed")
    email = await _field(admin, customer, "email")
    contact = await _field(admin, export, "contact")
    unrelated = await _field(admin, other, "unrelated")

    p1 = await _project(admin, "Path one")
    p2 = await _project(admin, "Path two")
    sign_up, n1 = await _flow_with_datasets(admin, p1, "Sign-up", [screen, customer])
    await _map(admin, sign_up, n1[0], n1[1], [typed], email)
    feed, n2 = await _flow_with_datasets(admin, p2, "Feed", [customer, export])
    await _map(admin, feed, n2[0], n2[1], [email], contact)
    back, n3 = await _flow_with_datasets(admin, p2, "Back", [export, screen])
    await _map(admin, back, n3[0], n3[1], [contact], typed)
    extra, n4 = await _flow_with_datasets(admin, p2, "Extra", [other, export])
    await _map(admin, extra, n4[0], n4[1], [unrelated], contact)

    async def steps(path: str) -> list[tuple[str, str, int]]:
        r = await admin.get(f"/api/{path}/impact")
        assert r.status_code == 200, r.text
        return [(row["flow_name"], row["side"], row["step"]) for row in r.json()["rows"]]

    expected = [
        ("Sign-up", "source", 1),
        ("Back", "target", 1),
        ("Feed", "source", 2),
        ("Back", "source", 3),
    ]
    assert await steps(f"fields/{typed['id']}") == expected
    assert await steps(f"datasets/{screen['id']}") == expected
    # The flow's own mapping is left out, what comes after it is not.
    assert await steps(f"flows/{sign_up['id']}") == [
        ("Back", "target", 1),
        ("Feed", "source", 1),
        ("Back", "source", 2),
    ]

    xlsx = await admin.get(f"/api/fields/{typed['id']}/impact.xlsx")
    wb = load_workbook(io.BytesIO(xlsx.content))
    rows = list(wb["Impact report"].iter_rows(values_only=True))
    assert [(row[1], row[-1]) for row in rows] == [
        ("Flow", "Step"),
        ("Sign-up", "1"),
        ("Back", "1"),
        ("Feed", "2"),
        ("Back", "3"),
    ]
    summary = list(wb["Summary"].iter_rows(values_only=True))
    assert summary[-2:] == [("Covers", "Only projects you can access"), ("Complete", "Yes")]

    # A very long path is cut after its nearest steps, and the report says so.
    monkeypatch.setattr(service, "MAX_STEPS", 3)
    report = (await admin.get(f"/api/fields/{typed['id']}/impact")).json()
    assert report["truncated"] is True
    assert [row["step"] for row in report["rows"]] == [1, 1, 2]
    xlsx = await admin.get(f"/api/fields/{typed['id']}/impact.xlsx")
    summary = list(load_workbook(io.BytesIO(xlsx.content))["Summary"].iter_rows(values_only=True))
    assert summary[-1] == ("Complete", "No, further steps were left out")
