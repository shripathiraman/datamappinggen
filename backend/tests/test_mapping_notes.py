"""US-405/US-2101/US-2107/US-2108: notes and question records on mappings (API side)."""

from httpx import AsyncClient

from tests.conftest import LoginAs
from tests.mapping_fixtures import chain, concat, map_both_hops, save


def _row(hop: dict, target_field_id: str) -> dict | None:
    return next((m for m in hop["mappings"] if m["target_field_id"] == target_field_id), None)


def _mapped_counts(flow: dict) -> list[int]:
    return [h["mapped"] for h in flow["hops"]]


async def _open(client: AsyncClient, flow_id: str) -> list[dict]:
    r = await client.get(f"/api/flows/{flow_id}/open-questions")
    assert r.status_code == 200, r.text
    return r.json()


async def _ask(client: AsyncClient, mapping_id: str, text: str) -> dict:
    r = await client.post(f"/api/mappings/{mapping_id}/questions", json={"text": text})
    assert r.status_code == 201, r.text
    return r.json()


async def test_note_and_flag_on_a_mapping_read_back_and_are_kept(admin: AsyncClient) -> None:
    """A note (trimmed) saves on a mapped row; open_question is derived from question records."""
    c = await chain(admin)
    ui, api, _ = c.fields
    hop = await save(
        admin,
        c.hop(0),
        {
            api["order.email"]: {
                "source_field_ids": [ui["customer.email"]],
                "note": "  Confirm lower-casing with the API team  ",
            }
        },
    )
    row = _row(hop, api["order.email"])
    assert row is not None
    await _ask(admin, row["id"], "Confirm lower-casing with the API team")

    hop = (await admin.get(c.hop(0))).json()
    row = _row(hop, api["order.email"])
    assert row is not None
    assert (row["note"], row["open_question"], row["mapped"]) == (
        "Confirm lower-casing with the API team",
        True,
        True,
    )

    # Sources and type changed, note left out: both note and open question kept.
    hop = await save(
        admin,
        c.hop(0),
        {api["order.email"]: concat(ui["customer.email"], ui["customer.name"])},
    )
    row = _row(hop, api["order.email"])
    assert row is not None
    assert (row["transform_type"], row["note"], row["open_question"]) == (
        "concat",
        "Confirm lower-casing with the API team",
        True,
    )

    # Blank note clears note; open question stays until explicitly closed.
    hop = await save(
        admin,
        c.hop(0),
        {
            api["order.email"]: {
                "source_field_ids": [ui["customer.email"], ui["customer.name"]],
                "note": "   ",
            }
        },
    )
    row = _row(hop, api["order.email"])
    assert row is not None
    assert (row["note"], row["open_question"]) == (None, True)


async def test_open_question_on_an_unmapped_field_is_kept_but_not_counted(
    admin: AsyncClient,
) -> None:
    """A target with no source can hold a note and question; it stays unmapped."""
    c = await chain(admin)
    await map_both_hops(admin, c)  # API→DB: email, full_name, amount mapped; status not
    db = c.fields[2]
    before = (await admin.get(f"/api/flows/{c.flow['id']}")).json()

    hop = await save(
        admin,
        c.hop(1),
        {db["status"]: {"source_field_ids": [], "note": "Which enum?"}},
    )
    row = _row(hop, db["status"])
    assert row is not None
    await _ask(admin, row["id"], "Which enum?")

    hop = (await admin.get(c.hop(1))).json()
    row = _row(hop, db["status"])
    assert row is not None
    assert (row["transform_type"], row["source_field_ids"], row["mapped"]) == ("direct", [], False)
    assert row["warnings"] == []

    after = (await admin.get(f"/api/flows/{c.flow['id']}")).json()
    assert _mapped_counts(after) == _mapped_counts(before) == [2, 3]
    assert after["hops"][1]["percent"] == before["hops"][1]["percent"]


async def test_unmapped_row_goes_when_its_note_and_flag_are_cleared(admin: AsyncClient) -> None:
    c = await chain(admin)
    db = c.fields[2]
    hop = await save(admin, c.hop(1), {db["status"]: {"source_field_ids": [], "note": "Ask DBA"}})
    assert _row(hop, db["status"]) is not None

    hop = await save(admin, c.hop(1), {db["status"]: {"source_field_ids": [], "note": None}})
    assert _row(hop, db["status"]) is None


async def test_removing_the_sources_of_a_flagged_mapping_keeps_the_question(
    admin: AsyncClient,
) -> None:
    c = await chain(admin)
    ui, api, _ = c.fields
    hop = await save(admin, c.hop(0), {api["order.email"]: [ui["customer.email"]]})
    row = _row(hop, api["order.email"])
    assert row is not None
    await _ask(admin, row["id"], "Confirm email rule")

    hop = await save(admin, c.hop(0), {api["order.email"]: []})
    row = _row(hop, api["order.email"])
    assert row is not None
    assert (row["source_field_ids"], row["open_question"], row["mapped"]) == ([], True, False)


