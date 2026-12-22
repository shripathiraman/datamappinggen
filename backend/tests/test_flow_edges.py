"""US-1601: Multi-source (N:1) and multi-target (1:N) flow topologies."""

import io

from httpx import AsyncClient
from openpyxl import load_workbook


async def _setup_nodes(client: AsyncClient, count: int = 3) -> tuple[dict, list[dict], list[dict]]:
    sys = (await client.post("/api/systems", json={"name": "EdgeSys", "kind": "database"})).json()
    datasets = []
    fields = []
    for i in range(count):
        ds = (
            await client.post(
                f"/api/systems/{sys['id']}/datasets",
                json={"name": f"DS_{i}", "kind": "table"},
            )
        ).json()
        f = (
            await client.post(
                f"/api/datasets/{ds['id']}/fields",
                json={"path": f"col_{i}", "data_type": "VARCHAR(40)"},
            )
        ).json()
        datasets.append(ds)
        fields.append(f)

    proj = (await client.post("/api/projects", json={"name": "EdgeProj"})).json()
    flow = (
        await client.post(f"/api/projects/{proj['id']}/flows", json={"name": "BranchFlow"})
    ).json()
    nodes = []
    for i, ds in enumerate(datasets):
        r = await client.post(
            f"/api/flows/{flow['id']}/nodes",
            json={"node_type": "DB", "dataset_id": ds["id"], "label": f"Node {i}"},
        )
        assert r.status_code == 201, r.text
        nodes = r.json()["nodes"]
    return flow, nodes, fields


async def test_n_to_1_multi_source_edges_and_mappings(admin: AsyncClient) -> None:
    """AC1: two source nodes connected into one target node save both edges and mappings."""
    flow, nodes, fields = await _setup_nodes(admin, 3)
    src1, src2, tgt = nodes[0], nodes[1], nodes[2]

    # The first explicit edge keeps the linear chain (src1 -> src2 -> tgt) as edges.
    r1 = await admin.post(
        f"/api/flows/{flow['id']}/edges",
        json={"source_node_id": src1["id"], "target_node_id": tgt["id"]},
    )
    assert r1.status_code == 201, r1.text
    assert {(e["source_node_id"], e["target_node_id"]) for e in r1.json()["edges"]} == {
        (src1["id"], src2["id"]),
        (src2["id"], tgt["id"]),
        (src1["id"], tgt["id"]),
    }
    # src2 -> tgt already exists, so it can't be added twice.
    dup = await admin.post(
        f"/api/flows/{flow['id']}/edges",
        json={"source_node_id": src2["id"], "target_node_id": tgt["id"]},
    )
    assert dup.status_code == 409
    # Drop the unwanted src1 -> src2 link: both sources now converge on tgt (N:1).
    chain_edge = next(
        e
        for e in r1.json()["edges"]
        if (e["source_node_id"], e["target_node_id"]) == (src1["id"], src2["id"])
    )
    r2 = await admin.delete(f"/api/flows/{flow['id']}/edges/{chain_edge['id']}")
    assert r2.status_code == 200, r2.text
    body = r2.json()
    assert len(body["edges"]) == 2
    assert {(h["source_node_id"], h["target_node_id"]) for h in body["hops"]} == {
        (src1["id"], tgt["id"]),
        (src2["id"], tgt["id"]),
    }

    # Save mappings on both incoming edges without data loss.
    m1 = await admin.put(
        f"/api/flows/{flow['id']}/hops/{src1['id']}/{tgt['id']}/mappings",
        json={
            "rows": [
                {
                    "source_field_ids": [fields[0]["id"]],
                    "target_field_id": fields[2]["id"],
                    "transform_type": "direct",
                }
            ]
        },
    )
    assert m1.status_code == 200, m1.text
    m2 = await admin.put(
        f"/api/flows/{flow['id']}/hops/{src2['id']}/{tgt['id']}/mappings",
        json={
            "rows": [
                {
                    "source_field_ids": [fields[1]["id"]],
                    "target_field_id": fields[2]["id"],
                    "transform_type": "direct",
                }
            ]
        },
    )
    assert m2.status_code == 200, m2.text

    hop1 = await admin.get(f"/api/flows/{flow['id']}/hops/{src1['id']}/{tgt['id']}")
    hop2 = await admin.get(f"/api/flows/{flow['id']}/hops/{src2['id']}/{tgt['id']}")
    assert hop1.json()["mappings"][0]["source_field_ids"] == [fields[0]["id"]]
    assert hop2.json()["mappings"][0]["source_field_ids"] == [fields[1]["id"]]


