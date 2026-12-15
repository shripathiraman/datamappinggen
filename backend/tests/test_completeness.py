"""US-403 Completeness and "not needed" (API side)."""

import pytest
from httpx import AsyncClient

from src.projects.flows import completeness
from tests.conftest import LoginAs
from tests.mapping_fixtures import chain, map_both_hops, save


def _not_needed(reason: str | None = "Filled by the target system") -> dict:
    return {"source_field_ids": [], "transform_type": "not_needed", "rule": reason}


def _hops(flow: dict) -> list[tuple[int, int, int | None, int | None]]:
    return [(h["mapped"], h["not_needed"], h["total"], h["percent"]) for h in flow["hops"]]


async def test_not_needed_with_a_reason_counts_as_complete(
    admin: AsyncClient, login_as: LoginAs
) -> None:
    """AC1: a target field marked "not needed" with a reason saves, reads back with its
    reason, and counts towards completeness (but not as a mapping)."""
    c = await chain(admin)
    await map_both_hops(admin, c)  # API→DB: email, full_name, amount mapped; status not
    db = c.fields[2]
    hop = await save(admin, c.hop(1), {db["status"]: _not_needed("  Set by a DB trigger  ")})
    row = next(m for m in hop["mappings"] if m["target_field_id"] == db["status"])
    assert (row["transform_type"], row["rule"], row["source_field_ids"]) == (
        "not_needed",
        "Set by a DB trigger",  # trimmed
        [],
    )
    viewer = await login_as("viewer")
    r = await viewer.get(f"/api/flows/{c.flow['id']}")
    assert r.status_code == 200, r.text
    # UI→API: 2 of 3 mapped; API→DB: 3 mapped + 1 not needed of 4 = 100%.
    assert _hops(r.json()) == [(2, 0, 3, 66), (3, 1, 4, 100)]


@pytest.mark.parametrize("reason", [None, "", "   "])
async def test_not_needed_needs_a_reason(admin: AsyncClient, reason: str | None) -> None:
    c = await chain(admin)
    db = c.fields[2]
    r = await admin.put(
        f"{c.hop(1)}/mappings",
        json={"rows": [{"target_field_id": db["status"], **_not_needed(reason)}]},
    )
    assert r.status_code == 422, r.text
    assert r.json()["detail"] == "status: a field marked not needed needs a reason."
    assert (await admin.get(c.hop(1))).json()["mappings"] == []


async def test_not_needed_takes_no_source_fields(admin: AsyncClient) -> None:
    c = await chain(admin)
    api, db = c.fields[1], c.fields[2]
    body = {**_not_needed(), "source_field_ids": [api["order.name"]]}
    r = await admin.put(
        f"{c.hop(1)}/mappings", json={"rows": [{"target_field_id": db["status"], **body}]}
    )
    assert r.status_code == 422, r.text
    assert r.json()["detail"] == "status: a field marked not needed takes no source fields."


async def test_unmarking_and_remapping(admin: AsyncClient) -> None:
    """A not-needed row goes back to "not mapped" as a direct row with no sources, or turns
    straight into a mapping; the counts follow."""
    c = await chain(admin)
    api, db = c.fields[1], c.fields[2]
    await save(admin, c.hop(1), {db["status"]: _not_needed(), db["email"]: _not_needed()})
    r = await admin.get(f"/api/flows/{c.flow['id']}")
    assert _hops(r.json())[1] == (0, 2, 4, 50)

    await save(
        admin,
        c.hop(1),
        {
            db["status"]: {"source_field_ids": [], "transform_type": "direct", "rule": None},
            db["email"]: {"source_field_ids": [api["order.email"]], "transform_type": "direct"},
        },
    )
    r = await admin.get(f"/api/flows/{c.flow['id']}")
    assert _hops(r.json())[1] == (1, 0, 4, 25)


async def test_parent_fields_marked_not_needed_are_not_counted(admin: AsyncClient) -> None:
    """Same leaf-only rule as mappings: marking the parent `order` changes nothing."""
    c = await chain(admin)
    api = c.fields[1]
    await save(admin, c.hop(0), {api["order"]: _not_needed()})
    r = await admin.get(f"/api/flows/{c.flow['id']}")
    assert _hops(r.json())[0] == (0, 0, 3, 0)


async def test_clone_copies_not_needed(admin: AsyncClient) -> None:
    c = await chain(admin)
    db = c.fields[2]
    await save(admin, c.hop(1), {db["status"]: _not_needed("Legacy column")})
    r = await admin.post(f"/api/flows/{c.flow['id']}/clone", json={"name": "Checkout v2"})
    assert r.status_code == 201, r.text
    copy = r.json()
    assert _hops(copy)[1] == (0, 1, 4, 25)
    n2, n3 = copy["nodes"][1]["id"], copy["nodes"][2]["id"]
    hop = (await admin.get(f"/api/flows/{copy['id']}/hops/{n2}/{n3}")).json()
    assert [(m["transform_type"], m["rule"]) for m in hop["mappings"]] == [
        ("not_needed", "Legacy column")
    ]


async def test_hops_without_fields_have_no_percent(admin: AsyncClient) -> None:
    """Nothing to count: an unlinked target node (total null) or an empty dataset (total 0)."""
    c = await chain(admin)
    r = await admin.patch(f"/api/nodes/{c.nodes[2]}", json={"dataset_id": None})
    assert r.status_code == 200, r.text
    assert _hops(r.json())[1] == (0, 0, None, None)


@pytest.mark.parametrize(
    ("done", "total", "percent"),
    [(0, 0, None), (0, None, None), (0, 3, 0), (2, 3, 66), (199, 200, 99), (3, 3, 100)],
)
def test_percent_rounds_down(done: int, total: int | None, percent: int | None) -> None:
    """AC2: (mapped + not needed) / total; 99.5% shows as 99, never as a false 100."""
    assert completeness(done, total) == percent


async def test_sources_sent_with_no_type_map_a_not_needed_row(admin: AsyncClient) -> None:
    """Review fix: like the grid, sources sent for a "not needed" row with no type make it a
    direct mapping and drop the reason (it used to fail with 422)."""
    c = await chain(admin)
    api, db = c.fields[1], c.fields[2]
    await save(admin, c.hop(1), {db["status"]: _not_needed()})
    hop = await save(admin, c.hop(1), {db["status"]: [api["order.name"]]})
    [m] = hop["mappings"]
    assert (m["transform_type"], m["rule"], m["source_field_ids"]) == (
        "direct",
        None,
        [api["order.name"]],
    )


async def test_multiple_sources_sent_with_no_type_concat_a_not_needed_row(
    admin: AsyncClient,
) -> None:
    """Like the grid, several sources turn a not-needed row into a concat when type is omitted."""
    c = await chain(admin)
    api, db = c.fields[1], c.fields[2]
    await save(admin, c.hop(1), {db["status"]: _not_needed("Filled by the target system")})
    hop = await save(
        admin,
        c.hop(1),
        {
            db["status"]: {
                "source_field_ids": [api["order.name"], api["order.amount"]],
                "rule": "Join with a space",
            }
        },
    )
    [m] = hop["mappings"]
    assert (m["transform_type"], m["rule"], m["source_field_ids"]) == (
        "concat",
        "Join with a space",
        [api["order.name"], api["order.amount"]],
    )
