"""US-604 Re-discover and show drift (added, removed, changed columns + missing_in_source)."""

import pytest
from httpx import AsyncClient
from sqlalchemy import text

from src.database import engine
from tests.conftest import LoginAs


async def _system(client: AsyncClient, name: str, kind: str = "database") -> dict:
    r = await client.post("/api/systems", json={"name": name, "kind": kind})
    assert r.status_code == 201, r.text
    return r.json()


async def _connection(client: AsyncClient, system_id: str, name: str = "Drift PG") -> dict:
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
            "password": url.password or "dmg",
            "save_password": True,
        },
    )
    assert r.status_code == 201, r.text
    return r.json()


@pytest.fixture
async def drift_pg_schema() -> object:
    async with engine.begin() as conn:
        await conn.execute(text("DROP SCHEMA IF EXISTS drift_disc CASCADE"))
        await conn.execute(text("CREATE SCHEMA drift_disc"))
        await conn.execute(
            text(
                """
                CREATE TABLE drift_disc.orders (
                    id INTEGER PRIMARY KEY,
                    email VARCHAR(255) NOT NULL,
                    legacy_note TEXT,
                    temp_col VARCHAR(50)
                )
                """
            )
        )
    yield
    async with engine.begin() as conn:
        await conn.execute(text("DROP SCHEMA IF EXISTS drift_disc CASCADE"))


async def _setup_mapped_flow(
    admin: AsyncClient, source_dataset_id: str, legacy_field_id: str
) -> tuple[str, str, str]:
    tgt_sys = await _system(admin, "Target DW")
    tgt_ds = (
        await admin.post(
            f"/api/systems/{tgt_sys['id']}/datasets",
            json={"name": "dw_orders", "kind": "table"},
        )
    ).json()
    tgt_field = (
        await admin.post(
            f"/api/datasets/{tgt_ds['id']}/fields",
            json={"name": "note_copy", "data_type": "text"},
        )
    ).json()
    proj = (await admin.post("/api/projects", json={"name": "Drift Proj"})).json()
    flow = (await admin.post(f"/api/projects/{proj['id']}/flows", json={"name": "Main"})).json()
    await admin.post(
        f"/api/flows/{flow['id']}/nodes",
        json={"node_type": "DB", "dataset_id": source_dataset_id},
    )
    flow_after = (
        await admin.post(
            f"/api/flows/{flow['id']}/nodes",
            json={"node_type": "DB", "dataset_id": tgt_ds["id"]},
        )
    ).json()
    n1_id = flow_after["nodes"][0]["id"]
    n2_id = flow_after["nodes"][1]["id"]
    save_res = await admin.put(
        f"/api/flows/{flow['id']}/hops/{n1_id}/{n2_id}/mappings",
        json={
            "rows": [
                {
                    "target_field_id": tgt_field["id"],
                    "source_field_ids": [legacy_field_id],
                    "transform_type": "direct",
                }
            ]
        },
    )
    assert save_res.status_code == 200, save_res.text
    return flow["id"], n1_id, n2_id


