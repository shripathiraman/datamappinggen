"""US-205 See where a field is used.

Real flows and mappings (US-401) feed these, so they pin down the routes, the shape and the
dataset-wide aggregation end to end.
"""

import uuid

from httpx import AsyncClient

from tests.conftest import LoginAs
from tests.mapping_fixtures import chain, map_both_hops
from tests.test_fields import add, make_dataset

NONE = {"usages": [], "hidden_mappings": 0, "hidden_flows": 0}


async def test_unused_field_and_dataset_have_empty_usage(admin: AsyncClient) -> None:
    orders = await make_dataset(admin)
    field = await add(admin, orders["id"], name="amount", data_type="DECIMAL")
    assert (await admin.get(f"/api/fields/{field['id']}/usage")).json() == NONE
    assert (await admin.get(f"/api/datasets/{orders['id']}/usage")).json() == NONE
    empty = await make_dataset(admin, "Empty")
    assert (await admin.get(f"/api/datasets/{empty['id']}/usage")).json() == NONE


async def test_field_usage_lists_flow_node_pair_and_mapping(
    admin: AsyncClient, login_as: LoginAs
) -> None:
    """AC1 (API side): each entry names the flow, its project, the node pair and the mapping."""
    c = await chain(admin)
    await map_both_hops(admin, c)
    api = c.fields[1]
    project = (await admin.get(f"/api/projects/{c.flow['project_id']}")).json()["name"]
    hop0 = (await admin.get(c.hop(0))).json()
    target_mapping = next(m for m in hop0["mappings"] if m["target_field_id"] == api["order.email"])

    viewer = await login_as("viewer")  # read-only users can run impact checks too
    r = await viewer.get(f"/api/fields/{api['order.email']}/usage")
    assert r.status_code == 200, r.text
    body = r.json()["usages"]
    # Target of UI→API, source of two API→DB mappings.
    assert sorted(u["side"] for u in body) == ["source", "source", "target"]
    ui_name = f"UI \u00b7 {c.systems[0]['name']} \u203a Checkout form"
    api_name = f"API \u00b7 {c.systems[1]['name']} \u203a POST /orders"
    as_target = next(u for u in body if u["side"] == "target")
    assert as_target == {
        "mapping_id": target_mapping["id"],
        "flow": {
            "id": c.flow["id"],
            "name": "Checkout",
            "project_id": c.flow["project_id"],
            "project_name": project,
        },
        "source_node": {"id": c.nodes[0], "name": ui_name},
        "target_node": {"id": c.nodes[1], "name": api_name},
        "side": "target",
        "field_id": api["order.email"],
        "field_path": "order.email",
    }
    assert all(u["target_node"]["id"] == c.nodes[2] for u in body if u["side"] == "source")


async def test_dataset_usage_aggregates_all_its_fields(admin: AsyncClient) -> None:
    """AC2: the dataset's "Used in" is every usage of every field, nested fields included."""
    c = await chain(admin)
    await map_both_hops(admin, c)
    r = await admin.get(f"/api/datasets/{c.datasets[1]['id']}/usage")
    assert r.status_code == 200, r.text
    body = r.json()["usages"]
    # 2 mappings write into the API dataset; its fields are read by 3 mappings (4 sources).
    assert sorted((u["side"], u["field_path"]) for u in body) == [
        ("source", "order.amount"),
        ("source", "order.email"),
        ("source", "order.email"),
        ("source", "order.name"),
        ("target", "order.amount"),
        ("target", "order.email"),
    ]
    # The UI dataset is only ever a source; the DB one only a target.
    ui = (await admin.get(f"/api/datasets/{c.datasets[0]['id']}/usage")).json()["usages"]
    assert {u["side"] for u in ui} == {"source"} and len(ui) == 2
    db = (await admin.get(f"/api/datasets/{c.datasets[2]['id']}/usage")).json()["usages"]
    assert {u["side"] for u in db} == {"target"} and len(db) == 3


async def test_usage_of_missing_field_or_dataset_is_404(admin: AsyncClient) -> None:
    missing = uuid.uuid4()
    assert (await admin.get(f"/api/fields/{missing}/usage")).status_code == 404
    assert (await admin.get(f"/api/datasets/{missing}/usage")).status_code == 404


async def test_usage_needs_sign_in(anon: AsyncClient) -> None:
    assert (await anon.get(f"/api/fields/{uuid.uuid4()}/usage")).status_code == 401
    assert (await anon.get(f"/api/datasets/{uuid.uuid4()}/usage")).status_code == 401
