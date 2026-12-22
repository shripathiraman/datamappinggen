"""US-701 Global search across systems, datasets, fields and flows."""

import time

import pytest
from httpx import AsyncClient
from sqlalchemy import text

from src.database import engine
from tests.conftest import LoginAs


async def _system(client: AsyncClient, name: str, kind: str = "database", **body: object) -> dict:
    r = await client.post("/api/systems", json={"name": name, "kind": kind, **body})
    assert r.status_code == 201, r.text
    return r.json()


async def _dataset(
    client: AsyncClient, sys: dict, name: str, kind: str = "table", **body: object
) -> dict:
    r = await client.post(
        f"/api/systems/{sys['id']}/datasets", json={"name": name, "kind": kind, **body}
    )
    assert r.status_code == 201, r.text
    return r.json()


async def _field(
    client: AsyncClient, ds: dict, path: str, data_type: str = "VARCHAR(40)", **body: object
) -> dict:
    r = await client.post(
        f"/api/datasets/{ds['id']}/fields", json={"path": path, "data_type": data_type, **body}
    )
    assert r.status_code == 201, r.text
    return r.json()


async def _project(client: AsyncClient, name: str, **body: object) -> dict:
    r = await client.post("/api/projects", json={"name": name, **body})
    assert r.status_code == 201, r.text
    return r.json()


async def _flow(client: AsyncClient, project: dict, name: str, **body: object) -> dict:
    r = await client.post(f"/api/projects/{project['id']}/flows", json={"name": name, **body})
    assert r.status_code == 201, r.text
    return r.json()


async def _search(client: AsyncClient, **params: object) -> dict:
    r = await client.get("/api/search", params=params)
    assert r.status_code == 200, r.text
    return r.json()


@pytest.fixture
async def seeded_workspace(admin: AsyncClient) -> dict:
    crm = await _system(admin, "CRM", "application", description="Customer master")
    shop = await _system(admin, "Shop DB", "database")
    api = await _system(admin, "Orders API", "api")

    customers = await _dataset(admin, crm, "Customers", "ui_screen")
    orders = await _dataset(admin, shop, "Orders", "table", physical_name="sales.orders")
    order_post = await _dataset(admin, api, "POST /orders", "api_endpoint")

    await _field(admin, customers, "customer_name", description="Shown on profile")
    await _field(admin, orders, "order_id", "BIGINT", is_key=True)
    await _field(admin, orders, "customer_id", "BIGINT", description="FK to customer")
    await _field(admin, order_post, "order.customer.email", "string")
    await _field(admin, order_post, "order.items[].sku", "string")

    proj = await _project(admin, "Order Sync")
    flow_main = await _flow(
        admin, proj, "Customer Checkout Flow", description="Syncs customer orders"
    )
    flow_other = await _flow(admin, proj, "Inventory Refresh", description="Stock levels")
    return {
        "crm": crm,
        "shop": shop,
        "api": api,
        "customers": customers,
        "orders": orders,
        "project": proj,
        "flow_main": flow_main,
        "flow_other": flow_other,
    }


async def test_grouped_matches_across_all_four_types(
    admin: AsyncClient, seeded_workspace: dict
) -> None:
    result = await _search(admin, q="customer")

    assert [s["name"] for s in result["systems"]["items"]] == ["CRM"]
    assert [d["name"] for d in result["datasets"]["items"]] == ["Customers"]
    assert result["datasets"]["items"][0]["system_name"] == "CRM"

    assert [f["path"] for f in result["fields"]["items"]] == [
        "order.customer",
        "customer_name",
        "customer_id",
        "order.customer.email",
    ]
    assert result["fields"]["items"][1]["system_name"] == "CRM"
    assert result["fields"]["items"][1]["dataset_name"] == "Customers"

    assert [fl["name"] for fl in result["flows"]["items"]] == ["Customer Checkout Flow"]
    assert result["flows"]["items"][0]["project_name"] == "Order Sync"
    assert result["flows"]["items"][0]["project_id"] == seeded_workspace["project"]["id"]


