"""US-2203: a filter and a join note on every hop, in linear and branching flows."""

import io

from httpx import AsyncClient
from openpyxl import load_workbook

from tests.conftest import LoginAs
from tests.mapping_fixtures import Chain, chain, map_both_hops

FILTER = "status = 'PAID'\nAND deleted_at IS NULL"
JOIN = "orders o LEFT JOIN customers c ON c.id = o.customer_id"


async def _note(
    client: AsyncClient, c: Chain, i: int, j: int | None = None, **body: object
) -> dict:
    r = await client.patch(f"{c.hop(i, j)}/notes", json=body)
    assert r.status_code == 200, r.text
    return r.json()


def _notes(flow: dict) -> dict[tuple[str, str], tuple[str | None, str | None]]:
    return {
        (h["source_node_id"], h["target_node_id"]): (h["filter"], h["join"]) for h in flow["hops"]
    }


async def _flow(client: AsyncClient, c: Chain) -> dict:
    return (await client.get(f"/api/flows/{c.flow['id']}")).json()


async def test_notes_on_a_linear_hop(admin: AsyncClient) -> None:
    """AC1: optional, set one at a time, multi-line, cleared by blank."""
    c = await chain(admin)
    ui, api, db = c.nodes
    assert set(_notes(await _flow(admin, c)).values()) == {(None, None)}

    # Clearing a hop that has no notes is fine and stores nothing.
    assert set(_notes(await _note(admin, c, 0, filter="")).values()) == {(None, None)}

    await _note(admin, c, 1, filter=f"  {FILTER}  ")
    flow = await _note(admin, c, 1, join=JOIN)
    assert _notes(flow) == {(ui, api): (None, None), (api, db): (FILTER, JOIN)}
    assert flow["branching"] is False

    flow = await _note(admin, c, 1, filter="  ", join=None)
    assert set(_notes(flow).values()) == {(None, None)}
    assert _notes(await _flow(admin, c)) == _notes(flow)


async def test_note_limits_roles_and_unknown_hops(admin: AsyncClient, login_as: LoginAs) -> None:
    c = await chain(admin)
    await _note(admin, c, 0, filter="x" * 4000, join="y" * 4000)
    for body in ({"filter": "x" * 4001}, {"join": "y" * 4001}):
        assert (await admin.patch(f"{c.hop(0)}/notes", json=body)).status_code == 422
    assert (await admin.patch(f"{c.hop(0, 2)}/notes", json={"join": "x"})).status_code == 422

    editor, viewer = await login_as("editor"), await login_as("viewer")
    await _note(editor, c, 0, filter="a = 1", join=None)
    assert (await viewer.patch(f"{c.hop(0)}/notes", json={"filter": "b"})).status_code == 403
    assert _notes(await _flow(viewer, c))[(c.nodes[0], c.nodes[1])] == ("a = 1", None)


async def test_notes_need_no_dataset(admin: AsyncClient) -> None:
    c = await chain(admin)
    r = await admin.patch(f"/api/nodes/{c.nodes[2]}", json={"dataset_id": None})
    assert r.status_code == 200, r.text
    assert _notes(await _note(admin, c, 1, join=JOIN))[(c.nodes[1], c.nodes[2])] == (None, JOIN)


async def test_connection_condition_is_the_filter(admin: AsyncClient) -> None:
    """AC2: one text, whichever way it is written or read."""
    c = await chain(admin)
    ui, api, db = c.nodes
    url = f"/api/flows/{c.flow['id']}/edges"
    await _note(admin, c, 1, join=JOIN)

    r = await admin.post(
        url, json={"source_node_id": ui, "target_node_id": db, "condition_expr": "total > 0"}
    )
    assert r.status_code == 201, r.text
    # The chain became explicit connections and kept its notes.
    assert _notes(r.json()) == {
        (ui, api): (None, None),
        (api, db): (None, JOIN),
        (ui, db): ("total > 0", None),
    }

    flow = await _note(admin, c, 0, 2, filter="total > 10")
    conditions = {
        (e["source_node_id"], e["target_node_id"]): e["condition_expr"] for e in flow["edges"]
    }
    assert conditions == {(ui, api): None, (api, db): None, (ui, db): "total > 10"}

    # Replacing the connections: a condition that is sent wins, one that is left out is kept.
    edges = [
        {"source_node_id": ui, "target_node_id": api, "condition_expr": "a = 1"},
        {"source_node_id": api, "target_node_id": db},
        {"source_node_id": ui, "target_node_id": db, "edge_label": "Direct"},
    ]
    r = await admin.put(url, json={"edges": edges})
    assert r.status_code == 200, r.text
    assert _notes(r.json()) == {
        (ui, api): ("a = 1", None),
        (api, db): (None, JOIN),
        (ui, db): ("total > 10", None),
    }


async def test_clone_copies_both_notes(admin: AsyncClient) -> None:
    """AC3."""
    c = await chain(admin)
    await _note(admin, c, 0, filter=FILTER)
    await _note(admin, c, 1, join=JOIN)
    r = await admin.post(f"/api/flows/{c.flow['id']}/clone", json={})
    assert r.status_code == 201, r.text
    copy = r.json()
    assert list(_notes(copy).values()) == [(FILTER, None), (None, JOIN)]

    new = [n["id"] for n in copy["nodes"]]
    r = await admin.patch(
        f"/api/flows/{copy['id']}/hops/{new[0]}/{new[1]}/notes", json={"filter": "changed"}
    )
    assert r.status_code == 200, r.text
    assert _notes(await _flow(admin, c))[(c.nodes[0], c.nodes[1])] == (FILTER, None)


