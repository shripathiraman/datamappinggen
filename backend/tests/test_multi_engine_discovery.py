"""US-603 Support SQL Server, Oracle and MySQL for test connection & discovery."""

import importlib
from unittest.mock import patch

import pytest
from httpx import AsyncClient

from tests.conftest import LoginAs


class _FakeCursor:
    def __init__(self, responses: list[list[tuple]]) -> None:
        self._responses = list(responses)
        self._current: list[tuple] = []

    def execute(self, _sql: str, _params: object = None) -> None:
        self._current = self._responses.pop(0) if self._responses else []

    def fetchall(self) -> list[tuple]:
        return self._current

    def fetchone(self) -> tuple | None:
        return self._current[0] if self._current else None

    def __enter__(self) -> "_FakeCursor":
        return self

    def __exit__(self, *_args: object) -> None:
        return None


class _FakeConn:
    def __init__(self, responses: list[list[tuple]]) -> None:
        self._responses = responses

    def cursor(self) -> _FakeCursor:
        return _FakeCursor(self._responses)

    def close(self) -> None:
        return None


async def _system(client: AsyncClient, name: str) -> dict:
    r = await client.post("/api/systems", json={"name": name, "kind": "database"})
    assert r.status_code == 201, r.text
    return r.json()


async def _conn(client: AsyncClient, system_id: str, engine: str, port: int, name: str) -> dict:
    r = await client.post(
        "/api/connections",
        json={
            "system_id": system_id,
            "name": name,
            "engine": engine,
            "host": "db.internal",
            "port": port,
            "database": "appdb",
            "username": "readonly_user",
            "password": "super-secret-password",
            "save_password": True,
        },
    )
    assert r.status_code == 201, r.text
    return r.json()


async def test_engines_endpoint_lists_all_supported_engines(admin: AsyncClient) -> None:
    r = await admin.get("/api/connections/engines")
    assert r.status_code == 200, r.text
    engines = {e["engine"]: e for e in r.json()}
    assert set(engines) == {"postgres", "mysql", "sqlserver", "oracle"}
    assert engines["mysql"]["default_port"] == 3306
    assert engines["sqlserver"]["default_port"] == 1433
    assert engines["oracle"]["default_port"] == 1521
    for item in engines.values():
        assert item["available"] is True


async def test_unavailable_driver_hides_engine_with_message_not_crash(
    admin: AsyncClient,
) -> None:
    """AC2: unavailable driver is reported in /engines and returns 422 on use, never 500."""
    sys = await _system(admin, "Missing Driver Sys")
    conn = await _conn(admin, sys["id"], "sqlserver", 1433, "MSSQL")

    real_import = importlib.import_module

    def fake_import(name: str, package: str | None = None) -> object:
        if name == "pytds":
            raise ImportError("No module named 'pytds'")
        return real_import(name, package)

    with patch("src.connections.engines.importlib.import_module", side_effect=fake_import):
        eng_res = await admin.get("/api/connections/engines")
        assert eng_res.status_code == 200, eng_res.text
        mssql = next(e for e in eng_res.json() if e["engine"] == "sqlserver")
        assert mssql["available"] is False
        assert "pytds" in mssql["message"]
        assert "hidden" in mssql["message"]

        test_res = await admin.post(f"/api/connections/{conn['id']}/test", json={})
        assert test_res.status_code == 422
        assert "pytds" in test_res.json()["detail"]

        disc_res = await admin.post(f"/api/connections/{conn['id']}/discover/tables", json={})
        assert disc_res.status_code == 422
        assert "pytds" in disc_res.json()["detail"]