async def test_open_questions_list_for_the_flow(admin: AsyncClient, login_as: LoginAs) -> None:
    """Open questions show in the flow's list, from every hop, in chain order then target path."""
    c = await chain(admin)
    await map_both_hops(admin, c)
    ui, api, db = c.fields
    hop1 = await save(
        admin,
        c.hop(1),
        {
            db["status"]: {"source_field_ids": [], "note": "Which enum?"},
            db["amount"]: {"source_field_ids": [api["order.amount"]]},
            db["email"]: {"source_field_ids": [api["order.email"]], "note": "Just a note"},
        },
    )
    hop0 = await save(
        admin,
        c.hop(0),
        {api["order.name"]: {"source_field_ids": [ui["customer.name"]]}},
    )
    await _ask(admin, _row(hop0, api["order.name"])["id"], "Name format?")  # type: ignore[index]
    await _ask(admin, _row(hop1, db["amount"])["id"], "Currency?")  # type: ignore[index]
    await _ask(admin, _row(hop1, db["status"])["id"], "Which enum?")  # type: ignore[index]

    viewer = await login_as("viewer")
    items = await _open(viewer, c.flow["id"])
    assert [(i["target_position"], i["target_path"], i["mapped"], i["note"]) for i in items] == [
        (2, "order.name", True, "Name format?"),
        (3, "amount", True, "Currency?"),
        (3, "status", False, "Which enum?"),
    ]
    first = items[0]
    assert (first["source_node_id"], first["target_node_id"]) == (c.nodes[0], c.nodes[1])
    assert first["mapping_id"] == _row(hop0, api["order.name"])["id"]  # type: ignore[index]


async def test_open_questions_of_an_unknown_flow_is_404(admin: AsyncClient) -> None:
    r = await admin.get("/api/flows/00000000-0000-0000-0000-000000000000/open-questions")
    assert r.status_code == 404


async def test_note_longer_than_the_limit_is_refused(admin: AsyncClient) -> None:
    c = await chain(admin)
    db = c.fields[2]
    r = await admin.put(
        f"{c.hop(1)}/mappings",
        json={
            "rows": [{"target_field_id": db["status"], "source_field_ids": [], "note": "x" * 4001}]
        },
    )
    assert r.status_code == 422


async def test_clone_copies_notes_and_open_questions(admin: AsyncClient) -> None:
    """US-2107: cloning a flow copies notes, and starts with no copied review questions."""
    c = await chain(admin)
    db = c.fields[2]
    hop = await save(
        admin,
        c.hop(1),
        {db["status"]: {"source_field_ids": [], "note": "Which enum?"}},
    )
    await _ask(admin, _row(hop, db["status"])["id"], "Which enum?")  # type: ignore[index]

    r = await admin.post(f"/api/flows/{c.flow['id']}/clone", json={})
    assert r.status_code == 201, r.text
    cloned_id = r.json()["id"]
    assert await _open(admin, cloned_id) == []
    cloned = (await admin.get(f"/api/flows/{cloned_id}")).json()
    cloned_hop = (
        await admin.get(
            f"/api/flows/{cloned_id}/hops/{cloned['nodes'][1]['id']}/{cloned['nodes'][2]['id']}"
        )
    ).json()
    assert _row(cloned_hop, db["status"])["note"] == "Which enum?"  # type: ignore[index]


async def test_a_flag_edit_that_leaves_sources_out_keeps_the_saved_sources(
    admin: AsyncClient,
) -> None:
    """A note edit or question sends no sources, so a stale grid can't undo someone else's
    mapping; on a row with no mapping yet a note creates an unmapped row."""
    c = await chain(admin)
    ui, api, _ = c.fields
    hop = await save(admin, c.hop(0), {api["order.name"]: concat(ui["customer.name"], ui["total"])})
    await _ask(admin, _row(hop, api["order.name"])["id"], "Format?")  # type: ignore[index]
    hop = (await admin.get(c.hop(0))).json()
    row = _row(hop, api["order.name"])
    assert row is not None
    assert (row["source_field_ids"], row["transform_type"], row["open_question"]) == (
        [ui["customer.name"], ui["total"]],
        "concat",
        True,
    )

    hop = await save(admin, c.hop(0), {api["order.amount"]: {"note": "Cents or euros?"}})
    row = _row(hop, api["order.amount"])
    assert row is not None
    assert (row["source_field_ids"], row["mapped"], row["note"]) == ([], False, "Cents or euros?")
