import pytest
from httpx import AsyncClient

from src.auth.service import bootstrap_admin
from src.database import SessionFactory
from tests.conftest import PASSWORD, LoginAs, api_routes

WRITE_METHODS = {"POST", "PUT", "PATCH", "DELETE"}
# Routes every signed-in user may call regardless of role.
ANY_ROLE = {
    ("POST", "/api/auth/login"),
    ("POST", "/api/auth/logout"),
    ("POST", "/api/auth/change-password"),
}


def write_routes() -> list[tuple[str, str]]:
    return [r for r in api_routes() if r[0] in WRITE_METHODS and r not in ANY_ROLE]


async def test_first_start_creates_admin_from_env(admin: AsyncClient) -> None:
    users = (await admin.get("/api/users")).json()
    assert [(u["username"], u["role"]) for u in users] == [("admin", "admin")]


async def test_bootstrap_is_skipped_when_users_exist(admin: AsyncClient) -> None:
    async with SessionFactory() as db:
        await bootstrap_admin(db)
    assert len((await admin.get("/api/users")).json()) == 1


async def test_bootstrap_refuses_weak_or_missing_password(monkeypatch) -> None:
    from sqlalchemy import text

    from src.auth.config import auth_settings
    from src.database import engine

    async with engine.begin() as conn:
        await conn.execute(text("TRUNCATE app_user CASCADE"))
    monkeypatch.setattr(auth_settings, "ADMIN_PASSWORD", "short")
    async with SessionFactory() as db:
        with pytest.raises(RuntimeError, match="ADMIN_PASSWORD"):
            await bootstrap_admin(db)


@pytest.mark.parametrize("role", ["admin", "editor", "viewer"])
async def test_admin_creates_user_who_can_sign_in(login_as: LoginAs, role: str) -> None:
    client = await login_as(role)
    me = (await client.get("/api/auth/me")).json()
    assert me["role"] == role


async def test_duplicate_username_is_rejected_case_insensitively(admin: AsyncClient) -> None:
    body = {"username": "Dana", "display_name": "Dana", "password": PASSWORD, "role": "editor"}
    assert (await admin.post("/api/users", json=body)).status_code == 201
    body["username"] = "dana"
    r = await admin.post("/api/users", json=body)
    assert r.status_code == 409


@pytest.mark.parametrize(
    "body",
    [
        {"username": "x", "display_name": "X", "password": PASSWORD, "role": "editor"},
        {"username": "has space", "display_name": "X", "password": PASSWORD, "role": "editor"},
        {"username": "ok-name", "display_name": "X", "password": "short", "role": "editor"},
        {"username": "ok-name", "display_name": "X", "password": PASSWORD, "role": "owner"},
    ],
)
async def test_invalid_user_input_is_rejected(admin: AsyncClient, body: dict) -> None:
    assert (await admin.post("/api/users", json=body)).status_code == 422


async def test_password_hash_is_never_returned(admin: AsyncClient) -> None:
    users = (await admin.get("/api/users")).json()
    assert "password_hash" not in users[0]
    assert "password" not in users[0]


async def test_deactivating_user_ends_their_sessions(admin: AsyncClient, login_as: LoginAs) -> None:
    editor = await login_as("editor")
    me = (await editor.get("/api/auth/me")).json()
    r = await admin.patch(f"/api/users/{me['id']}", json={"is_active": False})
    assert r.status_code == 200
    assert r.json()["is_active"] is False
    assert (await editor.get("/api/auth/me")).status_code == 401


async def test_reset_password_ends_sessions_and_new_password_works(
    admin: AsyncClient, login_as: LoginAs, anon: AsyncClient
) -> None:
    editor = await login_as("editor")
    me = (await editor.get("/api/auth/me")).json()
    new = "brand-new-password-1"
    r = await admin.post(f"/api/users/{me['id']}/reset-password", json={"password": new})
    assert r.status_code == 200
    assert (await editor.get("/api/auth/me")).status_code == 401
    r = await anon.post("/api/auth/login", json={"username": me["username"], "password": new})
    assert r.status_code == 200


async def test_admin_cannot_lock_themselves_out(admin: AsyncClient) -> None:
    me = (await admin.get("/api/auth/me")).json()
    r = await admin.patch(f"/api/users/{me['id']}", json={"is_active": False})
    assert r.status_code == 400
    r = await admin.patch(f"/api/users/{me['id']}", json={"role": "editor"})
    assert r.status_code == 400


async def test_last_active_admin_cannot_be_removed(admin: AsyncClient, login_as: LoginAs) -> None:
    other = await login_as("admin")
    first_id = (await admin.get("/api/auth/me")).json()["id"]
    # The second admin demotes the first: allowed, one admin (other) remains.
    assert (await other.patch(f"/api/users/{first_id}", json={"role": "editor"})).status_code == 200
    other_id = (await other.get("/api/auth/me")).json()["id"]
    # Nobody else can now remove the only admin; self-demotion is blocked too.
    r = await other.patch(f"/api/users/{other_id}", json={"is_active": False})
    assert r.status_code == 400


async def test_unknown_user_is_404(admin: AsyncClient) -> None:
    r = await admin.get("/api/users/00000000-0000-0000-0000-000000000000")
    assert r.status_code == 404


@pytest.mark.parametrize("role", ["editor", "viewer"])
async def test_non_admins_cannot_open_user_management(login_as: LoginAs, role: str) -> None:
    client = await login_as(role)
    assert (await client.get("/api/users")).status_code == 403


@pytest.mark.parametrize(("method", "path"), write_routes())
async def test_viewer_gets_403_on_every_write_route(
    login_as: LoginAs, method: str, path: str
) -> None:
    """Guards future epics too: any new write route must reject viewers."""
    viewer = await login_as("viewer")
    r = await viewer.request(method, path, json={})
    assert r.status_code == 403, f"{method} {path} returned {r.status_code}"


@pytest.mark.parametrize(
    ("role", "allowed"), [("admin", True), ("editor", True), ("viewer", False)]
)
async def test_require_writer_dependency(role: str, allowed: bool) -> None:
    """The guard future create/update/delete/import/discovery routes will use."""
    import uuid

    from src.auth.constants import Role
    from src.auth.dependencies import require_writer
    from src.auth.exceptions import ReadOnlyRole
    from src.auth.schemas import Principal

    p = Principal(id=uuid.uuid4(), username="u", display_name="U", role=Role(role))
    if allowed:
        assert await require_writer(p) is p
    else:
        with pytest.raises(ReadOnlyRole):
            await require_writer(p)
