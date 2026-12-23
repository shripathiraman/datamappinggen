"""US-702 field lineage and US-2301 dataset lineage: hops, cycles, flags and latency."""

import time
import uuid

import pytest
from httpx import AsyncClient
from sqlalchemy import text

from src.database import SessionFactory
from src.lineage import service
from tests.conftest import LoginAs


async def _system(client: AsyncClient, name: str, kind: str = "database") -> dict:
    r = await client.post("/api/systems", json={"name": name, "kind": kind})
    assert r.status_code == 201, r.text
    return r.json()


async def _dataset(client: AsyncClient, sys: dict, name: str, kind: str = "table") -> dict:
    r = await client.post(f"/api/systems/{sys['id']}/datasets", json={"name": name, "kind": kind})
    assert r.status_code == 201, r.text
    return r.json()


async def _field(client: AsyncClient, ds: dict, path: str, data_type: str = "VARCHAR(40)") -> dict:
    r = await client.post(
        f"/api/datasets/{ds['id']}/fields", json={"path": path, "data_type": data_type}
    )
    assert r.status_code == 201, r.text
    return r.json()


async def _project(client: AsyncClient, name: str) -> dict:
    r = await client.post("/api/projects", json={"name": name})
    assert r.status_code == 201, r.text
    return r.json()


async def _flow_with_datasets(
    client: AsyncClient, project: dict, name: str, datasets: list[dict]
) -> tuple[dict, list[dict]]:
    r = await client.post(f"/api/projects/{project['id']}/flows", json={"name": name})
    assert r.status_code == 201, r.text
    flow = r.json()
    for ds in datasets:
        nr = await client.post(
            f"/api/flows/{flow['id']}/nodes",
            json={"node_type": "DB", "dataset_id": ds["id"], "label": ds["name"]},
        )
        assert nr.status_code == 201, nr.text
        nodes = nr.json()["nodes"]
    return flow, nodes


async def _map(
    client: AsyncClient,
    flow: dict,
    src_node: dict,
    tgt_node: dict,
    src_field: dict,
    tgt_field: dict,
    transform_type: str = "direct",
    rule: str | None = None,
) -> dict:
    r = await client.put(
        f"/api/flows/{flow['id']}/hops/{src_node['id']}/{tgt_node['id']}/mappings",
        json={
            "rows": [
                {
                    "source_field_ids": [src_field["id"]],
                    "target_field_id": tgt_field["id"],
                    "transform_type": transform_type,
                    "rule": rule,
                }
            ]
        },
    )
    assert r.status_code == 200, r.text
    return r.json()


async def test_upstream_and_downstream_across_shared_catalogue_fields(admin: AsyncClient) -> None:
    """AC1: lineage follows shared catalogue fields hop-by-hop across multiple flows."""
    sys_a = await _system(admin, "CRM")
    sys_b = await _system(admin, "API", "api")
    sys_c = await _system(admin, "Warehouse")
    sys_d = await _system(admin, "BI")

    ds_a = await _dataset(admin, sys_a, "Customers")
    ds_b = await _dataset(admin, sys_b, "OrderPayload", "api_endpoint")
    ds_c = await _dataset(admin, sys_c, "DimCustomer")
    ds_d = await _dataset(admin, sys_d, "CustomerReport")

    f_a = await _field(admin, ds_a, "email")
    f_b = await _field(admin, ds_b, "customer.email")
    f_c = await _field(admin, ds_c, "email_addr")
    f_d = await _field(admin, ds_d, "contact_email")

    proj = await _project(admin, "Customer 360")
    flow1, nodes1 = await _flow_with_datasets(admin, proj, "Ingest Flow", [ds_a, ds_b])
    flow2, nodes2 = await _flow_with_datasets(admin, proj, "Warehouse Flow", [ds_b, ds_c, ds_d])

    await _map(admin, flow1, nodes1[0], nodes1[1], f_a, f_b)
    await _map(admin, flow2, nodes2[0], nodes2[1], f_b, f_c, "expression", "LOWER(email)")
    await _map(admin, flow2, nodes2[1], nodes2[2], f_c, f_d)

    r = await admin.get(f"/api/fields/{f_b['id']}/lineage")
    assert r.status_code == 200, r.text
    body = r.json()

    assert body["field"]["id"] == f_b["id"]
    assert body["has_cycles"] is False

    assert [
        (e["hop"], e["source_field"]["path"], e["target_field"]["path"]) for e in body["upstream"]
    ] == [
        (1, "email", "customer.email"),
    ]
    assert [
        (e["hop"], e["source_field"]["path"], e["target_field"]["path"], e["transform_type"])
        for e in body["downstream"]
    ] == [
        (1, "customer.email", "email_addr", "expression"),
        (2, "email_addr", "contact_email", "direct"),
    ]
    assert body["downstream"][0]["flow"]["name"] == "Warehouse Flow"
    assert body["downstream"][0]["flow"]["project_name"] == "Customer 360"


