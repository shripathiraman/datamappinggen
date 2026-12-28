"""US-401 Map fields between adjacent nodes (API side)."""

import uuid

from httpx import AsyncClient

from tests.conftest import LoginAs
from tests.mapping_fixtures import chain, concat, map_both_hops, save


async def test_hop_lists_target_fields_as_tree_and_source_fields(
    admin: AsyncClient, login_as: LoginAs
) -> None:
    """AC1 (API side): the target dataset's fields, nested ones with their parent link."""
    c = await chain(admin)
    viewer = await login_as("viewer")
    r = await viewer.get(c.hop(0))
    assert r.status_code == 200, r.text
    hop = r.json()
    assert hop["source_node"]["id"] == c.nodes[0] and hop["target_node"]["id"] == c.nodes[1]
    assert hop["target_node"]["dataset"]["name"] == "POST /orders"
    targets = {f["path"]: f for f in hop["target_fields"]}
    assert set(targets) == {"order", "order.email", "order.name", "order.amount"}
    assert targets["order.email"]["parent_field_id"] == targets["order"]["id"]
    assert targets["order"]["parent_field_id"] is None
    assert {f["path"] for f in hop["source_fields"]} == set(c.fields[0])
    assert hop["mappings"] == []


async def test_suggest_mappings_by_normalized_name_only_for_unmapped_targets(
    admin: AsyncClient,
) -> None:
    """US-406 AC1: case and separators are ignored; mapped and ambiguous rows are skipped."""
    c = await chain(admin)
    source = await admin.post(
        f"/api/datasets/{c.datasets[0]['id']}/fields",
        json={"path": "CustomerId", "data_type": "string"},
    )
    target = await admin.post(
        f"/api/datasets/{c.datasets[1]['id']}/fields",
        json={"path": "customer_id", "data_type": "string"},
    )
    assert source.status_code == target.status_code == 201
    source_id, target_id = source.json()["id"], target.json()["id"]

    # The existing email match is omitted once mapped.
    await save(admin, c.hop(0), {c.fields[1]["order.email"]: [c.fields[0]["customer.email"]]})
    r = await admin.get(f"{c.hop(0)}/suggestions")
    assert r.status_code == 200, r.text
    pairs = {(s["target_field_id"], s["source_field_id"]) for s in r.json()}
    assert (target_id, source_id) in pairs
    assert (c.fields[1]["order.email"], c.fields[0]["customer.email"]) not in pairs

    # A second target with the same normalized name makes a one-to-many match ambiguous.
    nested_target = await admin.post(
        f"/api/datasets/{c.datasets[1]['id']}/fields",
        json={"path": "other.customer_id", "data_type": "string"},
    )
    assert nested_target.status_code == 201
    r = await admin.get(f"{c.hop(0)}/suggestions")
    assert r.status_code == 200, r.text
    assert target_id not in {s["target_field_id"] for s in r.json()}

    # A second source whose name normalizes identically also makes the match ambiguous.
    duplicate = await admin.post(
        f"/api/datasets/{c.datasets[0]['id']}/fields",
        json={"path": "customer-id", "data_type": "string"},
    )
    assert duplicate.status_code == 201
    r = await admin.get(f"{c.hop(0)}/suggestions")
    assert r.status_code == 200, r.text
    assert target_id not in {s["target_field_id"] for s in r.json()}


async def test_save_sets_ordered_sources_and_empty_list_removes(admin: AsyncClient) -> None:
    """AC2 (API side): one or several source fields per target row, kept in pick order."""
    c = await chain(admin)
    api, db = c.fields[1], c.fields[2]
    hop = await save(
        admin,
        c.hop(1),
        {
            db["full_name"]: concat(api["order.name"], api["order.email"], api["order.name"]),
            db["email"]: [api["order.email"]],
        },
    )
    by_target = {m["target_field_id"]: m for m in hop["mappings"]}
    # Duplicates collapse; the order of the first pick stays.
    assert by_target[db["full_name"]]["source_field_ids"] == [api["order.name"], api["order.email"]]
    assert by_target[db["email"]]["transform_type"] == "direct"
    assert by_target[db["email"]]["audit"]["created_by"]["username"] == "admin"

    # Rows not in the body stay; an empty list removes that row's mapping.
    hop = await save(admin, c.hop(1), {db["email"]: []})
    assert [m["target_field_id"] for m in hop["mappings"]] == [db["full_name"]]

    # Replacing the sources edits the same mapping (and keeps its type and rule).
    first = hop["mappings"][0]
    hop = await save(admin, c.hop(1), {db["full_name"]: [api["order.email"]]})
    assert hop["mappings"][0]["transform_type"] == "concat"
    assert hop["mappings"][0]["id"] == first["id"]
    assert hop["mappings"][0]["source_field_ids"] == [api["order.email"]]
    assert hop["mappings"][0]["audit"]["updated_at"] >= first["audit"]["updated_at"]


