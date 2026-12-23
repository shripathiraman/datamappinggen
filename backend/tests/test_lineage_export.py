"""US-2206: a field's lineage and a whole flow end to end, each as one Excel sheet."""

import io
import uuid

import pytest
from httpx import AsyncClient
from openpyxl import load_workbook

from src.exports import lineage
from tests.conftest import LoginAs
from tests.mapping_fixtures import chain, concat, dataset, fields, map_both_hops, save, system


async def _rows(client: AsyncClient, url: str) -> list[dict[str, str | None]]:
    r = await client.get(url)
    assert r.status_code == 200, r.text
    ws = load_workbook(io.BytesIO(r.content)).worksheets[0]
    header, *rows = ws.iter_rows()
    assert all(cell.data_type != "f" for row in rows for cell in row)
    names = [c.value for c in header]
    return [dict(zip(names, (c.value for c in row), strict=False)) for row in rows]


async def test_field_lineage_has_one_row_per_step(admin: AsyncClient, login_as: LoginAs) -> None:
    """AC1/AC4, read by a viewer."""
    c = await chain(admin)
    await map_both_hops(admin, c)
    email = c.fields[1]["order.email"]
    r = await admin.patch(f"/api/fields/{email}", json={"business_name": "=Order email"})
    assert r.status_code == 200, r.text

    viewer = await login_as("viewer")
    rows = await _rows(viewer, f"/api/fields/{email}/lineage.xlsx")
    assert [
        (r["Direction"], r["Step"], r["Source field"], r["Target field"]) for r in rows[:1]
    ] == [("Upstream", "1", "customer.email", "order.email")]
    assert {
        (r["Direction"], r["Target field"], r["Transformation"], r["Rule"]) for r in rows[1:]
    } == {
        ("Downstream", "email", "direct", None),
        ("Downstream", "full_name", "concat", "Join with a space"),
    }
    first = rows[0]
    assert first["Project"].startswith("Retail")
    assert (first["Flow"], first["Hop"]) == ("Checkout", "Checkout form → POST /orders")
    assert first["Source system"] == c.systems[0]["name"]
    assert first["Source dataset"] == "Checkout form"
    assert first["Source business name"] is None
    assert first["Target system"] == c.systems[1]["name"]
    assert first["Target dataset"] == "POST /orders"
    assert first["Target business name"] == "=Order email"


async def test_end_to_end_follows_each_final_field_to_the_start(admin: AsyncClient) -> None:
    """AC2/AC3/AC4: chain left to right, unmapped steps blank, text never a formula."""
    c = await chain(admin)
    await map_both_hops(admin, c)
    _, api, db = c.fields
    await save(
        admin,
        c.hop(1),
        {
            db["amount"]: {
                "source_field_ids": [api["order.amount"]],
                "transform_type": "expression",
                "rule": "=order.amount*2",
                "note": "=check",
            },
            db["status"]: {"source_field_ids": [], "note": "Ask sales"},
        },
    )
    r = await admin.patch(f"/api/fields/{db['amount']}", json={"business_name": "Order amount"})
    assert r.status_code == 200, r.text

    rows = {
        r["Target field"]: r
        for r in await _rows(admin, f"/api/flows/{c.flow['id']}/end-to-end.xlsx")
    }
    assert list(rows) == ["email", "full_name", "amount", "status"]
    assert rows["amount"] == {
        "Path": "Checkout form → POST /orders → orders",
        "Target field": "amount",
        "Business name": "Order amount",
        "Type": "string",
        "Step 1 source fields": "total",
        "Step 1 transformation": "direct",
        "Step 1 rule": None,
        "Step 1 note": None,
        "Step 2 source fields": "order.amount",
        "Step 2 transformation": "expression",
        "Step 2 rule": "=order.amount*2",
        "Step 2 note": "=check",
    }
    # Two sources, of which the first step fills one.
    name = rows["full_name"]
    assert name["Step 2 source fields"] == "order.name\norder.email"
    assert name["Step 1 source fields"] == "customer.email"
    # Only a note: still unmapped, so nothing but the note shows.
    status = rows["status"]
    assert status["Step 2 note"] == "Ask sales"
    assert {v for k, v in status.items() if k.startswith("Step") and k != "Step 2 note"} == {None}


