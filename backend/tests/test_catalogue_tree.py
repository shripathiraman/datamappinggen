"""US-207 Catalogue tree view and side inspector (API)."""

from httpx import AsyncClient

from tests.test_catalogue_search import dataset, field, system


async def get_tree(client: AsyncClient, **params: object) -> dict:
    r = await client.get("/api/catalogue/tree", params=params)
    assert r.status_code == 200, r.text
    return r.json()


async def test_unfiltered_tree_returns_full_hierarchy_with_metadata(admin: AsyncClient) -> None:
    crm = await system(
        admin, "CRM", "application", owner="Data Team", description="Customer master"
    )
    orders_api = await system(admin, "Orders API", "api")
    await dataset(admin, crm, "Customers", "ui_screen", physical_name="/customers")
    post_orders = await dataset(admin, orders_api, "POST /orders", "api_endpoint")
    await field(
        admin,
        post_orders,
        "order.items[].sku",
        "varchar",
        length=64,
        nullable=False,
        is_key=True,
        description="Stock keeping unit",
        example="SKU-123",
    )

    tree = await get_tree(admin)
    assert tree["filtered"] is False
    assert [s["name"] for s in tree["systems"]] == ["CRM", "Orders API"]

    crm_node = tree["systems"][0]
    assert crm_node["owner"] == "Data Team"
    assert crm_node["matched"] is False
    assert crm_node["datasets"][0]["physical_name"] == "/customers"

    api_node = tree["systems"][1]
    fields = api_node["datasets"][0]["fields"]
    paths = [f["path"] for f in fields]
    assert paths == ["order", "order.items[]", "order.items[].sku"]
    sku = fields[2]
    assert sku["parent_field_id"] == fields[1]["id"]
    assert sku["length"] == 64
    assert sku["nullable"] is False
    assert sku["is_key"] is True
    assert sku["example"] == "SKU-123"


async def test_filtered_tree_prunes_branches_and_keeps_ancestors(admin: AsyncClient) -> None:
    crm = await system(admin, "CRM", "application")
    await dataset(admin, crm, "Customers", "table")

    api = await system(admin, "Orders API", "api")
    post_orders = await dataset(admin, api, "POST /orders", "api_endpoint")
    await field(admin, post_orders, "order.items[].sku", "string")
    await field(admin, post_orders, "order.total", "decimal", precision=10, scale=2)

    tree = await get_tree(admin, q="sku")
    assert tree["filtered"] is True
    assert [s["name"] for s in tree["systems"]] == ["Orders API"]
    sys_node = tree["systems"][0]
    assert sys_node["matched"] is False
    ds_node = sys_node["datasets"][0]
    assert ds_node["matched"] is False

    # Ancestors `order` and `order.items[]` are kept with matched=False; `order.total` is pruned.
    fields = ds_node["fields"]
    assert [(f["path"], f["matched"]) for f in fields] == [
        ("order", False),
        ("order.items[]", False),
        ("order.items[].sku", True),
    ]


async def test_data_type_filter_matches_fields_only(admin: AsyncClient) -> None:
    api = await system(admin, "Orders API", "api")
    post_orders = await dataset(admin, api, "POST /orders", "api_endpoint")
    await field(admin, post_orders, "order.total", "decimal", precision=10, scale=2)
    await field(admin, post_orders, "order.note", "varchar")

    tree = await get_tree(admin, data_type="dec")
    assert tree["filtered"] is True
    ds_node = tree["systems"][0]["datasets"][0]
    assert [(f["path"], f["matched"]) for f in ds_node["fields"]] == [
        ("order", False),
        ("order.total", True),
    ]


async def test_entity_filter_preserves_true_child_counts(admin: AsyncClient) -> None:
    crm = await system(admin, "CRM", "application")
    customers = await dataset(admin, crm, "Customers", "table")
    await field(admin, customers, "id", "bigint")
    await field(admin, customers, "email", "varchar")

    sys_only = await get_tree(admin, entity="system")
    assert sys_only["systems"][0]["datasets"] == []
    assert sys_only["systems"][0]["dataset_count"] == 1
    assert sys_only["systems"][0]["field_count"] == 2

    ds_only = await get_tree(admin, entity="dataset")
    assert ds_only["systems"][0]["datasets"][0]["fields"] == []
    assert ds_only["systems"][0]["datasets"][0]["field_count"] == 2