async def test_clone_copies_a_branching_flows_condition(admin: AsyncClient) -> None:
    c = await chain(admin)
    edge = {"source_node_id": c.nodes[0], "target_node_id": c.nodes[2], "condition_expr": "a = 1"}
    url = f"/api/flows/{c.flow['id']}"
    assert (await admin.put(f"{url}/edges", json={"edges": [edge]})).status_code == 200
    copy = (await admin.post(f"{url}/clone", json={})).json()
    assert [e["condition_expr"] for e in copy["edges"]] == ["a = 1"]
    assert list(_notes(copy).values()) == [("a = 1", None)]


async def test_exports_show_both_notes(admin: AsyncClient) -> None:
    """AC4: the Summary sheet of both workbooks, always as text."""
    c = await chain(admin)
    await map_both_hops(admin, c)
    await _note(admin, c, 1, filter="=status", join=JOIN.replace(" ON", "\x0bON"))
    for url in (
        f"/api/flows/{c.flow['id']}/export.xlsx",
        f"/api/projects/{c.flow['project_id']}/export.xlsx",
    ):
        r = await admin.get(url)
        assert r.status_code == 200, r.text
        sheet = load_workbook(io.BytesIO(r.content))["Summary"]
        rows = list(sheet.iter_rows())
        header = next(i for i, row in enumerate(rows) if row[-1].value == "Join")
        assert [cell.value for cell in rows[header]][-2:] == ["Filter", "Join"]
        first, second = rows[header + 1], rows[header + 2]
        assert [cell.value or "" for cell in first[-2:]] == ["", ""]
        assert [cell.value for cell in second[-2:]] == ["=status", JOIN]
        assert second[-2].data_type == "s"


async def test_reorder_keeps_notes_of_hops_that_stay(admin: AsyncClient) -> None:
    """AC5: UI, API, DB, File → File, UI, API, DB ends only DB → File."""
    c = await chain(admin)
    ui, api, db = c.nodes
    url = f"/api/flows/{c.flow['id']}"
    r = await admin.post(f"{url}/nodes", json={"node_type": "File"})
    file = r.json()["nodes"][3]["id"]
    c.nodes.append(file)
    await _note(admin, c, 0, filter="a = 1")
    await _note(admin, c, 1, join=JOIN)
    await _note(admin, c, 2, filter="b = 2")

    order = {"node_ids": [file, ui, api, db]}
    r = await admin.put(f"{url}/node-order", json=order)
    assert r.status_code == 409, r.text
    detail = r.json()["detail"]
    assert detail["message"] == (
        "This change deletes the filter and join notes of 1 hop. Confirm to go ahead."
    )
    assert (detail["mapping_count"], detail["note_count"], detail["confirm_count"]) == (0, 1, 1)
    assert len(set(_notes(await _flow(admin, c)).values())) == 3

    r = await admin.put(f"{url}/node-order?confirm=1", json=order)
    assert r.status_code == 200, r.text
    assert _notes(r.json()) == {
        (file, ui): (None, None),
        (ui, api): ("a = 1", None),
        (api, db): (None, JOIN),
    }


async def test_deletes_confirm_mappings_and_notes_together(admin: AsyncClient) -> None:
    """AC5: 5 mappings and 1 note need confirm=6, for a node as for a connection."""
    c = await chain(admin)
    await map_both_hops(admin, c)
    await _note(admin, c, 1, filter=FILTER, join=JOIN)
    url = f"/api/nodes/{c.nodes[1]}?detach=true"
    for confirm in ("", "&confirm=5"):
        r = await admin.delete(url + confirm)
        assert r.status_code == 409, r.text
        assert r.json()["detail"]["message"].startswith(
            "This change deletes 5 mappings and the filter and join notes of 1 hop."
        )
    r = await admin.delete(f"{url}&confirm=6")
    assert r.status_code == 200, r.text

    c = await chain(admin, "Refund")
    ui, api, _ = c.nodes
    await _note(admin, c, 0, filter="x")
    await admin.put(
        f"/api/flows/{c.flow['id']}/edges",
        json={"edges": [{"source_node_id": ui, "target_node_id": api}]},
    )
    edge = (await _flow(admin, c))["edges"][0]
    url = f"/api/flows/{c.flow['id']}/edges/{edge['id']}"
    assert (await admin.delete(url)).status_code == 409
    assert (await admin.delete(f"{url}?confirm=1")).status_code == 200
    # Connecting the same nodes again starts clean.
    r = await admin.post(
        f"/api/flows/{c.flow['id']}/edges", json={"source_node_id": ui, "target_node_id": api}
    )
    assert _notes(r.json()) == {(ui, api): (None, None)}


async def test_relinking_a_dataset_keeps_the_notes(admin: AsyncClient) -> None:
    """AC5: the hop still exists, so only its mappings need the confirm."""
    c = await chain(admin)
    await map_both_hops(admin, c)
    await _note(admin, c, 1, filter=FILTER)
    r = await admin.patch(f"/api/nodes/{c.nodes[2]}", json={"dataset_id": None})
    assert r.status_code == 409
    assert (r.json()["detail"]["confirm_count"], r.json()["detail"]["note_count"]) == (3, 0)
    r = await admin.patch(f"/api/nodes/{c.nodes[2]}?confirm=3", json={"dataset_id": None})
    assert r.status_code == 200, r.text
    assert _notes(r.json())[(c.nodes[1], c.nodes[2])] == (FILTER, None)
