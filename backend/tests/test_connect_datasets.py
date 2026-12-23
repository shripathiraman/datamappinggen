"""US-2208: connect two datasets by a new flow."""

import uuid

import pytest
from httpx import AsyncClient
from sqlalchemy.exc import IntegrityError

from src.projects import flows
from tests.conftest import LoginAs
from tests.mapping_fixtures import dataset, fields, system


async def _pair(client: AsyncClient, kinds: tuple[str, str] = ("ui_screen", "table")) -> dict:
    s = await system(client, "Shop")
    screen = await dataset(client, s["id"], "Order form", kinds[0])
    table = await dataset(client, s["id"], "orders", kinds[1])
    project = await client.post("/api/projects", json={"name": f"Retail {uuid.uuid4().hex[:6]}"})
    return {
        "source": screen["id"],
        "target": table["id"],
        "source_fields": await fields(client, screen["id"], "customer.Email", "total", "note"),
        "target_fields": await fields(client, table["id"], "email", "TOTAL", "status"),
        "url": f"/api/projects/{project.json()['id']}/connections",
        "body": {"source_dataset_id": screen["id"], "target_dataset_id": table["id"]},
    }


async def _connection(client: AsyncClient, source: str, target: str) -> dict:
    r = await client.get(
        "/api/lineage/connection",
        params={"source_dataset_id": source, "target_dataset_id": target},
    )
    assert r.status_code == 200, r.text
    return r.json()


async def test_only_confirmed_columns_are_mapped(admin: AsyncClient) -> None:
    p = await _pair(admin)
    before = await _connection(admin, p["source"], p["target"])
    assert before["flows"] == []
    assert {(s["source_path"], s["target_path"]) for s in before["suggestions"]} == {
        ("customer.Email", "email"),
        ("total", "TOTAL"),
    }

    pair = {
        "source_field_id": p["source_fields"]["total"],
        "target_field_id": p["target_fields"]["TOTAL"],
    }
    r = await admin.post(p["url"], json={**p["body"], "mappings": [pair]})
    assert r.status_code == 201, r.text
    flow = r.json()
    assert (flow["name"], flow["status"]) == ("Order form to orders", "draft")
    assert [n["node_type"] for n in flow["nodes"]] == ["UI", "DB"]
    assert [n["dataset_id"] for n in flow["nodes"]] == [p["source"], p["target"]]
    assert flow["branching"] is False
    ends = "/".join(n["id"] for n in flow["nodes"])
    hop = (await admin.get(f"/api/flows/{flow['id']}/hops/{ends}")).json()
    assert [
        (m["target_field_id"], m["source_field_ids"], m["transform_type"]) for m in hop["mappings"]
    ] == [(pair["target_field_id"], [pair["source_field_id"]], "direct")]

    # The flow is reported for this direction only; another one gets a free name.
    assert [f["id"] for f in (await _connection(admin, p["source"], p["target"]))["flows"]] == [
        flow["id"]
    ]
    assert (await _connection(admin, p["target"], p["source"]))["flows"] == []
    r = await admin.post(p["url"], json=p["body"])
    assert (r.json()["name"], r.json()["hops"][0]["mapped"]) == ("Order form to orders (copy)", 0)


async def test_name_and_label(admin: AsyncClient) -> None:
    p = await _pair(admin, ("message", "file"))
    body = {**p["body"], "name": "Nightly load", "label": "CDC"}
    r = await admin.post(p["url"], json=body)
    assert r.status_code == 201, r.text
    flow = r.json()
    assert flow["name"] == "Nightly load"
    assert [n["node_type"] for n in flow["nodes"]] == ["API", "File"]
    assert [e["edge_label"] for e in flow["edges"]] == ["CDC"]
    assert (await _connection(admin, p["source"], p["target"]))["flows"][0]["id"] == flow["id"]
    r = await admin.post(p["url"], json=body)
    assert (r.status_code, r.json()["detail"]) == (
        409,
        "This project already has a flow with that name",
    )


async def test_refusals_leave_nothing_behind(
    admin: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    p = await _pair(admin)
    unknown = str(uuid.uuid4())
    same = {**p["body"], "target_dataset_id": p["source"]}
    assert (await admin.post(p["url"], json=same)).status_code == 422
    gone = {**p["body"], "target_dataset_id": unknown}
    assert (await admin.post(p["url"], json=gone)).status_code == 404
    r = await admin.post(f"/api/projects/{unknown}/connections", json=p["body"])
    assert (r.status_code, r.json()["detail"]) == (404, "Project not found")
    r = await admin.get(
        "/api/lineage/connection",
        params={"source_dataset_id": p["source"], "target_dataset_id": unknown},
    )
    assert r.status_code == 404

    # A column of another dataset.
    stray = {
        "source_field_id": p["target_fields"]["email"],
        "target_field_id": p["target_fields"]["email"],
    }
    r = await admin.post(p["url"], json={**p["body"], "mappings": [stray]})
    assert (r.status_code, r.json()["detail"]) == (422, "1 source field not in node 1's dataset.")

    async def _deleted(*_: object) -> None:
        raise IntegrityError("insert", {}, Exception("mapping_target_field_id_fkey"))

    monkeypatch.setattr(flows, "write_hop", _deleted)
    r = await admin.post(p["url"], json={**p["body"], "mappings": [stray]})
    assert (r.status_code, "A field changed" in r.json()["detail"]) == (409, True)
    assert (await admin.get(p["url"].replace("connections", "flows"))).json() == []


async def test_viewer_can_look_but_not_connect(admin: AsyncClient, login_as: LoginAs) -> None:
    p = await _pair(admin)
    viewer = await login_as("viewer")
    assert (await _connection(viewer, p["source"], p["target"]))["flows"] == []
    assert (await viewer.post(p["url"], json=p["body"])).status_code == 403
