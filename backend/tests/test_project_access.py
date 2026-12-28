"""US-903: project members, and projects and systems that stay hidden from everyone else."""

import asyncio
import io
import re
import uuid
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from pathlib import Path
from zipfile import ZipFile

import pytest
from alembic.config import Config
from httpx import AsyncClient, Response
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from alembic import command
from src.access.models import SystemProject
from src.access.service import (
    NOBODY,
    PATH_IDS,
    current_access,
    unlimited,
)
from src.catalogue import service as catalogue
from src.catalogue.schemas import FlowRef
from src.database import SessionFactory, engine
from src.discovery.service import _mapped_field_ids
from src.main import app
from src.projects.models import Project
from src.projects.schemas import ProjectCreate
from src.projects.service import create_project
from tests.conftest import LoginAs
from tests.mapping_fixtures import Chain, chain, dataset, fields, map_both_hops, save, system
from tests.test_field_import import csv_file, row
from tests.test_import_jobs import finish

SECRET = "zzsecret"  # in every text of the hidden project


async def user_id(client: AsyncClient) -> str:
    return (await client.get("/api/auth/me")).json()["id"]


async def add(admin: AsyncClient, project_id: str, client: AsyncClient, role: str) -> Response:
    r = await admin.put(
        f"/api/projects/{project_id}/members/{await user_id(client)}", json={"role": role}
    )
    assert r.status_code == 200, r.text
    return r


async def ok(client: AsyncClient, method: str, url: str, json: object = None) -> dict:
    r = await client.request(method, f"/api{url}", json=json)
    assert r.is_success, (url, r.text)
    return r.json() if r.content else {}


@dataclass
class World:
    """Two projects. ``mine`` has the client as a member; ``hidden`` doesn't, but its flow and
    its lookup use a system of ``mine``, which an admin has shared with it."""

    admin: AsyncClient
    client: AsyncClient
    mine: Chain
    hidden: Chain
    shared_field: str  # in a system of ``mine``; the hidden flow and lookup use it too
    mine_ids: dict[str, str] = field(default_factory=dict)
    hidden_ids: dict[str, str] = field(default_factory=dict)


async def _fill(admin: AsyncClient, c: Chain, word: str, lookup_fields: list[str]) -> dict:
    """Adds one of everything to the flow's project, and returns the id of each kind."""
    flow, project = c.flow["id"], c.flow["project_id"]
    rule = await ok(
        admin,
        "POST",
        f"/projects/{project}/rules",
        {
            "name": f"{word} lookup",
            "transform_type": "lookup",
            "lookup": {
                "reference_dataset_id": lookup_fields[0],
                "match_key_field_id": lookup_fields[1],
                "return_field_id": lookup_fields[1],
                "default_value": word,
            },
        },
    )
    await map_both_hops(admin, c)
    target = c.fields[2]["status"]
    hop = await save(
        admin,
        c.hop(1),
        {target: {"source_field_ids": [c.fields[1]["order.name"]], "rule_id": rule["id"]}},
    )
    mapping = next(m for m in hop["mappings"] if m["target_field_id"] == target)
    notes = {"filter": f"{word} filter", "join": f"{word} join"}
    await ok(admin, "PATCH", f"{c.hop(0)[4:]}/notes", notes)
    question = {"text": f"{word} question?", "owner_text": word}
    asked = await ok(admin, "POST", f"/mappings/{mapping['id']}/questions", question)
    for url in (f"/flows/{flow}", f"{c.hop(1)[4:]}", f"/fields/{target}"):
        await ok(admin, "POST", f"{url}/questions", question)
    await ok(admin, "POST", f"/datasets/{c.datasets[2]['id']}/questions", question)
    profile = await ok(
        admin,
        "POST",
        "/imports/profiles",
        {"name": f"{word} profile", "import_kind": "fields", "project_id": project}
        | {"column_map": {"a": "path"}},
    )
    connection = await ok(
        admin,
        "POST",
        "/connections",
        {"system_id": c.systems[2]["id"], "name": f"{word} connection", "engine": "postgres"}
        | {"host": word, "port": 1, "database": word, "username": word},
    )
    return {
        "project_id": project,
        "flow_id": flow,
        "node_id": c.nodes[0],
        "source_node_id": c.nodes[0],
        "target_node_id": c.nodes[1],
        "target_field_id": target,
        "mapping_id": mapping["id"],
        "rule_id": rule["id"],
        "question_id": asked["id"],
        "profile_id": profile["id"],
        "system_id": c.systems[2]["id"],
        "dataset_id": c.datasets[2]["id"],
        "field_id": target,
        "connection_id": connection["id"],
        "edge_id": str(uuid.uuid4()),
        "job_id": str(uuid.uuid4()),
        "user_id": str(uuid.uuid4()),
        "kind": "fields",
    }


