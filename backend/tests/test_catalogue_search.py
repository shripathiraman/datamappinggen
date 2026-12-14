"""US-206 Browse and filter the catalogue."""

# The screen joins levels with "›"; the tests compare against the same text.
# ruff: noqa: RUF001, RUF002, RUF003

import time

import pytest
from httpx import AsyncClient
from sqlalchemy import text

from src.database import engine
from tests.conftest import LoginAs


async def system(client: AsyncClient, name: str, kind: str = "database", **body: object) -> dict:
    r = await client.post("/api/systems", json={"name": name, "kind": kind, **body})
    assert r.status_code == 201, r.text
    return r.json()


async def dataset(client: AsyncClient, sys: dict, name: str, kind: str = "table", **body: object):
    r = await client.post(
        f"/api/systems/{sys['id']}/datasets", json={"name": name, "kind": kind, **body}
    )
    assert r.status_code == 201, r.text
    return r.json()


async def field(client: AsyncClient, ds: dict, path: str, data_type: str = "VARCHAR(40)", **body):
    r = await client.post(
        f"/api/datasets/{ds['id']}/fields", json={"path": path, "data_type": data_type, **body}
    )
    assert r.status_code == 201, r.text
    return r.json()


async def search(client: AsyncClient, **params: object) -> dict:
    r = await client.get("/api/catalogue/search", params=params)
    assert r.status_code == 200, r.text
    return r.json()


def full_paths(result: dict) -> list[str]:
    """How the screen shows each hit: ``system › dataset › path``."""
    out = []
    for h in result["hits"]:
        parts = [h["system_name"], h["dataset_name"], h["path"]]
        out.append(" › ".join(p for p in parts if p))
    return out


@pytest.fixture
async def catalogue(admin: AsyncClient) -> dict:
    crm = await system(admin, "CRM", "application", description="Customer master")
    shop = await system(admin, "Shop DB", "database")
    api = await system(admin, "Orders API", "api")
    customers = await dataset(admin, crm, "Customers", "ui_screen")
    orders = await dataset(admin, shop, "Orders", "table", physical_name="sales.orders")
    order_post = await dataset(admin, api, "POST /orders", "api_endpoint")
    await field(admin, customers, "customer_name", description="Shown on the profile")
    await field(admin, orders, "order_id", "BIGINT", is_key=True)
    await field(admin, orders, "customer_id", "BIGINT", description="FK to the customer")
    await field(admin, order_post, "order.customer.email", "string")
    await field(admin, order_post, "order.items[].sku", "string")
    return {"crm": crm, "shop": shop, "api": api, "orders": orders}


async def test_text_matches_name_path_and_description_with_full_path(
    admin: AsyncClient, catalogue: dict
) -> None:
    """AC1 (API side): systems, datasets and fields matching name, path or description."""
    result = await search(admin, q="customer")
    assert full_paths(result) == [
        # A name equal to the text first (an auto-created parent here)...
        "Orders API › POST /orders › order.customer",
        # ...then names starting with it, systems before datasets before fields...
        "CRM › Customers",
        "CRM › Customers › customer_name",
        "Shop DB › Orders › customer_id",
        # ...then matches on the description or the path only.
        "CRM",  # description "Customer master"
        "Orders API › POST /orders › order.customer.email",
    ]
    assert result["truncated"] is False
    hit = next(h for h in result["hits"] if h["path"] == "customer_id")
    assert hit["entity"] == "field"
    assert hit["data_type"] == "BIGINT"
    assert hit["system_kind"] == "database"
    assert hit["dataset_kind"] == "table"
    assert hit["dataset_id"] == catalogue["orders"]["id"]


async def test_text_is_case_insensitive_and_literal(admin: AsyncClient, catalogue: dict) -> None:
    assert full_paths(await search(admin, q="SKU")) == [
        "Orders API › POST /orders › order.items[].sku"
    ]
    # Physical names count for datasets.
    assert full_paths(await search(admin, q="sales.orders")) == ["Shop DB › Orders"]
    # % and _ are not wildcards: as a wildcard "o_der" would match every "order".
    assert (await search(admin, q="o_der"))["hits"] == []
    assert (await search(admin, q="%"))["hits"] == []
    assert full_paths(await search(admin, q="r_id")) == [
        "Shop DB › Orders › customer_id",
        "Shop DB › Orders › order_id",
    ]


async def test_name_with_quote_is_found_as_typed(admin: AsyncClient, catalogue: dict) -> None:
    """The stored path escapes the quote (``"a\\"b"``); the name holds it as typed."""
    f = await field(admin, catalogue["orders"], '"size \\"XL\\""', "string")
    assert f["name"] == 'size "XL"'
    hits = (await search(admin, q='"XL"'))["hits"]
    assert [h["id"] for h in hits] == [f["id"]]


async def test_exact_name_ranks_first(admin: AsyncClient, catalogue: dict) -> None:
    result = await search(admin, q="orders")
    assert full_paths(result)[:2] == ["Shop DB › Orders", "Orders API"]


