"""US-201 Manage systems."""

import uuid

import pytest
from httpx import AsyncClient

from src.catalogue import service
from tests.conftest import LoginAs
from tests.mapping_fixtures import chain, map_both_hops

CRM = {"name": "CRM", "kind": "application", "owner": "Sales IT", "description": "Customers"}


async def create(client: AsyncClient, **overrides: object) -> dict:
    r = await client.post("/api/systems", json={**CRM, **overrides})
    assert r.status_code == 201, r.text
    return r.json()


async def test_editor_creates_system_and_it_is_listed(login_as: LoginAs) -> None:
    editor = await login_as("editor")
    project = (await editor.post("/api/projects", json={"name": "Retail"})).json()
    created = await create(editor, project_id=project["id"])
    assert created["kind"] == "application"
    assert created["audit"]["created_by"]["username"] == "editor-0"
    listed = (await editor.get("/api/systems")).json()
    assert [s["name"] for s in listed] == ["CRM"]


async def test_viewer_can_read_but_not_write(admin: AsyncClient, login_as: LoginAs) -> None:
    system = await create(admin)
    viewer = await login_as("viewer")
    assert (await viewer.get("/api/systems")).status_code == 200
    assert (await viewer.get(f"/api/systems/{system['id']}")).status_code == 200
    assert (await viewer.post("/api/systems", json={**CRM, "name": "Other"})).status_code == 403
    assert (await viewer.delete(f"/api/systems/{system['id']}")).status_code == 403


@pytest.mark.parametrize("name", ["CRM", "crm", "  Crm  "])
async def test_duplicate_name_is_rejected_case_insensitively(admin: AsyncClient, name: str) -> None:
    await create(admin)
    r = await admin.post("/api/systems", json={**CRM, "name": name})
    assert r.status_code == 409
    assert r.json()["detail"].startswith("A system with that name already exists")


async def test_rename_to_existing_name_is_rejected(admin: AsyncClient) -> None:
    await create(admin)
    billing = await create(admin, name="Billing")
    r = await admin.patch(f"/api/systems/{billing['id']}", json={"name": "crm"})
    assert r.status_code == 409
    # Changing only the case of its own name is fine.
    r = await admin.patch(f"/api/systems/{billing['id']}", json={"name": "BILLING"})
    assert r.status_code == 200
    assert r.json()["name"] == "BILLING"


async def test_update_changes_fields_and_stamps_editor(
    admin: AsyncClient, login_as: LoginAs
) -> None:
    system = await create(admin)
    editor = await login_as("editor")
    r = await editor.patch(f"/api/systems/{system['id']}", json={"kind": "database", "owner": None})
    body = r.json()
    assert (body["kind"], body["owner"], body["name"]) == ("database", None, "CRM")
    assert body["audit"]["created_by"]["username"] == "admin"
    assert body["audit"]["updated_by"]["username"] == "editor-0"


async def test_null_name_in_patch_is_ignored(admin: AsyncClient) -> None:
    system = await create(admin)
    r = await admin.patch(f"/api/systems/{system['id']}", json={"name": None, "kind": None})
    assert r.status_code == 200
    assert (r.json()["name"], r.json()["kind"]) == ("CRM", "application")


@pytest.mark.parametrize(
    "body",
    [
        {"name": "", "kind": "api"},
        {"name": "   ", "kind": "api"},
        {"name": "X", "kind": "spreadsheet"},
        {"name": "x" * 129, "kind": "api"},
        {"kind": "api"},
    ],
)
async def test_invalid_system_is_rejected(admin: AsyncClient, body: dict) -> None:
    assert (await admin.post("/api/systems", json=body)).status_code == 422


async def test_every_kind_is_accepted(admin: AsyncClient) -> None:
    for kind in ["application", "database", "dwh", "api", "file"]:
        await create(admin, name=f"sys-{kind}", kind=kind)
    assert len((await admin.get("/api/systems")).json()) == 5


async def test_unused_system_can_be_deleted(admin: AsyncClient) -> None:
    system = await create(admin)
    assert (await admin.delete(f"/api/systems/{system['id']}")).status_code == 204
    assert (await admin.get(f"/api/systems/{system['id']}")).status_code == 404


