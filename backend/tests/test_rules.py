"""US-1701: reusable transformation rules of a project."""

import asyncio
import io
import uuid

import pytest
from httpx import AsyncClient, Response
from openpyxl import load_workbook
from sqlalchemy import select

from src.database import SessionFactory
from src.mappings.models import Mapping
from src.mappings.schemas import HopSave, MappingRow
from src.mappings.service import write_hop
from src.rules.models import MappingRule
from tests.conftest import LoginAs
from tests.mapping_fixtures import Chain, chain, save
from tests.test_flow_clone import clone, hop
from tests.test_mapping_import import upload

FULL_NAME = {"name": "Full name", "transform_type": "concat", "rule": "first + ' ' + last"}


async def add_rule(client: AsyncClient, project_id: str, **changes: str) -> dict:
    r = await client.post(f"/api/projects/{project_id}/rules", json={**FULL_NAME, **changes})
    assert r.status_code == 201, r.text
    return r.json()


async def linked(client: AsyncClient) -> tuple[Chain, dict, dict]:
    """A flow whose ``full_name`` uses a reusable concat; returns (flow, rule, its mapping)."""
    c = await chain(client)
    rule = await add_rule(client, c.flow["project_id"])
    api, db = c.fields[1], c.fields[2]
    got = await save(
        client,
        c.hop(1),
        {db["full_name"]: {"source_field_ids": [api["order.name"]], "rule_id": rule["id"]}},
    )
    return c, rule, got["mappings"][0]


async def put_full_name(client: AsyncClient, c: Chain, **row: object) -> Response:
    body = {"rows": [{"target_field_id": c.fields[2]["full_name"], **row}]}
    return await client.put(f"{c.hop(1)}/mappings", json=body)


async def mapping_of(client: AsyncClient, c: Chain) -> dict:
    return (await client.get(c.hop(1))).json()["mappings"][0]


async def test_create_edit_and_list(admin: AsyncClient) -> None:
    """AC1: named rules of three types, sorted by name; names are unique ignoring case."""
    project = (await chain(admin)).flow["project_id"]
    url = f"/api/projects/{project}/rules"
    rule = await add_rule(admin, project, name="  Full name ", rule=" a + b ")
    assert (rule["name"], rule["rule"], rule["mapping_count"]) == ("Full name", "a + b", 0)
    await add_rule(admin, project, name="created by", transform_type="constant", rule="'ETL'")
    await add_rule(admin, project, name="Amount", transform_type="expression", rule="x * 100")
    names = [r["name"] for r in (await admin.get(url)).json()]
    assert names == ["Amount", "created by", "Full name"]

    r = await admin.post(url, json={**FULL_NAME, "name": "FULL NAME"})
    assert r.status_code == 409
    for bad in ({"transform_type": "direct"}, {"name": " "}, {"rule": " "}, {"rule": "x" * 4001}):
        assert (await admin.post(url, json={**FULL_NAME, **bad})).status_code == 422

    r = await admin.patch(f"/api/rules/{rule['id']}", json={"name": "Name", "rule": "b + a"})
    assert r.status_code == 200, r.text
    assert (r.json()["name"], r.json()["rule"]) == ("Name", "b + a")
    r = await admin.patch(f"/api/rules/{rule['id']}", json={"name": "AMOUNT", "rule": "b"})
    assert r.status_code == 409


async def test_unknown_project_or_rule_is_404(admin: AsyncClient) -> None:
    nowhere = uuid.uuid4()
    for method, path, body in (
        ("GET", f"projects/{nowhere}/rules", None),
        ("POST", f"projects/{nowhere}/rules", FULL_NAME),
        ("PATCH", f"rules/{nowhere}", {"name": "a", "rule": "b"}),
        ("DELETE", f"rules/{nowhere}", None),
    ):
        r = await admin.request(method, f"/api/{path}", json=body)
        assert r.status_code == 404, path


async def test_viewer_reads_but_cannot_write(admin: AsyncClient, login_as: LoginAs) -> None:
    c, rule, _ = await linked(admin)
    viewer = await login_as("viewer")
    url = f"/api/projects/{c.flow['project_id']}/rules"
    assert [r["id"] for r in (await viewer.get(url)).json()] == [rule["id"]]
    assert (await viewer.post(url, json=FULL_NAME)).status_code == 403
    assert (await viewer.delete(f"/api/rules/{rule['id']}")).status_code == 403