async def test_filter_by_kind_and_type(admin: AsyncClient, catalogue: dict) -> None:
    """The story's "filter by name, kind and type"."""
    by_system_kind = await search(admin, system_kind="api")
    assert {h["system_name"] for h in by_system_kind["hits"]} == {"Orders API"}
    assert {h["entity"] for h in by_system_kind["hits"]} == {"system", "dataset", "field"}

    # A dataset kind drops systems; their datasets and fields remain.
    tables = await search(admin, dataset_kind=["table", "view"])
    assert full_paths(tables) == [
        "Shop DB › Orders",
        "Shop DB › Orders › customer_id",
        "Shop DB › Orders › order_id",
    ]

    # A data type keeps fields only; it matches the start, any case.
    bigints = await search(admin, data_type="bigint")
    assert full_paths(bigints) == ["Shop DB › Orders › customer_id", "Shop DB › Orders › order_id"]
    assert full_paths(await search(admin, data_type="varchar")) == [
        "CRM › Customers › customer_name"
    ]

    # Combined with text, and restricted to one level.
    only_fields = await search(admin, q="customer", entity="field", system_kind="database")
    assert full_paths(only_fields) == ["Shop DB › Orders › customer_id"]
    systems = await search(admin, entity="system")
    assert [h["name"] for h in systems["hits"]] == ["CRM", "Orders API", "Shop DB"]


async def test_no_filter_browses_everything_and_limit_truncates(
    admin: AsyncClient, catalogue: dict
) -> None:
    everything = await search(admin)
    # 3 systems, 3 datasets, 8 fields (the API endpoint's paths add 3 parents).
    assert len(everything["hits"]) == 3 + 3 + 8
    assert everything["truncated"] is False
    assert [h["entity"] for h in everything["hits"][:6]] == ["system"] * 3 + ["dataset"] * 3
    page = await search(admin, limit=4)
    assert len(page["hits"]) == 4
    assert page["truncated"] is True


async def test_data_types_lists_distinct_types(admin: AsyncClient, catalogue: dict) -> None:
    r = await admin.get("/api/catalogue/data-types")
    assert r.status_code == 200
    assert r.json() == ["BIGINT", "object", "string", "VARCHAR(40)"]


async def test_bad_filters_are_rejected(admin: AsyncClient) -> None:
    assert (
        await admin.get("/api/catalogue/search", params={"system_kind": "nope"})
    ).status_code == 422
    assert (await admin.get("/api/catalogue/search", params={"entity": "flow"})).status_code == 422
    assert (await admin.get("/api/catalogue/search", params={"limit": 0})).status_code == 422
    assert (await admin.get("/api/catalogue/search", params={"limit": 501})).status_code == 422
    assert (await admin.get("/api/catalogue/search", params={"q": "x" * 201})).status_code == 422


async def test_viewer_can_search_and_anonymous_cannot(
    anon: AsyncClient, login_as: LoginAs, catalogue: dict
) -> None:
    viewer = await login_as("viewer")
    assert full_paths(await search(viewer, q="sku")) == [
        "Orders API › POST /orders › order.items[].sku"
    ]
    assert (await anon.get("/api/catalogue/search")).status_code == 401
    assert (await anon.get("/api/catalogue/data-types")).status_code == 401


FIELD_COUNT = 100_000


async def _seed_large_catalogue() -> None:
    """100 systems x 10 datasets x 100 fields, written in SQL so the seed takes seconds."""
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO system (id, name, kind, description) "
                "SELECT gen_random_uuid(), 'System ' || s, 'database', 'Bulk system ' || s "
                "FROM generate_series(1, 100) s"
            )
        )
        await conn.execute(
            text(
                "INSERT INTO dataset (id, system_id, name, kind, description) "
                "SELECT gen_random_uuid(), sy.id, 'table_' || d, 'table', 'Bulk table ' || d "
                "FROM system sy CROSS JOIN generate_series(1, 10) d"
            )
        )
        await conn.execute(
            text(
                "INSERT INTO field (id, dataset_id, name, path, data_type, description) "
                "SELECT gen_random_uuid(), ds.id, 'column_' || f, 'column_' || f, "
                "CASE WHEN f % 3 = 0 THEN 'BIGINT' ELSE 'VARCHAR(255)' END, "
                "'Bulk column number ' || f || ' of ' || ds.name "
                "FROM dataset ds CROSS JOIN generate_series(1, 100) f"
            )
        )
        await conn.execute(text("ANALYZE system, dataset, field"))
        count = await conn.scalar(text("SELECT count(*) FROM field"))
    assert count == FIELD_COUNT


@pytest.mark.parametrize(
    "params",
    [
        {"q": "column_42"},  # selective: ~1,000 hits, the trigram index does the work
        {"q": "column"},  # matches every field; only the first page is returned
        {"q": "c"},  # too short for trigrams: a full scan
        {"q": "nothing-like-this"},
        {"data_type": "bigint", "q": "table_7"},
        {},
    ],
    ids=["selective", "broad", "one-char", "no-match", "type+text", "no-filter"],
)
async def test_filtering_100k_fields_is_under_one_second(admin: AsyncClient, params: dict) -> None:
    """AC2: with 100,000 fields, filtering returns in under 1 second."""
    await _seed_large_catalogue()
    await search(admin, **params)  # warm the connection pool and the plan cache
    started = time.perf_counter()
    result = await search(admin, **params)
    elapsed = time.perf_counter() - started
    assert elapsed < 1.0, f"{params} took {elapsed:.3f}s"
    if params.get("q") == "column":
        assert result["truncated"] is True
        assert len(result["hits"]) == 100
