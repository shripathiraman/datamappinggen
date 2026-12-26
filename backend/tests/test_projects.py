"""US-301 Manage projects."""

import uuid

import pytest
from httpx import AsyncClient
from sqlalchemy import select

from src.database import SessionFactory
from src.projects.models import Flow
from tests.conftest import LoginAs

RETAIL = {"name": "Retail", "description": "BlueHarbor retail integrations"}


async def create(client: AsyncClient, **overrides: object) -> dict:
    r = await client.post("/api/projects", json={**RETAIL, **overrides})
    assert r.status_code == 201, r.text
    return r.json()


async def add_flows(project_id: str, *names: str) -> None:
    """Insert bare flows directly, so these tests don't depend on the flow API (US-302)."""
    async with SessionFactory() as db:
        db.add_all(Flow(project_id=uuid.UUID(project_id), name=n) for n in names)
        await db.commit()


async def test_created_project_is_listed_with_flow_count(login_as: LoginAs) -> None:
    """AC1 (API side; the Playwright test covers the list screen)."""
    editor = await login_as("editor")
    retail = await create(editor)
    empty = await create(editor, name="Archive", description=None)
    await add_flows(retail["id"], "Orders to DWH", "Customers to CRM")

    listed = (await editor.get("/api/projects")).json()
    assert [(p["name"], p["flow_count"]) for p in listed] == [("Archive", 0), ("Retail", 2)]
    assert listed[1]["description"] == RETAIL["description"]
    assert listed[1]["audit"]["created_by"]["username"] == "editor-0"
    one = (await editor.get(f"/api/projects/{retail['id']}")).json()
    assert one["flow_count"] == 2
    assert empty["flow_count"] == 0


async def test_deleting_project_with_flows_needs_confirmation(admin: AsyncClient) -> None:
    """AC2: without confirm the API refuses and says which flows would go."""
    project = await create(admin)
    await add_flows(project["id"], "Orders to DWH")

    r = await admin.delete(f"/api/projects/{project['id']}")
    assert r.status_code == 409
    detail = r.json()["detail"]
    assert detail["message"].startswith("This project has 1 flow.")
    assert detail["flow_count"] == 1
    assert [f["name"] for f in detail["flows"]] == ["Orders to DWH"]
    assert detail["flows"][0]["project_name"] == "Retail"
    assert (await admin.get(f"/api/projects/{project['id']}")).json()["flow_count"] == 1


async def test_confirmation_must_match_current_flow_count(admin: AsyncClient) -> None:
    """A flow added after the user saw the count is never deleted unseen."""
    project = await create(admin)
    await add_flows(project["id"], "Orders to DWH")
    await add_flows(project["id"], "Added meanwhile")
    url = f"/api/projects/{project['id']}"
    r = await admin.delete(url, params={"confirm": 1})
    assert r.status_code == 409
    assert r.json()["detail"]["flow_count"] == 2
    assert (await admin.delete(url, params={"confirm": "yes"})).status_code == 422
    assert (await admin.delete(url, params={"confirm": 2})).status_code == 204


async def test_confirmed_delete_removes_flows_and_keeps_catalogue(admin: AsyncClient) -> None:
    """AC2: confirmed delete takes the project's flows with it; catalogue entries stay."""
    system = (await admin.post("/api/systems", json={"name": "ERP", "kind": "database"})).json()
    project = await create(admin)
    other = await create(admin, name="Finance")
    await add_flows(project["id"], "Orders to DWH", "Stock to DWH")
    await add_flows(other["id"], "Ledger to DWH")

    r = await admin.delete(f"/api/projects/{project['id']}", params={"confirm": 2})
    assert r.status_code == 204
    assert (await admin.get(f"/api/projects/{project['id']}")).status_code == 404
    async with SessionFactory() as db:
        left = list(await db.scalars(select(Flow.name)))
    assert left == ["Ledger to DWH"]
    assert (await admin.get(f"/api/systems/{system['id']}")).status_code == 200
    assert (await admin.get(f"/api/projects/{other['id']}")).json()["flow_count"] == 1


async def test_empty_project_deletes_without_confirmation(admin: AsyncClient) -> None:
    project = await create(admin)
    assert (await admin.delete(f"/api/projects/{project['id']}")).status_code == 204
    assert (await admin.get("/api/projects")).json() == []


async def test_viewer_can_read_but_not_write(admin: AsyncClient, login_as: LoginAs) -> None:
    project = await create(admin)
    viewer = await login_as("viewer")
    assert (await viewer.get("/api/projects")).status_code == 200
    assert (await viewer.get(f"/api/projects/{project['id']}")).status_code == 200
    assert (await viewer.post("/api/projects", json={"name": "X"})).status_code == 403
    assert (
        await viewer.patch(f"/api/projects/{project['id']}", json={"name": "Y"})
    ).status_code == 403
    r = await viewer.delete(f"/api/projects/{project['id']}", params={"confirm": 0})
    assert r.status_code == 403


@pytest.mark.parametrize("name", ["Retail", "retail", "  RETAIL "])
async def test_duplicate_name_is_rejected_case_insensitively(admin: AsyncClient, name: str) -> None:
    await create(admin)
    r = await admin.post("/api/projects", json={"name": name})
    assert r.status_code == 409
    assert r.json()["detail"].startswith("A project with that name already exists")


async def test_update_renames_and_clears_description(admin: AsyncClient, login_as: LoginAs) -> None:
    editor = await login_as("editor")
    project = await create(editor)
    await create(admin, name="Finance")
    url = f"/api/projects/{project['id']}"
    assert (await editor.patch(url, json={"name": "finance"})).status_code == 409
    r = await editor.patch(url, json={"name": "RETAIL", "description": "  "})
    body = r.json()
    assert (body["name"], body["description"]) == ("RETAIL", None)
    assert body["audit"]["updated_by"]["username"] == "editor-0"
    # A null name is ignored, not stored.
    assert (await editor.patch(url, json={"name": None})).json()["name"] == "RETAIL"


@pytest.mark.parametrize(
    "body",
    [
        {"name": ""},
        {"name": "   "},
        {"name": "x" * 129},
        {},
        {"name": "A", "description": "d" * 4001},
    ],
)
async def test_invalid_project_is_rejected(admin: AsyncClient, body: dict) -> None:
    assert (await admin.post("/api/projects", json=body)).status_code == 422


async def test_missing_project_is_404(admin: AsyncClient) -> None:
    missing = uuid.uuid4()
    assert (await admin.get(f"/api/projects/{missing}")).status_code == 404
    assert (await admin.patch(f"/api/projects/{missing}", json={"name": "x"})).status_code == 404
    assert (await admin.delete(f"/api/projects/{missing}")).status_code == 404
