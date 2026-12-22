"""US-2204: source fields a hop never uses."""

import io

from httpx import AsyncClient
from openpyxl import load_workbook

from tests.mapping_fixtures import chain, concat, fields, save


async def _hops(client: AsyncClient, flow_id: str) -> list[dict]:
    return (await client.get(f"/api/flows/{flow_id}")).json()["hops"]


async def test_counts_leaf_source_fields_no_mapping_uses(admin: AsyncClient) -> None:
    """AC1/AC3: per hop, leaves only, each field once; completeness doesn't move."""
    c = await chain(admin)
    _, api, db = c.fields
    assert [h["unused_sources"] for h in await _hops(admin, c.flow["id"])] == [3, 3]

    # Two mappings read order.email; the parent `order` and a "not needed" row use no leaf.
    await save(
        admin,
        c.hop(1),
        {
            db["email"]: [api["order.email"]],
            db["full_name"]: concat(api["order.name"], api["order.email"]),
            db["amount"]: [api["order"]],
            db["status"]: {"transform_type": "not_needed", "rule": "Set by a trigger"},
        },
    )
    before = await _hops(admin, c.flow["id"])
    assert [h["unused_sources"] for h in before] == [3, 1]

    await fields(admin, c.datasets[1]["id"], "order.coupon")
    after = await _hops(admin, c.flow["id"])
    assert after[1]["unused_sources"] == 2
    assert after[1]["percent"] == before[1]["percent"] == 100


async def test_no_count_without_a_source_dataset(admin: AsyncClient) -> None:
    c = await chain(admin)
    r = await admin.patch(f"/api/nodes/{c.nodes[0]}", json={"dataset_id": None})
    assert [h["unused_sources"] for h in r.json()["hops"]] == [None, 3]


async def test_flow_export_lists_them(admin: AsyncClient) -> None:
    """AC4."""
    c = await chain(admin)
    ui, api, _ = c.fields
    await save(admin, c.hop(0), {api["order.email"]: [ui["customer.email"]]})
    r = await admin.get(f"/api/flows/{c.flow['id']}/export.xlsx")
    wb = load_workbook(io.BytesIO(r.content))
    header, *rows = wb["Unused source fields"].iter_rows(values_only=True)
    assert header == ("Sheet", "Source", "Target", "Source field", "Type")
    first, second = wb.sheetnames[:2]
    form, post, orders = "Checkout form", "POST /orders", "orders"
    assert rows == [
        (first, form, post, "customer.name", "string"),
        (first, form, post, "total", "string"),
        (second, post, orders, "order.email", "string"),
        (second, post, orders, "order.name", "string"),
        (second, post, orders, "order.amount", "string"),
    ]