async def test_1_to_n_fan_out_and_cycle_rejection(admin: AsyncClient) -> None:
    """AC2 & AC3: 1:N fan-out creates separate hops; cycles are rejected with 422."""
    flow, nodes, _ = await _setup_nodes(admin, 3)
    src, tgt1, tgt2 = nodes[0], nodes[1], nodes[2]

    r1 = await admin.post(
        f"/api/flows/{flow['id']}/edges",
        json={"source_node_id": src["id"], "target_node_id": tgt1["id"]},
    )
    assert r1.status_code == 201
    r2 = await admin.post(
        f"/api/flows/{flow['id']}/edges",
        json={"source_node_id": src["id"], "target_node_id": tgt2["id"]},
    )
    assert r2.status_code == 201
    # The seeded chain (src -> tgt1 -> tgt2) plus the fan-out src -> tgt2.
    assert {(h["source_node_id"], h["target_node_id"]) for h in r2.json()["hops"]} == {
        (src["id"], tgt1["id"]),
        (tgt1["id"], tgt2["id"]),
        (src["id"], tgt2["id"]),
    }

    # Self-loop -> 422
    self_loop = await admin.post(
        f"/api/flows/{flow['id']}/edges",
        json={"source_node_id": src["id"], "target_node_id": src["id"]},
    )
    assert self_loop.status_code == 422

    # Cycle tgt1 -> src (when src -> tgt1 exists) -> 422 with clear cycle message
    cyc = await admin.post(
        f"/api/flows/{flow['id']}/edges",
        json={"source_node_id": tgt1["id"], "target_node_id": src["id"]},
    )
    assert cyc.status_code == 422
    assert "cycle" in cyc.json()["detail"].lower()


async def test_mvp1_linear_flow_backward_compatibility(admin: AsyncClient) -> None:
    """AC4: linear flow with no explicit edges behaves identically to MVP1."""
    flow, nodes, fields = await _setup_nodes(admin, 2)
    fetched = await admin.get(f"/api/flows/{flow['id']}")
    assert fetched.status_code == 200
    body = fetched.json()
    assert body["edges"] == []
    assert len(body["hops"]) == 1
    assert body["hops"][0]["source_node_id"] == nodes[0]["id"]
    assert body["hops"][0]["target_node_id"] == nodes[1]["id"]

    m = await admin.put(
        f"/api/flows/{flow['id']}/hops/{nodes[0]['id']}/{nodes[1]['id']}/mappings",
        json={
            "rows": [
                {
                    "source_field_ids": [fields[0]["id"]],
                    "target_field_id": fields[1]["id"],
                    "transform_type": "direct",
                }
            ]
        },
    )
    assert m.status_code == 200


async def test_first_edge_on_mapped_linear_flow_keeps_hops_and_mappings(admin: AsyncClient) -> None:
    """Converting a linear flow to branching must not drop its hops or orphan its mappings."""
    flow, nodes, fields = await _setup_nodes(admin, 3)
    a, b, c = nodes
    m = await admin.put(
        f"/api/flows/{flow['id']}/hops/{a['id']}/{b['id']}/mappings",
        json={
            "rows": [
                {
                    "source_field_ids": [fields[0]["id"]],
                    "target_field_id": fields[1]["id"],
                    "transform_type": "direct",
                }
            ]
        },
    )
    assert m.status_code == 200, m.text

    r = await admin.post(
        f"/api/flows/{flow['id']}/edges",
        json={"source_node_id": a["id"], "target_node_id": c["id"], "edge_label": "direct"},
    )
    assert r.status_code == 201, r.text
    body = r.json()
    hops = {(h["source_node_id"], h["target_node_id"]): h for h in body["hops"]}
    assert set(hops) == {(a["id"], b["id"]), (b["id"], c["id"]), (a["id"], c["id"])}
    assert hops[(a["id"], b["id"])]["mapped"] == 1
    labels = {(e["source_node_id"], e["target_node_id"]): e["edge_label"] for e in body["edges"]}
    assert labels[(a["id"], c["id"])] == "direct"

    hop = await admin.get(f"/api/flows/{flow['id']}/hops/{a['id']}/{b['id']}")
    assert hop.status_code == 200
    assert hop.json()["mappings"][0]["source_field_ids"] == [fields[0]["id"]]