async def test_row_takes_the_rules_type_and_text(admin: AsyncClient) -> None:
    """AC2/AC3/AC5: linking sets type and text, whatever else the row sends."""
    c, rule, mapping = await linked(admin)
    assert mapping["reusable_rule"] == {
        "id": rule["id"],
        "name": "Full name",
        "sensitive": False,
    }
    assert (mapping["transform_type"], mapping["rule"]) == ("concat", rule["rule"])
    r = await put_full_name(
        admin, c, rule_id=rule["id"], transform_type="constant", rule="something else"
    )
    assert r.status_code == 200, r.text
    assert r.json()["mappings"][0]["rule"] == rule["rule"]
    rules = (await admin.get(f"/api/projects/{c.flow['project_id']}/rules")).json()
    assert rules[0]["mapping_count"] == 1


async def test_rules_stay_in_their_project(admin: AsyncClient) -> None:
    """AC4: another project neither lists the rule nor can link it."""
    _, rule, _ = await linked(admin)
    other = await chain(admin)
    assert (await admin.get(f"/api/projects/{other.flow['project_id']}/rules")).json() == []
    r = await put_full_name(
        admin, other, source_field_ids=[other.fields[1]["order.name"]], rule_id=rule["id"]
    )
    assert r.status_code == 422
    assert "isn't in this project" in r.json()["detail"]


async def test_editing_a_used_rule_needs_its_count(admin: AsyncClient) -> None:
    """AC6: the affected mappings are listed first; confirming changes them all."""
    c, rule, mapping = await linked(admin)
    url, body = f"/api/rules/{rule['id']}", {"name": "Full name", "rule": "last, first"}
    for params in ({}, {"confirm": 2}):
        r = await admin.patch(url, json=body, params=params)
        assert r.status_code == 409
        detail = r.json()["detail"]
        assert detail["count"] == 1 and "used by 1 mapping." in detail["message"]
        assert [(m["id"], m["target_path"]) for m in detail["mappings"]] == [
            (mapping["id"], "full_name")
        ]
    assert (await mapping_of(admin, c))["rule"] == rule["rule"]
    r = await admin.patch(url, json=body, params={"confirm": 1})
    assert r.status_code == 200, r.text
    assert (await mapping_of(admin, c))["rule"] == "last, first"


async def test_a_used_rule_cannot_be_deleted(admin: AsyncClient) -> None:
    """AC7."""
    c, rule, mapping = await linked(admin)
    r = await admin.delete(f"/api/rules/{rule['id']}")
    assert r.status_code == 409
    assert [m["id"] for m in r.json()["detail"]["mappings"]] == [mapping["id"]]
    assert (await put_full_name(admin, c, rule_id=None)).status_code == 200
    assert (await admin.delete(f"/api/rules/{rule['id']}")).status_code == 204
    assert (await mapping_of(admin, c))["rule"] == rule["rule"]


async def test_linked_text_is_read_only_until_detached(admin: AsyncClient) -> None:
    """AC8. Sources and notes stay editable; type and text aren't."""
    c, rule, _ = await linked(admin)
    sources = [c.fields[1]["order.name"], c.fields[1]["order.email"]]
    r = await put_full_name(admin, c, source_field_ids=sources, note="Check order")
    assert r.status_code == 200, r.text
    assert r.json()["mappings"][0]["reusable_rule"]["id"] == rule["id"]
    for change in ({"rule": "mine"}, {"transform_type": "expression"}):
        r = await put_full_name(admin, c, **change)
        assert r.status_code == 422
        assert "detach it" in r.json()["detail"]

    r = await put_full_name(admin, c, rule_id=None)
    got = r.json()["mappings"][0]
    assert (got["reusable_rule"], got["transform_type"], got["rule"]) == (
        None,
        "concat",
        rule["rule"],
    )
    r = await put_full_name(admin, c, rule="mine")
    assert r.json()["mappings"][0]["rule"] == "mine"


async def test_clearing_a_linked_row_ends_the_link(admin: AsyncClient) -> None:
    """The row survives because of its note, but no longer uses the rule."""
    c, rule, _ = await linked(admin)
    r = await put_full_name(admin, c, source_field_ids=[], note="Ask Ann")
    assert r.status_code == 200, r.text
    got = r.json()["mappings"][0]
    assert (got["mapped"], got["reusable_rule"]) == (False, None)
    assert (await admin.delete(f"/api/rules/{rule['id']}")).status_code == 204


