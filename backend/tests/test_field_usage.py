"""US-205 See where a field is used.

Flows and mappings arrive in E3/E4, so ``usages_for_fields`` is stubbed here, like the delete
guards. What these tests pin down is the contract the mapping story must keep: the routes, the
shape, the dataset-wide aggregation and the order.
"""

import uuid

import pytest
from httpx import AsyncClient

from src.catalogue import service
from src.catalogue.schemas import FieldUsage, FlowRef, NodeRef
from tests.conftest import LoginAs
from tests.test_fields import add, make_dataset

PROJECT = uuid.uuid4()


def usage(field: dict, flow: str, src: str, dst: str, side: str = "source") -> FieldUsage:
    return FieldUsage(
        mapping_id=uuid.uuid4(),
        flow=FlowRef(id=uuid.uuid4(), name=flow, project_id=PROJECT, project_name="Retail"),
        source_node=NodeRef(id=uuid.uuid4(), name=src),
        target_node=NodeRef(id=uuid.uuid4(), name=dst),
        side=side,  # type: ignore[arg-type]
        field_id=uuid.UUID(field["id"]),
        field_path=field["path"],
    )


def stub(monkeypatch: pytest.MonkeyPatch, by_field: dict[str, list[FieldUsage]]) -> list:
    calls: list[set[str]] = []

    async def fake(_db: object, field_ids: list[uuid.UUID]) -> list[FieldUsage]:
        ids = {str(i) for i in field_ids}
        calls.append(ids)
        return [u for fid in ids for u in by_field.get(fid, [])]

    monkeypatch.setattr(service, "usages_for_fields", fake)
    return calls


async def test_unused_field_and_dataset_have_empty_usage(admin: AsyncClient) -> None:
    orders = await make_dataset(admin)
    field = await add(admin, orders["id"], name="amount", data_type="DECIMAL")
    assert (await admin.get(f"/api/fields/{field['id']}/usage")).json() == []
    assert (await admin.get(f"/api/datasets/{orders['id']}/usage")).json() == []
    empty = await make_dataset(admin, "Empty")
    assert (await admin.get(f"/api/datasets/{empty['id']}/usage")).json() == []


async def test_field_usage_lists_flow_node_pair_and_mapping(
    admin: AsyncClient, login_as: LoginAs, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC1 (API side): each entry names the flow, its project, the node pair and the mapping."""
    orders = await make_dataset(admin)
    amount = await add(admin, orders["id"], name="amount", data_type="DECIMAL")
    load = usage(amount, "Orders to DWH", "Orders DB", "Staging", side="source")
    report = usage(amount, "Billing feed", "Billing API", "Orders DB", side="target")
    stub(monkeypatch, {amount["id"]: [load, report]})

    viewer = await login_as("viewer")  # read-only users can run impact checks too
    r = await viewer.get(f"/api/fields/{amount['id']}/usage")
    assert r.status_code == 200, r.text
    body = r.json()
    # Sorted by project, then flow name, so the list reads the same every time.
    assert [u["flow"]["name"] for u in body] == ["Billing feed", "Orders to DWH"]
    assert body[1] == {
        "mapping_id": str(load.mapping_id),
        "flow": {
            "id": str(load.flow.id),
            "name": "Orders to DWH",
            "project_id": str(PROJECT),
            "project_name": "Retail",
        },
        "source_node": {"id": str(load.source_node.id), "name": "Orders DB"},
        "target_node": {"id": str(load.target_node.id), "name": "Staging"},
        "side": "source",
        "field_id": amount["id"],
        "field_path": "amount",
    }
    assert body[0]["side"] == "target"


async def test_dataset_usage_aggregates_all_its_fields(
    admin: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC2: the dataset's "Used in" is every usage of every field, nested fields included."""
    payload = await make_dataset(admin, "Create order")
    sku = await add(admin, payload["id"], path="order.items[].sku", data_type="string")
    fields = (await admin.get(f"/api/datasets/{payload['id']}/fields")).json()
    order = next(f for f in fields if f["path"] == "order")
    other = await make_dataset(admin, "Invoices")
    elsewhere = await add(admin, other["id"], name="total", data_type="DECIMAL")

    calls = stub(
        monkeypatch,
        {
            sku["id"]: [usage(sku, "Orders to DWH", "Shop API", "Staging")],
            order["id"]: [usage(order, "Archive", "Shop API", "Lake")],
            elsewhere["id"]: [usage(elsewhere, "Invoices to DWH", "Billing", "Staging")],
        },
    )
    r = await admin.get(f"/api/datasets/{payload['id']}/usage")
    assert r.status_code == 200, r.text
    body = r.json()
    assert [(u["flow"]["name"], u["field_path"]) for u in body] == [
        ("Archive", "order"),
        ("Orders to DWH", "order.items[].sku"),
    ]
    # One lookup for all three fields of the dataset (order, order.items[], sku), none outside it.
    assert calls == [{f["id"] for f in fields}]
    assert len(calls[0]) == 3


async def test_usage_of_missing_field_or_dataset_is_404(admin: AsyncClient) -> None:
    missing = uuid.uuid4()
    assert (await admin.get(f"/api/fields/{missing}/usage")).status_code == 404
    assert (await admin.get(f"/api/datasets/{missing}/usage")).status_code == 404


async def test_usage_needs_sign_in(anon: AsyncClient) -> None:
    assert (await anon.get(f"/api/fields/{uuid.uuid4()}/usage")).status_code == 401
    assert (await anon.get(f"/api/datasets/{uuid.uuid4()}/usage")).status_code == 401
