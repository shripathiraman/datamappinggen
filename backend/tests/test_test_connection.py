"""US-605 Test connection and read-only privilege warning."""

import uuid

from httpx import AsyncClient
from sqlalchemy import text

from src.database import engine
from tests.conftest import LoginAs


async def _system(client: AsyncClient, name: str = "TestPG Sys") -> dict:
    r = await client.post("/api/systems", json={"name": name, "kind": "database"})
    assert r.status_code == 201, r.text
    return r.json()


async def _connection(
    client: AsyncClient,
    system_id: str,
    *,
    name: str,
    host: str | None = None,
    port: int | None = None,
    database: str | None = None,
    username: str | None = None,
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
            "host": host or url.host or "localhost",
            "port": port if port is not None else (url.port or 5432),
            "database": database or url.database or "dmg",
            "username": username or url.username or "dmg",
            "password": password,
            "save_password": save_password,
        },
    )
    assert r.status_code == 201, r.text
    return r.json()


async def test_connection_warns_for_writer_and_clean_for_readonly(admin: AsyncClient) -> None:
    """AC1 & AC2: writer account gets read-only warning;
    read-only account succeeds with no warning.
    """
    sys = await _system(admin)
    db_pw = engine.url.password or "dmg"
    writer_conn = await _connection(admin, sys["id"], name="Writer PG", password=db_pw)

    r_writer = await admin.post(f"/api/connections/{writer_conn['id']}/test", json={})
    assert r_writer.status_code == 200, r_writer.text
    w_body = r_writer.json()
    assert w_body["ok"] is True
    assert w_body["can_write"] is True
    assert w_body["warning"] and "read-only" in w_body["warning"].lower()

    ro_user = "dmg_ro_test"
    ro_pw = "ro-secret-pass"
    db_name = engine.url.database or "dmg"

    async def _drop_ro() -> None:
        async with engine.begin() as conn:
            exists = await conn.scalar(
                text("SELECT 1 FROM pg_roles WHERE rolname = :r"), {"r": ro_user}
            )
            if exists:
                await conn.execute(text(f"REVOKE ALL ON DATABASE {db_name} FROM {ro_user}"))
                await conn.execute(text(f"REVOKE ALL ON SCHEMA public FROM {ro_user}"))
                await conn.execute(text(f"DROP OWNED BY {ro_user}"))
                await conn.execute(text(f"DROP ROLE {ro_user}"))

    await _drop_ro()
    async with engine.begin() as conn:
        await conn.execute(text(f"CREATE ROLE {ro_user} LOGIN PASSWORD '{ro_pw}'"))
        await conn.execute(text(f"REVOKE ALL ON SCHEMA public FROM {ro_user}"))
        await conn.execute(text(f"REVOKE CREATE ON DATABASE {db_name} FROM PUBLIC"))
        await conn.execute(text(f"GRANT CONNECT ON DATABASE {db_name} TO {ro_user}"))
        await conn.execute(text(f"GRANT USAGE ON SCHEMA public TO {ro_user}"))

    try:
        ro_conn = await _connection(
            admin, sys["id"], name="RO PG", username=ro_user, password=ro_pw
        )
        r_ro = await admin.post(f"/api/connections/{ro_conn['id']}/test", json={})
        assert r_ro.status_code == 200, r_ro.text
        ro_body = r_ro.json()
        assert ro_body["ok"] is True
        assert ro_body["can_write"] is False
        assert ro_body["warning"] is None
    finally:
        await _drop_ro()


async def test_connection_reports_specific_errors(admin: AsyncClient) -> None:
    """AC1: auth, database_not_found, and network errors are classified clearly."""
    sys = await _system(admin)
    db_pw = engine.url.password or "dmg"

    bad_pw = "wrong-pw-never-leak"
    auth_conn = await _connection(admin, sys["id"], name="Bad Auth", password=bad_pw)
    r_auth = await admin.post(f"/api/connections/{auth_conn['id']}/test", json={})
    assert r_auth.status_code == 200
    assert r_auth.json()["ok"] is False
    assert r_auth.json()["error_kind"] == "auth"
    assert bad_pw not in r_auth.text

    missing_db_conn = await _connection(
        admin, sys["id"], name="Missing DB", database="no_such_db_xyz", password=db_pw
    )
    r_db = await admin.post(f"/api/connections/{missing_db_conn['id']}/test", json={})
    assert r_db.status_code == 200
    assert r_db.json()["ok"] is False
    assert r_db.json()["error_kind"] == "database_not_found"

    net_conn = await _connection(
        admin, sys["id"], name="Unreachable", host="127.0.0.1", port=59999, password=db_pw
    )
    r_net = await admin.post(f"/api/connections/{net_conn['id']}/test", json={})
    assert r_net.status_code == 200
    assert r_net.json()["ok"] is False
    assert r_net.json()["error_kind"] == "network"


async def test_test_connection_rbac_and_prompted_password(
    anon: AsyncClient, admin: AsyncClient, login_as: LoginAs
) -> None:
    sys = await _system(admin)
    conn = await _connection(admin, sys["id"], name="Prompt PG", password=None, save_password=False)
    db_pw = engine.url.password or "dmg"

    assert (await admin.post(f"/api/connections/{conn['id']}/test", json={})).status_code == 422
    r_ok = await admin.post(f"/api/connections/{conn['id']}/test", json={"password": db_pw})
    assert r_ok.status_code == 200 and r_ok.json()["ok"] is True

    assert (await anon.post(f"/api/connections/{conn['id']}/test", json={})).status_code == 401
    viewer = await login_as("viewer")
    assert (await viewer.post(f"/api/connections/{conn['id']}/test", json={})).status_code == 403
    assert (await admin.post(f"/api/connections/{uuid.uuid4()}/test", json={})).status_code == 404
