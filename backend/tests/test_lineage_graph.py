"""US-2307: lineage of all flows, of a project or of one flow."""

import uuid

import pytest
from httpx import AsyncClient

from src.lineage import service
from tests.conftest import LoginAs
from tests.test_field_lineage import (
    _dataset,
    _field,
    _flow_with_datasets,
    _map,
    _project,
    _system,
)


async def _graph(client: AsyncClient, **params: str) -> dict:
    r = await client.get("/api/lineage/graph", params=params)
    assert r.status_code == 200, r.text
    return r.json()


def _names(body: dict) -> dict[str, int]:
    return {d["name"]: len(d["flows"]) for d in body["datasets"]}


def _hops(body: dict) -> set[tuple[str, str, str]]:
    names = {d["id"]: d["name"] for d in body["datasets"]}
    return {
        (h["flow"]["name"], names[h["source_dataset_id"]], names[h["target_dataset_id"]])
        for h in body["hops"]
    }


async def test_scopes_shared_datasets_and_neighbour_flows(admin: AsyncClient) -> None:
    """Load: raw -> stage. Publish: stage -> mart. Side: raw -> audit. Other project: alone."""
    sys = await _system(admin, "GraphSys")
    raw, stage, mart, audit, alone = [
        await _dataset(admin, sys, n) for n in ("raw", "stage", "mart", "audit", "alone")
    ]
    fields = {d["name"]: await _field(admin, d, "x") for d in (raw, stage, mart)}
    retail, other = await _project(admin, "Retail"), await _project(admin, "Other")
    load, n1 = await _flow_with_datasets(admin, retail, "Load", [raw, stage])
    publish, n2 = await _flow_with_datasets(admin, retail, "Publish", [stage, mart])
    await _flow_with_datasets(admin, retail, "Side", [raw, audit])
    await _flow_with_datasets(admin, other, "Alone", [alone])
    await _map(admin, load, n1[0], n1[1], fields["raw"], fields["stage"])
    await _map(admin, publish, n2[0], n2[1], fields["stage"], fields["mart"], "expression", "x+1")

    body = await _graph(admin)
    assert _names(body) == {"alone": 1, "audit": 1, "mart": 1, "raw": 2, "stage": 2}
    assert _hops(body) == {
        ("Load", "raw", "stage"),
        ("Publish", "stage", "mart"),
        ("Side", "raw", "audit"),  # a hop shows before anything is mapped
    }
    assert [(s["hop"], s["flow"]["name"], s["rule"], s["is_cycle"]) for s in body["steps"]] == [
        (0, "Load", None, False),
        (0, "Publish", "x+1", False),
    ]
    assert (body["has_cycles"], body["truncated"]) == (False, False)

    assert set(_names(await _graph(admin, project_id=other["id"]))) == {"alone"}
    assert len(_hops(await _graph(admin, project_id=retail["id"]))) == 3

    # Publish: Load feeds it, so it is in. Side is only a neighbour of Load.
    body = await _graph(admin, flow_id=publish["id"])
    assert _names(body) == {"mart": 1, "raw": 2, "stage": 2}
    assert _hops(body) == {("Load", "raw", "stage"), ("Publish", "stage", "mart")}

    r = await admin.get("/api/lineage/flows")
    assert [(f["project_name"], f["name"]) for f in r.json()] == [
        ("Other", "Alone"),
        ("Retail", "Load"),
        ("Retail", "Publish"),
        ("Retail", "Side"),
    ]


async def test_every_lineage_has_its_datasets_and_hops_with_progress(admin: AsyncClient) -> None:
    sys = await _system(admin, "Progress")
    src, tgt = [await _dataset(admin, sys, n) for n in ("src", "tgt")]
    a = await _field(admin, src, "a")
    x, y, _ = [await _field(admin, tgt, n) for n in ("x", "y", "z")]
    project = await _project(admin, "Progress")
    flow, nodes = await _flow_with_datasets(admin, project, "Load", [src, tgt])
    await _flow_with_datasets(admin, project, "Side", [tgt])
    r = await admin.put(
        f"/api/flows/{flow['id']}/hops/{nodes[0]['id']}/{nodes[1]['id']}/mappings",
        json={
            "rows": [
                {"target_field_id": x["id"], "source_field_ids": [a["id"]]},
                {"target_field_id": y["id"], "transform_type": "not_needed", "rule": "Unused"},
            ]
        },
    )
    assert r.status_code == 200, r.text

    for url in (
        f"/api/datasets/{src['id']}/lineage",
        f"/api/fields/{x['id']}/lineage",
        f"/api/lineage/graph?flow_id={flow['id']}",
    ):
        body = (await admin.get(url)).json()
        [hop] = body["hops"]
        assert (hop["mapped"], hop["not_needed"], hop["total"], hop["percent"]) == (1, 1, 3, 66)
        assert (hop["source_node"]["name"], hop["target_node"]["name"]) == ("src", "tgt")
        assert (hop["source_dataset_id"], hop["target_dataset_id"]) == (src["id"], tgt["id"])
        assert hop["flow"]["project_name"] == "Progress"
        assert [(d["name"], [f["name"] for f in d["flows"]]) for d in body["datasets"]] == [
            ("src", ["Load"]),
            ("tgt", ["Load", "Side"]),
        ]