async def test_cycle_stops_traversal_and_marks_cycle(admin: AsyncClient) -> None:
    """AC2: cycles stop at visited fields and are marked with is_cycle=True."""
    sys = await _system(admin, "LoopSys")
    ds_a = await _dataset(admin, sys, "TblA")
    ds_b = await _dataset(admin, sys, "TblB")
    f_a = await _field(admin, ds_a, "col_a")
    f_b = await _field(admin, ds_b, "col_b")

    proj = await _project(admin, "LoopProj")
    flow, nodes = await _flow_with_datasets(admin, proj, "Cycle Flow", [ds_a, ds_b, ds_a])
    await _map(admin, flow, nodes[0], nodes[1], f_a, f_b)
    await _map(admin, flow, nodes[1], nodes[2], f_b, f_a)

    r = await admin.get(f"/api/fields/{f_a['id']}/lineage")
    assert r.status_code == 200, r.text
    body = r.json()

    assert body["has_cycles"] is True
    assert [
        (e["hop"], e["source_field"]["path"], e["target_field"]["path"], e["is_cycle"])
        for e in body["downstream"]
    ] == [
        (1, "col_a", "col_b", False),
        (2, "col_b", "col_a", True),
    ]
    assert [
        (e["hop"], e["source_field"]["path"], e["target_field"]["path"], e["is_cycle"])
        for e in body["upstream"]
    ] == [
        (1, "col_b", "col_a", False),
        (2, "col_a", "col_b", True),
    ]


async def test_ten_hop_lineage_under_two_seconds(admin: AsyncClient) -> None:
    """AC3: 10 hops respond in under 2 seconds."""
    sys = await _system(admin, "ChainSys")
    datasets = [await _dataset(admin, sys, f"Step{i}") for i in range(11)]
    fields = [await _field(admin, datasets[i], f"f_{i}") for i in range(11)]

    proj = await _project(admin, "ChainProj")
    flow, nodes = await _flow_with_datasets(admin, proj, "10-Hop Flow", datasets)
    for i in range(10):
        await _map(admin, flow, nodes[i], nodes[i + 1], fields[i], fields[i + 1])

    t0 = time.perf_counter()
    r = await admin.get(f"/api/fields/{fields[0]['id']}/lineage")
    elapsed = time.perf_counter() - t0
    assert r.status_code == 200, r.text
    assert elapsed < 2.0, f"10-hop lineage took {elapsed:.3f}s"

    body = r.json()
    assert len(body["downstream"]) == 10
    assert [e["hop"] for e in body["downstream"]] == list(range(1, 11))
    assert body["upstream"] == []
    assert body["has_cycles"] is False


async def test_lineage_auth_and_not_found(
    anon: AsyncClient, admin: AsyncClient, login_as: LoginAs
) -> None:
    sys = await _system(admin, "AuthSys")
    ds = await _dataset(admin, sys, "AuthTbl")
    f = await _field(admin, ds, "id")

    assert (await anon.get(f"/api/fields/{f['id']}/lineage")).status_code == 401
    assert (await admin.get(f"/api/fields/{uuid.uuid4()}/lineage")).status_code == 404

    viewer = await login_as("viewer")
    r = await viewer.get(f"/api/fields/{f['id']}/lineage")
    assert r.status_code == 200
    assert r.json()["field"]["id"] == f["id"]


def _steps(edges: list[dict]) -> list[tuple[int, str, str, bool]]:
    return [
        (e["hop"], e["source_field"]["path"], e["target_field"]["path"], e["is_cycle"])
        for e in edges
    ]