@pytest.mark.parametrize(
    ("engine", "port", "module_path", "grant_rows", "table_rows", "col_rows"),
    [
        (
            "mysql",
            3306,
            "src.discovery.mysql._connect_sync",
            [("GRANT SELECT, INSERT ON `appdb`.* TO `readonly_user`@`%`",)],
            [("appdb", "orders", "BASE TABLE")],
            [
                ("appdb", "orders", "id", "int", None, 10, 0, "NO", "PRI"),
                ("appdb", "orders", "email", "varchar", 255, None, None, "YES", ""),
            ],
        ),
        (
            "sqlserver",
            1433,
            "src.discovery.sqlserver._connect_sync",
            [(1,)],
            [("dbo", "orders", "BASE TABLE")],
            [
                ("dbo", "orders", "id", "int", None, 10, 0, "NO", 1),
                ("dbo", "orders", "email", "nvarchar", 255, None, None, "YES", 0),
            ],
        ),
        (
            "oracle",
            1521,
            "src.discovery.oracle._connect_sync",
            [(1,)],
            [("APP", "ORDERS", "TABLE")],
            [
                ("APP", "ORDERS", "ID", "NUMBER", None, 10, 0, "N", 1),
                ("APP", "ORDERS", "EMAIL", "VARCHAR2", 255, None, None, "Y", 0),
            ],
        ),
    ],
)
async def test_multi_engine_test_and_discovery(
    admin: AsyncClient,
    engine: str,
    port: int,
    module_path: str,
    grant_rows: list[tuple],
    table_rows: list[tuple],
    col_rows: list[tuple],
) -> None:
    """AC1: test connection, list tables, and import columns work identically across engines."""
    sys = await _system(admin, f"Sys {engine}")
    conn = await _conn(admin, sys["id"], engine, port, f"Conn {engine}")
    schema_name, table_name, _ = table_rows[0]

    with patch(module_path, return_value=_FakeConn([grant_rows])):
        t_res = await admin.post(f"/api/connections/{conn['id']}/test", json={})
        assert t_res.status_code == 200, t_res.text
        assert t_res.json()["ok"] is True
        assert t_res.json()["can_write"] is True
        assert "read-only" in t_res.json()["warning"]

    with patch(module_path, return_value=_FakeConn([table_rows])):
        l_res = await admin.post(f"/api/connections/{conn['id']}/discover/tables", json={})
        assert l_res.status_code == 200, l_res.text
        assert l_res.json() == [
            {
                "schema_name": schema_name,
                "tables": [{"schema_name": schema_name, "name": table_name, "kind": "table"}],
            }
        ]

    with patch(module_path, return_value=_FakeConn([table_rows, col_rows])):
        i_res = await admin.post(
            f"/api/connections/{conn['id']}/discover/import",
            json={"tables": [{"schema_name": schema_name, "name": table_name}]},
        )
        assert i_res.status_code == 200, i_res.text
        body = i_res.json()
        assert body["datasets_created"] == 1
        assert body["fields_created"] == 2
        ds_id = body["datasets"][0]["id"]

    fields = (await admin.get(f"/api/datasets/{ds_id}/fields")).json()
    assert len(fields) == 2
    by_name = {f["name"].lower(): f for f in fields}
    assert by_name["id"]["is_key"] is True
    assert by_name["email"]["length"] == 255


async def test_multi_engine_auth_error_redacts_password(
    admin: AsyncClient, login_as: LoginAs
) -> None:
    sys = await _system(admin, "Auth Redact Sys")
    conn = await _conn(admin, sys["id"], "oracle", 1521, "Oracle Auth")

    def boom(*_args: object, **_kwargs: object) -> object:
        raise RuntimeError("ORA-01017: invalid username/password; super-secret-password")

    with patch("src.discovery.oracle._connect_sync", side_effect=boom):
        res = await admin.post(f"/api/connections/{conn['id']}/test", json={})
        assert res.status_code == 200, res.text
        body = res.json()
        assert body["ok"] is False
        assert body["error_kind"] == "auth"
        assert "super-secret-password" not in body["message"]

    viewer = await login_as("viewer")
    assert (await viewer.get("/api/connections/engines")).status_code == 200
