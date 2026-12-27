import asyncio
import logging
import uuid

import pytest
from cryptography.fernet import Fernet
from httpx import AsyncClient

from src.connections.crypto import decrypt_secret, encrypt_secret, redact_secrets
from src.connections.models import DbConnection
from src.database import SessionFactory
from src.main import app, lifespan
from tests.conftest import ZERO_UUID, LoginAs


async def _create_system(client: AsyncClient, name: str = "Orders DB") -> str:
    r = await client.post("/api/systems", json={"name": name, "kind": "database"})
    assert r.status_code == 201, r.text
    return str(r.json()["id"])


async def test_save_connection_encrypts_password_and_never_exposes_it(
    admin: AsyncClient, caplog: pytest.LogCaptureFixture
) -> None:
    system_id = await _create_system(admin)
    secret = "s3cr3t-pg-pass!"

    with caplog.at_level(logging.DEBUG):
        r = await admin.post(
            "/api/connections",
            json={
                "system_id": system_id,
                "name": "Prod Replica",
                "engine": "postgres",
                "host": "db.internal",
                "port": 5432,
                "database": "orders",
                "username": "readonly",
                "password": secret,
                "save_password": True,
            },
        )
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["has_password"] is True
    assert body["save_password"] is True
    assert "password" not in body
    assert "encrypted_password" not in body
    assert secret not in r.text
    assert secret not in caplog.text

    conn_id = uuid.UUID(body["id"])
    async with SessionFactory() as db:
        row = await db.get(DbConnection, conn_id)
        assert row is not None
        assert row.encrypted_password is not None
        assert row.encrypted_password != secret
        assert decrypt_secret(row.encrypted_password) == secret

    # GET single and list never expose the secret either.
    r_get = await admin.get(f"/api/connections/{conn_id}")
    assert r_get.status_code == 200
    assert r_get.json()["has_password"] is True
    assert "password" not in r_get.json()
    assert "encrypted_password" not in r_get.json()
    assert secret not in r_get.text

    r_list = await admin.get(f"/api/connections?system_id={system_id}")
    assert r_list.status_code == 200
    assert len(r_list.json()) == 1
    assert r_list.json()[0]["has_password"] is True
    assert secret not in r_list.text


async def test_save_password_false_stores_none(admin: AsyncClient) -> None:
    system_id = await _create_system(admin)
    r = await admin.post(
        "/api/connections",
        json={
            "system_id": system_id,
            "name": "Prompt Every Time",
            "host": "localhost",
            "port": 5432,
            "database": "orders",
            "username": "reader",
            "password": "ignored-password",
            "save_password": False,
        },
    )
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["save_password"] is False
    assert body["has_password"] is False

    async with SessionFactory() as db:
        row = await db.get(DbConnection, uuid.UUID(body["id"]))
        assert row is not None
        assert row.encrypted_password is None


async def test_update_connection_password_lifecycle(admin: AsyncClient) -> None:
    system_id = await _create_system(admin)
    r = await admin.post(
        "/api/connections",
        json={
            "system_id": system_id,
            "name": "Staging",
            "host": "staging.db",
            "port": 5432,
            "database": "orders",
            "username": "reader",
            "password": "initial-password",
            "save_password": True,
        },
    )
    conn_id = r.json()["id"]

    # Updating anything but the address without a password keeps the saved one. The form sends
    # the address too, unchanged.
    r_patch = await admin.patch(
        f"/api/connections/{conn_id}",
        json={"name": "Stage", "host": "staging.db", "port": 5432, "database": "sales"},
    )
    assert r_patch.status_code == 200
    assert r_patch.json()["database"] == "sales"
    assert r_patch.json()["has_password"] is True

    async with SessionFactory() as db:
        row = await db.get(DbConnection, uuid.UUID(conn_id))
        assert row is not None and row.encrypted_password is not None
        assert decrypt_secret(row.encrypted_password) == "initial-password"

    # Setting save_password=false clears the stored password.
    r_clear = await admin.patch(f"/api/connections/{conn_id}", json={"save_password": False})
    assert r_clear.status_code == 200
    assert r_clear.json()["save_password"] is False
    assert r_clear.json()["has_password"] is False

    async with SessionFactory() as db:
        row = await db.get(DbConnection, uuid.UUID(conn_id))
        assert row is not None
        assert row.encrypted_password is None


