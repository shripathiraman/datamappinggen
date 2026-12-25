"""US-905: people change their own password, and must replace a temporary one."""

import asyncio
from collections.abc import AsyncIterator

import pytest
from httpx import AsyncClient

from src.auth import security
from tests.conftest import ADMIN, PASSWORD, ZERO_UUID, LoginAs, _client, api_routes, login

NEW = "my-own-new-password"
# All that someone with a temporary password can reach, plus the public routes.
ALLOWED = {
    ("GET", "/api/auth/me"),
    ("POST", "/api/auth/change-password"),
    ("POST", "/api/auth/logout"),
    ("POST", "/api/auth/login"),
    ("GET", "/api/health"),
}


async def change(client: AsyncClient, current: str, new: str):
    return await client.post(
        "/api/auth/change-password", json={"current_password": current, "new_password": new}
    )


async def sign_in_status(username: str, password: str) -> int:
    async with _client() as c:
        body = {"username": username, "password": password}
        return (await c.post("/api/auth/login", json=body)).status_code


@pytest.fixture
async def newcomer(admin: AsyncClient) -> AsyncIterator[AsyncClient]:
    """An admin just made this account: signed in with the temporary password."""
    body = {"username": "newbie", "display_name": "N", "password": PASSWORD, "role": "admin"}
    assert (await admin.post("/api/users", json=body)).status_code == 201
    async with _client() as c:
        yield await login(c, "newbie", PASSWORD)


async def test_changing_password_keeps_this_session_and_ends_the_others(admin: AsyncClient) -> None:
    async with _client() as other:
        await login(other, *ADMIN)
        r = await change(admin, ADMIN[1], NEW)
        assert r.status_code == 200
        assert r.json()["username"] == "admin"
        assert (await admin.get("/api/auth/me")).status_code == 200
        assert (await other.get("/api/auth/me")).status_code == 401
    assert await sign_in_status("admin", ADMIN[1]) == 401
    assert await sign_in_status("admin", NEW) == 200


async def test_viewers_can_change_their_password(login_as: LoginAs) -> None:
    viewer = await login_as("viewer")
    assert (await change(viewer, PASSWORD, NEW)).status_code == 200


@pytest.mark.parametrize(
    ("current", "new", "status", "message"),
    [
        ("not-my-password", NEW, 400, "current password is wrong"),
        (ADMIN[1], ADMIN[1], 400, "differs from your current one"),
        (ADMIN[1], "short", 422, "at least 12 characters"),
    ],
)
async def test_refused_change_leaves_the_password_alone(
    admin: AsyncClient, current: str, new: str, status: int, message: str
) -> None:
    r = await change(admin, current, new)
    assert r.status_code == status
    assert message in r.text
    assert await sign_in_status(*ADMIN) == 200


async def test_change_needs_the_csrf_header(admin: AsyncClient) -> None:
    del admin.headers["X-CSRF-Token"]
    assert (await change(admin, ADMIN[1], NEW)).status_code == 403


async def test_first_admin_is_not_forced_to_change(admin: AsyncClient) -> None:
    assert (await admin.get("/api/auth/me")).json()["must_change_password"] is False


@pytest.mark.parametrize(("method", "path"), [r for r in api_routes() if r not in ALLOWED])
async def test_temporary_password_opens_nothing_else(
    newcomer: AsyncClient, method: str, path: str
) -> None:
    """Guards future routes too: they must depend on current_user, not signed_in_user."""
    r = await newcomer.request(method, path, json={})
    assert r.status_code == 403, f"{method} {path} returned {r.status_code}"
    assert r.json()["detail"] == "Choose a new password before you continue"


async def test_replacing_the_temporary_password_opens_the_app(newcomer: AsyncClient) -> None:
    assert (await newcomer.get("/api/auth/me")).json()["must_change_password"] is True
    r = await change(newcomer, PASSWORD, NEW)
    assert r.status_code == 200
    assert r.json()["must_change_password"] is False
    assert (await newcomer.get("/api/projects")).status_code == 200


async def test_newcomer_can_sign_out_instead(newcomer: AsyncClient) -> None:
    assert (await newcomer.post("/api/auth/logout")).status_code == 204


async def test_admin_reset_makes_the_password_temporary(
    admin: AsyncClient, login_as: LoginAs
) -> None:
    me = (await (await login_as("editor")).get("/api/auth/me")).json()
    r = await admin.post(f"/api/users/{me['id']}/reset-password", json={"password": NEW})
    assert r.status_code == 200
    async with _client() as c:
        await login(c, me["username"], NEW)
        assert (await c.get("/api/projects")).status_code == 403


async def test_admin_cannot_reset_their_own_password_here(admin: AsyncClient) -> None:
    """The reset doesn't ask for the current password, so it is only for other people."""
    me = (await admin.get("/api/auth/me")).json()
    r = await admin.post(f"/api/users/{me['id']}/reset-password", json={"password": NEW})
    assert r.status_code == 400
    assert "My account" in r.json()["detail"]
    assert await sign_in_status(*ADMIN) == 200


async def test_resetting_an_unknown_user_is_404(admin: AsyncClient) -> None:
    r = await admin.post(f"/api/users/{ZERO_UUID}/reset-password", json={"password": NEW})
    assert r.status_code == 404


async def test_sign_in_that_overlaps_a_password_change_is_refused(
    admin: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Otherwise the old password would leave a session behind that the change didn't end."""
    verify = security.verify_password
    raced = False

    async def verify_then_change(password_hash: str | None, password: str) -> bool:
        nonlocal raced
        ok = await verify(password_hash, password)
        if not raced:
            raced = True
            assert (await change(admin, ADMIN[1], NEW)).status_code == 200
        return ok

    monkeypatch.setattr(security, "verify_password", verify_then_change)
    assert await sign_in_status(*ADMIN) == 401


async def test_reset_that_overlaps_a_change_stays_temporary(
    admin: AsyncClient, newcomer: AsyncClient
) -> None:
    """Whichever finishes last wins as a whole: never the admin's password marked as chosen."""
    newbie = (await newcomer.get("/api/auth/me")).json()
    await asyncio.gather(
        change(newcomer, PASSWORD, NEW),
        admin.post(f"/api/users/{newbie['id']}/reset-password", json={"password": "from-admin-12"}),
    )
    async with _client() as c:
        r = await c.post(
            "/api/auth/login", json={"username": "newbie", "password": "from-admin-12"}
        )
        if r.status_code == 200:
            assert r.json()["must_change_password"] is True
        else:
            assert await sign_in_status("newbie", NEW) == 200
