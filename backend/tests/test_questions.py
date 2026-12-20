"""US-2101 Questions are their own records (API side)."""

import uuid

from httpx import AsyncClient

from tests.conftest import LoginAs
from tests.mapping_fixtures import chain, save


def _row(hop: dict, target_field_id: str) -> dict | None:
    return next((m for m in hop["mappings"] if m["target_field_id"] == target_field_id), None)


async def test_create_answer_close_keeps_question_history(admin: AsyncClient) -> None:
    """US-2101 AC1 & AC2: question stores text, asked_by, asked_at, status and answer;
    closing keeps it as history and updates derived open_question flag."""
    c = await chain(admin)
    ui, api, _ = c.fields
    hop = await save(admin, c.hop(0), {api["order.email"]: [ui["customer.email"]]})
    mapping = _row(hop, api["order.email"])
    assert mapping is not None
    mapping_id = mapping["id"]

    # Create an open question
    r = await admin.post(
        f"/api/mappings/{mapping_id}/questions",
        json={"text": "  Should email be lowercased?  "},
    )
    assert r.status_code == 201, r.text
    q = r.json()
    assert q["mapping_id"] == mapping_id
    assert q["text"] == "Should email be lowercased?"
    assert q["status"] == "open"
    assert q["answer"] is None
    assert q["asked_by"] is not None
    assert q["asked_at"] is not None

    # Derived flag & counts on the hop response
    hop = (await admin.get(c.hop(0))).json()
    row = _row(hop, api["order.email"])
    assert row is not None
    assert row["open_question"] is True
    assert row["open_question_count"] == 1
    assert row["question_count"] == 1

    # Flow open-questions endpoint includes the real question
    oq = (await admin.get(f"/api/flows/{c.flow['id']}/open-questions")).json()
    assert len(oq) == 1
    assert oq[0]["question_id"] == q["id"]
    assert oq[0]["text"] == "Should email be lowercased?"
    assert oq[0]["status"] == "open"

    # Answer and close it
    r = await admin.patch(
        f"/api/questions/{q['id']}",
        json={"answer": "Yes, lowercase in API layer.", "status": "closed"},
    )
    assert r.status_code == 200, r.text
    updated = r.json()
    assert updated["status"] == "closed"
    assert updated["answer"] == "Yes, lowercase in API layer."
    assert updated["answered_by"] is not None
    assert updated["answered_at"] is not None

    # Kept as history on the row, no longer open
    listed = (await admin.get(f"/api/mappings/{mapping_id}/questions")).json()
    assert len(listed) == 1
    assert listed[0]["id"] == q["id"]
    assert listed[0]["status"] == "closed"
    assert listed[0]["answer"] == "Yes, lowercase in API layer."

    hop = (await admin.get(c.hop(0))).json()
    row = _row(hop, api["order.email"])
    assert row is not None
    assert row["open_question"] is False
    assert row["open_question_count"] == 0
    assert row["question_count"] == 1

    # Flow open-questions list no longer includes closed question
    oq = (await admin.get(f"/api/flows/{c.flow['id']}/open-questions")).json()
    assert oq == []


async def test_unticking_flag_or_unmapping_never_deletes_question_history(
    admin: AsyncClient,
) -> None:
    """US-2101 AC2 (Option A safety): saving open_question=false or clearing sources
    never deletes open or closed questions."""
    c = await chain(admin)
    ui, api, _ = c.fields
    hop = await save(admin, c.hop(0), {api["order.email"]: [ui["customer.email"]]})
    mapping = _row(hop, api["order.email"])
    assert mapping is not None
    mapping_id = mapping["id"]

    r = await admin.post(
        f"/api/mappings/{mapping_id}/questions",
        json={"text": "Confirm max length"},
    )
    assert r.status_code == 201
    q = r.json()

    # Try un-ticking the legacy flag via hop save
    hop = await save(
        admin,
        c.hop(0),
        {api["order.email"]: {"source_field_ids": [ui["customer.email"]], "open_question": False}},
    )
    row = _row(hop, api["order.email"])
    assert row is not None
    assert row["open_question"] is True
    assert row["open_question_count"] == 1

    # Close the question, then clear the mapping's sources: row stays for history
    r = await admin.patch(f"/api/questions/{q['id']}", json={"status": "wont_fix"})
    assert r.status_code == 200
    hop = await save(admin, c.hop(0), {api["order.email"]: {"source_field_ids": []}})
    row = _row(hop, api["order.email"])
    assert row is not None
    assert row["id"] == mapping_id
    assert row["mapped"] is False
    assert row["open_question"] is False
    assert row["question_count"] == 1


async def test_question_permissions_and_validation(admin: AsyncClient, login_as: LoginAs) -> None:
    c = await chain(admin)
    ui, api, _ = c.fields
    hop = await save(admin, c.hop(0), {api["order.email"]: [ui["customer.email"]]})
    mapping = _row(hop, api["order.email"])
    assert mapping is not None
    mapping_id = mapping["id"]

    # Blank text rejected
    r = await admin.post(f"/api/mappings/{mapping_id}/questions", json={"text": "   "})
    assert r.status_code == 422

    # Missing IDs return 404
    assert (await admin.get(f"/api/mappings/{uuid.uuid4()}/questions")).status_code == 404
    assert (
        await admin.patch(f"/api/questions/{uuid.uuid4()}", json={"status": "closed"})
    ).status_code == 404

    # Create one question as admin
    q = (
        await admin.post(f"/api/mappings/{mapping_id}/questions", json={"text": "Nullable?"})
    ).json()

    # Viewer can read, cannot create or update
    viewer = await login_as("viewer")
    assert (await viewer.get(f"/api/mappings/{mapping_id}/questions")).status_code == 200
    assert (
        await viewer.post(f"/api/mappings/{mapping_id}/questions", json={"text": "No"})
    ).status_code == 403
    assert (
        await viewer.patch(f"/api/questions/{q['id']}", json={"status": "closed"})
    ).status_code == 403