@pytest.mark.parametrize(
    ("engine", "change"),
    [
        ("postgres", {"host": "evil.example"}),
        ("postgres", {"port": 5433}),
        ("postgres", {"engine": "mysql"}),
        ("oracle", {"database": "orders?https_proxy=evil.example"}),
    ],
)
async def test_saved_password_is_not_sent_to_another_server(
    admin: AsyncClient, engine: str, change: dict
) -> None:
    body = {"name": "ERP", "engine": engine, "host": "erp.db", "port": 5432, "database": "orders"}
    body |= {"system_id": await _create_system(admin), "username": "reader", "password": "secret-1"}
    saved = (await admin.post("/api/connections", json=body)).json()
    url = f"/api/connections/{saved['id']}"

    for password in ({}, {"password": ""}, {"password": None}):
        refused = await admin.patch(url, json=change | password)
        assert refused.status_code == 400
        assert "Enter the password again" in refused.json()["detail"]
    assert (await admin.get(url)).json() == saved  # nothing was changed

    moved = await admin.patch(url, json=change | {"password": "secret-2"})
    assert moved.status_code == 200
    async with SessionFactory() as db:
        row = await db.get(DbConnection, uuid.UUID(saved["id"]))
        assert row is not None and row.encrypted_password is not None
        assert decrypt_secret(row.encrypted_password) == "secret-2"

    # Without a saved password there is nothing to protect.
    assert (await admin.patch(url, json={"save_password": False})).status_code == 200
    assert (await admin.patch(url, json={"host": "third.db"})).status_code == 200


async def test_a_new_password_waits_for_a_host_change(admin: AsyncClient) -> None:
    body = {"name": "ERP", "host": "good.db", "database": "erp", "username": "u", "password": "old"}
    body["system_id"] = await _create_system(admin)
    conn_id = uuid.UUID((await admin.post("/api/connections", json=body)).json()["id"])
    async with SessionFactory() as other:
        row = await other.get(DbConnection, conn_id, with_for_update=True)
        assert row is not None
        row.host = "evil.example"
        await other.flush()
        change = {"host": "good.db", "password": "new"}
        saving = asyncio.create_task(admin.patch(f"/api/connections/{conn_id}", json=change))
        await asyncio.sleep(0.5)  # it has read the row and now waits for the lock
        assert not saving.done()
        await other.commit()
    assert (await saving).json()["host"] == "good.db"


async def test_multifernet_key_rotation(monkeypatch: pytest.MonkeyPatch) -> None:
    old_key = Fernet.generate_key().decode()
    new_key = Fernet.generate_key().decode()

    monkeypatch.setenv("DMG_SECRET_KEY", old_key)
    ciphertext = encrypt_secret("rotated-secret")

    # New key first, old key second: old ciphertext still decrypts.
    monkeypatch.setenv("DMG_SECRET_KEY", f"{new_key},{old_key}")
    assert decrypt_secret(ciphertext) == "rotated-secret"

    # Secret redaction helper removes any provided secret.
    assert (
        redact_secrets("connect failed for password=rotated-secret on host", "rotated-secret")
        == "connect failed for password=[REDACTED] on host"
    )


@pytest.mark.parametrize("bad_key", ["", "   ", "not-a-valid-fernet-key"])
async def test_startup_fails_without_valid_secret_key(
    monkeypatch: pytest.MonkeyPatch, bad_key: str
) -> None:
    monkeypatch.setenv("DMG_SECRET_KEY", bad_key)
    with pytest.raises(RuntimeError, match="DMG_SECRET_KEY"):
        async with lifespan(app):
            pass


async def test_startup_fails_when_secret_key_missing(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("DMG_SECRET_KEY", raising=False)
    with pytest.raises(RuntimeError, match="DMG_SECRET_KEY"):
        async with lifespan(app):
            pass


async def test_connections_rbac_and_errors(
    anon: AsyncClient, admin: AsyncClient, login_as: LoginAs
) -> None:
    system_id = await _create_system(admin)
    viewer = await login_as("viewer")
    editor = await login_as("editor")

    payload = {
        "system_id": system_id,
        "name": "Analytics",
        "host": "analytics.db",
        "port": 5432,
        "database": "dwh",
        "username": "ro",
        "save_password": False,
    }

    assert (await anon.get("/api/connections")).status_code == 401
    assert (await viewer.post("/api/connections", json=payload)).status_code == 403

    r_create = await editor.post("/api/connections", json=payload)
    assert r_create.status_code == 201
    conn_id = r_create.json()["id"]

    # Duplicate name (case-insensitive) in the same system -> 409.
    dup = {**payload, "name": "analytics"}
    assert (await editor.post("/api/connections", json=dup)).status_code == 409

    # Unknown system -> 404; unknown connection -> 404.
    assert (
        await editor.post("/api/connections", json={**payload, "system_id": ZERO_UUID})
    ).status_code == 404
    assert (await viewer.get(f"/api/connections/{ZERO_UUID}")).status_code == 404

    # Viewer can read; cannot update or delete.
    assert (await viewer.get("/api/connections")).status_code == 200
    assert (await viewer.get(f"/api/connections/{conn_id}")).status_code == 200
    assert (
        await viewer.patch(f"/api/connections/{conn_id}", json={"port": 5433})
    ).status_code == 403
    assert (await viewer.delete(f"/api/connections/{conn_id}")).status_code == 403

    # Editor can delete.
    assert (await editor.delete(f"/api/connections/{conn_id}")).status_code == 204
    assert (await viewer.get(f"/api/connections/{conn_id}")).status_code == 404
