"""US-602 Discover tables and columns (Postgres) using metadata catalogs only."""

from unittest.mock import AsyncMock, patch

import pytest
from httpx import AsyncClient
from sqlalchemy import text

from src.database import engine
from src.discovery import postgres
from tests.conftest import LoginAs


async def _system(client: AsyncClient, name: str = "Source PG") -> dict:
    r = await client.post("/api/systems", json={"name": name, "kind": "database"})
    assert r.status_code == 201, r.text
    return r.json()


async def _connection(
    client: AsyncClient,
    system_id: str,
    *,
    name: str = "Local PG",
    password: str | None = None,
    save_password: bool = True,
) -> dict:
    url = engine.url
    r = await client.post(
        "/api/connections",
        json={
            "system_id": system_id,
            "name": name,
            "engine": "postgres",
            "host": url.host or "localhost",
            "port": url.port or 5432,
            "database": url.database or "dmg",
            "username": url.username or "dmg",
            "password": password,
            "save_password": save_password,
        },
    )
    assert r.status_code == 201, r.text
    return r.json()


@pytest.fixture
async def sample_pg_schema() -> object:
    async with engine.begin() as conn:
        await conn.execute(text("DROP SCHEMA IF EXISTS sales_disc CASCADE"))
        await conn.execute(text("CREATE SCHEMA sales_disc"))
        await conn.execute(
            text(
                """
                CREATE TABLE sales_disc.customers (
                    id INTEGER PRIMARY KEY,
                    email VARCHAR(255) NOT NULL,
                    balance NUMERIC(12, 2)
                )
                """
            )
        )
        await conn.execute(
            text("CREATE VIEW sales_disc.v_customers AS SELECT id, email FROM sales_disc.customers")
        )
    yield
    async with engine.begin() as conn:
        await conn.execute(text("DROP SCHEMA IF EXISTS sales_disc CASCADE"))


async def test_discover_tables_and_import_columns_from_live_postgres(
    admin: AsyncClient, sample_pg_schema: object
) -> None:
    """AC1 & AC2: list schemas/tables and import datasets + fields (type, length, nullable, PK)."""
    sys = await _system(admin)
    conn = await _connection(admin, sys["id"], password=engine.url.password or "dmg")

    tr = await admin.post(f"/api/connections/{conn['id']}/discover/tables", json={})
    assert tr.status_code == 200, tr.text
    schemas = tr.json()
    schema_names = [s["schema_name"] for s in schemas]
    assert "pg_catalog" not in schema_names
    assert "information_schema" not in schema_names
    assert "sales_disc" in schema_names

    sales = next(s for s in schemas if s["schema_name"] == "sales_disc")
    assert sales["tables"] == [
        {"schema_name": "sales_disc", "name": "customers", "kind": "table"},
        {"schema_name": "sales_disc", "name": "v_customers", "kind": "view"},
    ]

    ir = await admin.post(
        f"/api/connections/{conn['id']}/discover/import",
        json={
            "tables": [
                {"schema_name": "sales_disc", "name": "customers"},
                {"schema_name": "sales_disc", "name": "v_customers"},
            ]
        },
    )
    assert ir.status_code == 200, ir.text
    body = ir.json()
    assert body["datasets_created"] == 2
    assert body["fields_created"] == 5

    cust_ds = next(d for d in body["datasets"] if d["name"] == "sales_disc.customers")
    assert cust_ds["kind"] == "table"
    assert cust_ds["physical_name"] == "sales_disc.customers"

    fr = await admin.get(f"/api/datasets/{cust_ds['id']}/fields")
    assert fr.status_code == 200
    by_name = {f["name"]: f for f in fr.json()}
    assert by_name["id"]["data_type"] == "INTEGER"
    assert by_name["id"]["is_key"] is True
    assert by_name["id"]["nullable"] is False

    assert by_name["email"]["data_type"] == "VARCHAR"
    assert by_name["email"]["length"] == 255
    assert by_name["email"]["nullable"] is False
    assert by_name["email"]["is_key"] is False

    assert by_name["balance"]["data_type"] == "NUMERIC"
    assert by_name["balance"]["precision"] == 12
    assert by_name["balance"]["scale"] == 2
    assert by_name["balance"]["nullable"] is True

    # Re-importing the same table updates rather than duplicating.
    ir2 = await admin.post(
        f"/api/connections/{conn['id']}/discover/import",
        json={"tables": [{"schema_name": "sales_disc", "name": "customers"}]},
    )
    assert ir2.status_code == 200
    assert ir2.json()["datasets_created"] == 0
    assert ir2.json()["datasets_updated"] == 1
    assert ir2.json()["fields_created"] == 0
    assert ir2.json()["fields_updated"] == 3


