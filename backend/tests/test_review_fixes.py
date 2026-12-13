"""Regression tests for the PR #57 code review findings."""

import asyncio

from httpx import AsyncClient
from sqlalchemy import func, select

from src.auth.models import User
from src.config import Config
from src.database import SessionFactory
from tests.conftest import PASSWORD, LoginAs, login


async def test_password_whitespace_is_kept(admin: AsyncClient, anon: AsyncClient) -> None:
    pw = "  spaced password  "
    body = {"username": "spacey", "display_name": " Spacey ", "password": pw, "role": "editor"}
    created = (await admin.post("/api/users", json=body)).json()
    assert created["display_name"] == "Spacey"  # names are still trimmed
    ok = await anon.post("/api/auth/login", json={"username": " spacey ", "password": pw})
    assert ok.status_code == 200
    stripped = await anon.post(
        "/api/auth/login", json={"username": "spacey", "password": pw.strip()}
    )
    assert stripped.status_code == 401


async def test_concurrent_mutual_demotion_leaves_an_admin(
    admin: AsyncClient, login_as: LoginAs
) -> None:
    other = await login_as("admin")
    a_id = (await admin.get("/api/auth/me")).json()["id"]
    b_id = (await other.get("/api/auth/me")).json()["id"]
    for _ in range(5):
        r1, r2 = await asyncio.gather(
            admin.patch(f"/api/users/{b_id}", json={"role": "editor"}),
            other.patch(f"/api/users/{a_id}", json={"role": "editor"}),
        )
        async with SessionFactory() as db:
            admins = await db.scalar(
                select(func.count()).select_from(User).where(User.role == "admin", User.is_active)
            )
        assert admins >= 1, (r1.status_code, r2.status_code)
        assert sorted([r1.status_code, r2.status_code]) in ([200, 400], [200, 403], [400, 400])
        if admins == 2:
            continue
        break


async def test_concurrent_duplicate_username_is_409_not_500(admin: AsyncClient) -> None:
    body = {"username": "twin", "display_name": "Twin", "password": PASSWORD, "role": "viewer"}
    results = await asyncio.gather(*(admin.post("/api/users", json=body) for _ in range(4)))
    codes = sorted(r.status_code for r in results)
    assert codes.count(201) == 1
    assert set(codes) <= {201, 409}


async def test_admin_resetting_own_password_stays_signed_in(admin: AsyncClient) -> None:
    from httpx import ASGITransport

    from src.main import app

    me = (await admin.get("/api/auth/me")).json()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as laptop2:
        await login(laptop2, "admin", "admin-password-123")
        r = await admin.post(
            f"/api/users/{me['id']}/reset-password", json={"password": "my-new-password-1"}
        )
        assert r.status_code == 200
        assert (await admin.get("/api/auth/me")).status_code == 200  # this session kept
        assert (await laptop2.get("/api/auth/me")).status_code == 401  # others ended


async def test_rehash_on_sign_in_does_not_touch_audit_stamps(
    admin: AsyncClient, anon: AsyncClient, monkeypatch
) -> None:
    body = {"username": "dana", "display_name": "Dana", "password": PASSWORD, "role": "editor"}
    before = (await admin.post("/api/users", json=body)).json()["audit"]
    monkeypatch.setattr("src.auth.security.needs_rehash", lambda _h: True)
    assert (
        await anon.post("/api/auth/login", json={"username": "dana", "password": PASSWORD})
    ).status_code == 200
    users = (await admin.get("/api/users")).json()
    after = next(u for u in users if u["username"] == "dana")["audit"]
    assert after["updated_by"]["username"] == "admin"
    assert after["updated_at"] == before["updated_at"]


def test_db_url_from_parts_handles_special_characters() -> None:
    cfg = Config(DATABASE_URL=None, DB_HOST="db", DB_PASSWORD="p@ss/w#rd:1")  # type: ignore[call-arg]
    url = cfg.database_url()
    assert url.password == "p@ss/w#rd:1"
    assert url.host == "db"
    assert url.drivername == "postgresql+asyncpg"
