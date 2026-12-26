import os
from collections.abc import AsyncIterator, Awaitable, Callable

os.environ.setdefault("DATABASE_URL", "postgresql://dmg:dmg@localhost:55432/dmg")
os.environ.setdefault("ENVIRONMENT", "test")
os.environ.setdefault("DMG_SECRET_KEY", "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=")
os.environ["ADMIN_USERNAME"] = "admin"
os.environ["ADMIN_PASSWORD"] = "admin-password-123"

import pytest
from alembic.config import Config
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text

from alembic import command
from src.auth.constants import CSRF_COOKIE, CSRF_HEADER
from src.auth.service import bootstrap_admin
from src.database import SessionFactory, engine
from src.main import app

ADMIN = ("admin", "admin-password-123")
PASSWORD = "correct-horse-battery"


@pytest.fixture(scope="session", autouse=True)
async def _migrated_db() -> AsyncIterator[None]:
    async with engine.begin() as conn:
        await conn.execute(text("DROP SCHEMA public CASCADE"))
        await conn.execute(text("CREATE SCHEMA public"))
    cfg = Config(os.path.join(os.path.dirname(__file__), "..", "alembic.ini"))
    cfg.set_main_option("script_location", os.path.join(os.path.dirname(__file__), "..", "alembic"))
    import asyncio

    await asyncio.to_thread(command.upgrade, cfg, "head")
    yield
    await engine.dispose()


_TRUNCATE_SQL = text(
    "TRUNCATE app_user, user_session, system, dataset, field, project, flow, flow_node,"
    " mapping, mapping_source, db_connection, project_member, system_project"
    " CASCADE"
)


@pytest.fixture(autouse=True)
async def _clean_db() -> AsyncIterator[None]:
    async with engine.begin() as conn:
        await conn.execute(_TRUNCATE_SQL)
    async with SessionFactory() as db:
        await bootstrap_admin(db)
    try:
        yield
    finally:
        async with engine.begin() as conn:
            await conn.execute(_TRUNCATE_SQL)


def _client() -> AsyncClient:
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://test")


@pytest.fixture
async def anon() -> AsyncIterator[AsyncClient]:
    async with _client() as c:
        yield c


async def login(client: AsyncClient, username: str, password: str) -> AsyncClient:
    r = await client.post("/api/auth/login", json={"username": username, "password": password})
    assert r.status_code == 200, r.text
    client.headers[CSRF_HEADER] = client.cookies[CSRF_COOKIE]
    return client


@pytest.fixture
async def admin() -> AsyncIterator[AsyncClient]:
    async with _client() as c:
        yield await login(c, *ADMIN)


LoginAs = Callable[..., Awaitable[AsyncClient]]


@pytest.fixture
async def login_as(admin: AsyncClient) -> AsyncIterator[LoginAs]:
    """Create a user with the given role and return a signed-in client for them. They see every
    project, so tests about roles needn't add members; tests about US-903 turn that off."""
    clients: list[AsyncClient] = []

    async def _make(role: str, *, all_projects: bool = True) -> AsyncClient:
        username = f"{role}-{len(clients)}"
        r = await admin.post(
            "/api/users",
            json={
                "username": username,
                "display_name": role.title(),
                "password": PASSWORD,
                "role": role,
                "all_projects": all_projects,
            },
        )
        assert r.status_code == 201, r.text
        async with engine.begin() as conn:  # past the temporary-password step (US-905)
            await conn.execute(
                text("UPDATE app_user SET must_change_password = false WHERE username = :u"),
                {"u": username},
            )
        c = _client()
        clients.append(c)
        return await login(c, username, PASSWORD)

    yield _make
    for c in clients:
        await c.aclose()


ZERO_UUID = "00000000-0000-0000-0000-000000000000"


def api_routes() -> list[tuple[str, str]]:
    """Every (METHOD, path) the API exposes, with path params filled with a dummy id.

    Built from the OpenAPI schema so new routes in later epics are covered automatically.
    """
    import re

    app.openapi_schema = None
    schema = app.openapi()
    return sorted(
        (method.upper(), re.sub(r"\{[^}]+\}", ZERO_UUID, path))
        for path, ops in schema["paths"].items()
        for method in ops
    )