@pytest.fixture
async def world(admin: AsyncClient, login_as: LoginAs) -> AsyncIterator[World]:
    mine = await chain(admin, "My flow")
    reference = await dataset(admin, mine.systems[0]["id"], "Countries")
    iso = (await fields(admin, reference["id"], "iso"))["iso"]
    mine_ids = await _fill(admin, mine, "mine", [reference["id"], iso])

    hidden = await chain(admin, f"{SECRET} flow")
    for i, s in enumerate(hidden.systems):
        await ok(admin, "PATCH", f"/systems/{s['id']}", {"name": f"{SECRET} system {i}"})
    for i, d in enumerate(hidden.datasets):
        await ok(admin, "PATCH", f"/datasets/{d['id']}", {"name": f"{SECRET} dataset {i}"})
    project = f"/projects/{hidden.flow['project_id']}"
    await ok(admin, "PATCH", project, {"name": f"{SECRET} project", "description": SECRET})
    # The hidden flow's last node reads the first dataset of the project that isn't hidden.
    linked = await ok(
        admin,
        "PATCH",
        f"/nodes/{hidden.nodes[2]}",
        {"dataset_id": mine.datasets[2]["id"], "label": f"{SECRET} node"},
    )
    assert linked["nodes"][2]["dataset_id"] == mine.datasets[2]["id"]
    hidden_ids = await _fill(
        admin,
        Chain(
            hidden.flow,
            hidden.nodes,
            hidden.systems,
            mine.datasets,
            [hidden.fields[0], hidden.fields[1], mine.fields[2]],
        ),
        SECRET,
        [reference["id"], iso],
    )
    # What it left on the shared dataset belongs to everyone who sees that dataset.
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "DELETE FROM question WHERE text LIKE :t AND (field_id IS NOT NULL "
                "OR dataset_id IS NOT NULL)"
            ),
            {"t": f"{SECRET}%"},
        )
    hidden_ids |= {
        "dataset_id": hidden.datasets[2]["id"],
        "field_id": hidden.fields[2]["status"],
    }
    client = await login_as("editor", all_projects=False)
    await add(admin, mine.flow["project_id"], client, "editor")
    yield World(admin, client, mine, hidden, mine.fields[2]["status"], mine_ids, hidden_ids)


def _routes(ids: dict[str, str]) -> list[tuple[str, str, str]]:
    """Every (METHOD, path template, path with these ids)."""
    app.openapi_schema = None
    return [
        (method.upper(), path, re.sub(r"{(\w+)}", lambda m: ids[m[1]], path))
        for path, methods in app.openapi()["paths"].items()
        for method in methods
    ]


def _params(path: str) -> set[str]:
    return set(re.findall(r"{(\w+)}", path))


def _text(r: Response) -> str:
    """The words of a response, also of an Excel file."""
    if "spreadsheet" not in r.headers.get("content-type", ""):
        return r.text
    with ZipFile(io.BytesIO(r.content)) as z:
        names = r.headers["content-disposition"]
        return names + "".join(z.read(n).decode() for n in z.namelist())


# --- No route skips the check --------------------------------------------------------------


def test_every_id_in_a_path_is_checked() -> None:
    """A new route with a new kind of id fails here until ``PATH_IDS`` knows it."""
    # Not checked themselves: they only name a part of the flow in the same path, a job (its
    # starter's only), a person, or a file type.
    inside_a_flow = {"source_node_id", "target_node_id", "target_field_id", "edge_id"}
    other = {"job_id", "user_id", "kind"}
    for _, path, _ in _routes({p: "" for p in {*PATH_IDS, *inside_a_flow, *other}}):
        params = _params(path)
        assert params <= {*PATH_IDS, *inside_a_flow, *other}, path
        assert not params & inside_a_flow or "flow_id" in params, path


async def test_every_route_hides_what_the_user_cannot_see(world: World) -> None:
    checked = 0
    for method, template, url in _routes(world.hidden_ids):
        if not _params(template) & set(PATH_IDS):
            continue
        r = await world.client.request(method, url, json={})
        assert r.status_code == 404, (method, template, r.text)
        assert SECRET not in r.text
        missing = re.sub(r"{(\w+)}", str(uuid.uuid4()), template)
        assert (await world.client.request(method, missing, json={})).text == r.text, template
        checked += 1
    assert checked > 80


async def test_no_read_shows_a_name_of_a_hidden_project(world: World) -> None:
    lists = {
        "/api/search": [{"q": SECRET}, {"q": "flow"}],
        "/api/catalogue/search": [
            {"q": SECRET},
            {},
            {"project_id": world.hidden_ids["project_id"]},
        ],
        "/api/catalogue/tree": [{"q": SECRET}, {}],
        "/api/questions": [{}, {"project_id": world.hidden_ids["project_id"]}, {"owner": SECRET}],
        "/api/lineage/graph": [
            {},
            {"project_id": world.hidden_ids["project_id"]},
            {"flow_id": world.mine_ids["flow_id"]},
            {"flow_id": world.hidden_ids["flow_id"]},
        ],
        "/api/lineage/connection": [
            {
                "source_dataset_id": world.mine.datasets[1]["id"],
                "target_dataset_id": world.mine.datasets[2]["id"],
            },
        ],
        "/api/connections": [{}, {"system_id": world.hidden_ids["system_id"]}],
        "/api/imports/profiles": [{"project_id": world.hidden_ids["project_id"]}],
    }
    admin_sees = 0
    for method, template, url in _routes(world.mine_ids):
        if method != "GET" or "job_id" in template or "user" in template:
            continue
        for params in lists.get(template, [{}]):
            r = await world.client.get(url, params=params)
            hidden = "graph" in template and set(params.values()) & set(world.hidden_ids.values())
            if "sample-data" in template:
                assert r.status_code == 403
                continue
            assert r.status_code == (404 if hidden else 200), (template, params, r.text)
            assert SECRET not in _text(r), (template, params)
            admin_sees += SECRET in _text(await world.admin.get(url, params=params))
    assert admin_sees >= 15  # the same calls do name it for someone who may see it