async def test_preview_and_apply_drift_flags_mapped_removed_column(
    admin: AsyncClient, drift_pg_schema: object
) -> None:
    """AC1 & AC2: preview shows added/removed/changed; mapped removed col stays flagged."""
    sys = await _system(admin, "Source Drift PG")
    conn = await _connection(admin, sys["id"])
    tables = [{"schema_name": "drift_disc", "name": "orders"}]

    # Initial discovery import
    imp1 = await admin.post(
        f"/api/connections/{conn['id']}/discover/import", json={"tables": tables}
    )
    assert imp1.status_code == 200, imp1.text
    ds_id = imp1.json()["datasets"][0]["id"]

    fields1 = (await admin.get(f"/api/datasets/{ds_id}/fields")).json()
    legacy_field = next(f for f in fields1 if f["name"] == "legacy_note")

    flow_id, source_node_id, target_node_id = await _setup_mapped_flow(
        admin, ds_id, legacy_field["id"]
    )

    # Alter live Postgres table: add created_at, change email length, drop legacy_note & temp_col
    async with engine.begin() as pg_conn:
        await pg_conn.execute(text("ALTER TABLE drift_disc.orders ADD COLUMN created_at TIMESTAMP"))
        await pg_conn.execute(
            text("ALTER TABLE drift_disc.orders ALTER COLUMN email TYPE VARCHAR(500)")
        )
        await pg_conn.execute(text("ALTER TABLE drift_disc.orders DROP COLUMN legacy_note"))
        await pg_conn.execute(text("ALTER TABLE drift_disc.orders DROP COLUMN temp_col"))

    # AC1: Preview before applying
    prev = await admin.post(
        f"/api/connections/{conn['id']}/discover/preview", json={"tables": tables}
    )
    assert prev.status_code == 200, prev.text
    drift = prev.json()["tables"][0]
    assert drift["is_new_dataset"] is False
    assert drift["unchanged_count"] == 1
    assert [c["name"] for c in drift["added"]] == ["created_at"]
    assert len(drift["changed"]) == 1
    assert drift["changed"][0]["name"] == "email"
    assert drift["changed"][0]["old_length"] == 255
    assert drift["changed"][0]["new_length"] == 500
    removed_by_name = {c["name"]: c for c in drift["removed"]}
    assert set(removed_by_name) == {"legacy_note", "temp_col"}
    assert removed_by_name["legacy_note"]["is_mapped"] is True
    assert removed_by_name["temp_col"]["is_mapped"] is False

    # AC2: Apply re-discovery -> mapped column kept and flagged missing_in_source, unmapped deleted
    imp2 = await admin.post(
        f"/api/connections/{conn['id']}/discover/import", json={"tables": tables}
    )
    assert imp2.status_code == 200, imp2.text
    imp2_body = imp2.json()
    assert imp2_body["fields_created"] == 1
    assert imp2_body["fields_updated"] == 2
    assert imp2_body["fields_removed"] == 1
    assert imp2_body["fields_flagged_missing"] == 1

    fields2 = (await admin.get(f"/api/datasets/{ds_id}/fields")).json()
    by_name = {f["name"]: f for f in fields2}
    assert "temp_col" not in by_name
    assert "created_at" in by_name
    assert by_name["email"]["length"] == 500
    assert by_name["legacy_note"]["missing_in_source"] is True

    # Mapping is highlighted with a missing_in_source warning
    hop = (
        await admin.get(
            f"/api/flows/{flow_id}/hops/{source_node_id}/{target_node_id}",
        )
    ).json()
    src_legacy = next(f for f in hop["source_fields"] if f["id"] == legacy_field["id"])
    assert src_legacy["missing_in_source"] is True
    warnings = hop["mappings"][0]["warnings"]
    assert any(w["kind"] == "missing_in_source" for w in warnings)

    # Re-adding the column clears missing_in_source and its warning
    async with engine.begin() as pg_conn:
        await pg_conn.execute(text("ALTER TABLE drift_disc.orders ADD COLUMN legacy_note TEXT"))
    imp3 = await admin.post(
        f"/api/connections/{conn['id']}/discover/import", json={"tables": tables}
    )
    assert imp3.status_code == 200, imp3.text

    hop2 = (
        await admin.get(
            f"/api/flows/{flow_id}/hops/{source_node_id}/{target_node_id}",
        )
    ).json()
    assert not any(w["kind"] == "missing_in_source" for w in hop2["mappings"][0]["warnings"])


async def test_preview_drift_rbac(
    admin: AsyncClient, login_as: LoginAs, drift_pg_schema: object
) -> None:
    sys = await _system(admin, "RBAC Drift PG")
    conn = await _connection(admin, sys["id"])
    viewer = await login_as("viewer")
    r = await viewer.post(
        f"/api/connections/{conn['id']}/discover/preview",
        json={"tables": [{"schema_name": "drift_disc", "name": "orders"}]},
    )
    assert r.status_code == 403
