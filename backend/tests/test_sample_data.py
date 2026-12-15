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
    assert loaded.json() == {"loaded": True, "project_count": 5}
    projects = (await admin.get("/api/projects")).json()
    assert len(projects) == 6

    removed = await admin.delete("/api/projects/sample-data")
    assert removed.status_code == 200
    assert removed.json() == {"loaded": False, "project_count": 0}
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
    }
    projects = (await admin.get("/api/projects")).json()
    assert len(projects) == 5
    for project in projects:
        flows = (await admin.get(f"/api/projects/{project['id']}/flows")).json()
        assert len(flows) == 1
        flow = (await admin.get(f"/api/flows/{flows[0]['id']}")).json()
        assert flow["scenario"] in range(1, 6)
        assert all(hop["percent"] == 100 for hop in flow["hops"])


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
    assert removed.json() == {"loaded": False, "project_count": 0}
    loaded = await admin.post("/api/projects/sample-data")
    assert loaded.status_code == 200, loaded.text
    assert loaded.json() == {"loaded": True, "project_count": 5}