async def test_counts_leave_hidden_projects_out(world: World) -> None:
    impact = await ok(world.client, "GET", f"/fields/{world.shared_field}/impact")
    assert (impact["project_count"], impact["mapping_count"]) == (1, 1)
    impact = await ok(world.admin, "GET", f"/fields/{world.shared_field}/impact")
    assert (impact["project_count"], impact["mapping_count"]) == (2, 2)
    used_in = await ok(world.client, "GET", f"/fields/{world.shared_field}/usage")
    assert {u["flow"]["name"] for u in used_in["usages"]} == {"My flow"}
    assert [p["flow_count"] for p in await ok(world.client, "GET", "/projects")] == [1]


async def test_a_shared_system_says_how_much_more_it_is_used(world: World) -> None:
    """BUG-234: numbers only; ``test_no_read_shows_a_name_of_a_hidden_project`` covers names."""
    shared, own = world.mine_ids["system_id"], world.mine.systems[1]["id"]
    assert (await ok(world.client, "GET", f"/systems/{shared}"))["hidden_projects"] == 1
    assert (await ok(world.client, "GET", f"/systems/{own}"))["hidden_projects"] == 0
    listed = {s["id"]: s["hidden_projects"] for s in await ok(world.client, "GET", "/systems")}
    assert (listed[shared], listed[own]) == (1, 0)
    everything = await ok(world.admin, "GET", f"/systems/{shared}")
    assert (len(everything["projects"]), everything["hidden_projects"]) == (2, 0)

    # The same total as Delete gives.
    url = f"/fields/{world.shared_field}"
    used = await ok(world.client, "GET", f"{url}/usage")
    assert len({u["mapping_id"] for u in used["usages"]}) == 1
    assert (used["hidden_mappings"], used["hidden_flows"]) == (1, 1)
    refused = await world.client.delete(f"/api{url}")
    assert "used by 2 mappings, 1 of them in projects you can't see" in refused.text
    assert SECRET not in refused.text
    used = await ok(world.admin, "GET", f"{url}/usage")
    assert (used["hidden_mappings"], used["hidden_flows"]) == (0, 0)

    # A field that only the hidden project uses.
    flow = f"/api/flows/{world.mine_ids['flow_id']}"
    assert (await world.client.delete(f"{flow}?confirm=1")).is_success
    used = await ok(world.client, "GET", f"/datasets/{world.mine_ids['dataset_id']}/usage")
    assert used["usages"] == []
    assert used["hidden_mappings"] >= 1 and used["hidden_flows"] == 1


# --- Roles ---------------------------------------------------------------------------------
async def test_a_project_and_its_flows_show_my_role(
    admin: AsyncClient, login_as: LoginAs, world: World
) -> None:
    """#330: an admin, and anyone with access to all projects, sees no role unless it is Owner."""
    project, flow = world.mine_ids["project_id"], world.mine_ids["flow_id"]
    member, everything = world.client, await login_as("editor")

    async def role(client: AsyncClient) -> str | None:
        one = (await ok(client, "GET", f"/projects/{project}"))["my_role"]
        listed = [p["my_role"] for p in await ok(client, "GET", "/projects") if p["id"] == project]
        assert [one] == listed == [(await ok(client, "GET", f"/flows/{flow}"))["my_role"]]
        return one

    for client, all_projects in ((member, False), (everything, True)):
        assert (await ok(client, "GET", "/auth/me"))["all_projects"] is all_projects
    assert (await role(member), await role(everything), await role(admin)) == ("editor", None, None)
    for given in ("viewer", "owner"):
        await add(admin, project, member, given)
        await add(admin, project, everything, given)
        assert await role(member) == given
        assert await role(everything) == (given if given == "owner" else None)


async def test_project_viewer_reads_and_exports_only(world: World, login_as: LoginAs) -> None:
    viewer = await login_as("editor", all_projects=False)
    await add(world.admin, world.mine_ids["project_id"], viewer, "viewer")
    for method, template, url in _routes(world.mine_ids):
        if _params(template) & set(PATH_IDS):
            r = await viewer.request(method, url, json={})
            expected = {200} if method == "GET" else {403}
            assert r.status_code in expected, (method, template, r.text)
    project = await ok(viewer, "GET", f"/projects/{world.mine_ids['project_id']}")
    assert (project["can_edit"], project["can_manage"]) == (False, False)
    for url in (f"/flows/{world.mine_ids['flow_id']}", f"/systems/{world.mine_ids['system_id']}"):
        assert (await ok(viewer, "GET", url))["can_edit"] is False
    assert not any(q["can_edit"] for q in (await ok(viewer, "GET", "/questions"))["questions"])


async def test_editor_works_in_the_project_but_does_not_manage_it(world: World) -> None:
    ids, client = world.mine_ids, world.client
    project = await ok(client, "GET", f"/projects/{ids['project_id']}")
    assert (project["can_edit"], project["can_manage"]) == (True, False)
    assert (await ok(client, "PATCH", f"/flows/{ids['flow_id']}", {"status": "done"}))["can_edit"]
    assert (await ok(client, "PATCH", f"/systems/{ids['system_id']}", {"owner": "Ann"}))["can_edit"]
    assert (await ok(client, "PATCH", f"/datasets/{ids['dataset_id']}", {}))["can_edit"]
    assert all(q["can_edit"] for q in (await ok(client, "GET", "/questions"))["questions"])
    url = f"/api/projects/{ids['project_id']}"
    me = await user_id(client)
    for method, path, body in (
        ("PATCH", "", {"name": "New"}),
        ("DELETE", "?confirm=1", None),
        ("PUT", f"/members/{me}", {"role": "owner"}),
        ("DELETE", f"/members/{me}", None),
    ):
        r = await client.request(method, url + path, json=body)
        assert r.status_code == 403, (method, path)
        assert r.json()["detail"] == "Only an Owner of this project or an admin can do this"


