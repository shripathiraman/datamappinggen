"""US-1901: Workspace command center summary and DMG_ENABLE_SAMPLE_DATA gating."""

import pytest
from httpx import AsyncClient

from src.config import settings
from tests.conftest import LoginAs


@pytest.mark.asyncio
async def test_workspace_summary_empty_and_role_visibility(
    admin: AsyncClient, login_as: LoginAs
) -> None:
    editor = await login_as("editor")
    viewer = await login_as("viewer")

    admin_res = await admin.get("/api/workspace")
    assert admin_res.status_code == 200
    body = admin_res.json()
    assert body["counts"] == {
        "projects": 0,
        "non_sample_projects": 0,
        "flows": 0,
        "flows_draft": 0,
        "flows_done": 0,
        "completeness_percent": None,
        "open_questions": 0,
        "drift_fields": 0,
    }
    assert body["recent_flows"] == []
    assert body["attention_open_questions"] == []
    assert body["attention_drift_datasets"] == []
    assert body["scenario_sample_flows"] == {}
    assert body["sample_data"] == {
        "loaded": False,
        "project_count": 0,
        "blueharbor_loaded": False,
        "self_sample_loaded": False,
        "enabled": True,
    }

    for client in (editor, viewer):
        res = await client.get("/api/workspace")
        assert res.status_code == 200
        assert res.json()["sample_data"] is None


@pytest.mark.asyncio
async def test_workspace_summary_with_sample_and_real_projects(admin: AsyncClient) -> None:
    # Load BlueHarbor sample projects
    assert (await admin.post("/api/projects/sample-data")).status_code == 200
    # Add a real non-sample project with 1 draft flow
    real = (await admin.post("/api/projects", json={"name": "Customer Hub"})).json()
    flow = (
        await admin.post(
            f"/api/projects/{real['id']}/flows",
            json={"name": "CRM Sync", "scenario": 2},
        )
    ).json()

    res = await admin.get("/api/workspace")
    assert res.status_code == 200
    data = res.json()

    counts = data["counts"]
    assert counts["projects"] == 6
    assert counts["non_sample_projects"] == 1
    assert counts["flows"] >= 6
    assert counts["flows_draft"] >= 2
    assert counts["flows_done"] >= 5
    assert counts["completeness_percent"] is not None
    assert counts["open_questions"] >= 1

    # Most recently created/updated flow should appear first in recent_flows
    assert len(data["recent_flows"]) == 5
    assert data["recent_flows"][0]["id"] == flow["id"]
    assert data["recent_flows"][0]["project_name"] == "Customer Hub"

    # Open questions queue populated from BlueHarbor sample
    assert len(data["attention_open_questions"]) >= 1
    # Scenario 1..5 sample flows mapped
    assert set(data["scenario_sample_flows"].keys()) == {"1", "2", "3", "4", "5"}

    # Sample data flags
    assert data["sample_data"]["blueharbor_loaded"] is True
    assert data["sample_data"]["self_sample_loaded"] is False


@pytest.mark.asyncio
async def test_sample_data_disabled_via_config(
    admin: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "DMG_ENABLE_SAMPLE_DATA", False)

    status = await admin.get("/api/projects/sample-data")
    assert status.status_code == 200
    assert status.json()["enabled"] is False

    ws = await admin.get("/api/workspace")
    assert ws.status_code == 200
    assert ws.json()["sample_data"]["enabled"] is False

    assert (await admin.post("/api/projects/sample-data")).status_code == 403
    assert (await admin.post("/api/projects/sample-data/datamappinggen")).status_code == 403
