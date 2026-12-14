"""US-305 Clone a flow into the same or another project."""

import uuid

from httpx import AsyncClient

from tests.conftest import LoginAs
from tests.mapping_fixtures import chain, map_both_hops


async def clone(client: AsyncClient, flow_id: str, status: int = 201, **body: object) -> dict:
    r = await client.post(f"/api/flows/{flow_id}/clone", json=body)
    assert r.status_code == status, r.text
    return r.json()


async def hop(client: AsyncClient, flow: dict, i: int) -> dict:
    nodes = [n["id"] for n in flow["nodes"]]
    r = await client.get(f"/api/flows/{flow['id']}/hops/{nodes[i]}/{nodes[i + 1]}")
    assert r.status_code == 200, r.text
    return r.json()


def rows(h: dict) -> list[tuple]:
    return sorted(
        (m["target_field_id"], tuple(m["source_field_ids"]), m["transform_type"], m["rule"])
        for m in h["mappings"]
    )


async def test_clone_copies_nodes_and_mappings_onto_the_same_fields(admin: AsyncClient) -> None:
    """AC1: nodes and mappings are copied and point to the same catalogue fields."""
    c = await chain(admin)
    await map_both_hops(admin, c)
    await admin.patch(f"/api/nodes/{c.nodes[1]}", json={"label": "Orders API"})
    source = (await admin.get(f"/api/flows/{c.flow['id']}")).json()

    copy = await clone(admin, source["id"])
    assert copy["id"] != source["id"]
    assert copy["project_id"] == source["project_id"]
    assert copy["scenario"] == source["scenario"] and copy["status"] == "draft"
    shape = [(n["position"], n["node_type"], n["dataset_id"], n["label"]) for n in copy["nodes"]]
    assert shape == [
        (n["position"], n["node_type"], n["dataset_id"], n["label"]) for n in source["nodes"]
    ]
    assert not {n["id"] for n in copy["nodes"]} & {n["id"] for n in source["nodes"]}
    assert [(h["mapped"], h["total"]) for h in copy["hops"]] == [
        (h["mapped"], h["total"]) for h in source["hops"]
    ]
    for i in (0, 1):
        old, new = await hop(admin, source, i), await hop(admin, copy, i)
        assert rows(new) == rows(old) and rows(new)
        assert not {m["id"] for m in new["mappings"]} & {m["id"] for m in old["mappings"]}
    # The concat row kept its sources in order, its type and its rule.
    concat = [r for r in rows(await hop(admin, copy, 1)) if r[2] == "concat"]
    api = c.fields[1]
    assert concat[0][1] == (api["order.name"], api["order.email"])
    assert concat[0][3] == "Join with a space"


async def test_clone_is_independent_of_the_source(admin: AsyncClient) -> None:
    c = await chain(admin)
    await map_both_hops(admin, c)
    copy = await clone(admin, c.flow["id"])
    # Deleting the source leaves the copy whole.
    assert (await admin.delete(f"/api/flows/{c.flow['id']}")).status_code == 204
    again = (await admin.get(f"/api/flows/{copy['id']}")).json()
    assert [h["mapped"] for h in again["hops"]] == [2, 3]
    # Clearing a hop in the copy doesn't touch a second copy.
    copy2 = await clone(admin, copy["id"])
    nodes = [n["id"] for n in copy["nodes"]]
    url = f"/api/flows/{copy['id']}/hops/{nodes[0]}/{nodes[1]}/mappings"
    api = c.fields[1]
    body = {"rows": [{"target_field_id": api["order.email"], "source_field_ids": []}]}
    assert (await admin.put(url, json=body)).status_code == 200, url
    assert [h["mapped"] for h in (await admin.get(f"/api/flows/{copy['id']}")).json()["hops"]] == [
        1,
        3,
    ]
    assert [h["mapped"] for h in (await admin.get(f"/api/flows/{copy2['id']}")).json()["hops"]] == [
        2,
        3,
    ]


async def test_default_name_avoids_clashes_case_insensitively(admin: AsyncClient) -> None:
    c = await chain(admin, name="Checkout")
    first = await clone(admin, c.flow["id"])
    second = await clone(admin, c.flow["id"])
    assert first["name"] == "Checkout (copy)"
    assert second["name"] == "Checkout (copy 2)"
    # Another project with no "checkout" keeps the plain name.
    other = (await admin.post("/api/projects", json={"name": "Other"})).json()
    assert (await clone(admin, c.flow["id"], project_id=other["id"]))["name"] == "Checkout"
    # ...and a case twin there counts as taken.
    renamed = await admin.patch(f"/api/flows/{c.flow['id']}", json={"name": "CHECKOUT"})
    assert renamed.status_code == 200
    assert (await clone(admin, c.flow["id"], project_id=other["id"]))["name"] == "CHECKOUT (copy)"


async def test_default_name_stays_within_128_characters(admin: AsyncClient) -> None:
    c = await chain(admin, name="N" * 128)
    copy = await clone(admin, c.flow["id"])
    assert len(copy["name"]) == 128 and copy["name"].endswith(" (copy)")


async def test_given_name_that_is_taken_is_refused(admin: AsyncClient) -> None:
    c = await chain(admin, name="Checkout")
    r = await admin.post(f"/api/flows/{c.flow['id']}/clone", json={"name": "checkout"})
    assert r.status_code == 409
    copy = await clone(admin, c.flow["id"], name="  Checkout v2 ")
    assert copy["name"] == "Checkout v2"


async def test_clone_into_another_project(admin: AsyncClient) -> None:
    c = await chain(admin)
    await map_both_hops(admin, c)
    other = (await admin.post("/api/projects", json={"name": "Wholesale"})).json()
    copy = await clone(admin, c.flow["id"], project_id=other["id"], name="Wholesale checkout")
    assert copy["project_id"] == other["id"] and copy["project_name"] == "Wholesale"
    assert [h["mapped"] for h in copy["hops"]] == [2, 3]
    flows = (await admin.get(f"/api/projects/{other['id']}/flows")).json()
    assert [f["name"] for f in flows] == ["Wholesale checkout"]


async def test_clone_of_blank_flow(admin: AsyncClient) -> None:
    p = (await admin.post("/api/projects", json={"name": "Blank"})).json()
    f = (await admin.post(f"/api/projects/{p['id']}/flows", json={"name": "Empty"})).json()
    copy = await clone(admin, f["id"])
    assert copy["nodes"] == [] and copy["hops"] == [] and copy["scenario"] is None


async def test_unknown_flow_or_project_is_404(admin: AsyncClient) -> None:
    c = await chain(admin)
    await clone(admin, str(uuid.uuid4()), status=404)
    await clone(admin, c.flow["id"], status=404, project_id=str(uuid.uuid4()))


async def test_copy_is_stamped_with_the_cloner(admin: AsyncClient, login_as: LoginAs) -> None:
    c = await chain(admin)
    await map_both_hops(admin, c)
    editor = await login_as("editor")
    copy = await clone(editor, c.flow["id"])
    me = (await editor.get("/api/auth/me")).json()["username"]
    assert copy["audit"]["created_by"]["username"] == me
    h = await hop(editor, copy, 1)
    assert {m["audit"]["created_by"]["username"] for m in h["mappings"]} == {me}


async def test_viewer_cannot_clone(admin: AsyncClient, login_as: LoginAs) -> None:
    c = await chain(admin)
    viewer = await login_as("viewer")
    await clone(viewer, c.flow["id"], status=403)