async def test_second_route_to_a_field_is_not_a_cycle(admin: AsyncClient) -> None:
    """a -> b -> c and a -> c: c is reached twice, but nothing leads back."""
    sys = await _system(admin, "RouteSys")
    ds = [await _dataset(admin, sys, n) for n in ("RA", "RB", "RC")]
    a, b, c = [await _field(admin, d, n) for d, n in zip(ds, "abc", strict=True)]
    proj = await _project(admin, "RouteProj")
    long, n1 = await _flow_with_datasets(admin, proj, "Long way", ds)
    await _map(admin, long, n1[0], n1[1], a, b)
    await _map(admin, long, n1[1], n1[2], b, c)
    short, n2 = await _flow_with_datasets(admin, proj, "Short way", [ds[0], ds[2]])
    await _map(admin, short, n2[0], n2[1], a, c)

    down = (await admin.get(f"/api/fields/{a['id']}/lineage")).json()
    assert _steps(down["downstream"]) == [
        (1, "a", "b", False),
        (1, "a", "c", False),
        (2, "b", "c", False),
    ]
    assert down["has_cycles"] is False
    up = (await admin.get(f"/api/fields/{c['id']}/lineage")).json()
    assert _steps(up["upstream"])[-1] == (2, "a", "b", False)
    assert up["has_cycles"] is False


async def test_dataset_lineage_follows_only_connected_columns(admin: AsyncClient) -> None:
    """US-2301 AC1-3: steps of every field, no unrelated neighbour columns, flags on each field."""
    sys = await _system(admin, "DsSys")
    src, mid, tgt = [await _dataset(admin, sys, n) for n in ("Src", "Mid", "Tgt")]
    s1, s2 = [await _field(admin, src, n) for n in ("s1", "s2")]
    m1, m2 = [await _field(admin, mid, n) for n in ("m1", "m2")]
    t1, t2 = [await _field(admin, tgt, n) for n in ("t1", "t2")]
    r = await admin.patch(
        f"/api/fields/{t1['id']}", json={"nullable": False, "is_key": True, "sensitive": True}
    )
    assert r.status_code == 200, r.text
    async with SessionFactory() as db:
        await db.execute(
            text("UPDATE field SET missing_in_source = true WHERE id = :id"), {"id": s1["id"]}
        )
        await db.commit()

    proj = await _project(admin, "DsProj")
    flow, nodes = await _flow_with_datasets(admin, proj, "Load", [src, mid, tgt])
    await _map(admin, flow, nodes[0], nodes[1], s1, m1, "expression", "UPPER(s1)")
    await _map(admin, flow, nodes[1], nodes[2], m1, t1)
    await _map(admin, flow, nodes[1], nodes[2], m2, t2)

    r = await admin.get(f"/api/datasets/{mid['id']}/lineage")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["dataset"] == {
        "id": mid["id"],
        "name": "Mid",
        "system_id": sys["id"],
        "system_name": "DsSys",
    }
    assert _steps(body["upstream"]) == [(1, "s1", "m1", False)]
    assert sorted(_steps(body["downstream"])) == [(1, "m1", "t1", False), (1, "m2", "t2", False)]
    assert (body["has_cycles"], body["truncated"]) == (False, False)
    step = body["upstream"][0]
    assert (step["flow"]["name"], step["transform_type"], step["rule"]) == (
        "Load",
        "expression",
        "UPPER(s1)",
    )
    assert step["source_field"]["dataset_kind"] == "table"
    flags = ("nullable", "is_key", "sensitive", "missing_in_source")
    assert [step["source_field"][f] for f in flags] == [True, False, False, True]
    target = next(
        e["target_field"] for e in body["downstream"] if e["target_field"]["path"] == "t1"
    )
    assert [target[f] for f in flags] == [False, True, True, False]

    # From the target, m2's side is followed and s2, which nothing uses, never shows up.
    body = (await admin.get(f"/api/datasets/{tgt['id']}/lineage")).json()
    assert body["downstream"] == []
    assert sorted(_steps(body["upstream"])) == [
        (1, "m1", "t1", False),
        (1, "m2", "t2", False),
        (2, "s1", "m1", False),
    ]
    assert s2["path"] not in r.text


async def test_dataset_lineage_marks_cycles(admin: AsyncClient) -> None:
    """US-2301 AC4."""
    sys = await _system(admin, "DsLoopSys")
    ds_a, ds_b = [await _dataset(admin, sys, n) for n in ("LoopA", "LoopB")]
    a, b = await _field(admin, ds_a, "a"), await _field(admin, ds_b, "b")
    flow, nodes = await _flow_with_datasets(
        admin, await _project(admin, "DsLoop"), "Loop", [ds_a, ds_b, ds_a]
    )
    await _map(admin, flow, nodes[0], nodes[1], a, b)
    await _map(admin, flow, nodes[1], nodes[2], b, a)

    body = (await admin.get(f"/api/datasets/{ds_a['id']}/lineage")).json()
    assert _steps(body["downstream"]) == [(1, "a", "b", False), (2, "b", "a", True)]
    assert _steps(body["upstream"]) == [(1, "b", "a", False), (2, "a", "b", True)]
    assert body["has_cycles"] is True


