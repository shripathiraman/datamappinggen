"""US-1702: reusable lookups on a catalogue dataset."""

import asyncio
import io
import uuid
from dataclasses import dataclass

import pytest
from httpx import AsyncClient
from openpyxl import load_workbook
from sqlalchemy import select, update

from src.catalogue.models import Dataset, Field, System
from src.database import SessionFactory
from src.discovery.service import _mapped_field_ids
from src.projects.sample_data import remove_samples, sample_status
from src.rules.models import MappingRule
from tests.mapping_fixtures import Chain, chain, dataset, fields, save, system
from tests.test_flow_clone import clone
from tests.test_rules import mapping_of, put_full_name


@dataclass
class Lookup:
    """A flow whose ``full_name`` uses a reusable lookup on ``<system>.Countries``."""

    c: Chain
    system: dict
    dataset: dict
    fields: dict[str, str]
    rule: dict

    @property
    def spec(self) -> dict:
        return {
            "reference_dataset_id": self.dataset["id"],
            "match_key_field_id": self.fields["iso2"],
            "return_field_id": self.fields["name"],
            "default_value": "Unknown",
        }

    @property
    def text(self) -> str:
        return f"{self.system['name']}.Countries by iso2 → name, else Unknown"


async def lookup(client: AsyncClient) -> Lookup:
    c = await chain(client)
    ref = await system(client, "Ref")
    ds = await dataset(client, ref["id"], "Countries")
    found = Lookup(c, ref, ds, await fields(client, ds["id"], "iso2", "name", "region"), {})
    r = await client.post(
        f"/api/projects/{c.flow['project_id']}/rules",
        json={"name": "Country name", "transform_type": "lookup", "lookup": found.spec},
    )
    assert r.status_code == 201, r.text
    found.rule = r.json()
    row = {"source_field_ids": [c.fields[1]["order.name"]], "rule_id": found.rule["id"]}
    await save(client, c.hop(1), {c.fields[2]["full_name"]: row})
    return found


async def test_create_and_link(admin: AsyncClient) -> None:
    """AC1: the lookup is saved with what it reads, and a mapping takes its text."""
    lk = await lookup(admin)
    assert lk.rule["rule"] == lk.text
    (listed,) = (await admin.get(f"/api/projects/{lk.c.flow['project_id']}/rules")).json()
    got = listed["lookup"]
    assert {k: got[k] for k in lk.spec} == lk.spec
    assert got["reference_dataset"]["name"] == "Countries"
    assert got["reference_dataset"]["system_name"] == lk.system["name"]
    mapping = await mapping_of(admin, lk.c)
    assert (mapping["transform_type"], mapping["rule"]) == ("lookup", lk.text)
    assert mapping["reusable_rule"]["name"] == "Country name"


async def test_invalid_lookups_are_refused(admin: AsyncClient) -> None:
    lk = await lookup(admin)
    url = f"/api/projects/{lk.c.flow['project_id']}/rules"
    base = {"name": "Other", "transform_type": "lookup"}
    elsewhere = lk.c.fields[2]["email"]
    for body in (
        base,
        {**base, "rule": "free text"},
        {**base, "rule": "free text", "lookup": lk.spec},
        {**base, "transform_type": "constant", "rule": "x", "lookup": lk.spec},
        {**base, "transform_type": "constant"},
        {**base, "lookup": {**lk.spec, "return_field_id": elsewhere}},
        {**base, "lookup": {**lk.spec, "match_key_field_id": str(uuid.uuid4())}},
        {**base, "lookup": {**lk.spec, "reference_dataset_id": lk.c.datasets[2]["id"]}},
        {**base, "lookup": {**lk.spec, "default_value": "x" * 256}},
    ):
        r = await admin.post(url, json=body)
        assert r.status_code == 422, body

    constant = {"name": "ETL", "transform_type": "constant", "rule": "'ETL'"}
    constant = (await admin.post(url, json=constant)).json()
    assert constant["lookup"] is None
    r = await admin.patch(f"/api/rules/{constant['id']}", json={"lookup": lk.spec})
    assert r.status_code == 422
    r = await admin.patch(f"/api/rules/{lk.rule['id']}", json={"rule": "mine"})
    assert r.status_code == 422


async def test_editing_a_used_lookup_needs_a_confirm(admin: AsyncClient) -> None:
    lk = await lookup(admin)
    url = f"/api/rules/{lk.rule['id']}"
    spec = {**lk.spec, "return_field_id": lk.fields["region"], "default_value": " "}
    r = await admin.patch(url, json={"lookup": spec})
    assert r.status_code == 409
    assert [m["target_path"] for m in r.json()["detail"]["mappings"]] == ["full_name"]
    r = await admin.patch(url, json={"lookup": spec}, params={"confirm": 1})
    assert r.status_code == 200, r.text
    assert r.json()["lookup"]["default_value"] is None
    want = f"{lk.system['name']}.Countries by iso2 → region"
    assert (await mapping_of(admin, lk.c))["rule"] == r.json()["rule"] == want