async def test_case_insensitive_partial_and_literal_wildcards(
    admin: AsyncClient, seeded_workspace: dict
) -> None:
    sku_res = await _search(admin, q="SKU")
    assert [f["path"] for f in sku_res["fields"]["items"]] == ["order.items[].sku"]

    phys_res = await _search(admin, q="SALES.ORDERS")
    assert [d["name"] for d in phys_res["datasets"]["items"]] == ["Orders"]

    # % and _ are escaped so they match literally, not as SQL wildcards.
    assert (await _search(admin, q="o_der"))["fields"]["items"] == []
    assert (await _search(admin, q="%"))["fields"]["items"] == []
    underscore_res = await _search(admin, q="r_id")
    assert [f["path"] for f in underscore_res["fields"]["items"]] == ["customer_id", "order_id"]


async def test_per_group_limit_and_truncation(admin: AsyncClient, seeded_workspace: dict) -> None:
    # Create extra flows so flows exceed limit=2 while systems stay <= 2.
    proj = seeded_workspace["project"]
    await _flow(admin, proj, "Order Archive")
    await _flow(admin, proj, "Order Reconciliation")

    res = await _search(admin, q="order", limit=2)
    assert len(res["flows"]["items"]) == 2
    assert res["flows"]["truncated"] is True
    assert len(res["systems"]["items"]) == 1
    assert res["systems"]["truncated"] is False


async def test_whitespace_query_and_validation(admin: AsyncClient) -> None:
    empty_res = await _search(admin, q="   ")
    assert empty_res == {
        "systems": {"items": [], "truncated": False},
        "datasets": {"items": [], "truncated": False},
        "fields": {"items": [], "truncated": False},
        "flows": {"items": [], "truncated": False},
        "mappings": {"items": [], "truncated": False},
    }

    assert (await admin.get("/api/search")).status_code == 422
    assert (await admin.get("/api/search", params={"q": ""})).status_code == 422
    assert (await admin.get("/api/search", params={"q": "a", "limit": 0})).status_code == 422
    assert (await admin.get("/api/search", params={"q": "a", "limit": 51})).status_code == 422


async def test_viewer_can_search_and_anonymous_cannot(
    anon: AsyncClient, login_as: LoginAs, seeded_workspace: dict
) -> None:
    assert (await anon.get("/api/search", params={"q": "customer"})).status_code == 401
    viewer = await login_as("viewer")
    res = await _search(viewer, q="customer")
    assert len(res["flows"]["items"]) == 1


@pytest.mark.parametrize("query", ["needle", "col_", "flow_12", "zzzz_no_match"])
async def test_global_search_under_one_second_at_mvp1_scale(admin: AsyncClient, query: str) -> None:
    """AC2: partial case-insensitive search across 10k+ fields & 500 flows finishes in < 1s."""
    sys = await _system(admin, "Scale System", "database")
    ds = await _dataset(admin, sys, "Scale Table", "table")
    proj = await _project(admin, "Scale Project")

    async with engine.begin() as conn:
        await conn.execute(
            text(
                """
                INSERT INTO field (
                    id, dataset_id, name, path, data_type, is_array, nullable, is_key, description
                )
                SELECT gen_random_uuid(), :ds_id,
                       CASE WHEN g = 5000 THEN 'needle_field' ELSE 'col_' || g END,
                       CASE WHEN g = 5000 THEN 'root.needle_field' ELSE 'root.col_' || g END,
                       'VARCHAR', false, true, false,
                       CASE WHEN g = 5000 THEN 'Contains needle description' ELSE NULL END
                FROM generate_series(1, 10000) AS g
                """
            ),
            {"ds_id": ds["id"]},
        )
        await conn.execute(
            text(
                """
                INSERT INTO flow (id, project_id, name, status, description)
                SELECT gen_random_uuid(), :proj_id,
                       CASE WHEN g = 250 THEN 'Needle Sync Flow' ELSE 'flow_' || g END,
                       'draft',
                       CASE WHEN g = 250 THEN 'Moves needle records' ELSE NULL END
                FROM generate_series(1, 500) AS g
                """
            ),
            {"proj_id": proj["id"]},
        )

    t0 = time.perf_counter()
    res = await _search(admin, q=query, limit=10)
    elapsed = time.perf_counter() - t0
    assert elapsed < 1.0, f"global_search took {elapsed:.3f}s for query={query!r}"
    assert "systems" in res and "flows" in res