async def test_dataset_lineage_empty_unknown_and_auth(
    anon: AsyncClient, admin: AsyncClient, login_as: LoginAs
) -> None:
    """US-2301 AC4: also with more fields than one query may have parameters."""
    ds = await _dataset(admin, await _system(admin, "BigSys"), "Unmapped")
    async with SessionFactory() as db:
        await db.execute(
            text(
                "INSERT INTO field (id, dataset_id, name, path, data_type) SELECT "
                "gen_random_uuid(), :ds, 'c' || i, 'c' || i, 'int' FROM generate_series(1, 33000) i"
            ),
            {"ds": ds["id"]},
        )
        await db.commit()
    url = f"/api/datasets/{ds['id']}/lineage"
    assert (await anon.get(url)).status_code == 401
    r = await (await login_as("viewer")).get(url)
    assert r.status_code == 200, r.text
    body = r.json()
    assert (body["upstream"], body["downstream"], body["truncated"]) == ([], [], False)
    assert (await admin.get(f"/api/datasets/{uuid.uuid4()}/lineage")).status_code == 404


async def test_dataset_lineage_speed_and_cut(
    admin: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """US-2301 AC5: 200 fields x 10 hops in under 2 s; above the limit both sides keep steps."""
    sys = await _system(admin, "WideSys")
    datasets = [await _dataset(admin, sys, f"Wide{i}") for i in range(11)]
    flow, _ = await _flow_with_datasets(admin, await _project(admin, "Wide"), "Wide", datasets)
    async with SessionFactory() as db:
        await db.execute(
            text(
                "INSERT INTO field (id, dataset_id, name, path, data_type) SELECT "
                "gen_random_uuid(), n.dataset_id, 'c' || i, 'c' || i, 'int' "
                "FROM flow_node n, generate_series(1, 200) i WHERE n.flow_id = :flow"
            ),
            {"flow": flow["id"]},
        )
        await db.execute(
            text(
                "INSERT INTO mapping (id, flow_id, source_node_id, target_node_id, "
                "target_field_id, transform_type) SELECT gen_random_uuid(), s.flow_id, s.id, t.id, "
                "f.id, 'direct' FROM flow_node s JOIN flow_node t ON t.flow_id = s.flow_id AND "
                "t.position = s.position + 1 JOIN field f ON f.dataset_id = t.dataset_id "
                "WHERE s.flow_id = :flow"
            ),
            {"flow": flow["id"]},
        )
        await db.execute(
            text(
                "INSERT INTO mapping_source (mapping_id, field_id, position) SELECT m.id, sf.id, 1 "
                "FROM mapping m JOIN field tf ON tf.id = m.target_field_id "
                "JOIN flow_node s ON s.id = m.source_node_id "
                "JOIN field sf ON sf.dataset_id = s.dataset_id AND sf.name = tf.name "
                "WHERE m.flow_id = :flow"
            ),
            {"flow": flow["id"]},
        )
        await db.commit()

    t0 = time.perf_counter()
    r = await admin.get(f"/api/datasets/{datasets[0]['id']}/lineage")
    elapsed = time.perf_counter() - t0
    assert r.status_code == 200, r.text
    body = r.json()
    assert (len(body["downstream"]), body["truncated"]) == (2000, False)
    assert elapsed < 2.0, f"200 fields x 10 hops took {elapsed:.3f}s"

    monkeypatch.setattr(service, "MAX_DATASET_STEPS", 1000)
    # Dataset 7 has 1,400 steps before it and 600 after it.
    body = (await admin.get(f"/api/datasets/{datasets[7]['id']}/lineage")).json()
    assert (len(body["upstream"]), len(body["downstream"])) == (500, 500)
    assert body["truncated"] is True
    assert max(e["hop"] for e in body["upstream"]) == 3
    # Only the far side is long: it gets the room that the other side doesn't use.
    body = (await admin.get(f"/api/datasets/{datasets[10]['id']}/lineage")).json()
    assert (len(body["upstream"]), len(body["downstream"])) == (1000, 0)
    assert body["truncated"] is True
