from httpx import AsyncClient

from tests.conftest import PASSWORD, LoginAs


async def test_create_stamps_created_and_updated_by(admin: AsyncClient) -> None:
    body = {"username": "dana", "display_name": "Dana", "password": PASSWORD, "role": "editor"}
    audit = (await admin.post("/api/users", json=body)).json()["audit"]
    assert audit["created_by"]["username"] == "admin"
    assert audit["updated_by"]["username"] == "admin"
    assert audit["created_at"] == audit["updated_at"]


async def test_update_stamps_updated_by_but_keeps_creator(
    admin: AsyncClient, login_as: LoginAs
) -> None:
    second_admin = await login_as("admin")
    body = {"username": "dana", "display_name": "Dana", "password": PASSWORD, "role": "editor"}
    created = (await admin.post("/api/users", json=body)).json()
    r = await second_admin.patch(f"/api/users/{created['id']}", json={"display_name": "Dana R"})
    audit = r.json()["audit"]
    assert audit["created_by"]["username"] == "admin"
    assert audit["updated_by"]["username"] == "admin-0"
    assert audit["updated_at"] > audit["created_at"]


async def test_bootstrap_admin_has_no_creator(admin: AsyncClient) -> None:
    me = (await admin.get("/api/users")).json()[0]
    assert me["audit"]["created_by"] is None
