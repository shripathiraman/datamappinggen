"""US-402 Transformation type and rule (API side)."""

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import update

from src.database import SessionFactory
from src.mappings.models import Mapping
from tests.mapping_fixtures import Chain, chain, concat, save


def _row(target: str, sources: list[str], kind: str | None = None, **extra: object) -> dict:
    row: dict = {"target_field_id": target, "source_field_ids": sources, **extra}
    if kind is not None:
        row["transform_type"] = kind
    return {"rows": [row]}


async def _put(client: AsyncClient, c: Chain, body: dict, hop: int = 1) -> Response:
    return await client.put(f"{c.hop(hop)}/mappings", json=body)


async def test_every_type_can_be_saved_with_its_rule(admin: AsyncClient) -> None:
    """AC1 (API side): direct, concat, lookup, constant and expression all save and read back."""
    c = await chain(admin)
    api, db = c.fields[1], c.fields[2]
    hop = await save(
        admin,
        c.hop(1),
        {
            db["email"]: {"source_field_ids": [api["order.email"]], "transform_type": "direct"},
            db["full_name"]: concat(api["order.name"], api["order.email"], rule="name || ' '"),
            db["amount"]: {
                "source_field_ids": [api["order.amount"]],
                "transform_type": "lookup",
                "rule": "  ref.currency_rates on code  ",
            },
            db["status"]: {"source_field_ids": [], "transform_type": "constant", "rule": "'NEW'"},
        },
    )
    got = {m["target_field_id"]: (m["transform_type"], m["rule"]) for m in hop["mappings"]}
    assert got == {
        db["email"]: ("direct", None),
        db["full_name"]: ("concat", "name || ' '"),
        db["amount"]: ("lookup", "ref.currency_rates on code"),  # trimmed
        db["status"]: ("constant", "'NEW'"),
    }
    # Expression is the fifth type; it may also read no source (a generated value).
    hop = await save(
        admin,
        c.hop(1),
        {db["status"]: {"source_field_ids": [], "transform_type": "expression", "rule": "now()"}},
    )
    status = next(m for m in hop["mappings"] if m["target_field_id"] == db["status"])
    assert (status["transform_type"], status["rule"], status["source_field_ids"]) == (
        "expression",
        "now()",
        [],
    )


@pytest.mark.parametrize("kind", ["concat", "lookup", "constant", "expression"])
@pytest.mark.parametrize("rule", [None, "", "   "])
async def test_rule_is_required_unless_direct(
    admin: AsyncClient, kind: str, rule: str | None
) -> None:
    """AC2: an empty rule fails with a message naming the field and the type."""
    c = await chain(admin)
    api, db = c.fields[1], c.fields[2]
    sources = [] if kind == "constant" else [api["order.name"]]
    r = await _put(admin, c, _row(db["full_name"], sources, kind, rule=rule))
    assert r.status_code == 422, r.text
    article = "an" if kind == "expression" else "a"
    assert r.json()["detail"] == f"full_name: {article} {kind} mapping needs a rule."
    assert (await admin.get(c.hop(1))).json()["mappings"] == []


async def test_direct_with_several_sources_says_use_concat_or_expression(
    admin: AsyncClient,
) -> None:
    """AC3: also when the type is left out (a new row is direct) or kept from the mapping."""
    c = await chain(admin)
    api, db = c.fields[1], c.fields[2]
    two = [api["order.name"], api["order.email"]]
    for body in (_row(db["full_name"], two, "direct"), _row(db["full_name"], two)):
        r = await _put(admin, c, body)
        assert r.status_code == 422, r.text
        assert "use concat or expression" in r.json()["detail"]

    # An existing direct mapping that gains a second source is refused the same way.
    await save(admin, c.hop(1), {db["full_name"]: [api["order.name"]]})
    r = await _put(admin, c, _row(db["full_name"], two))
    assert r.status_code == 422 and "use concat or expression" in r.json()["detail"]
    # Switching the type in the same save is the way out.
    r = await _put(admin, c, _row(db["full_name"], two, "expression", rule="a || b"))
    assert r.status_code == 200, r.text


async def test_constant_takes_no_sources(admin: AsyncClient) -> None:
    """AC4: zero sources are allowed for a constant (and any source is refused)."""
    c = await chain(admin)
    api, db = c.fields[1], c.fields[2]
    hop = await save(
        admin,
        c.hop(1),
        {db["status"]: {"source_field_ids": [], "transform_type": "constant", "rule": "'NEW'"}},
    )
    assert [m["source_field_ids"] for m in hop["mappings"]] == [[]]

    r = await _put(admin, c, _row(db["status"], [api["order.name"]], "constant", rule="'NEW'"))
    assert r.status_code == 422
    assert r.json()["detail"] == "status: a constant mapping takes no source fields."


async def test_concat_and_lookup_need_a_source(admin: AsyncClient) -> None:
    c = await chain(admin)
    db = c.fields[2]
    for kind in ("concat", "lookup"):
        r = await _put(admin, c, _row(db["full_name"], [], kind, rule="x"))
        assert r.status_code == 422
        assert r.json()["detail"] == f"full_name: a {kind} mapping needs at least one source field."