async def test_discovery_queries_metadata_catalogs_only(admin: AsyncClient) -> None:
    """AC3: only information_schema metadata catalogs are queried, never user table rows."""
    sys = await _system(admin)
    conn = await _connection(admin, sys["id"], password=engine.url.password or "dmg")

    executed_sql: list[str] = []
    mock_pg = AsyncMock()

    async def fake_fetch(sql: str, *args: object) -> list[dict]:
        executed_sql.append(sql)
        if "information_schema.tables" in sql:
            return [{"table_schema": "public", "table_name": "orders", "table_type": "BASE TABLE"}]
        return [
            {
                "table_schema": "public",
                "table_name": "orders",
                "column_name": "id",
                "data_type": "integer",
                "udt_name": "int4",
                "character_maximum_length": None,
                "numeric_precision": 32,
                "numeric_scale": 0,
                "is_nullable": "NO",
                "is_key": True,
            }
        ]

    mock_pg.fetch = AsyncMock(side_effect=fake_fetch)
    mock_pg.close = AsyncMock()

    with patch.object(postgres.asyncpg, "connect", AsyncMock(return_value=mock_pg)):
        r1 = await admin.post(f"/api/connections/{conn['id']}/discover/tables", json={})
        assert r1.status_code == 200
        r2 = await admin.post(
            f"/api/connections/{conn['id']}/discover/import",
            json={"tables": [{"schema_name": "public", "name": "orders"}]},
        )
        assert r2.status_code == 200

    assert executed_sql
    assert all("information_schema." in sql for sql in executed_sql)


async def test_prompted_password_redaction_and_rbac(
    anon: AsyncClient, admin: AsyncClient, login_as: LoginAs, sample_pg_schema: object
) -> None:
    sys = await _system(admin)
    conn = await _connection(admin, sys["id"], password=None, save_password=False)
    db_pw = engine.url.password or "dmg"

    # Missing password when save_password=False -> 422.
    r_missing = await admin.post(f"/api/connections/{conn['id']}/discover/tables", json={})
    assert r_missing.status_code == 422

    # Supplying password works without saving it.
    r_ok = await admin.post(
        f"/api/connections/{conn['id']}/discover/tables", json={"password": db_pw}
    )
    assert r_ok.status_code == 200

    # Bad password error never leaks the supplied secret.
    secret = "super-secret-wrong-pw"
    r_bad = await admin.post(
        f"/api/connections/{conn['id']}/discover/tables", json={"password": secret}
    )
    assert r_bad.status_code == 422
    assert secret not in r_bad.text

    # RBAC: viewer gets 403 on discovery write routes; anon gets 401.
    assert (
        await anon.post(f"/api/connections/{conn['id']}/discover/tables", json={})
    ).status_code == 401
    viewer = await login_as("viewer")
    assert (
        await viewer.post(
            f"/api/connections/{conn['id']}/discover/tables", json={"password": db_pw}
        )
    ).status_code == 403
    assert (
        await viewer.post(
            f"/api/connections/{conn['id']}/discover/import",
            json={
                "password": db_pw,
                "tables": [{"schema_name": "sales_disc", "name": "customers"}],
            },
        )
    ).status_code == 403