async def test_non_adjacent_nodes_are_rejected(admin: AsyncClient) -> None:
    """AC3: node 1 → node 3 skips node 2; node 2 → node 1 runs backwards. Both 422."""
    c = await chain(admin)
    ui, db = c.fields[0], c.fields[2]
    body = {"rows": [{"target_field_id": db["email"], "source_field_ids": [ui["customer.email"]]}]}
    for url in (c.hop(0, 2), c.hop(1, 0), c.hop(0, 0)):
        r = await admin.put(f"{url}/mappings", json=body)
        assert r.status_code == 422, (url, r.text)
        assert "adjacent" in r.json()["detail"]
        assert (await admin.get(url)).status_code == 422
    assert (await admin.get(c.hop(1))).json()["mappings"] == []


async def test_nodes_that_become_non_adjacent_lose_the_hop(admin: AsyncClient) -> None:
    c = await chain(admin)
    await map_both_hops(admin, c)
    # Move node 1 to the end: UI→API is gone (confirm the 2 + 3 broken mappings).
    url = f"/api/flows/{c.flow['id']}/node-order"
    order = {"node_ids": [c.nodes[1], c.nodes[2], c.nodes[0]]}
    r = await admin.put(url, json=order)
    assert r.status_code == 409 and r.json()["detail"]["mapping_count"] == 2
    assert (await admin.put(f"{url}?confirm=2", json=order)).status_code == 200
    assert (await admin.get(c.hop(0))).status_code == 422
    assert len((await admin.get(c.hop(1))).json()["mappings"]) == 3


async def test_fields_must_belong_to_the_hop_datasets(admin: AsyncClient) -> None:
    c = await chain(admin)
    ui, api, db = c.fields
    cases = [
        ({api["order.email"]: [db["email"]]}, "source field not in node 1"),
        ({db["email"]: [ui["total"]]}, "target field not in node 2"),
        ({str(uuid.uuid4()): [ui["total"]]}, "target field not in node 2"),
    ]
    for rows, message in cases:
        body = {"rows": [{"target_field_id": t, "source_field_ids": s} for t, s in rows.items()]}
        r = await admin.put(f"{c.hop(0)}/mappings", json=body)
        assert r.status_code == 422, r.text
        assert message in r.json()["detail"]
    twice = {
        "rows": [
            {"target_field_id": api["order.email"], "source_field_ids": []},
            {"target_field_id": api["order.email"], "source_field_ids": [ui["total"]]},
        ]
    }
    r = await admin.put(f"{c.hop(0)}/mappings", json=twice)
    assert r.status_code == 422 and "only once" in r.json()["detail"]
    assert (await admin.get(c.hop(0))).json()["mappings"] == []


async def test_node_without_dataset_cannot_be_mapped(admin: AsyncClient) -> None:
    c = await chain(admin)
    api = c.fields[1]
    r = await admin.patch(f"/api/nodes/{c.nodes[0]}", json={"dataset_id": None})
    assert r.status_code == 200
    hop = (await admin.get(c.hop(0))).json()
    assert hop["source_fields"] == [] and len(hop["target_fields"]) == 4
    body = {"rows": [{"target_field_id": api["order.email"], "source_field_ids": []}]}
    r = await admin.put(f"{c.hop(0)}/mappings", json=body)
    assert r.status_code == 422 and "node 1" in r.json()["detail"]


async def test_unknown_flow_or_node_is_404(admin: AsyncClient) -> None:
    c = await chain(admin)
    other = await chain(admin, "Returns")
    assert (
        await admin.get(f"/api/flows/{uuid.uuid4()}/hops/{c.nodes[0]}/{c.nodes[1]}")
    ).status_code == 404
    # A node of another flow is not part of this one.
    url = f"/api/flows/{c.flow['id']}/hops/{c.nodes[0]}/{other.nodes[1]}"
    assert (await admin.get(url)).status_code == 404


async def test_deleting_a_flow_or_project_deletes_its_mappings(admin: AsyncClient) -> None:
    c = await chain(admin)
    await map_both_hops(admin, c)
    api = c.fields[1]
    # The mapped field is blocked while the flow exists...
    assert (await admin.delete(f"/api/fields/{api['order.email']}")).status_code == 409
    assert (await admin.delete(f"/api/flows/{c.flow['id']}")).status_code == 204
    # ...and free once the flow (and with it its mappings) is gone.
    assert (await admin.delete(f"/api/fields/{api['order.email']}")).status_code == 204

    d = await chain(admin, "Second")
    await map_both_hops(admin, d)
    project = d.flow["project_id"]
    assert (await admin.delete(f"/api/projects/{project}?confirm=1")).status_code == 204
    usage = await admin.get(f"/api/datasets/{d.datasets[1]['id']}/usage")
    assert usage.json()["usages"] == []
