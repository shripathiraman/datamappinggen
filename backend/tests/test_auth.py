from datetime import UTC, datetime, timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy import delete, func, select, update

from src.auth.config import auth_settings
from src.auth.constants import CSRF_HEADER, INVALID_CREDENTIALS, SESSION_COOKIE
from src.auth.models import User, UserSession
from src.auth.service import bootstrap_admin
from src.database import SessionFactory
from src.main import app, lifespan
from tests.conftest import ADMIN, LoginAs, api_routes

PUBLIC = {("POST", "/api/auth/login"), ("GET", "/api/health")}


async def _session_count() -> int:
    async with SessionFactory() as db:
        return await db.scalar(select(func.count()).select_from(UserSession)) or 0


async def test_login_creates_session_and_httponly_cookie(anon: AsyncClient) -> None:
    r = await anon.post("/api/auth/login", json={"username": "admin", "password": ADMIN[1]})
    assert r.status_code == 200
    assert r.json()["username"] == "admin"
    assert r.json()["role"] == "admin"
    cookie = next(h for h in r.headers.get_list("set-cookie") if h.startswith(SESSION_COOKIE))
    assert "HttpOnly" in cookie
    assert "SameSite=lax" in cookie
    assert await _session_count() == 1


async def test_session_token_is_not_stored_in_plain_text(anon: AsyncClient) -> None:
    await anon.post("/api/auth/login", json={"username": "admin", "password": ADMIN[1]})
    token = anon.cookies[SESSION_COOKIE]
    async with SessionFactory() as db:
        ids = list(await db.scalars(select(UserSession.id)))
    assert token not in ids


async def test_username_is_case_insensitive(anon: AsyncClient) -> None:
    r = await anon.post("/api/auth/login", json={"username": "ADMIN", "password": ADMIN[1]})
    assert r.status_code == 200


@pytest.mark.parametrize(
    ("username", "password"),
    [("admin", "wrong-password"), ("nobody", "whatever-password")],
)
async def test_invalid_login_gives_generic_message(
    anon: AsyncClient, username: str, password: str
) -> None:
    r = await anon.post("/api/auth/login", json={"username": username, "password": password})
    assert r.status_code == 401
    assert r.json()["detail"] == INVALID_CREDENTIALS
    assert await _session_count() == 0


@pytest.mark.parametrize(("method", "path"), [r for r in api_routes() if r not in PUBLIC])
async def test_every_non_public_route_needs_a_session(
    anon: AsyncClient, method: str, path: str
) -> None:
    r = await anon.request(method, path, json={})
    assert r.status_code == 401


async def test_me_returns_principal(admin: AsyncClient) -> None:
    r = await admin.get("/api/auth/me")
    assert r.status_code == 200
    assert r.json()["username"] == "admin"


async def test_logout_invalidates_session_server_side(admin: AsyncClient) -> None:
    token = admin.cookies[SESSION_COOKIE]
    r = await admin.post("/api/auth/logout")
    assert r.status_code == 204
    assert await _session_count() == 0
    # Replaying the old cookie must not work.
    admin.cookies.set(SESSION_COOKIE, token)
    assert (await admin.get("/api/auth/me")).status_code == 401


async def test_state_change_without_csrf_header_is_rejected(admin: AsyncClient) -> None:
    del admin.headers[CSRF_HEADER]
    r = await admin.post("/api/auth/logout")
    assert r.status_code == 403
    admin.headers[CSRF_HEADER] = "forged"
    assert (await admin.post("/api/auth/logout")).status_code == 403
    assert await _session_count() == 1


async def test_expired_session_is_rejected_and_removed(admin: AsyncClient) -> None:
    async with SessionFactory() as db:
        past = datetime.now(UTC) - timedelta(minutes=1)
        await db.execute(update(UserSession).values(expires_at=past))
        await db.commit()
    assert (await admin.get("/api/auth/me")).status_code == 401
    assert await _session_count() == 0


async def test_session_is_capped_at_max_age(admin: AsyncClient) -> None:
    async with SessionFactory() as db:
        old = datetime.now(UTC) - timedelta(days=8)
        await db.execute(update(UserSession).values(created_at=old))
        await db.commit()
    assert (await admin.get("/api/auth/me")).status_code == 401


async def test_deactivated_user_cannot_sign_in(admin: AsyncClient, login_as: LoginAs) -> None:
    editor = await login_as("editor")
    me = (await editor.get("/api/auth/me")).json()
    await admin.patch(f"/api/users/{me['id']}", json={"is_active": False})
    r = await editor.post(
        "/api/auth/login", json={"username": me["username"], "password": "correct-horse-battery"}
    )
    assert r.status_code == 401
    assert r.json()["detail"] == INVALID_CREDENTIALS


@pytest.mark.parametrize("bad_password", [None, "", "too-short"])
async def test_bootstrap_admin_requires_password_when_no_users_exist(
    monkeypatch: pytest.MonkeyPatch, bad_password: str | None
) -> None:
    async with SessionFactory() as db:
        await db.execute(delete(User))
        await db.commit()

    monkeypatch.setattr(auth_settings, "ADMIN_PASSWORD", bad_password)
    with pytest.raises(RuntimeError) as exc_info:
        async with lifespan(app):
            pass

    msg = str(exc_info.value)
    assert "ADMIN_PASSWORD" in msg
    assert "12" in msg
    assert "cp .env.example .env" in msg


@pytest.mark.parametrize("missing_password", [None, ""])
async def test_bootstrap_admin_starts_without_password_when_user_exists(
    monkeypatch: pytest.MonkeyPatch, missing_password: str | None
) -> None:
    monkeypatch.setattr(auth_settings, "ADMIN_PASSWORD", missing_password)
    async with SessionFactory() as db:
        await bootstrap_admin(db)
    async with lifespan(app):
        pass
