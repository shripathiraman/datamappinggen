"""US-1406 Sample project for DataMappingGen UI -> API -> DB."""

from httpx import AsyncClient

from tests.conftest import LoginAs


async def test_datamappinggen_sample_end_to_end_and_cleanup(admin: AsyncClient) -> None:
    """AC1 & AC2: seeds UI -> API -> DB sample project tagged is_sample; Remove cleans it up."""
    user_proj = (await admin.post("/api/projects", json={"name": "User Real Project"})).json()

    r1 = await admin.post("/api/projects/sample-data/datamappinggen")
    assert r1.status_code == 200, r1.text
    assert r1.json() == {
        "loaded": True,
        "project_count": 1,
        "blueharbor_loaded": False,
        "self_sample_loaded": True,
        "enabled": True,
    }

    # Idempotent when called again
    r2 = await admin.post("/api/projects/sample-data/datamappinggen")
    assert r2.status_code == 200, r2.text
    assert r2.json() == {
        "loaded": True,
        "project_count": 1,
        "blueharbor_loaded": False,
        "self_sample_loaded": True,
        "enabled": True,
    }

    projects = (await admin.get("/api/projects")).json()
    dmg_proj = next(p for p in projects if p["name"] == "DataMappingGen — UI → API → DB")
    assert dmg_proj["flow_count"] == 2

    flows = (await admin.get(f"/api/projects/{dmg_proj['id']}/flows")).json()
    flow_by_name = {f["name"]: f for f in flows}
    assert set(flow_by_name) == {
        "Create Project (UI → API → DB)",
        "Save Mapping Row (UI → API → DB)",
    }
    for f_summary in flows:
        f = (await admin.get(f"/api/flows/{f_summary['id']}")).json()
        assert f["scenario"] == 1
        assert [n["node_type"] for n in f["nodes"]] == ["UI", "API", "DB"]
        assert [n["dataset"]["kind"] for n in f["nodes"]] == [
            "ui_screen",
            "api_endpoint",
            "table",
        ]
        # Every hop is 100% mapped
        for hop in f["hops"]:
            assert hop["mapped"] + hop["not_needed"] == hop["total"]
            assert hop["total"] > 0

    # AC2: Remove sample data cleans up DataMappingGen sample without touching user projects
    removed = await admin.delete("/api/projects/sample-data")
    assert removed.status_code == 200, removed.text
    assert removed.json() == {
        "loaded": False,
        "project_count": 0,
        "blueharbor_loaded": False,
        "self_sample_loaded": False,
        "enabled": True,
    }

    remaining_projects = (await admin.get("/api/projects")).json()
    assert [p["id"] for p in remaining_projects] == [user_proj["id"]]

    systems = (await admin.get("/api/systems")).json()
    assert not any(s["name"].startswith("DataMappingGen ") for s in systems)


async def test_datamappinggen_sample_admin_only(login_as: LoginAs) -> None:
    editor = await login_as("editor")
    viewer = await login_as("viewer")
    assert (await editor.post("/api/projects/sample-data/datamappinggen")).status_code == 403
    assert (await viewer.post("/api/projects/sample-data/datamappinggen")).status_code == 403