async def test_delete_is_blocked_and_lists_referencing_flows(admin: AsyncClient) -> None:
    """AC3, with a real flow whose mapped node sits on one of the system's datasets."""
    c = await chain(admin)
    await map_both_hops(admin, c)
    system = c.systems[2]
    r = await admin.delete(f"/api/systems/{system['id']}")
    assert r.status_code == 409
    detail = r.json()["detail"]
    assert detail["message"].startswith("This system is used by 1 flow.")
    project = (await admin.get(f"/api/projects/{c.flow['project_id']}")).json()
    assert detail["flows"] == [
        {
            "id": c.flow["id"],
            "name": "Checkout",
            "project_id": c.flow["project_id"],
            "project_name": project["name"],
        }
    ]
    assert (await admin.get(f"/api/systems/{system['id']}")).status_code == 200


async def test_missing_system_is_404(admin: AsyncClient) -> None:
    missing = uuid.uuid4()
    assert (await admin.get(f"/api/systems/{missing}")).status_code == 404
    assert (await admin.patch(f"/api/systems/{missing}", json={"owner": "x"})).status_code == 404
    assert (await admin.delete(f"/api/systems/{missing}")).status_code == 404


async def test_blank_optional_text_is_stored_as_null(admin: AsyncClient) -> None:
    system = await create(admin, owner="  ", description="")
    assert (system["owner"], system["description"]) == (None, None)


async def test_dataset_added_during_delete_is_a_409_not_a_500(
    admin: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Review of PR #69: a dataset added between the "has datasets?" check and the commit
    tripped the RESTRICT foreign key and the API answered 500. It must answer like the
    normal check does. The race is simulated by letting the first check see no datasets."""
    system = await create(admin)
    r = await admin.post(
        f"/api/systems/{system['id']}/datasets", json={"name": "Accounts", "kind": "table"}
    )
    assert r.status_code == 201, r.text
    real_check = service._raise_if_system_has_datasets
    calls = 0

    async def check_misses_new_dataset_once(db: object, system_id: uuid.UUID) -> None:
        nonlocal calls
        calls += 1
        if calls > 1:
            await real_check(db, system_id)  # type: ignore[arg-type]

    monkeypatch.setattr(service, "_raise_if_system_has_datasets", check_misses_new_dataset_once)
    r = await admin.delete(f"/api/systems/{system['id']}")
    assert r.status_code == 409, r.text
    assert calls == 2
    detail = r.json()["detail"]
    assert detail["message"] == "This system has 1 dataset. Delete them first."
    assert detail["count"] == 1
    assert [d["name"] for d in detail["datasets"]] == ["Accounts"]
    assert (await admin.get(f"/api/systems/{system['id']}")).status_code == 200


async def test_delete_system_with_50_datasets_returns_all_50(admin: AsyncClient) -> None:
    """US-1303 AC3: 50 or fewer datasets are all returned."""
    system = await create(admin)
    for i in range(50):
        r = await admin.post(
            f"/api/systems/{system['id']}/datasets",
            json={"name": f"Dataset {i:02d}", "kind": "table"},
        )
        assert r.status_code == 201, r.text
    r = await admin.delete(f"/api/systems/{system['id']}")
    assert r.status_code == 409
    detail = r.json()["detail"]
    assert detail["message"] == "This system has 50 datasets. Delete them first."
    assert detail["count"] == 50
    assert len(detail["datasets"]) == 50
    assert [d["name"] for d in detail["datasets"]] == [f"Dataset {i:02d}" for i in range(50)]


async def test_delete_system_with_over_50_datasets_caps_list_at_50(admin: AsyncClient) -> None:
    """US-1303 AC1: >50 datasets caps the list at 50 and reports the total count."""
    system = await create(admin)
    for i in range(53):
        r = await admin.post(
            f"/api/systems/{system['id']}/datasets",
            json={"name": f"Dataset {i:02d}", "kind": "table"},
        )
        assert r.status_code == 201, r.text
    r = await admin.delete(f"/api/systems/{system['id']}")
    assert r.status_code == 409
    detail = r.json()["detail"]
    assert detail["message"] == "This system has 53 datasets. Delete them first."
    assert detail["count"] == 53
    assert len(detail["datasets"]) == 50
    assert [d["name"] for d in detail["datasets"]] == [f"Dataset {i:02d}" for i in range(50)]
