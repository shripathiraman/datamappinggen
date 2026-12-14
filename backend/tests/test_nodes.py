"""US-303 Manage nodes in a flow."""

import uuid

import pytest
from httpx import AsyncClient

from src.catalogue.schemas import FlowRef, MappingRef
from src.projects import nodes
from src.projects.nodes import adjacent_pairs, broken_pairs
from tests.conftest import LoginAs


async def make_flow(client: AsyncClient, scenario: int | None = 1) -> dict:
    p = await client.post("/api/projects", json={"name": f"P {uuid.uuid4().hex[:6]}"})
    assert p.status_code == 201, p.text
    r = await client.post(
        f"/api/projects/{p.json()['id']}/flows", json={"name": "Orders", "scenario": scenario}
    )
    assert r.status_code == 201, r.text
    return r.json()


async def make_dataset(client: AsyncClient, name: str = "orders") -> dict:
    s = await client.post(
        "/api/systems", json={"name": f"Shop {uuid.uuid4().hex[:6]}", "kind": "database"}
    )
    assert s.status_code == 201, s.text
    d = await client.post(
        f"/api/systems/{s.json()['id']}/datasets", json={"name": name, "kind": "table"}
    )
    assert d.status_code == 201, d.text
    return {**d.json(), "system_name": s.json()["name"]}


def types(flow: dict) -> list[str]:
    return [n["node_type"] for n in flow["nodes"]]


def assert_contiguous(flow: dict) -> None:
    """AC3: positions are always 1..n."""
    assert [n["position"] for n in flow["nodes"]] == list(range(1, len(flow["nodes"]) + 1))
    assert flow["node_count"] == len(flow["nodes"])


# --- AC1: add a node, choose its type and link a dataset ---------------------------------


async def test_add_node_at_end_with_dataset(admin: AsyncClient) -> None:
    flow = await make_flow(admin)
    ds = await make_dataset(admin)
    r = await admin.post(
        f"/api/flows/{flow['id']}/nodes",
        json={"node_type": "File", "dataset_id": ds["id"], "label": "Nightly export"},
    )
    assert r.status_code == 201, r.text
    out = r.json()
    assert types(out) == ["UI", "API", "DB", "File"]
    assert_contiguous(out)
    last = out["nodes"][-1]
    assert last["dataset_id"] == ds["id"] and last["label"] == "Nightly export"
    assert last["dataset"] == {
        "id": ds["id"],
        "name": "orders",
        "kind": "table",
        "system_id": ds["system_id"],
        "system_name": ds["system_name"],
    }


async def test_add_node_in_the_middle_shifts_the_rest(admin: AsyncClient) -> None:
    flow = await make_flow(admin)
    r = await admin.post(
        f"/api/flows/{flow['id']}/nodes", json={"node_type": "File", "position": 2}
    )
    assert r.status_code == 201
    assert types(r.json()) == ["UI", "File", "API", "DB"]
    assert_contiguous(r.json())


async def test_add_first_node_to_blank_flow(admin: AsyncClient) -> None:
    flow = await make_flow(admin, scenario=None)
    r = await admin.post(f"/api/flows/{flow['id']}/nodes", json={"node_type": "DB", "position": 1})
    assert r.status_code == 201 and types(r.json()) == ["DB"]


@pytest.mark.parametrize("position", [5, 99])
async def test_add_node_past_the_end_is_refused(admin: AsyncClient, position: int) -> None:
    flow = await make_flow(admin)
    r = await admin.post(
        f"/api/flows/{flow['id']}/nodes", json={"node_type": "DB", "position": position}
    )
    assert r.status_code == 409 and "between 1 and 4" in r.json()["detail"]


@pytest.mark.parametrize("body", [{"node_type": "Queue"}, {"node_type": "DB", "position": 0}, {}])
async def test_add_node_validates_body(admin: AsyncClient, body: dict) -> None:
    flow = await make_flow(admin)
    assert (await admin.post(f"/api/flows/{flow['id']}/nodes", json=body)).status_code == 422