async def test_creator_is_owner_and_manages_members(login_as: LoginAs) -> None:
    owner = await login_as("editor", all_projects=False)
    other = await login_as("editor", all_projects=False)
    project = await ok(owner, "POST", "/projects", {"name": "Retail"})
    assert (project["can_edit"], project["can_manage"]) == (True, True)
    url = f"/projects/{project['id']}"
    members = (await add(owner, project["id"], other, "viewer")).json()
    assert [(m["username"], m["role"]) for m in members] == [
        ("editor-0", "owner"),
        ("editor-1", "viewer"),
    ]
    assert await ok(other, "GET", f"{url}/members") == members
    assert (await add(owner, project["id"], other, "editor")).json()[1]["role"] == "editor"
    member = f"{url}/members/{await user_id(other)}"
    await ok(owner, "DELETE", member)
    assert (await other.get(f"/api{url}")).status_code == 404
    assert (await owner.delete(f"/api{member}")).status_code == 404
    nobody = f"/api{url}/members/{uuid.uuid4()}"
    assert (await owner.put(nobody, json={"role": "editor"})).status_code == 404
    await ok(owner, "PATCH", url, {"name": "Retail 2"})
    await ok(owner, "DELETE", url)


async def test_a_project_keeps_an_owner(admin: AsyncClient, login_as: LoginAs) -> None:
    owner = await login_as("editor", all_projects=False)
    second = await login_as("editor", all_projects=False)
    second_id = await user_id(second)
    project = await ok(owner, "POST", "/projects", {"name": "Retail"})
    me = f"/api/projects/{project['id']}/members/{await user_id(owner)}"
    for r in (await owner.delete(me), await owner.put(me, json={"role": "editor"})):
        assert r.status_code == 400
        assert "needs an Owner" in r.json()["detail"]
    await add(owner, project["id"], owner, "owner")  # no change is fine
    # An Owner who can't sign in any more doesn't count.
    await add(owner, project["id"], second, "owner")
    await ok(admin, "PATCH", f"/users/{second_id}", {"is_active": False})
    assert (await owner.delete(me)).status_code == 400
    await ok(admin, "PATCH", f"/users/{second_id}", {"is_active": True})
    await ok(admin, "PATCH", f"/users/{second_id}", {"role": "viewer"})  # no Owner any more
    assert (await owner.delete(me)).status_code == 400
    await ok(admin, "PATCH", f"/users/{second_id}", {"role": "editor"})
    assert (await owner.delete(me)).status_code == 400
    # Deactivating ended their session, so not with ``add``, which asks them for their id.
    again = f"/projects/{project['id']}/members/{second_id}"
    await ok(owner, "PUT", again, {"role": "owner"})
    assert (await owner.delete(me)).status_code == 204
    # An admin may leave the project without one.
    last = f"/api/projects/{project['id']}/members/{second_id}"
    assert (await admin.delete(last)).status_code == 204


async def _roles(admin: AsyncClient, client: AsyncClient) -> dict[str, str]:
    user = await ok(admin, "GET", f"/users/{await user_id(client)}")
    return {p["name"]: p["role"] for p in user["projects"]}


async def test_a_viewer_account_is_only_a_viewer_of_a_project(
    admin: AsyncClient, login_as: LoginAs
) -> None:
    """BUG-232."""
    owner = await login_as("editor", all_projects=False)
    viewer = await login_as("viewer", all_projects=False)
    project = await ok(owner, "POST", "/projects", {"name": "Retail"})
    url = f"/api/projects/{project['id']}/members/{await user_id(viewer)}"
    for member_already in (False, True):
        for client in (owner, admin):
            for role in ("editor", "owner"):
                r = await client.put(url, json={"role": role})
                assert r.status_code == 400
                assert "can only be a Viewer of a project" in r.json()["detail"]
        assert await _roles(admin, viewer) == ({"Retail": "viewer"} if member_already else {})
        members = (await add(owner, project["id"], viewer, "viewer")).json()
        assert [m["read_only"] for m in members] == [False, True]
    seen = await ok(viewer, "GET", f"/projects/{project['id']}")
    assert (seen["can_edit"], seen["can_manage"]) == (False, False)
    r = await viewer.patch(f"/api/projects/{project['id']}", json={"name": "X"})
    assert r.status_code == 403
    people = (await owner.get("/api/questions/owners")).json()
    assert {p["username"]: p["read_only"] for p in people} == {
        "admin": False,
        "editor-0": False,
        "viewer-1": True,
    }


async def test_an_account_that_becomes_a_viewer_loses_its_project_roles(
    admin: AsyncClient, login_as: LoginAs
) -> None:
    """BUG-232: and an account that is changed back doesn't get them back."""
    person, other = await login_as("editor"), await login_as("editor")
    for name, role in (("A", "owner"), ("B", "editor"), ("C", "viewer")):
        project = await ok(admin, "POST", "/projects", {"name": name})
        await add(admin, project["id"], person, role)
        await add(admin, project["id"], other, role)
    before = {"A": "owner", "B": "editor", "C": "viewer"}
    url = f"/users/{await user_id(person)}"
    await ok(admin, "PATCH", url, {"role": "admin"})
    assert await _roles(admin, person) == before
    changed = await ok(admin, "PATCH", url, {"role": "viewer"})
    assert {p["role"] for p in changed["projects"]} == {"viewer"}
    await ok(admin, "PATCH", url, {"role": "editor"})
    assert await _roles(admin, person) == dict.fromkeys("ABC", "viewer")
    assert await _roles(admin, other) == before


