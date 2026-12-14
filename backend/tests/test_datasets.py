"""US-202 Manage datasets."""

import uuid

import pytest
from httpx import AsyncClient

from src.catalogue import service
from src.catalogue.schemas import FlowRef
from tests.conftest import LoginAs

ORDERS = {"name": "Orders", "kind": "table", "physical_name": "dbo.orders"}


async def make_system(client: AsyncClient, name: str = "CRM") -> dict:
    r = await client.post("/api/systems", json={"name": name, "kind": "database"})
    assert r.status_code == 201, r.text
    return r.json()


async def create(client: AsyncClient, system_id: str, **overrides: object) -> dict:
    r = await client.post(f"/api/systems/{system_id}/datasets", json={**ORDERS, **overrides})
    assert r.status_code == 201, r.text
    return r.json()


async def test_editor_adds_dataset_and_it_shows_under_its_system(
    admin: AsyncClient, login_as: LoginAs
) -> None:
    crm = await make_system(admin)
    other = await make_system(admin, "Billing")
    editor = await login_as("editor")
    created = await create(editor, crm["id"])
    assert (created["system_id"], created["kind"], created["physical_name"]) == (
        crm["id"],
        "table",
        "dbo.orders",
    )
    assert created["audit"]["created_by"]["username"] == "editor-0"

    listed = (await editor.get(f"/api/systems/{crm['id']}/datasets")).json()
    assert [d["name"] for d in listed] == ["Orders"]
    assert (await editor.get(f"/api/systems/{other['id']}/datasets")).json() == []


@pytest.mark.parametrize("name", ["Orders", "orders", "  ORDERS  "])
async def test_duplicate_name_in_same_system_is_rejected(admin: AsyncClient, name: str) -> None:
    """AC2: duplicate dataset name within one system is a validation error."""
    crm = await make_system(admin)
    await create(admin, crm["id"])
    r = await admin.post(f"/api/systems/{crm['id']}/datasets", json={**ORDERS, "name": name})
    assert r.status_code == 409
    assert r.json()["detail"] == "This system already has a dataset with that name"


async def test_same_name_in_another_system_is_allowed(admin: AsyncClient) -> None:
    crm = await make_system(admin)
    billing = await make_system(admin, "Billing")
    await create(admin, crm["id"])
    await create(admin, billing["id"])


async def test_rename_to_existing_name_in_system_is_rejected(admin: AsyncClient) -> None:
    crm = await make_system(admin)
    await create(admin, crm["id"])
    lines = await create(admin, crm["id"], name="Order lines")
    r = await admin.patch(f"/api/datasets/{lines['id']}", json={"name": "ORDERS"})
    assert r.status_code == 409
    r = await admin.patch(f"/api/datasets/{lines['id']}", json={"name": "ORDER LINES"})
    assert r.status_code == 200


async def test_update_changes_fields_and_stamps_editor(
    admin: AsyncClient, login_as: LoginAs
) -> None:
    crm = await make_system(admin)
    dataset = await create(admin, crm["id"])
    editor = await login_as("editor")
    r = await editor.patch(
        f"/api/datasets/{dataset['id']}",
        json={"kind": "view", "physical_name": None, "name": None},
    )
    body = r.json()
    assert (body["name"], body["kind"], body["physical_name"]) == ("Orders", "view", None)
    assert body["audit"]["created_by"]["username"] == "admin"
    assert body["audit"]["updated_by"]["username"] == "editor-0"


async def test_viewer_can_read_but_not_write(admin: AsyncClient, login_as: LoginAs) -> None:
    crm = await make_system(admin)
    dataset = await create(admin, crm["id"])
    viewer = await login_as("viewer")
    assert (await viewer.get(f"/api/systems/{crm['id']}/datasets")).status_code == 200
    assert (await viewer.get(f"/api/datasets/{dataset['id']}")).status_code == 200
    r = await viewer.post(f"/api/systems/{crm['id']}/datasets", json={**ORDERS, "name": "X"})
    assert r.status_code == 403
    assert (await viewer.delete(f"/api/datasets/{dataset['id']}")).status_code == 403


