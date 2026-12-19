"""US-2005: one way to draw a flow. Node adds and removals made from the diagram name their
connections explicitly, so a linear flow keeps its hops (and mappings) as connections."""

from httpx import AsyncClient

from tests.mapping_fixtures import chain, map_both_hops


def _pairs(body: dict) -> set[tuple[str, str]]:
    return {(h["source_node_id"], h["target_node_id"]) for h in body["hops"]}


async def test_add_node_with_receives_from_keeps_linear_hops(admin: AsyncClient) -> None:
    c = await chain(admin)
    await map_both_hops(admin, c)
    ui, api, db = c.nodes
    r = await admin.post(
        f"/api/flows/{c.flow['id']}/nodes",
        json={"node_type": "File", "label": "Audit file", "receives_from": [api]},
    )
    assert r.status_code == 201, r.text
    body = r.json()
    new = body["nodes"][-1]
    assert new["position"] == 4 and new["label"] == "Audit file"
    assert body["branching"] is True
    assert _pairs(body) == {(ui, api), (api, db), (api, new["id"])}
    hops = {(h["source_node_id"], h["target_node_id"]): h for h in body["hops"]}
    assert hops[(ui, api)]["mapped"] == 2
    assert hops[(api, db)]["mapped"] == 3


async def test_add_node_with_no_sources_is_unconnected(admin: AsyncClient) -> None:
    c = await chain(admin)
    r = await admin.post(
        f"/api/flows/{c.flow['id']}/nodes", json={"node_type": "DB", "receives_from": []}
    )
    assert r.status_code == 201, r.text
    body = r.json()
    ui, api, db = c.nodes
    assert _pairs(body) == {(ui, api), (api, db)}


async def test_add_node_receives_from_refuses_position_and_strangers(admin: AsyncClient) -> None:
    c = await chain(admin)
    other = await chain(admin, "Other")
    url = f"/api/flows/{c.flow['id']}/nodes"
    both = await admin.post(url, json={"node_type": "DB", "position": 1, "receives_from": []})
    assert both.status_code == 409
    stranger = await admin.post(url, json={"node_type": "DB", "receives_from": [other.nodes[0]]})
    assert stranger.status_code == 409
    flow = (await admin.get(f"/api/flows/{c.flow['id']}")).json()
    assert len(flow["nodes"]) == 3 and flow["branching"] is False


async def test_detach_delete_keeps_other_hops(admin: AsyncClient) -> None:
    c = await chain(admin)
    await map_both_hops(admin, c)
    ui, api, db = c.nodes
    # Removing the middle node drops both its hops (5 mappings) and joins nothing.
    r = await admin.delete(f"/api/nodes/{api}?detach=true")
    assert r.status_code == 409
    assert r.json()["detail"]["mapping_count"] == 5
    r = await admin.delete(f"/api/nodes/{api}?detach=true&confirm=5")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["branching"] is True
    assert body["hops"] == [] and body["edges"] == []
    assert [n["id"] for n in body["nodes"]] == [ui, db]


async def test_detach_delete_of_last_node_keeps_first_hop_mappings(admin: AsyncClient) -> None:
    c = await chain(admin)
    await map_both_hops(admin, c)
    ui, api, db = c.nodes
    r = await admin.delete(f"/api/nodes/{db}?detach=true&confirm=3")
    assert r.status_code == 200, r.text
    body = r.json()
    assert _pairs(body) == {(ui, api)}
    assert body["hops"][0]["mapped"] == 2


async def test_plain_delete_still_joins_neighbours_in_linear_flow(admin: AsyncClient) -> None:
    """Old clients keep the US-303 behaviour."""
    c = await chain(admin)
    ui, api, db = c.nodes
    r = await admin.delete(f"/api/nodes/{api}")
    assert r.status_code == 200, r.text
    assert r.json()["branching"] is False
    assert _pairs(r.json()) == {(ui, db)}


async def test_edge_label_can_be_changed_and_cleared(admin: AsyncClient) -> None:
    c = await chain(admin)
    ui, _api, db = c.nodes
    r = await admin.post(
        f"/api/flows/{c.flow['id']}/edges", json={"source_node_id": ui, "target_node_id": db}
    )
    edge = next(
        e for e in r.json()["edges"] if (e["source_node_id"], e["target_node_id"]) == (ui, db)
    )
    url = f"/api/flows/{c.flow['id']}/edges/{edge['id']}"
    r = await admin.patch(url, json={"edge_label": " fallback "})
    assert r.status_code == 200, r.text
    labels = {e["id"]: e["edge_label"] for e in r.json()["edges"]}
    assert labels[edge["id"]] == "fallback"
    r = await admin.patch(url, json={"edge_label": ""})
    assert {e["id"]: e["edge_label"] for e in r.json()["edges"]}[edge["id"]] is None
    other = await chain(admin, "Other")
    r = await admin.patch(
        f"/api/flows/{other.flow['id']}/edges/{edge['id']}", json={"edge_label": "x"}
    )
    assert r.status_code == 404