async def test_end_to_end_names_each_field_when_a_step_fills_several(admin: AsyncClient) -> None:
    c = await chain(admin)
    ui, api, db = c.fields
    await save(
        admin,
        c.hop(0),
        {
            api["order.name"]: concat(ui["customer.name"], ui["total"], rule="Trim"),
            api["order.email"]: [ui["customer.email"]],
        },
    )
    # Reading the whole `order` object reads the fields inside it.
    await save(admin, c.hop(1), {db["full_name"]: [api["order"]]})
    rows = await _rows(admin, f"/api/flows/{c.flow['id']}/end-to-end.xlsx")
    row = next(r for r in rows if r["Target field"] == "full_name")
    assert row["Step 2 source fields"] == "order"
    assert row["Step 1 source fields"].split("\n") == ["customer.email", "customer.name", "total"]
    assert row["Step 1 transformation"] == "order.email: direct\norder.name: concat"
    assert row["Step 1 rule"] == "order.name: Trim"


async def test_branching_flow_has_a_row_per_path(
    admin: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC3: UI → API → DB plus UI → DB, and a second final node with no dataset."""
    c = await chain(admin)
    await map_both_hops(admin, c)
    ui, _, db = c.fields
    flow_url = f"/api/flows/{c.flow['id']}"
    r = await admin.post(
        f"{flow_url}/edges", json={"source_node_id": c.nodes[0], "target_node_id": c.nodes[2]}
    )
    assert r.status_code == 201, r.text
    await save(admin, c.hop(0, 2), {db["status"]: [ui["total"]]})
    r = await admin.post(f"{flow_url}/nodes", json={"node_type": "File", "label": "Archive"})
    assert r.status_code == 201, r.text
    archive = next(n["id"] for n in r.json()["nodes"] if n["label"] == "Archive")
    r = await admin.post(
        f"{flow_url}/edges", json={"source_node_id": c.nodes[1], "target_node_id": archive}
    )
    assert r.status_code == 201, r.text

    rows = await _rows(admin, f"{flow_url}/end-to-end.xlsx")
    long, short = "Checkout form → POST /orders → orders", "Checkout form → orders"
    assert sorted((r["Path"], r["Target field"]) for r in rows) == sorted(
        (path, f) for path in (long, short) for f in ("email", "full_name", "amount", "status")
    )
    by_key = {(r["Path"], r["Target field"]): r for r in rows}
    assert by_key[short, "status"]["Step 1 source fields"] == "total"
    assert by_key[short, "email"]["Step 1 source fields"] is None
    assert by_key[long, "email"]["Step 1 source fields"] == "customer.email"
    assert by_key[long, "status"]["Step 2 source fields"] is None

    monkeypatch.setattr(lineage, "MAX_ROWS", 3)
    rows = await _rows(admin, f"{flow_url}/end-to-end.xlsx")
    assert len(rows) == 4
    assert rows[-1]["Path"] == "Stopped after 3 rows. This flow has more."


async def test_empty_flow_and_unknown_ids(admin: AsyncClient) -> None:
    p = (await admin.post("/api/projects", json={"name": "Empty"})).json()
    flow = (await admin.post(f"/api/projects/{p['id']}/flows", json={"name": "None"})).json()
    assert await _rows(admin, f"/api/flows/{flow['id']}/end-to-end.xlsx") == []
    s = await system(admin, "Alone")
    d = await dataset(admin, s["id"], "t")
    (field_id,) = (await fields(admin, d["id"], "a")).values()
    assert await _rows(admin, f"/api/fields/{field_id}/lineage.xlsx") == []
    for url in (f"flows/{uuid.uuid4()}/end-to-end", f"fields/{uuid.uuid4()}/lineage"):
        assert (await admin.get(f"/api/{url}.xlsx")).status_code == 404