async def test_add_node_to_unknown_flow_or_dataset_is_404(admin: AsyncClient) -> None:
    flow = await make_flow(admin)
    r = await admin.post(f"/api/flows/{uuid.uuid4()}/nodes", json={"node_type": "DB"})
    assert r.status_code == 404 and r.json()["detail"] == "Flow not found"
    r = await admin.post(
        f"/api/flows/{flow['id']}/nodes", json={"node_type": "DB", "dataset_id": str(uuid.uuid4())}
    )
    assert r.status_code == 404 and r.json()["detail"] == "Dataset not found"


async def test_node_cap(admin: AsyncClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(nodes, "MAX_NODES", 3)
    flow = await make_flow(admin)
    r = await admin.post(f"/api/flows/{flow['id']}/nodes", json={"node_type": "DB"})
    assert r.status_code == 409 and "at most 3" in r.json()["detail"]


# --- Edit and link ------------------------------------------------------------------------


async def test_link_change_type_and_unlink(admin: AsyncClient) -> None:
    flow = await make_flow(admin)
    ds = await make_dataset(admin)
    node = flow["nodes"][2]
    r = await admin.patch(f"/api/nodes/{node['id']}", json={"dataset_id": ds["id"]})
    assert r.status_code == 200 and r.json()["nodes"][2]["dataset"]["name"] == "orders"
    r = await admin.patch(f"/api/nodes/{node['id']}", json={"node_type": "File", "label": " x "})
    n = r.json()["nodes"][2]
    assert n["node_type"] == "File" and n["label"] == "x" and n["dataset_id"] == ds["id"]
    r = await admin.patch(f"/api/nodes/{node['id']}", json={"dataset_id": None, "label": ""})
    n = r.json()["nodes"][2]
    assert n["dataset_id"] is None and n["dataset"] is None and n["label"] is None
    # node_type can't be cleared, only changed.
    r = await admin.patch(f"/api/nodes/{node['id']}", json={"node_type": None})
    assert r.json()["nodes"][2]["node_type"] == "File"


async def test_patch_unknown_node_or_dataset(admin: AsyncClient) -> None:
    flow = await make_flow(admin)
    r = await admin.patch(f"/api/nodes/{uuid.uuid4()}", json={"label": "x"})
    assert r.status_code == 404 and r.json()["detail"] == "Node not found"
    r = await admin.patch(
        f"/api/nodes/{flow['nodes'][0]['id']}", json={"dataset_id": str(uuid.uuid4())}
    )
    assert r.status_code == 404 and r.json()["detail"] == "Dataset not found"


# --- Move ---------------------------------------------------------------------------------


async def test_reorder(admin: AsyncClient) -> None:
    flow = await make_flow(admin)
    ids = [n["id"] for n in flow["nodes"]]
    r = await admin.put(f"/api/flows/{flow['id']}/node-order", json={"node_ids": ids[::-1]})
    assert r.status_code == 200, r.text
    assert types(r.json()) == ["DB", "API", "UI"]
    assert_contiguous(r.json())
    again = (await admin.get(f"/api/flows/{flow['id']}")).json()
    assert types(again) == ["DB", "API", "UI"]


@pytest.mark.parametrize("change", ["missing", "extra", "duplicate"])
async def test_reorder_must_list_every_node_once(admin: AsyncClient, change: str) -> None:
    flow = await make_flow(admin)
    ids = [n["id"] for n in flow["nodes"]]
    bad = {
        "missing": ids[:2],
        "extra": [*ids, str(uuid.uuid4())],
        "duplicate": [ids[0], ids[0], ids[1]],
    }[change]
    r = await admin.put(f"/api/flows/{flow['id']}/node-order", json={"node_ids": bad})
    assert r.status_code == 409 and "Reload the flow" in r.json()["detail"]
    assert types((await admin.get(f"/api/flows/{flow['id']}")).json()) == ["UI", "API", "DB"]


# --- Remove -------------------------------------------------------------------------------


async def test_delete_node_renumbers(admin: AsyncClient) -> None:
    """AC3: removing the middle node leaves 1..n with no gap."""
    flow = await make_flow(admin)
    r = await admin.delete(f"/api/nodes/{flow['nodes'][1]['id']}")
    assert r.status_code == 200, r.text
    assert types(r.json()) == ["UI", "DB"]
    assert_contiguous(r.json())
    r = await admin.delete(f"/api/nodes/{flow['nodes'][1]['id']}")
    assert r.status_code == 404


async def test_mixed_changes_keep_positions_contiguous(admin: AsyncClient) -> None:
    """AC3 across a sequence of adds, moves and removes."""
    flow = await make_flow(admin, scenario=3)
    fid = flow["id"]
    for pos in (1, 3, 6):
        flow = (
            await admin.post(f"/api/flows/{fid}/nodes", json={"node_type": "API", "position": pos})
        ).json()
        assert_contiguous(flow)
    ids = [n["id"] for n in flow["nodes"]]
    flow = (
        await admin.put(f"/api/flows/{fid}/node-order", json={"node_ids": ids[3:] + ids[:3]})
    ).json()
    assert_contiguous(flow)
    for node in flow["nodes"][::2]:
        flow = (await admin.delete(f"/api/nodes/{node['id']}")).json()
        assert_contiguous(flow)
    assert len(flow["nodes"]) == 3


# --- AC2: changes that drop mappings must be confirmed ------------------------------------


def test_broken_pairs() -> None:
    a, b, c, d = (uuid.uuid4() for _ in range(4))
    assert adjacent_pairs([a, b, c]) == {(a, b), (b, c)}
    assert broken_pairs([a, b, c], [a, c]) == {(a, b), (b, c)}  # remove b
    assert broken_pairs([a, b, c], [b, a, c]) == {(a, b), (b, c)}  # swap a and b
    assert broken_pairs([a, b, c], [a, d, b, c]) == {(a, b)}  # insert between a and b
    assert broken_pairs([a, b, c], [a, b, c, d]) == set()  # append
    assert broken_pairs([a, b, c], [a, b, c], relinked=[c]) == {(b, c)}


def _fake_mappings(monkeypatch: pytest.MonkeyPatch, n: int) -> list[set]:
    """Mappings don't exist until E4: pretend every broken pair holds ``n`` of them."""
    seen: list[set] = []
    deleted: list[set] = []

    async def between(_db: object, pairs: set) -> list[MappingRef]:
        seen.append(pairs)
        flow = FlowRef(id=uuid.uuid4(), name="Orders", project_id=uuid.uuid4(), project_name="P")
        return [MappingRef(id=uuid.uuid4(), flow=flow, target_path=f"col_{i}") for i in range(n)]

    async def delete(_db: object, pairs: set) -> None:
        deleted.append(pairs)

    monkeypatch.setattr(nodes, "mappings_between", between)
    monkeypatch.setattr(nodes, "delete_mappings_between", delete)
    return deleted


async def test_remove_with_mappings_needs_confirm(
    admin: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    deleted = _fake_mappings(monkeypatch, 2)
    flow = await make_flow(admin)
    ui, api, db = (n["id"] for n in flow["nodes"])
    r = await admin.delete(f"/api/nodes/{api}")
    assert r.status_code == 409
    detail = r.json()["detail"]
    assert detail["mapping_count"] == 2 and len(detail["mappings"]) == 2
    assert "deletes 2 mappings" in detail["message"]
    assert deleted == []
    assert len((await admin.get(f"/api/flows/{flow['id']}")).json()["nodes"]) == 3
    # A stale count is refused too.
    assert (await admin.delete(f"/api/nodes/{api}?confirm=1")).status_code == 409
    r = await admin.delete(f"/api/nodes/{api}?confirm=2")
    assert r.status_code == 200 and types(r.json()) == ["UI", "DB"]
    assert deleted == [{(uuid.UUID(ui), uuid.UUID(api)), (uuid.UUID(api), uuid.UUID(db))}]


async def test_move_with_mappings_needs_confirm(
    admin: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _fake_mappings(monkeypatch, 1)
    flow = await make_flow(admin)
    ids = [n["id"] for n in flow["nodes"]]
    url = f"/api/flows/{flow['id']}/node-order"
    r = await admin.put(url, json={"node_ids": [ids[1], ids[0], ids[2]]})
    assert r.status_code == 409 and r.json()["detail"]["mapping_count"] == 1
    r = await admin.put(f"{url}?confirm=1", json={"node_ids": [ids[1], ids[0], ids[2]]})
    assert r.status_code == 200 and types(r.json()) == ["API", "UI", "DB"]


async def test_insert_between_and_relink_need_confirm(
    admin: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _fake_mappings(monkeypatch, 1)
    flow = await make_flow(admin)
    ds = await make_dataset(admin)
    url = f"/api/flows/{flow['id']}/nodes"
    assert (await admin.post(url, json={"node_type": "File", "position": 2})).status_code == 409
    assert (
        await admin.post(f"{url}?confirm=1", json={"node_type": "File", "position": 2})
    ).status_code == 201
    node = f"/api/nodes/{flow['nodes'][0]['id']}"
    assert (await admin.patch(node, json={"dataset_id": ds["id"]})).status_code == 409
    assert (
        await admin.patch(f"{node}?confirm=1", json={"dataset_id": ds["id"]})
    ).status_code == 200
    # Label and type changes keep mappings, so they never ask.
    assert (await admin.patch(node, json={"label": "Checkout"})).status_code == 200


async def test_changes_that_keep_adjacency_never_ask(
    admin: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _fake_mappings(monkeypatch, 3)
    flow = await make_flow(admin)
    r = await admin.post(f"/api/flows/{flow['id']}/nodes", json={"node_type": "DB"})  # append
    assert r.status_code == 201
    ids = [n["id"] for n in r.json()["nodes"]]
    r = await admin.put(f"/api/flows/{flow['id']}/node-order", json={"node_ids": ids})
    assert r.status_code == 200


# --- Catalogue: a dataset linked to a node can't be deleted -------------------------------


async def test_dataset_on_a_node_cannot_be_deleted(admin: AsyncClient) -> None:
    flow = await make_flow(admin)
    ds = await make_dataset(admin)
    await admin.patch(f"/api/nodes/{flow['nodes'][0]['id']}", json={"dataset_id": ds["id"]})
    r = await admin.delete(f"/api/datasets/{ds['id']}")
    assert r.status_code == 409, r.text
    flows = r.json()["detail"]["flows"]
    assert [f["id"] for f in flows] == [flow["id"]] and flows[0]["name"] == "Orders"
    r = await admin.delete(f"/api/systems/{ds['system_id']}")
    assert r.status_code == 409 and r.json()["detail"]["flows"][0]["id"] == flow["id"]
    # Unlink, and the dataset can go.
    await admin.patch(f"/api/nodes/{flow['nodes'][0]['id']}", json={"dataset_id": None})
    assert (await admin.delete(f"/api/datasets/{ds['id']}")).status_code == 204


async def test_deleting_a_flow_keeps_linked_datasets(admin: AsyncClient) -> None:
    flow = await make_flow(admin)
    ds = await make_dataset(admin)
    await admin.patch(f"/api/nodes/{flow['nodes'][0]['id']}", json={"dataset_id": ds["id"]})
    assert (await admin.delete(f"/api/flows/{flow['id']}")).status_code == 204
    assert (await admin.get(f"/api/datasets/{ds['id']}")).status_code == 200
    assert (await admin.delete(f"/api/datasets/{ds['id']}")).status_code == 204


# --- Roles --------------------------------------------------------------------------------


async def test_viewer_can_read_but_not_change_nodes(admin: AsyncClient, login_as: LoginAs) -> None:
    flow = await make_flow(admin)
    viewer = await login_as("viewer")
    assert (await viewer.get(f"/api/flows/{flow['id']}")).status_code == 200
    node = flow["nodes"][0]["id"]
    assert (
        await viewer.post(f"/api/flows/{flow['id']}/nodes", json={"node_type": "DB"})
    ).status_code == 403
    assert (await viewer.patch(f"/api/nodes/{node}", json={"label": "x"})).status_code == 403
    assert (await viewer.delete(f"/api/nodes/{node}")).status_code == 403