async def test_no_higher_role_is_saved_while_the_account_becomes_a_viewer(
    admin: AsyncClient, login_as: LoginAs
) -> None:
    """BUG-232: given by an Owner or admin, or by creating a project."""
    person = await login_as("editor", all_projects=False)
    project = await ok(admin, "POST", "/projects", {"name": "Retail"})
    url = f"/api/projects/{project['id']}/members/{await user_id(person)}"
    async with engine.begin() as conn:  # the admin's change, not saved yet
        await conn.execute(
            text("UPDATE app_user SET role = 'viewer' WHERE id = :i"), {"i": await user_id(person)}
        )
        giving = asyncio.create_task(admin.put(url, json={"role": "owner"}))
        creating = asyncio.create_task(person.post("/api/projects", json={"name": "Mine"}))
        assert not (await asyncio.wait([giving, creating], timeout=0.5))[0]  # they wait
    assert (await giving).status_code == 400
    assert (await creating).status_code == 201
    assert await _roles(admin, person) == {"Mine": "viewer"}


async def test_all_projects_shows_new_projects_too(admin: AsyncClient, login_as: LoginAs) -> None:
    editor = await login_as("editor", all_projects=False)
    c = await chain(admin)
    assert await ok(editor, "GET", "/projects") == []
    assert await ok(editor, "GET", "/systems") == []
    user = f"/users/{await user_id(editor)}"
    assert (await ok(admin, "PATCH", user, {"all_projects": True}))["all_projects"] is True
    (project,) = await ok(editor, "GET", "/projects")
    assert (project["can_edit"], project["can_manage"]) == (True, False)
    assert len(await ok(editor, "GET", "/systems")) == 3
    await ok(editor, "PATCH", f"/flows/{c.flow['id']}", {"status": "done"})
    r = await editor.patch(f"/api/projects/{project['id']}", json={"name": "X"})
    assert r.status_code == 403
    await ok(admin, "PATCH", user, {"all_projects": False})
    assert await ok(editor, "GET", "/projects") == []


async def test_a_bad_id_is_still_a_422(login_as: LoginAs) -> None:
    editor = await login_as("editor", all_projects=False)
    assert (await editor.get("/api/projects/nonsense")).status_code == 422


async def test_code_outside_a_request_sees_all_and_an_unknown_user_nothing(
    admin: AsyncClient,
) -> None:
    await ok(admin, "POST", "/projects", {"name": "Retail"})
    async with SessionFactory() as db:
        assert len(list(await db.scalars(select(Project)))) == 1
        token = current_access.set(NOBODY)
        try:
            assert list(await db.scalars(select(Project))) == []
            with unlimited():
                assert len(list(await db.scalars(select(Project)))) == 1
        finally:
            current_access.reset(token)
        project = await create_project(db, ProjectCreate(name="Script"))
    assert await ok(admin, "GET", f"/projects/{project.id}/members") == []


async def test_users_page_shows_projects_with_roles(admin: AsyncClient, login_as: LoginAs) -> None:
    editor = await login_as("editor", all_projects=False)
    zebra = await ok(admin, "POST", "/projects", {"name": "Zebra"})
    apple = await ok(admin, "POST", "/projects", {"name": "apple"})
    await add(admin, zebra["id"], editor, "viewer")
    await add(admin, apple["id"], editor, "owner")
    url = f"/users/{await user_id(editor)}"
    expected = [
        {"id": apple["id"], "name": "apple", "role": "owner"},
        {"id": zebra["id"], "name": "Zebra", "role": "viewer"},
    ]
    assert (await ok(admin, "GET", url))["projects"] == expected
    users = (await admin.get("/api/users")).json()
    assert [u["projects"] for u in users if url.endswith(u["id"])] == [expected]
    # Even an Owner doesn't see it: only admins open the Users page.
    assert (await editor.get(f"/api{url}")).status_code == 403


# --- Systems belong to projects ------------------------------------------------------------


async def test_a_new_system_belongs_to_the_chosen_project(world: World, login_as: LoginAs) -> None:
    editor, project = world.client, world.mine_ids["project_id"]
    new = {"name": "CRM", "kind": "database"}
    r = await editor.post("/api/systems", json=new)
    assert (r.status_code, r.json()["detail"]) == (422, "Choose the project this system belongs to")
    hidden = await editor.post(
        "/api/systems", json={**new, "project_id": world.hidden_ids["project_id"]}
    )
    assert hidden.status_code == 404
    created = await ok(editor, "POST", "/systems", {**new, "project_id": project})
    assert [p["id"] for p in created["projects"]] == [project]
    reader = await login_as("editor", all_projects=False)
    await add(world.admin, project, reader, "viewer")
    r = await reader.post("/api/systems", json={**new, "name": "Other", "project_id": project})
    assert r.status_code == 403
    # An admin may add one that nobody else sees yet.
    alone = await ok(world.admin, "POST", "/systems", {**new, "name": "Alone"})
    assert alone["projects"] == []
    assert (await editor.get(f"/api/systems/{alone['id']}")).status_code == 404