async def test_left_out_type_and_rule_are_kept_and_direct_with_no_source_unmaps(
    admin: AsyncClient,
) -> None:
    """Grid edits that only send sources (picks, pastes) keep the row's type and rule; a
    constant keeps living with no sources; setting a row to direct with none removes it."""
    c = await chain(admin)
    api, db = c.fields[1], c.fields[2]
    await save(admin, c.hop(1), {db["full_name"]: concat(api["order.name"], api["order.email"])})
    hop = await save(admin, c.hop(1), {db["full_name"]: [api["order.email"], api["order.name"]]})
    m = hop["mappings"][0]
    assert (m["transform_type"], m["rule"]) == ("concat", "Join with a space")

    # A rule on a direct mapping is an optional note; null or blank clears it.
    hop = await save(
        admin,
        c.hop(1),
        {
            db["full_name"]: {
                "source_field_ids": [api["order.name"]],
                "transform_type": "direct",
                "rule": "trim",
            }
        },
    )
    assert hop["mappings"][0]["rule"] == "trim"
    hop = await save(
        admin, c.hop(1), {db["full_name"]: {"source_field_ids": [api["order.name"]], "rule": " "}}
    )
    assert hop["mappings"][0]["rule"] is None

    await save(
        admin,
        c.hop(1),
        {db["status"]: {"source_field_ids": [], "transform_type": "constant", "rule": "'NEW'"}},
    )
    hop = await save(admin, c.hop(1), {db["status"]: []})  # type kept: still a constant
    assert db["status"] in {m["target_field_id"] for m in hop["mappings"]}
    hop = await save(
        admin, c.hop(1), {db["status"]: {"source_field_ids": [], "transform_type": "direct"}}
    )
    assert db["status"] not in {m["target_field_id"] for m in hop["mappings"]}


async def test_one_bad_row_fails_the_whole_save_and_names_the_count(admin: AsyncClient) -> None:
    c = await chain(admin)
    api, db = c.fields[1], c.fields[2]
    body = {
        "rows": [
            {"target_field_id": db["email"], "source_field_ids": [api["order.email"]]},
            {
                "target_field_id": db["full_name"],
                "source_field_ids": [api["order.name"], api["order.email"]],
            },
            {"target_field_id": db["status"], "source_field_ids": [], "transform_type": "lookup"},
        ]
    }
    r = await _put(admin, c, body)
    assert r.status_code == 422
    assert r.json()["detail"].startswith("full_name: a direct mapping takes one source field")
    assert r.json()["detail"].endswith("(and 1 more row).")
    assert (await admin.get(c.hop(1))).json()["mappings"] == []


async def test_unknown_type_and_overlong_rule_are_refused(admin: AsyncClient) -> None:
    c = await chain(admin)
    api, db = c.fields[1], c.fields[2]
    r = await _put(admin, c, _row(db["email"], [api["order.email"]], "split"))
    assert r.status_code == 422
    r = await _put(admin, c, _row(db["email"], [api["order.email"]], "expression", rule="x" * 4001))
    assert r.status_code == 422


async def test_legacy_multi_source_direct_rows_load_and_must_be_fixed_on_next_edit(
    admin: AsyncClient,
) -> None:
    """Mappings saved before US-402 could be direct with several sources. They are left as
    they are (we can't tell concat from expression), still load, and any save of that row
    must pick a type that fits."""
    c = await chain(admin)
    api, db = c.fields[1], c.fields[2]
    hop = await save(
        admin, c.hop(1), {db["full_name"]: concat(api["order.name"], api["order.email"])}
    )
    async with SessionFactory() as session:
        await session.execute(
            update(Mapping)
            .where(Mapping.id == hop["mappings"][0]["id"])
            .values(transform_type="direct", rule=None)
        )
        await session.commit()

    hop = (await admin.get(c.hop(1))).json()
    assert hop["mappings"][0]["transform_type"] == "direct"
    assert len(hop["mappings"][0]["source_field_ids"]) == 2

    # Saving another row of the hop doesn't trip over it.
    await save(admin, c.hop(1), {db["email"]: [api["order.email"]]})
    # Re-saving that row as it is does.
    r = await _put(admin, c, _row(db["full_name"], [api["order.name"], api["order.email"]]))
    assert r.status_code == 422 and "use concat or expression" in r.json()["detail"]


async def test_emptying_a_concat_or_lookup_with_no_type_sent_unmaps(admin: AsyncClient) -> None:
    """Review fix: as before US-402 (and as the grid does), an empty source list with no type
    sent removes a concat or lookup mapping instead of failing with 422."""
    c = await chain(admin)
    api, db = c.fields[1], c.fields[2]
    for kind in ("concat", "lookup"):
        await save(
            admin,
            c.hop(1),
            {
                db["full_name"]: {
                    "source_field_ids": [api["order.name"]],
                    "transform_type": kind,
                    "rule": "x",
                }
            },
        )
        hop = await save(admin, c.hop(1), {db["full_name"]: []})
        assert hop["mappings"] == []