async def test_first_edge_reversing_linear_chain_is_a_cycle(admin: AsyncClient) -> None:
    """The kept chain counts for cycle checks: c -> a on a -> b -> c is rejected."""
    flow, nodes, _ = await _setup_nodes(admin, 3)
    r = await admin.post(
        f"/api/flows/{flow['id']}/edges",
        json={"source_node_id": nodes[2]["id"], "target_node_id": nodes[0]["id"]},
    )
    assert r.status_code == 422
    assert "cycle" in r.json()["detail"].lower()
    assert (await admin.get(f"/api/flows/{flow['id']}")).json()["edges"] == []


async def _map(admin: AsyncClient, flow: dict, s: dict, t: dict, src_field: dict, tgt_field: dict):
    r = await admin.put(
        f"/api/flows/{flow['id']}/hops/{s['id']}/{t['id']}/mappings",
        json={
            "rows": [
                {
                    "source_field_ids": [src_field["id"]],
                    "target_field_id": tgt_field["id"],
                    "transform_type": "direct",
                }
            ]
        },
    )
    assert r.status_code == 200, r.text


async def test_removing_every_edge_keeps_flow_branching(admin: AsyncClient) -> None:
    """Review fix: a branching flow with no edges has no hops; it never turns back into a chain."""
    flow, nodes, _fields = await _setup_nodes(admin, 3)
    a, b, c = nodes
    r = await admin.post(
        f"/api/flows/{flow['id']}/edges",
        json={"source_node_id": a["id"], "target_node_id": c["id"]},
    )
    assert r.json()["branching"] is True
    for e in r.json()["edges"]:
        d = await admin.delete(f"/api/flows/{flow['id']}/edges/{e['id']}")
        assert d.status_code == 200, d.text
    body = d.json()
    assert body["branching"] is True
    assert body["edges"] == []
    assert body["hops"] == []
    # A chain pair without an edge is no hop any more.
    hop = await admin.get(f"/api/flows/{flow['id']}/hops/{a['id']}/{b['id']}")
    assert hop.status_code == 422


async def test_empty_edge_list_on_mapped_linear_flow_confirms_then_drops_hops(
    admin: AsyncClient,
) -> None:
    """Review fix: PUT [] on a linear flow confirms the chain's mappings, then leaves no hops."""
    flow, nodes, fields = await _setup_nodes(admin, 2)
    a, b = nodes
    await _map(admin, flow, a, b, fields[0], fields[1])
    r = await admin.put(f"/api/flows/{flow['id']}/edges", json={"edges": []})
    assert r.status_code == 409
    r = await admin.put(f"/api/flows/{flow['id']}/edges?confirm=1", json={"edges": []})
    assert r.status_code == 200, r.text
    assert r.json()["branching"] is True
    assert r.json()["hops"] == []


async def test_branching_flow_export_and_workspace_use_edges(admin: AsyncClient) -> None:
    """Review fixes: export has one sheet per edge, and workspace counts edge hops."""
    flow, nodes, fields = await _setup_nodes(admin, 3)
    a, _b, c = nodes
    r = await admin.post(
        f"/api/flows/{flow['id']}/edges",
        json={"source_node_id": a["id"], "target_node_id": c["id"]},
    )
    assert r.status_code == 201
    await _map(admin, flow, a, c, fields[0], fields[2])

    x = await admin.get(f"/api/flows/{flow['id']}/export.xlsx")
    assert x.status_code == 200, x.text
    wb = load_workbook(io.BytesIO(x.content))
    assert len([n for n in wb.sheetnames if n not in ("Unused source fields", "Summary")]) == 3

    ws = await admin.get("/api/workspace")
    assert ws.status_code == 200
    recent = next((f for f in ws.json()["recent_flows"] if f["id"] == flow["id"]), None)
    assert recent is not None
    # Hops a->b, b->c, a->c: one leaf target field each, one of them mapped.
    assert (recent["mapped"], recent["total"]) == (1, 3)