async def test_names_of_hidden_projects_and_systems_stay_taken(world: World) -> None:
    r = await world.client.post("/api/projects", json={"name": f"{SECRET} project"})
    assert r.status_code == 409 and "ask an admin for access" in r.json()["detail"]
    r = await world.client.post(
        "/api/systems",
        json={
            "name": f"{SECRET} system 0",
            "kind": "api",
            "project_id": world.mine_ids["project_id"],
        },
    )
    assert r.status_code == 409 and "ask an admin to share it" in r.json()["detail"]


async def test_only_an_admin_shares_a_system(world: World) -> None:
    system_id, project = world.hidden_ids["system_id"], world.mine_ids["project_id"]
    mine = f"/api/systems/{world.mine_ids['system_id']}/projects/{project}"
    assert (await world.client.put(mine)).status_code == 403
    assert (await world.client.delete(mine)).status_code == 403

    share = f"/systems/{system_id}/projects/{project}"
    await ok(world.admin, "PUT", share)
    await ok(world.admin, "PUT", share)  # twice is fine
    seen = await ok(world.client, "GET", f"/systems/{system_id}")
    assert [p["id"] for p in seen["projects"]] == [project]  # not the hidden one
    await ok(world.admin, "DELETE", share)
    assert (await world.client.get(f"/api/systems/{system_id}")).status_code == 404
    unknown = uuid.uuid4()
    for url in (
        f"/systems/{unknown}/projects/{project}",
        f"/systems/{system_id}/projects/{unknown}",
    ):
        assert (await world.admin.put(f"/api{url}")).status_code == 404
    assert (await world.admin.get(f"/api/projects/{unknown}/members")).status_code == 404
    r = await world.admin.put(
        f"/api/projects/{unknown}/members/{await user_id(world.client)}", json={"role": "viewer"}
    )
    assert r.status_code == 404


async def test_a_system_in_use_cannot_leave_the_project(world: World) -> None:
    project = world.mine_ids["project_id"]
    r = await world.admin.delete(f"/api/systems/{world.mine.systems[0]['id']}/projects/{project}")
    assert r.status_code == 409
    assert "1 flow and 1 reusable lookup" in r.json()["detail"]
    r = await world.admin.delete(f"/api/systems/{world.mine.systems[1]['id']}/projects/{project}")
    assert "1 flow and 0 reusable lookups" in r.json()["detail"]
    seen = await ok(world.client, "GET", f"/systems/{world.mine.systems[1]['id']}")
    assert len(seen["projects"]) == 1


async def test_a_hidden_project_filters_the_catalogue_to_nothing(world: World) -> None:
    """Also when a system the user can see is shared with it."""
    search = f"/catalogue/search?project_id={world.hidden_ids['project_id']}"
    assert (await ok(world.client, "GET", search))["hits"] == []
    assert (await ok(world.admin, "GET", search))["hits"]


async def test_a_flow_only_uses_systems_of_its_project(world: World, login_as: LoginAs) -> None:
    """The client is in both projects now, but sharing a system stays an admin's choice."""
    client, hidden, mine = world.client, world.hidden_ids["project_id"], world.mine_ids
    await add(world.admin, hidden, client, "editor")
    before = await ok(client, "GET", f"/systems/{world.mine.systems[1]['id']}")
    other_dataset = world.mine.datasets[1]
    lookup = {
        "reference_dataset_id": other_dataset["id"],
        "match_key_field_id": world.mine.fields[1]["order.email"],
        "return_field_id": world.mine.fields[1]["order.name"],
    }
    calls = [
        (
            "POST",
            f"/flows/{world.hidden_ids['flow_id']}/nodes",
            {"node_type": "DB", "dataset_id": other_dataset["id"]},
        ),
        (
            "POST",
            f"/flows/{world.hidden_ids['flow_id']}/nodes",
            {"node_type": "DB", "dataset_id": other_dataset["id"], "receives_from": []},
        ),
        ("PATCH", f"/nodes/{world.hidden.nodes[0]}", {"dataset_id": other_dataset["id"]}),
        ("POST", f"/flows/{mine['flow_id']}/clone", {"project_id": hidden}),
        (
            "POST",
            f"/projects/{hidden}/connections",
            {
                "source_dataset_id": other_dataset["id"],
                "target_dataset_id": world.hidden.datasets[0]["id"],
            },
        ),
        (
            "POST",
            f"/projects/{hidden}/flows",
            {"name": "New", "scenario": 4, "dataset_ids": [None, other_dataset["id"]]},
        ),
        (
            "POST",
            f"/projects/{hidden}/rules",
            {"name": "Ref", "transform_type": "lookup", "lookup": lookup},
        ),
        ("PATCH", f"/rules/{world.hidden_ids['rule_id']}?confirm=1", {"lookup": lookup}),
    ]
    for method, url, body in calls:
        r = await client.request(method, f"/api{url}", json=body)
        assert r.status_code == 409, (url, r.text)
        assert before["name"] in r.json()["detail"]
        assert "Ask an admin to share it" in r.json()["detail"]
    search = f"/catalogue/search?entity=dataset&project_id={hidden}"
    offered = {d["id"] for d in (await ok(client, "GET", search))["hits"]}
    assert offered and other_dataset["id"] not in offered
    # An admin's flow shares the system with the project.
    await ok(world.admin, *calls[0])
    after = await ok(client, "GET", f"/systems/{world.mine.systems[1]['id']}")
    assert {p["id"] for p in after["projects"]} == {mine["project_id"], hidden}
    await ok(client, *calls[0])