@pytest.mark.parametrize("subject", ["dataset", "iso2", "name"])
async def test_impact_and_used_in_list_the_lookups_flows(admin: AsyncClient, subject: str) -> None:
    """AC2: from the reference dataset, its match key or its return field."""
    lk = await lookup(admin)
    copy = await clone(admin, lk.c.flow["id"])
    read = ["iso2", "name"] if subject == "dataset" else [subject]
    path = (
        f"datasets/{lk.dataset['id']}" if subject == "dataset" else f"fields/{lk.fields[subject]}"
    )

    report = (await admin.get(f"/api/{path}/impact")).json()
    assert (report["flow_count"], report["mapping_count"]) == (2, 2)
    assert {(r["flow_id"], r["field_path"], r["side"]) for r in report["rows"]} == {
        (flow, field, "lookup") for flow in (lk.c.flow["id"], copy["id"]) for field in read
    }
    assert report["rows"][0]["source_paths"] == ["order.name"]
    assert (await admin.get(f"/api/{path}/impact.xlsx")).status_code == 200

    usage = (await admin.get(f"/api/{path}/usage")).json()["usages"]
    assert len(usage) == 2 * len(read)
    assert {u["side"] for u in usage} == {"lookup"}
    assert (await admin.get(f"/api/fields/{lk.fields['region']}/impact")).json()["rows"] == []


async def test_impact_goes_on_through_a_lookup(admin: AsyncClient) -> None:
    """A change that reaches a field which a lookup reads also reaches the lookup's mappings."""
    lk = await lookup(admin)
    feed = await dataset(admin, lk.system["id"], "Feed")
    code = (await fields(admin, feed["id"], "code"))["code"]
    r = await admin.post(
        f"/api/projects/{lk.c.flow['project_id']}/connections",
        json={
            "source_dataset_id": feed["id"],
            "target_dataset_id": lk.dataset["id"],
            "mappings": [{"source_field_id": code, "target_field_id": lk.fields["iso2"]}],
        },
    )
    assert r.status_code == 201, r.text
    rows = (await admin.get(f"/api/fields/{code}/impact")).json()["rows"]
    assert [(r["target_path"], r["side"], r["step"]) for r in rows] == [
        ("iso2", "source", 1),
        ("full_name", "lookup", 2),
    ]


async def test_a_field_a_lookup_reads_cannot_be_deleted(admin: AsyncClient) -> None:
    """Also while no mapping uses the lookup."""
    lk = await lookup(admin)
    url = f"/api/fields/{lk.fields['iso2']}"
    await put_full_name(admin, lk.c, rule_id=None)
    r = await admin.delete(url)
    assert r.status_code == 409
    assert "read by 1 reusable lookup." in r.json()["detail"]["message"]
    (blocker,) = r.json()["detail"]["lookups"]
    assert blocker["id"] == lk.rule["id"]
    assert blocker["name"].endswith("\u203a Country name")
    assert (await admin.delete(f"/api/fields/{lk.fields['region']}")).status_code == 204
    assert (await admin.delete(f"/api/rules/{lk.rule['id']}")).status_code == 204
    assert (await admin.delete(url)).status_code == 204


async def test_a_lookup_saved_during_the_delete_blocks_it(admin: AsyncClient) -> None:
    lk = await lookup(admin)
    region = uuid.UUID(lk.fields["region"])
    async with SessionFactory() as db:
        db.add(
            MappingRule(
                project_id=uuid.UUID(lk.c.flow["project_id"]),
                name="Region",
                transform_type="lookup",
                rule="x",
                reference_dataset_id=uuid.UUID(lk.dataset["id"]),
                match_key_field_id=region,
                return_field_id=region,
            )
        )
        await db.flush()
        delete = asyncio.create_task(admin.delete(f"/api/fields/{region}"))
        await asyncio.sleep(0.3)
        assert not delete.done()
        await db.commit()
    r = await delete
    assert r.status_code == 409
    assert "lookups" in r.json()["detail"]


async def test_renames_reach_the_lookup_and_its_mappings(admin: AsyncClient) -> None:
    lk = await lookup(admin)
    name = f"Reference {uuid.uuid4().hex[:4]}"
    for path, new, want in (
        (f"fields/{lk.fields['iso2']}", "code", f"{lk.system['name']}.Countries by code → name"),
        (f"datasets/{lk.dataset['id']}", "Lands", f"{lk.system['name']}.Lands by code → name"),
        (f"systems/{lk.system['id']}", name, f"{name}.Lands by code → name"),
        (f"fields/{lk.fields['region']}", "area", f"{name}.Lands by code → name"),
    ):
        r = await admin.patch(f"/api/{path}", json={"name": new})
        assert r.status_code == 200, r.text
        assert (await mapping_of(admin, lk.c))["rule"] == f"{want}, else Unknown"
    (listed,) = (await admin.get(f"/api/projects/{lk.c.flow['project_id']}/rules")).json()
    assert listed["rule"] == f"{name}.Lands by code → name, else Unknown"


