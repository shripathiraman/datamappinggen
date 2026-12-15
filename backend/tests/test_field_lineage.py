"""US-702 Field lineage across flows, cycle detection and 10-hop latency."""

import time
import uuid

from httpx import AsyncClient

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