async def test_branching_flow_uses_its_edges_and_gaps_are_left_out(admin: AsyncClient) -> None:
    sys = await _system(admin, "BranchSys")
    a, b, c = [await _dataset(admin, sys, n) for n in ("a", "b", "c")]
    project = await _project(admin, "BranchProj")
    flow, nodes = await _flow_with_datasets(admin, project, "Fan in", [a, b, c])
    r = await admin.put(
        f"/api/flows/{flow['id']}/edges",
        json={
            "edges": [
                {"source_node_id": nodes[0]["id"], "target_node_id": nodes[2]["id"]},
                {"source_node_id": nodes[1]["id"], "target_node_id": nodes[2]["id"]},
            ]
        },
    )
    assert r.status_code == 200, r.text
    gap, _ = await _flow_with_datasets(admin, project, "Gap", [a])
    await admin.post(f"/api/flows/{gap['id']}/nodes", json={"node_type": "API"})

    body = await _graph(admin, flow_id=flow["id"])
    assert _hops(body) == {("Fan in", "a", "c"), ("Fan in", "b", "c")}
    assert _names(body) == {"a": 2, "b": 1, "c": 1}
    body = await _graph(admin, project_id=project["id"])
    assert "Gap" not in {name for name, _, _ in _hops(body)}


async def test_loop_and_cut(admin: AsyncClient, monkeypatch: pytest.MonkeyPatch) -> None:
    sys = await _system(admin, "LoopGraph")
    a, b = [await _dataset(admin, sys, n) for n in ("a", "b")]
    fa, fb = await _field(admin, a, "x"), await _field(admin, b, "y")
    project = await _project(admin, "LoopGraph")
    out, n1 = await _flow_with_datasets(admin, project, "A out", [a, b])
    back, n2 = await _flow_with_datasets(admin, project, "B back", [b, a])
    await _map(admin, out, n1[0], n1[1], fa, fb)
    await _map(admin, back, n2[0], n2[1], fb, fa)

    body = await _graph(admin, flow_id=back["id"])
    assert [s["is_cycle"] for s in body["steps"]] == [True, True]
    assert body["has_cycles"] is True

    monkeypatch.setattr(service, "MAX_STEPS", 1)
    body = await _graph(admin, flow_id=back["id"])
    assert [s["flow"]["name"] for s in body["steps"]] == ["B back"]
    assert (body["has_cycles"], body["truncated"]) == (False, True)


async def test_empty_unknown_and_auth(
    anon: AsyncClient, admin: AsyncClient, login_as: LoginAs
) -> None:
    empty = {"datasets": [], "hops": [], "steps": [], "has_cycles": False, "truncated": False}
    assert await _graph(await login_as("viewer")) == empty
    for url in ("/api/lineage/graph", "/api/lineage/flows"):
        assert (await anon.get(url)).status_code == 401
    for param in ("flow_id", "project_id"):
        r = await admin.get("/api/lineage/graph", params={param: str(uuid.uuid4())})
        assert r.status_code == 404


async def test_depth_limits_each_direction_and_says_where_more_is(admin: AsyncClient) -> None:
    """a -> b -> c -> d -> e, one flow per hop."""
    sys = await _system(admin, "Depth")
    datasets = [await _dataset(admin, sys, n) for n in "abcde"]
    fields = [await _field(admin, d, "x") for d in datasets]
    project = await _project(admin, "Depth")
    flows = []
    for i in range(4):
        flow, nodes = await _flow_with_datasets(admin, project, f"F{i}", datasets[i : i + 2])
        await _map(admin, flow, nodes[0], nodes[1], fields[i], fields[i + 1])
        flows.append(flow)

    async def shown(url: str) -> str:
        r = await admin.get(url)
        assert r.status_code == 200, r.text
        return " ".join(d["name"] + "+" * d["has_more"] for d in r.json()["datasets"])

    for url in (
        f"/api/datasets/{datasets[2]['id']}/lineage",
        f"/api/fields/{fields[2]['id']}/lineage",
    ):
        assert await shown(url + "?depth=1") == "b+ c d+"
        assert await shown(url + "?depth=2") == "a b c d e"
        assert await shown(url) == "a b c d e"
    graph = f"/api/lineage/graph?flow_id={flows[1]['id']}"  # b -> c
    assert await shown(graph + "&depth=1") == "a b c d+"
    assert await shown(graph) == "a b c d e"
    # A project has no start to count from.
    assert await shown(f"/api/lineage/graph?project_id={project['id']}&depth=1") == "a b c d e"

    body = (await admin.get(f"/api/datasets/{datasets[2]['id']}/lineage?depth=1")).json()
    assert [e["hop"] for e in body["upstream"] + body["downstream"]] == [1, 1]
    assert (await admin.get(graph + "&depth=0")).status_code == 422


async def test_depth_does_not_announce_steps_of_a_loop_that_are_shown(admin: AsyncClient) -> None:
    """a -> b -> a: one hop each way from a shows both hops, so nothing is hidden."""
    sys = await _system(admin, "Loop")
    a, b = [await _dataset(admin, sys, n) for n in "ab"]
    x, y = await _field(admin, a, "x"), await _field(admin, b, "y")
    project = await _project(admin, "Loop")
    for name, pair, source, target in (("there", [a, b], x, y), ("back", [b, a], y, x)):
        flow, nodes = await _flow_with_datasets(admin, project, name, pair)
        await _map(admin, flow, nodes[0], nodes[1], source, target)

    for url in (
        f"/api/datasets/{a['id']}/lineage?depth=1",
        f"/api/fields/{x['id']}/lineage?depth=1",
        f"/api/lineage/graph?flow_id={flow['id']}&depth=1",
    ):
        body = (await admin.get(url)).json()
        assert [(d["name"], d["has_more"]) for d in body["datasets"]] == [
            ("a", False),
            ("b", False),
        ]
        assert len(body["hops"]) == 2
