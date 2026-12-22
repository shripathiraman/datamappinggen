"""US-2205: global search inside mapping rules, notes, open questions and hop notes."""

import pytest
from httpx import AsyncClient

from tests.conftest import LoginAs
from tests.mapping_fixtures import Chain, chain, save


async def _hits(client: AsyncClient, q: str, **params: object) -> dict:
    r = await client.get("/api/search", params={"q": q, **params})
    assert r.status_code == 200, r.text
    return r.json()["mappings"]


async def _question(client: AsyncClient, url: str, text: str) -> dict:
    r = await client.post(url, json={"text": text})
    assert r.status_code == 201, r.text
    return r.json()


@pytest.fixture
async def flow(admin: AsyncClient) -> Chain:
    """`fxrate` in every searchable text of the second hop, once each."""
    c = await chain(admin)
    _, api, db = c.fields
    hop = await save(
        admin,
        c.hop(1),
        {
            db["amount"]: {
                "source_field_ids": [api["order.amount"]],
                "transform_type": "lookup",
                "rule": "Multiply by the\nFXRATE of the order day",
                "note": "fxrate comes from the ECB",
            }
        },
    )
    await _question(admin, f"/api/mappings/{hop['mappings'][0]['id']}/questions", "Which fxrate?")
    await _question(admin, f"{c.hop(1)}/questions", "Is fxrate loaded first?")
    r = await admin.patch(
        f"{c.hop(1)}/notes", json={"filter": "fxrate > 0", "join": "JOIN fxrate f"}
    )
    assert r.status_code == 200, r.text
    return c


async def test_every_mapping_text_is_found(admin: AsyncClient, flow: Chain) -> None:
    """AC1/AC2: hop texts first, then the row's; each says where it is."""
    result = await _hits(admin, "fxRate")
    assert result["truncated"] is False
    assert [(h["kind"], h["target_path"], h["snippet"]) for h in result["items"]] == [
        ("filter", None, "fxrate > 0"),
        ("join", None, "JOIN fxrate f"),
        ("question", None, "Is fxrate loaded first?"),
        ("note", "amount", "fxrate comes from the ECB"),
        ("question", "amount", "Which fxrate?"),
        ("rule", "amount", "Multiply by the FXRATE of the order day"),
    ]
    for hit in result["items"]:
        assert (hit["flow_id"], hit["flow_name"]) == (flow.flow["id"], "Checkout")
        assert hit["project_name"].startswith("Retail")
        assert (hit["source_node_id"], hit["target_node_id"]) == (flow.nodes[1], flow.nodes[2])
        assert (hit["source_name"], hit["target_name"]) == ("POST /orders", "orders")
        assert (hit["mapping_id"] is None) == (hit["target_path"] is None)


async def test_resolved_questions_are_left_out(admin: AsyncClient, flow: Chain) -> None:
    questions = (await admin.get("/api/questions")).json()["questions"]
    for q in questions:
        r = await admin.patch(f"/api/questions/{q['id']}", json={"status": "closed"})
        assert r.status_code == 200, r.text
    kinds = [h["kind"] for h in (await _hits(admin, "fxrate"))["items"]]
    assert kinds == ["filter", "join", "note", "rule"]


async def test_limit_wildcards_and_viewer(
    admin: AsyncClient, flow: Chain, login_as: LoginAs
) -> None:
    """AC4."""
    result = await _hits(await login_as("viewer"), "fxrate", limit=2)
    assert len(result["items"]) == 2 and result["truncated"] is True
    assert (await _hits(admin, "fx_ate"))["items"] == []


async def test_long_text_is_cut_around_the_match(admin: AsyncClient, flow: Chain) -> None:
    text = "a" * 100 + " needle " + "b" * 100
    await admin.patch(f"{flow.hop(1)}/notes", json={"filter": text})
    snippet = (await _hits(admin, "NEEDLE"))["items"][0]["snippet"]
    assert snippet == "…" + "a" * 59 + " needle " + "b" * 59 + "…"