async def test_a_new_lookup_waits_for_a_rename(admin: AsyncClient) -> None:
    lk = await lookup(admin)
    async with SessionFactory() as db:
        field = await db.get(Field, uuid.UUID(lk.fields["iso2"]))
        assert field is not None
        field.name = field.path = "code"
        await db.flush()
        create = asyncio.create_task(
            admin.post(
                f"/api/projects/{lk.c.flow['project_id']}/rules",
                json={"name": "Second", "transform_type": "lookup", "lookup": lk.spec},
            )
        )
        await asyncio.sleep(0.3)
        assert not create.done()
        await db.commit()
    assert " by code → name" in (await create).json()["rule"]


async def test_rediscovery_and_sample_removal_keep_what_a_lookup_reads(admin: AsyncClient) -> None:
    lk = await lookup(admin)
    ids = {name: uuid.UUID(i) for name, i in lk.fields.items()}
    async with SessionFactory() as db:
        assert await _mapped_field_ids(db, list(ids.values())) == {ids["iso2"], ids["name"]}
        for model, where in (
            (System, System.id == uuid.UUID(lk.system["id"])),
            (Dataset, Dataset.id == uuid.UUID(lk.dataset["id"])),
            (Field, Field.dataset_id == uuid.UUID(lk.dataset["id"])),
        ):
            await db.execute(update(model).where(where).values(is_sample=True))
        await db.commit()
        assert (await sample_status(db))["loaded"] is True
        await remove_samples(db)
        assert (await sample_status(db))["loaded"] is False
    left = (await admin.get(f"/api/datasets/{lk.dataset['id']}/fields")).json()
    assert {f["path"] for f in left} == {"iso2", "name"}


async def test_a_rename_waits_for_a_mapping_being_saved(admin: AsyncClient) -> None:
    """The save holds the rule and then needs the field: the rename must not hold the field."""
    lk = await lookup(admin)
    field = uuid.UUID(lk.fields["iso2"])
    async with SessionFactory() as db:
        rule = select(MappingRule.id).where(MappingRule.id == uuid.UUID(lk.rule["id"]))
        await db.execute(rule.with_for_update(read=True))
        rename = asyncio.create_task(admin.patch(f"/api/fields/{field}", json={"name": "code"}))
        await asyncio.sleep(0.3)
        assert not rename.done()
        key_share = select(Field.id).where(Field.id == field)
        await db.execute(key_share.with_for_update(read=True, key_share=True, nowait=True))
        await db.commit()
    assert (await rename).status_code == 200


async def test_a_missing_or_sensitive_lookup_field_shows_on_the_mapping(admin: AsyncClient) -> None:
    lk = await lookup(admin)
    assert (await mapping_of(admin, lk.c))["reusable_rule"]["sensitive"] is False
    async with SessionFactory() as db:
        name = await db.get(Field, uuid.UUID(lk.fields["name"]))
        assert name is not None
        name.sensitive = name.missing_in_source = True
        await db.commit()
    mapping = await mapping_of(admin, lk.c)
    assert mapping["reusable_rule"]["sensitive"] is True
    assert "Lookup field 'name' is missing in source" in [w["message"] for w in mapping["warnings"]]

    r = await admin.get(f"/api/flows/{lk.c.flow['id']}/export.xlsx")
    head, *lines = load_workbook(io.BytesIO(r.content)).worksheets[1].iter_rows(values_only=True)
    rows = [dict(zip(head, line, strict=True)) for line in lines]
    assert {r["target_path"] for r in rows if r["sensitive"] == "yes"} == {"full_name"}


async def test_a_lookup_too_long_for_a_mapping_is_refused(admin: AsyncClient) -> None:
    lk = await lookup(admin)
    long = await fields(admin, lk.dataset["id"], "a" * 128 + (".b" + "b" * 127) * 14)
    ids = sorted(long.items(), key=lambda f: len(f[0]))
    key, ret = ids[-1][1], ids[-2][1]
    spec = {
        **lk.spec,
        "match_key_field_id": key,
        "return_field_id": ret,
        "default_value": "x" * 255,
    }
    body = {"name": "Long", "transform_type": "lookup", "lookup": spec}
    r = await admin.post(f"/api/projects/{lk.c.flow['project_id']}/rules", json=body)
    assert r.status_code == 422
    assert "4,000 characters" in r.json()["detail"]