@pytest.mark.parametrize(
    "body",
    [
        {"name": "", "kind": "table"},
        {"name": "   ", "kind": "table"},
        {"name": "X", "kind": "spreadsheet"},
        {"name": "x" * 129, "kind": "table"},
        {"name": "X", "kind": "table", "physical_name": "p" * 513},
        {"kind": "table"},
    ],
)
async def test_invalid_dataset_is_rejected(admin: AsyncClient, body: dict) -> None:
    crm = await make_system(admin)
    r = await admin.post(f"/api/systems/{crm['id']}/datasets", json=body)
    assert r.status_code == 422


async def test_every_kind_is_accepted(admin: AsyncClient) -> None:
    crm = await make_system(admin)
    kinds = ["table", "view", "api_endpoint", "ui_screen", "file", "message"]
    for kind in kinds:
        await create(admin, crm["id"], name=f"ds-{kind}", kind=kind)
    listed = (await admin.get(f"/api/systems/{crm['id']}/datasets")).json()
    assert sorted(d["kind"] for d in listed) == sorted(kinds)


async def test_blank_optional_text_is_stored_as_null(admin: AsyncClient) -> None:
    crm = await make_system(admin)
    dataset = await create(admin, crm["id"], physical_name="  ", description="")
    assert (dataset["physical_name"], dataset["description"]) == (None, None)


async def test_unknown_system_or_dataset_is_404(admin: AsyncClient) -> None:
    missing = uuid.uuid4()
    assert (await admin.get(f"/api/systems/{missing}/datasets")).status_code == 404
    assert (await admin.post(f"/api/systems/{missing}/datasets", json=ORDERS)).status_code == 404
    assert (await admin.get(f"/api/datasets/{missing}")).status_code == 404
    assert (await admin.patch(f"/api/datasets/{missing}", json={"kind": "view"})).status_code == 404
    assert (await admin.delete(f"/api/datasets/{missing}")).status_code == 404


async def test_unused_dataset_can_be_deleted(admin: AsyncClient) -> None:
    crm = await make_system(admin)
    dataset = await create(admin, crm["id"])
    assert (await admin.delete(f"/api/datasets/{dataset['id']}")).status_code == 204
    assert (await admin.get(f"/api/datasets/{dataset['id']}")).status_code == 404


async def test_delete_is_blocked_while_flows_use_the_dataset(
    admin: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """FR-7. Flows arrive in E3/E4; until then the lookup is stubbed, like the system guard."""
    crm = await make_system(admin)
    dataset = await create(admin, crm["id"])
    flow = FlowRef(id=uuid.uuid4(), name="Orders to DWH", project_id=uuid.uuid4(), project_name="R")

    async def used(_db: object, dataset_id: uuid.UUID) -> list[FlowRef]:
        return [flow] if str(dataset_id) == dataset["id"] else []

    monkeypatch.setattr(service, "flows_using_dataset", used)
    r = await admin.delete(f"/api/datasets/{dataset['id']}")
    assert r.status_code == 409
    assert r.json()["detail"]["message"].startswith("This dataset is used by 1 flow.")
    assert (await admin.get(f"/api/datasets/{dataset['id']}")).status_code == 200


async def test_system_with_datasets_cannot_be_deleted(admin: AsyncClient) -> None:
    crm = await make_system(admin)
    orders = await create(admin, crm["id"])
    lines = await create(admin, crm["id"], name="Order lines")
    r = await admin.delete(f"/api/systems/{crm['id']}")
    assert r.status_code == 409
    detail = r.json()["detail"]
    assert detail["message"] == "This system has 2 datasets. Delete them first."
    assert detail["datasets"] == [
        {"id": lines["id"], "name": "Order lines"},
        {"id": orders["id"], "name": "Orders"},
    ]
    assert (await admin.get(f"/api/datasets/{orders['id']}")).status_code == 200

    # Once its datasets are gone, the system can go.
    for d in (orders, lines):
        assert (await admin.delete(f"/api/datasets/{d['id']}")).status_code == 204
    assert (await admin.delete(f"/api/systems/{crm['id']}")).status_code == 204