async def test_export_names_the_rule_and_imports_back(admin: AsyncClient) -> None:
    """AC5: name and text in Excel. Importing other text onto the row is refused."""
    c, rule, _ = await linked(admin)
    r = await admin.get(f"/api/flows/{c.flow['id']}/export.xlsx")
    ws = load_workbook(io.BytesIO(r.content)).worksheets[1]
    head, *lines = ws.iter_rows(values_only=True)
    rows = [dict(zip(head, line, strict=True)) for line in lines]
    row = next(r for r in rows if r["target_path"] == "full_name")
    assert (row["reusable_rule"], row["rule"]) == ("Full name", rule["rule"])

    header = "target_path,source_paths,transform_type,rule"
    for text, status in ((rule["rule"], "unchanged"), ("mine", "error")):
        body = f"{header}\nfull_name,order.name,concat,{text}\n".encode()
        r = await upload(admin, c, body, commit=True)
        assert r.json()["rows"][0]["status"] == status, r.text
    assert (await mapping_of(admin, c))["rule"] == rule["rule"]


async def test_clone_keeps_the_link_only_inside_the_project(admin: AsyncClient) -> None:
    c, rule, _ = await linked(admin)
    other = (await admin.post("/api/projects", json={"name": "Other"})).json()
    same = await hop(admin, await clone(admin, c.flow["id"]), 1)
    away = await hop(admin, await clone(admin, c.flow["id"], project_id=other["id"]), 1)
    assert same["mappings"][0]["reusable_rule"]["id"] == rule["id"]
    assert away["mappings"][0]["reusable_rule"] is None
    assert away["mappings"][0]["rule"] == rule["rule"]


async def test_deleting_the_project_deletes_its_used_rules(admin: AsyncClient) -> None:
    c, _, _ = await linked(admin)
    r = await admin.delete(f"/api/projects/{c.flow['project_id']}", params={"confirm": 1})
    assert r.status_code == 204, r.text
    async with SessionFactory() as db:
        assert (await db.scalars(select(MappingRule))).all() == []


async def test_edit_spares_a_row_being_detached(admin: AsyncClient) -> None:
    """A row detached while the edit waits keeps its own text."""
    c, rule, mapping = await linked(admin)
    async with SessionFactory() as db:
        row = await db.get(Mapping, uuid.UUID(mapping["id"]))
        assert row is not None
        row.rule_id, row.rule = None, "mine"
        await db.flush()
        edit = asyncio.create_task(admin.patch(f"/api/rules/{rule['id']}", json={"rule": "new"}))
        await asyncio.sleep(0.3)
        assert not edit.done()
        await db.commit()
    r = await edit
    assert (r.status_code, r.json()["name"], r.json()["rule"]) == (200, "Full name", "new")
    assert (await mapping_of(admin, c))["rule"] == "mine"


@pytest.mark.parametrize("confirm", [None, 1])
async def test_edit_waits_for_a_row_being_linked(admin: AsyncClient, confirm: int | None) -> None:
    """A rule edit can't miss a mapping whose save is still running."""
    c = await chain(admin)
    rule = await add_rule(admin, c.flow["project_id"])

    row = MappingRow(
        target_field_id=uuid.UUID(c.fields[2]["full_name"]),
        source_field_ids=[uuid.UUID(c.fields[1]["order.name"])],
        rule_id=uuid.UUID(rule["id"]),
    )
    async with SessionFactory() as db:
        await write_hop(
            db,
            uuid.UUID(c.flow["id"]),
            uuid.UUID(c.nodes[1]),
            uuid.UUID(c.nodes[2]),
            HopSave(rows=[row]),
        )
        params = {} if confirm is None else {"confirm": confirm}
        edit = asyncio.create_task(
            admin.patch(
                f"/api/rules/{rule['id']}", json={"name": "Full name", "rule": "new"}, params=params
            )
        )
        await asyncio.sleep(0.3)
        assert not edit.done()
        await db.commit()
    assert (await edit).status_code == (409 if confirm is None else 200)
    want = rule["rule"] if confirm is None else "new"
    assert (await mapping_of(admin, c))["rule"] == want
