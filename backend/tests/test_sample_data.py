import pytest
from httpx import AsyncClient

from tests.conftest import LoginAs


@pytest.mark.asyncio
async def test_admin_loads_and_removes_only_sample_projects(
    admin: AsyncClient,
) -> None:
    real = await admin.post("/api/projects", json={"name": "Real project"})
    assert real.status_code == 201

    loaded = await admin.post("/api/projects/sample-data")
    assert loaded.status_code == 200
    assert loaded.json() == {
        "loaded": True,
        "project_count": 5,
        "blueharbor_loaded": True,
        "self_sample_loaded": False,
        "enabled": True,
    }
    projects = (await admin.get("/api/projects")).json()
    assert len(projects) == 6

    removed = await admin.delete("/api/projects/sample-data")
    assert removed.status_code == 200
    assert removed.json() == {
        "loaded": False,
        "project_count": 0,
        "blueharbor_loaded": False,
        "self_sample_loaded": False,
        "enabled": True,
    }
    projects = (await admin.get("/api/projects")).json()
    assert [project["name"] for project in projects] == ["Real project"]


@pytest.mark.asyncio
async def test_sample_data_load_is_idempotent_and_samples_are_complete(
    admin: AsyncClient,
) -> None:
    assert (await admin.post("/api/projects/sample-data")).status_code == 200
    assert (await admin.post("/api/projects/sample-data")).json() == {
        "loaded": True,
        "project_count": 5,
        "blueharbor_loaded": True,
        "self_sample_loaded": False,
        "enabled": True,
    }
    projects = (await admin.get("/api/projects")).json()
    assert len(projects) == 5
    for project in projects:
        flows = (await admin.get(f"/api/projects/{project['id']}/flows")).json()
        primary = next(f for f in flows if f["scenario"] is not None)
        flow = (await admin.get(f"/api/flows/{primary['id']}")).json()
        assert flow["scenario"] in range(1, 6)
        assert flow["status"] == "done"
        open_qs = (await admin.get(f"/api/flows/{primary['id']}/open-questions")).json()
        open_targets = {q["target_node_id"] for q in open_qs if q["target_type"] == "mapping"}
        for hop in flow["hops"]:
            if hop["target_node_id"] in open_targets:
                assert hop["percent"] < 100
            else:
                assert hop["percent"] == 100


@pytest.mark.asyncio
async def test_sample_data_exercises_warnings_notes_draft_impact_and_kinds(
    admin: AsyncClient,
) -> None:
    """US-1401-US-1405: rich sample metadata, warnings, open questions, draft, reuse, file/view."""
    await admin.post("/api/projects/sample-data")
    projects = (await admin.get("/api/projects")).json()
    by_name = {p["name"]: p for p in projects}

    # US-1401 & US-1402: P4 has length + type warnings, field metadata, notes & open questions.
    p4_id = by_name["BlueHarbor Retail — Product catalogue migration"]["id"]
    p4_flow = (await admin.get(f"/api/projects/{p4_id}/flows")).json()[0]
    p4_detail = (await admin.get(f"/api/flows/{p4_flow['id']}")).json()
    n0, n1 = p4_detail["nodes"][0]["id"], p4_detail["nodes"][1]["id"]
    p4_hop = (await admin.get(f"/api/flows/{p4_flow['id']}/hops/{n0}/{n1}")).json()
    p4_mappings = p4_hop["mappings"]
    warning_kinds = {w["kind"] for row in p4_mappings for w in row["warnings"]}
    assert {"length", "type"} <= warning_kinds
    assert any(row["open_question"] for row in p4_mappings)
    assert any(row["note"] for row in p4_mappings)

    p4_fields = (
        await admin.get(f"/api/datasets/{p4_detail['nodes'][0]['dataset_id']}/fields")
    ).json()
    item_desc = next(f for f in p4_fields if f["path"] == "ITEM_DESC")
    assert item_desc["length"] == 255
    assert item_desc["nullable"] is False
    assert item_desc["description"]
    assert item_desc["example"]
    item_no = next(f for f in p4_fields if f["path"] == "ITEM_NO")
    assert item_no["is_key"] is True

    # US-1403: P2 has a draft flow with partial completeness and name-match suggestions.
    p2_flows = (
        await admin.get(
            f"/api/projects/{by_name['BlueHarbor Retail — Order sync to ERP']['id']}/flows"
        )
    ).json()
    draft = next(f for f in p2_flows if f["status"] == "draft")
    draft_detail = (await admin.get(f"/api/flows/{draft['id']}")).json()
    assert any(hop["percent"] < 100 for hop in draft_detail["hops"])
    h2_src, h2_tgt = draft_detail["nodes"][1]["id"], draft_detail["nodes"][2]["id"]
    suggestions = (
        await admin.get(f"/api/flows/{draft['id']}/hops/{h2_src}/{h2_tgt}/suggestions")
    ).json()
    suggested_targets = {s["target_path"] for s in suggestions}
    assert {"customer_id", "full_name"} <= suggested_targets

    # US-1404: crm.customer is reused across P1 and P2 (multi-project impact & cross-flow lineage).
    cust_ds_id = draft_detail["nodes"][0]["dataset_id"]
    impact = (await admin.get(f"/api/datasets/{cust_ds_id}/impact")).json()
    assert impact["project_count"] >= 2
    assert impact["flow_count"] >= 2

    cust_fields = (await admin.get(f"/api/datasets/{cust_ds_id}/fields")).json()
    email_field = next(f for f in cust_fields if f["path"] == "email")
    lineage = (await admin.get(f"/api/fields/{email_field['id']}/lineage")).json()
    assert len(lineage["downstream"]) >= 2

    # US-1405: file system/dataset/node and view dataset exist in sample catalogue.
    systems = (await admin.get("/api/systems")).json()
    assert any(s["kind"] == "file" for s in systems)
    assert draft_detail["nodes"][2]["node_type"] == "File"
    view_ds = (await admin.get(f"/api/datasets/{draft_detail['nodes'][1]['dataset_id']}")).json()
    file_ds = (await admin.get(f"/api/datasets/{draft_detail['nodes'][2]['dataset_id']}")).json()
    assert view_ds["kind"] == "view"
    assert file_ds["kind"] == "file"