async def test_clone_needs_an_editor_in_the_target_project(world: World) -> None:
    clone = f"/api/flows/{world.mine_ids['flow_id']}/clone"
    hidden = {"project_id": world.hidden_ids["project_id"]}
    assert (await world.client.post(clone, json=hidden)).status_code == 404
    await add(world.admin, hidden["project_id"], world.client, "viewer")
    assert (await world.client.post(clone, json=hidden)).status_code == 403


async def test_ids_in_a_body_are_checked_too(world: World) -> None:
    connection = {"name": "New", "engine": "postgres", "host": "h", "port": 1, "database": "d"}
    connection |= {"username": "u", "system_id": world.hidden_ids["system_id"]}
    assert (await world.client.post("/api/connections", json=connection)).status_code == 404
    profile = {"name": "New", "import_kind": "fields", "column_map": {"a": "path"}}
    profile |= {"project_id": world.hidden_ids["project_id"]}
    assert (await world.client.post("/api/imports/profiles", json=profile)).status_code == 404
    discover = {"system_id": world.hidden_ids["system_id"], "password": "x"}
    discover |= {"tables": [{"schema_name": "public", "name": "t"}]}
    url = f"/api/connections/{world.mine_ids['connection_id']}/discover/import"
    assert (await world.client.post(url, json=discover)).status_code == 404


# --- What a hidden project uses stays safe -------------------------------------------------


async def test_a_hidden_use_blocks_a_delete_without_names(world: World) -> None:
    client, admin, ids = world.client, world.admin, world.mine_ids
    r = await client.delete(f"/api/fields/{world.shared_field}")
    assert r.status_code == 409
    assert "2 mappings, 1 of them in projects you can't see" in r.json()["detail"]["message"]
    assert len(r.json()["detail"]["mappings"]) == 1
    for url in (f"/api/datasets/{ids['dataset_id']}", f"/api/systems/{ids['system_id']}"):
        r = await client.delete(url)
        assert r.status_code == 409
        assert "2 flows, 1 of them in projects you can't see" in r.json()["detail"]["message"]
        assert SECRET not in r.text
    # Only the hidden project still uses them.
    await ok(admin, "DELETE", f"/flows/{ids['flow_id']}")
    await ok(admin, "DELETE", f"/rules/{ids['rule_id']}")
    (countries,) = [
        d
        for d in await ok(client, "GET", f"/systems/{world.mine.systems[0]['id']}/datasets")
        if d["name"] == "Countries"
    ]
    (iso,) = await ok(client, "GET", f"/datasets/{countries['id']}/fields")
    for url, words in (
        (f"/api/fields/{world.shared_field}", "1 mapping, 1 of them"),
        (f"/api/fields/{iso['id']}", "1 reusable lookup, 1 of them"),
        (f"/api/datasets/{ids['dataset_id']}", "1 flow, 1 of them"),
        (f"/api/systems/{ids['system_id']}", "1 flow, 1 of them"),
    ):
        r = await client.delete(url)
        assert r.status_code == 409, r.text
        assert words in r.json()["detail"]["message"]
        assert SECRET not in r.text


