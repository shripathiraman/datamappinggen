"""US-304 Flow diagram (API side): each hop's "mapped / total target fields"."""

from httpx import AsyncClient

from tests.conftest import LoginAs
from tests.mapping_fixtures import chain, map_both_hops, save


def _hops(flow: dict) -> list[tuple[str, str, int, int | None]]:
    return [
        (h["source_node_id"], h["target_node_id"], h["mapped"], h["total"]) for h in flow["hops"]
    ]


async def test_hops_count_mapped_and_total_target_fields(
    admin: AsyncClient, login_as: LoginAs
) -> None:
    """AC2: every hop in chain order; total = LEAF target fields (the `order` parent above
    `order.email` isn't counted); mapped = leaf target fields with a mapping."""
    c = await chain(admin)
    n1, n2, n3 = c.nodes
    r = await admin.get(f"/api/flows/{c.flow['id']}")
    # API dataset: order + 3 leaves; DB: 4 flat fields.
    assert _hops(r.json()) == [(n1, n2, 0, 3), (n2, n3, 0, 4)]

    await map_both_hops(admin, c)
    viewer = await login_as("viewer")
    r = await viewer.get(f"/api/flows/{c.flow['id']}")
    assert r.status_code == 200, r.text
    assert _hops(r.json()) == [(n1, n2, 2, 3), (n2, n3, 3, 4)]

    # Clearing a row lowers the count; a multi-source mapping counts once.
    api, db = c.fields[1], c.fields[2]
    await save(admin, c.hop(1), {db["amount"]: []})
    r = await admin.get(f"/api/flows/{c.flow['id']}")
    assert _hops(r.json())[1] == (n2, n3, 2, 4)
    await save(
        admin, c.hop(1), {db["amount"]: [api["order.amount"]], db["status"]: [api["order.name"]]}
    )
    r = await admin.get(f"/api/flows/{c.flow['id']}")
    assert _hops(r.json())[1] == (n2, n3, 4, 4)


async def test_hop_counts_follow_node_changes(admin: AsyncClient) -> None:
    """Node calls return the flow with fresh counts: a new field raises the total, an
    unlinked target has no total, and a move that breaks hops drops their mappings."""
    c = await chain(admin)
    await map_both_hops(admin, c)
    n1, n2, n3 = c.nodes

    r = await admin.post(
        f"/api/datasets/{c.datasets[2]['id']}/fields",
        json={"name": "region", "data_type": "string"},
    )
    assert r.status_code == 201, r.text
    r = await admin.get(f"/api/flows/{c.flow['id']}")
    assert _hops(r.json())[1] == (n2, n3, 3, 5)

    r = await admin.patch(f"/api/nodes/{n3}?confirm=3", json={"dataset_id": None})
    assert r.status_code == 200, r.text
    assert _hops(r.json()) == [(n1, n2, 2, 3), (n2, n3, 0, None)]

    r = await admin.put(
        f"/api/flows/{c.flow['id']}/node-order?confirm=2", json={"node_ids": [n2, n1, n3]}
    )
    assert r.status_code == 200, r.text
    # UI dataset: customer + 2 leaves, plus total -> 3 leaves.
    assert _hops(r.json()) == [(n2, n1, 0, 3), (n1, n3, 0, None)]


async def test_flow_with_fewer_than_two_nodes_has_no_hops(admin: AsyncClient) -> None:
    p = await admin.post("/api/projects", json={"name": "Hopless"})
    r = await admin.post(f"/api/projects/{p.json()['id']}/flows", json={"name": "Blank"})
    assert r.status_code == 201, r.text
    assert r.json()["hops"] == []


async def test_parent_fields_are_not_counted(admin: AsyncClient) -> None:
    """User decision: a hop is complete when every LEAF target field is mapped. A mapping on
    a parent object stays allowed but doesn't count; a field that gains a child stops
    counting as a leaf."""
    c = await chain(admin)
    ui, api = c.fields[0], c.fields[1]
    n1, n2 = c.nodes[0], c.nodes[1]
    await save(
        admin,
        c.hop(0),
        {
            api["order"]: [ui["customer"]],
            api["order.email"]: [ui["customer.email"]],
            api["order.name"]: [ui["customer.name"]],
            api["order.amount"]: [ui["total"]],
        },
    )
    r = await admin.get(f"/api/flows/{c.flow['id']}")
    assert _hops(r.json())[0] == (n1, n2, 3, 3)

    r = await admin.post(
        f"/api/datasets/{c.datasets[1]['id']}/fields",
        json={"path": "order.amount.currency", "data_type": "string"},
    )
    assert r.status_code == 201, r.text
    r = await admin.get(f"/api/flows/{c.flow['id']}")
    # order.amount is a parent now (mapping kept, not counted); currency is a new leaf.
    assert _hops(r.json())[0] == (n1, n2, 2, 3)