@pytest.mark.asyncio
async def test_only_admin_can_manage_sample_data(admin: AsyncClient, login_as: LoginAs) -> None:
    editor = await login_as("editor")
    viewer = await login_as("viewer")
    assert (await editor.get("/api/projects/sample-data")).status_code == 403
    assert (await editor.post("/api/projects/sample-data")).status_code == 403
    assert (await viewer.delete("/api/projects/sample-data")).status_code == 403
    assert (await admin.get("/api/projects/sample-data")).json() == {
        "loaded": False,
        "project_count": 0,
        "blueharbor_loaded": False,
        "self_sample_loaded": False,
        "enabled": True,
    }


@pytest.mark.asyncio
async def test_retained_sample_catalogue_can_be_reused_after_removal(
    admin: AsyncClient,
) -> None:
    await admin.post("/api/projects/sample-data")
    projects = (await admin.get("/api/projects")).json()
    sample_project = next(p for p in projects if p["name"].endswith("Customer sign-up"))
    flow = (await admin.get(f"/api/projects/{sample_project['id']}/flows")).json()[0]
    regular = await admin.post("/api/projects", json={"name": "Regular project"})
    clone = await admin.post(
        f"/api/flows/{flow['id']}/clone",
        json={"project_id": regular.json()["id"], "name": "Reused sample flow"},
    )
    assert clone.status_code == 201

    removed = await admin.delete("/api/projects/sample-data")
    assert removed.json() == {
        "loaded": False,
        "project_count": 0,
        "blueharbor_loaded": False,
        "self_sample_loaded": False,
        "enabled": True,
    }
    loaded = await admin.post("/api/projects/sample-data")
    assert loaded.status_code == 200, loaded.text
    assert loaded.json() == {
        "loaded": True,
        "project_count": 5,
        "blueharbor_loaded": True,
        "self_sample_loaded": False,
        "enabled": True,
    }


@pytest.mark.asyncio
async def test_remove_sample_data_cleans_all_systems_datasets_and_nested_fields(
    admin: AsyncClient,
) -> None:
    """US-1407 AC1: Remove sample data deletes all unreferenced sample systems, datasets, fields."""
    real_sys = (
        await admin.post("/api/systems", json={"name": "Real Sys", "kind": "database"})
    ).json()
    real_ds = (
        await admin.post(
            f"/api/systems/{real_sys['id']}/datasets",
            json={"name": "real_tbl", "kind": "table"},
        )
    ).json()
    await admin.post(
        f"/api/datasets/{real_ds['id']}/fields",
        json={"name": "id", "data_type": "integer"},
    )
    await admin.post("/api/projects", json={"name": "Real project"})

    assert (await admin.post("/api/projects/sample-data")).status_code == 200
    systems_before = (await admin.get("/api/systems")).json()
    assert len(systems_before) > 1

    removed = await admin.delete("/api/projects/sample-data")
    assert removed.status_code == 200
    assert removed.json() == {
        "loaded": False,
        "project_count": 0,
        "blueharbor_loaded": False,
        "self_sample_loaded": False,
        "enabled": True,
    }

    systems_after = (await admin.get("/api/systems")).json()
    assert [s["name"] for s in systems_after] == ["Real Sys"]
    projects_after = (await admin.get("/api/projects")).json()
    assert [p["name"] for p in projects_after] == ["Real project"]


@pytest.mark.asyncio
async def test_sample_status_reports_loaded_for_orphaned_sample_catalogue(
    admin: AsyncClient,
) -> None:
    """US-1407 AC2: orphaned is_sample catalogue rows keep loaded=True until removed."""
    await admin.post("/api/projects/sample-data")
    for p in (await admin.get("/api/projects")).json():
        for f in (await admin.get(f"/api/projects/{p['id']}/flows")).json():
            assert (await admin.delete(f"/api/flows/{f['id']}")).status_code == 204
        assert (await admin.delete(f"/api/projects/{p['id']}")).status_code == 204

    status = (await admin.get("/api/projects/sample-data")).json()
    assert status == {
        "loaded": True,
        "project_count": 0,
        "blueharbor_loaded": False,
        "self_sample_loaded": False,
        "enabled": True,
    }

    removed = await admin.delete("/api/projects/sample-data")
    assert removed.status_code == 200
    assert removed.json() == {
        "loaded": False,
        "project_count": 0,
        "blueharbor_loaded": False,
        "self_sample_loaded": False,
        "enabled": True,
    }
    assert (await admin.get("/api/systems")).json() == []