async def test_a_node_added_during_a_delete_still_blocks_it(
    admin: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    p = await ok(admin, "POST", "/projects", {"name": "Retail"})
    flow = await ok(admin, "POST", f"/projects/{p['id']}/flows", {"name": "F", "scenario": 4})
    orders = await dataset(admin, (await system(admin, "Shop"))["id"], "orders")
    node = flow["nodes"][0]["id"]
    await ok(admin, "PATCH", f"/nodes/{node}", {"dataset_id": orders["id"]})
    used = catalogue.flows_using_dataset
    answers: list[list[FlowRef]] = [
        [],
        [],
    ]  # the first look (seen, hidden) comes before the node is there

    async def late(db: AsyncSession, dataset_id: uuid.UUID) -> list[FlowRef]:
        return answers.pop() if answers else await used(db, dataset_id)

    monkeypatch.setattr(catalogue, "flows_using_dataset", late)
    assert (await admin.delete(f"/api/datasets/{orders['id']}")).status_code == 409


async def test_a_rename_reaches_lookups_of_hidden_projects(world: World) -> None:
    ref = world.mine.systems[0]["id"]
    await ok(world.client, "PATCH", f"/systems/{ref}", {"name": "Reference data"})
    rules = await ok(world.admin, "GET", f"/projects/{world.hidden_ids['project_id']}/rules")
    assert rules[0]["rule"].startswith("Reference data.Countries by iso")


async def test_rediscovery_keeps_a_field_that_a_hidden_project_uses(world: World) -> None:
    shared = uuid.UUID(world.shared_field)
    await ok(world.admin, "DELETE", f"/flows/{world.mine_ids['flow_id']}")
    async with SessionFactory() as db:
        token = current_access.set(NOBODY)
        try:
            assert await _mapped_field_ids(db, [shared]) == {shared}
        finally:
            current_access.reset(token)


# --- Import --------------------------------------------------------------------------------


async def _import(client: AsyncClient, system_name: str, **params: str) -> dict:
    r = await client.post(
        "/api/imports/fields",
        params={"create_missing": "true", **params},
        content=csv_file(
            [row(system_name, "people", "id", system_kind="database", dataset_kind="table")]
        ),
    )
    assert r.status_code == 200, r.text
    return r.json()["rows"][0]


async def test_import_puts_new_systems_in_the_chosen_project(world: World) -> None:
    client, project = world.client, world.mine_ids["project_id"]
    refused = await _import(client, "HR")
    assert refused["messages"] == ['Choose the project that the new system "HR" belongs to']
    assert (await _import(client, "HR", project_id=project))["status"] == "new"
    (hr,) = [s for s in await ok(client, "GET", "/systems") if s["name"] == "HR"]
    assert [p["id"] for p in hr["projects"]] == [project]
    assert (await _import(client, "HR"))["status"] == "unchanged"
    assert (await _import(world.admin, "Admin only"))["creates_system"] is True
    r = await client.post(
        "/api/imports/fields",
        params={"project_id": world.hidden_ids["project_id"]},
        content=csv_file([row("HR", "people", "id")]),
    )
    assert r.status_code == 404


async def test_import_says_when_a_hidden_system_has_the_name(world: World) -> None:
    result = await _import(
        world.client, f"{SECRET} system 0", project_id=world.mine_ids["project_id"]
    )
    assert "already exists in a project you can't see" in result["messages"][0]


async def test_import_refuses_rows_for_a_system_that_the_user_only_reads(
    world: World, login_as: LoginAs
) -> None:
    reader = await login_as("editor", all_projects=False)
    await add(world.admin, world.mine_ids["project_id"], reader, "viewer")
    name = (await ok(reader, "GET", f"/systems/{world.mine_ids['system_id']}"))["name"]
    assert (await _import(reader, name))["messages"] == [f'You can only read system "{name}"']


async def test_an_import_job_sees_what_its_starter_sees(world: World) -> None:
    r = await world.client.post(
        "/api/imports/jobs/fields",
        params={"create_missing": "true", "project_id": world.mine_ids["project_id"]},
        content=csv_file(
            [row(f"{SECRET} system 1", "x", "id", system_kind="api", dataset_kind="table")]
        ),
    )
    job = await finish(world.client, r.json())
    assert job["status"] == "done", job
    assert "already exists in a project you can't see" in job["result"]["rows"][0]["messages"][0]


# --- Existing data and samples ---------------------------------------------------------------


async def test_sample_systems_belong_to_the_sample_projects(admin: AsyncClient) -> None:
    await ok(admin, "POST", "/projects/sample-data")
    await ok(admin, "POST", "/projects/sample-data/datamappinggen")
    systems = await ok(admin, "GET", "/systems")
    assert systems and all(s["projects"] for s in systems)


async def test_migration_gives_existing_projects_an_owner_and_systems_a_project(
    admin: AsyncClient, login_as: LoginAs
) -> None:
    owner, gone = await login_as("editor"), await login_as("editor")
    c = await chain(admin, "Old flow")
    reference = await dataset(admin, (await system(admin, "Ref"))["id"], "Countries")
    iso = (await fields(admin, reference["id"], "iso"))["iso"]
    spec = {
        "reference_dataset_id": reference["id"],
        "match_key_field_id": iso,
        "return_field_id": iso,
    }
    body = {"name": "Ref", "transform_type": "lookup", "lookup": spec}
    await ok(admin, "POST", f"/projects/{c.flow['project_id']}/rules", body)
    unused = await system(admin, "Unused")
    kept = await ok(owner, "POST", "/projects", {"name": "Kept"})
    left = await ok(gone, "POST", "/projects", {"name": "Left"})
    await ok(admin, "PATCH", f"/users/{await user_id(gone)}", {"is_active": False})

    before = await _links()
    await _alembic("downgrade", "b3d9f4a07c61")
    await _alembic("upgrade", "head")
    async with engine.connect() as conn:
        rows = await conn.execute(text("SELECT project_id, user_id, role FROM project_member"))
        members = {(str(p), str(u), r) for p, u, r in rows}
    assert members == {
        (kept["id"], await user_id(owner), "owner"),
        (c.flow["project_id"], await user_id(admin), "owner"),
    }
    assert left["id"] not in {m[0] for m in members}
    assert await _links() == before
    assert len(before) == 4
    assert unused["id"] not in {s for s, _ in before}


async def test_migration_corrects_the_project_roles_of_viewer_accounts(
    admin: AsyncClient, login_as: LoginAs
) -> None:
    """BUG-232."""
    editor, viewer = await login_as("editor"), await login_as("viewer")
    for name in ("A", "B"):
        project = await ok(admin, "POST", "/projects", {"name": name})
        await add(admin, project["id"], editor, "editor")
        await add(admin, project["id"], viewer, "viewer")
    await _alembic("downgrade", "d7e5a1b90c42")
    async with engine.begin() as conn:  # as it could be saved before
        await conn.execute(
            text("UPDATE project_member SET role = 'owner' WHERE user_id = :u"),
            {"u": await user_id(viewer)},
        )
    await _alembic("upgrade", "head")
    assert await _roles(admin, viewer) == {"A": "viewer", "B": "viewer"}
    assert await _roles(admin, editor) == {"A": "editor", "B": "editor"}


async def _links() -> set[tuple[str, str]]:
    async with SessionFactory() as db:
        return {
            (str(x.system_id), str(x.project_id)) for x in await db.scalars(select(SystemProject))
        }


async def _alembic(direction: str, revision: str) -> None:
    root = Path(__file__).parent.parent
    cfg = Config(root / "alembic.ini")
    cfg.set_main_option("script_location", str(root / "alembic"))
    await engine.dispose()  # no open connection may hold a lock on the tables
    await asyncio.to_thread(getattr(command, direction), cfg, revision)
