"""US-2101 Questions are their own records (API side)."""

import uuid

from httpx import AsyncClient
from sqlalchemy import text

from src.database import engine
from tests.conftest import LoginAs
from tests.mapping_fixtures import chain, map_both_hops, save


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


async def test_questions_on_flow_hop_field_and_dataset(
    admin: AsyncClient, login_as: LoginAs
) -> None:
    """US-2102 AC1 & AC2: questions attach to flow, hop, field, or dataset; field and dataset
    questions appear in every flow that uses them."""
    c1 = await chain(admin, name="Flow One")
    c2 = await chain(admin, name="Flow Two")
    # Link c1's API dataset into c2's node 1 so both flows share c1's API dataset & fields.
    shared_ds = c1.datasets[1]
    shared_field_id = c1.fields[1]["order.email"]
    r = await admin.patch(f"/api/nodes/{c2.nodes[1]}", json={"dataset_id": shared_ds["id"]})
    assert r.status_code == 200, r.text

    # Unrelated flow (does NOT use shared_ds)
    c3 = await chain(admin, name="Flow Three")

    # 1. Flow-level question on c1
    r = await admin.post(
        f"/api/flows/{c1.flow['id']}/questions",
        json={"text": "Is this flow real-time or batch?"},
    )
    assert r.status_code == 201, r.text
    q_flow = r.json()
    assert q_flow["target_type"] == "flow"
    assert q_flow["flow_id"] == c1.flow["id"]

    # 2. Hop-level question on c1 hop 0
    r = await admin.post(
        f"{c1.hop(0)}/questions",
        json={"text": "Filter out soft-deleted records on this hop?"},
    )
    assert r.status_code == 201, r.text
    q_hop = r.json()
    assert q_hop["target_type"] == "hop"
    assert q_hop["source_node_id"] == c1.nodes[0]
    assert q_hop["target_node_id"] == c1.nodes[1]

    # 3. Dataset-level question on shared_ds
    r = await admin.post(
        f"/api/datasets/{shared_ds['id']}/questions",
        json={"text": "Who owns the shared Orders API contract?"},
    )
    assert r.status_code == 201, r.text
    q_ds = r.json()
    assert q_ds["target_type"] == "dataset"
    assert q_ds["dataset_id"] == shared_ds["id"]

    # 4. Field-level question on shared_field_id
    r = await admin.post(
        f"/api/fields/{shared_field_id}/questions",
        json={"text": "Can order.email contain uppercase letters?"},
    )
    assert r.status_code == 201, r.text
    q_field = r.json()
    assert q_field["target_type"] == "field"
    assert q_field["field_id"] == shared_field_id

    # Listing by target returns each target's own questions
    assert len((await admin.get(f"/api/flows/{c1.flow['id']}/questions")).json()) == 1
    assert len((await admin.get(f"{c1.hop(0)}/questions")).json()) == 1
    assert len((await admin.get(f"/api/datasets/{shared_ds['id']}/questions")).json()) == 1
    assert len((await admin.get(f"/api/fields/{shared_field_id}/questions")).json()) == 1

    # c1 sees all 4 open questions (hop, flow, field, dataset)
    oq1 = (await admin.get(f"/api/flows/{c1.flow['id']}/open-questions")).json()
    assert {q["question_id"] for q in oq1} == {q_flow["id"], q_hop["id"], q_ds["id"], q_field["id"]}

    # c2 ALSO sees the shared field & dataset questions (and NOT c1's flow/hop questions)
    oq2 = (await admin.get(f"/api/flows/{c2.flow['id']}/open-questions")).json()
    assert {q["question_id"] for q in oq2} == {q_ds["id"], q_field["id"]}

    # c3 does NOT use shared_ds, so it sees none of them
    oq3 = (await admin.get(f"/api/flows/{c3.flow['id']}/open-questions")).json()
    assert oq3 == []

    # Closing the shared dataset question removes it from both flows while keeping history
    r = await admin.patch(
        f"/api/questions/{q_ds['id']}",
        json={"answer": "Checkout platform team.", "status": "closed"},
    )
    assert r.status_code == 200
    oq2_after = (await admin.get(f"/api/flows/{c2.flow['id']}/open-questions")).json()
    assert {q["question_id"] for q in oq2_after} == {q_field["id"]}
    ds_history = (await admin.get(f"/api/datasets/{shared_ds['id']}/questions")).json()
    assert len(ds_history) == 1
    assert ds_history[0]["status"] == "closed"

    # Viewer can read, cannot create
    viewer = await login_as("viewer")
    assert (await viewer.get(f"/api/datasets/{shared_ds['id']}/questions")).status_code == 200
    assert (
        await viewer.post(f"/api/datasets/{shared_ds['id']}/questions", json={"text": "No"})
    ).status_code == 403
    assert (
        await viewer.post(f"/api/fields/{shared_field_id}/questions", json={"text": "No"})
    ).status_code == 403
    assert (
        await viewer.post(f"/api/flows/{c1.flow['id']}/questions", json={"text": "No"})
    ).status_code == 403
    assert (await viewer.post(f"{c1.hop(0)}/questions", json={"text": "No"})).status_code == 403


async def test_question_owner_due_date_and_overdue(admin: AsyncClient, login_as: LoginAs) -> None:
    """US-2103 AC1 & AC2: owner is a user or free text; days_open and overdue are computed."""
    from datetime import UTC, datetime, timedelta

    c = await chain(admin)
    yesterday = (datetime.now(UTC).date() - timedelta(days=1)).isoformat()
    next_week = (datetime.now(UTC).date() + timedelta(days=7)).isoformat()

    # Owner options endpoint is readable by any logged-in user (including viewer)
    owners_r = await admin.get("/api/questions/owners")
    assert owners_r.status_code == 200, owners_r.text
    owners = owners_r.json()
    assert len(owners) >= 1
    admin_id = owners[0]["id"]

    # Create with free-text owner and past due date => overdue=True
    r = await admin.post(
        f"/api/flows/{c.flow['id']}/questions",
        json={
            "text": "Confirm SLA with platform team",
            "owner_text": "  Platform Team  ",
            "due_date": yesterday,
        },
    )
    assert r.status_code == 201, r.text
    q = r.json()
    assert q["owner_user"] is None
    assert q["owner_text"] == "Platform Team"
    assert q["due_date"] == yesterday
    assert q["days_open"] >= 0
    assert q["overdue"] is True

    # Flow open-questions includes owner/due/overdue
    oq = (await admin.get(f"/api/flows/{c.flow['id']}/open-questions")).json()
    assert len(oq) == 1
    assert oq[0]["owner_text"] == "Platform Team"
    assert oq[0]["due_date"] == yesterday
    assert oq[0]["overdue"] is True

    # Switch to user owner and future due date => clears owner_text, overdue=False
    r = await admin.patch(
        f"/api/questions/{q['id']}",
        json={"owner_user_id": admin_id, "due_date": next_week},
    )
    assert r.status_code == 200, r.text
    updated = r.json()
    assert updated["owner_user"]["id"] == admin_id
    assert updated["owner_text"] is None
    assert updated["due_date"] == next_week
    assert updated["overdue"] is False

    # Closing an overdue question clears overdue
    r = await admin.patch(f"/api/questions/{q['id']}", json={"due_date": yesterday})
    assert r.status_code == 200 and r.json()["overdue"] is True
    r = await admin.patch(f"/api/questions/{q['id']}", json={"status": "closed"})
    assert r.status_code == 200 and r.json()["overdue"] is False

    # Unknown owner user returns 422
    r = await admin.post(
        f"/api/flows/{c.flow['id']}/questions",
        json={"text": "Who owns this?", "owner_user_id": str(uuid.uuid4())},
    )
    assert r.status_code == 422

    # Viewer can read owner options
    viewer = await login_as("viewer")
    assert (await viewer.get("/api/questions/owners")).status_code == 200


async def test_only_people_who_can_answer_can_own_a_question(
    admin: AsyncClient, login_as: LoginAs
) -> None:
    """BUG-234: Editors and Owners of its project, Editors with all projects, and admins."""

    async def person(role: str, member: str | None = None, **kwargs: bool) -> tuple[str, str]:
        me = (await (await login_as(role, **kwargs)).get("/api/auth/me")).json()
        if member:
            url = f"/api/projects/{c.flow['project_id']}/members/{me['id']}"
            assert (await admin.put(url, json={"role": member})).is_success
        return me["username"], me["id"]

    c = await chain(admin)
    editor = await person("editor", "editor", all_projects=False)
    owner = await person("editor", "owner", all_projects=False)
    anywhere = await person("editor", all_projects=True)
    outsider = await person("editor", all_projects=False)
    reader = await person("editor", "viewer", all_projects=False)
    viewer = await person("viewer", "viewer", all_projects=False)
    all_viewer = await person("viewer", all_projects=True)
    me = (await admin.get("/api/auth/me")).json()
    can = {editor, owner, anywhere, ("admin", me["id"])}

    field_id = c.fields[2]["status"]
    row = f"/api/flows/{c.flow['id']}/hops/{c.nodes[1]}/{c.nodes[2]}/targets/{field_id}"
    about = [
        (row, "mapping", None),
        (c.hop(0), "flow", c.flow["id"]),
        (f"/api/flows/{c.flow['id']}", "flow", c.flow["id"]),
        (f"/api/fields/{field_id}", "field", field_id),
        (f"/api/datasets/{c.datasets[0]['id']}", "dataset", c.datasets[0]["id"]),
    ]
    for url, kind, id_ in about:
        for _, nobody in (outsider, reader, viewer, all_viewer, ("", str(uuid.uuid4()))):
            r = await admin.post(f"{url}/questions", json={"text": "Who?", "owner_user_id": nobody})
            assert r.status_code == 422, (url, r.text)
            assert "can't answer the question" in r.json()["detail"]
        # Nothing is saved, not even the row that a question on an unmapped field needs.
        assert (await admin.get("/api/questions")).json()["questions"] == []
        assert (await admin.get(c.hop(1))).json()["mappings"] == []

        r = await admin.post(f"{url}/questions", json={"text": "Who?", "owner_user_id": editor[1]})
        assert r.status_code == 201, r.text
        q = r.json()
        assert (q["owner_user"]["username"], q["owner_can_answer"]) == (editor[0], True)
        params = {f"{kind}_id": id_ or q["mapping_id"]}
        people = (await admin.get("/api/questions/owners", params=params)).json()
        assert {(p["username"], p["id"]) for p in people} == can, kind
        r = await admin.patch(f"/api/questions/{q['id']}", json={"owner_user_id": outsider[1]})
        assert r.status_code == 422
        async with engine.begin() as conn:
            await conn.execute(text("TRUNCATE question, mapping CASCADE"))


async def test_an_owner_who_can_no_longer_answer_stays(
    admin: AsyncClient, login_as: LoginAs
) -> None:
    """BUG-234: the question says so, and its other details can still be saved."""
    c = await chain(admin)
    me = (await (await login_as("editor", all_projects=False)).get("/api/auth/me")).json()
    member = f"/api/projects/{c.flow['project_id']}/members/{me['id']}"
    assert (await admin.put(member, json={"role": "editor"})).is_success
    r = await admin.post(
        f"/api/flows/{c.flow['id']}/questions", json={"text": "Who?", "owner_user_id": me["id"]}
    )
    url = f"/api/questions/{r.json()['id']}"
    assert (await admin.delete(member)).is_success

    listed = (await admin.get("/api/questions")).json()["questions"][0]
    assert (listed["owner_user"]["id"], listed["owner_can_answer"]) == (me["id"], False)
    for patch in ({"due_date": "2030-01-01"}, {"owner_user_id": me["id"], "answer": "Yes"}):
        r = await admin.patch(url, json=patch)
        assert r.status_code == 200, r.text
        assert (r.json()["owner_user"]["id"], r.json()["owner_can_answer"]) == (me["id"], False)
    r = await admin.patch(url, json={"owner_text": "Data team"})
    assert (r.json()["owner_user"], r.json()["owner_can_answer"]) == (None, True)
    # Once replaced, they can't be picked again.
    assert (await admin.patch(url, json={"owner_user_id": me["id"]})).status_code == 422


async def test_list_all_questions_filters_and_permissions(
    admin: AsyncClient, login_as: LoginAs
) -> None:
    """US-2105 AC1 & AC2: global /api/questions filters by project, flow, system, owner and
    status; viewers can read questions."""
    c1 = await chain(admin, name="Flow Alpha")
    c2 = await chain(admin, name="Flow Beta")

    # Flow question on c1 with free-text owner
    q1 = (
        await admin.post(
            f"/api/flows/{c1.flow['id']}/questions",
            json={"text": "Alpha flow question", "owner_text": "Data Team"},
        )
    ).json()

    # Field question on c2's API dataset, unassigned, then closed
    q2 = (
        await admin.post(
            f"/api/fields/{c2.fields[1]['order.email']}/questions",
            json={"text": "Beta email question"},
        )
    ).json()
    await admin.patch(f"/api/questions/{q2['id']}", json={"status": "closed"})

    # All questions
    all_q = (await admin.get("/api/questions")).json()["questions"]
    assert {q["id"] for q in all_q} >= {q1["id"], q2["id"]}

    # Filter by status
    open_q = (await admin.get("/api/questions", params={"status": "open"})).json()["questions"]
    assert q1["id"] in {q["id"] for q in open_q}
    assert q2["id"] not in {q["id"] for q in open_q}

    closed_q = (await admin.get("/api/questions", params={"status": "closed"})).json()["questions"]
    assert q2["id"] in {q["id"] for q in closed_q}

    # Filter by project & flow
    by_proj = (
        await admin.get("/api/questions", params={"project_id": c1.flow["project_id"]})
    ).json()["questions"]
    assert {q["id"] for q in by_proj} == {q1["id"]}

    by_flow = (await admin.get("/api/questions", params={"flow_id": c2.flow["id"]})).json()[
        "questions"
    ]
    assert {q["id"] for q in by_flow} == {q2["id"]}

    # Filter by system
    by_sys = (await admin.get("/api/questions", params={"system_id": c2.systems[1]["id"]})).json()[
        "questions"
    ]
    assert {q["id"] for q in by_sys} == {q2["id"]}

    # Filter by owner text and unassigned
    by_owner = (await admin.get("/api/questions", params={"owner": "data team"})).json()[
        "questions"
    ]
    assert {q["id"] for q in by_owner} == {q1["id"]}

    unassigned = (await admin.get("/api/questions", params={"owner": "unassigned"})).json()[
        "questions"
    ]
    assert q2["id"] in {q["id"] for q in unassigned}
    assert q1["id"] not in {q["id"] for q in unassigned}

    # Viewer can read global questions list
    viewer = await login_as("viewer")
    r = await viewer.get("/api/questions")
    assert r.status_code == 200
    assert {q["id"] for q in r.json()["questions"]} >= {q1["id"], q2["id"]}
    assert r.json()["truncated"] is False


async def test_open_questions_block_completeness(admin: AsyncClient) -> None:
    """US-2104 AC1: a mapping row (including not_needed) with an Open question does not count
    as mapped or not_needed in hop and flow completeness until resolved."""
    c = await chain(admin)
    ui, api, _ = c.fields
    hop = await save(
        admin,
        c.hop(0),
        {
            api["order.email"]: [ui["customer.email"]],
            api["order.name"]: {"transform_type": "not_needed", "rule": "Set by API"},
        },
    )
    email_mapping = _row(hop, api["order.email"])
    name_mapping = _row(hop, api["order.name"])
    assert email_mapping is not None and name_mapping is not None

    flow = (await admin.get(f"/api/flows/{c.flow['id']}")).json()
    assert flow["hops"][0]["mapped"] == 1
    assert flow["hops"][0]["not_needed"] == 1

    # Opening a question on the mapped row drops mapped to 0
    q1 = (
        await admin.post(
            f"/api/mappings/{email_mapping['id']}/questions",
            json={"text": "Confirm trimming rule"},
        )
    ).json()
    flow = (await admin.get(f"/api/flows/{c.flow['id']}")).json()
    assert flow["hops"][0]["mapped"] == 0
    assert flow["hops"][0]["not_needed"] == 1

    # Opening a question on the not_needed row drops not_needed to 0
    q2 = (
        await admin.post(
            f"/api/mappings/{name_mapping['id']}/questions",
            json={"text": "Is this really not needed?"},
        )
    ).json()
    flow = (await admin.get(f"/api/flows/{c.flow['id']}")).json()
    assert flow["hops"][0]["mapped"] == 0
    assert flow["hops"][0]["not_needed"] == 0
    assert flow["hops"][0]["percent"] == 0

    # Resolving both restores completeness
    assert (
        await admin.patch(f"/api/questions/{q1['id']}", json={"status": "answered", "answer": "OK"})
    ).status_code == 200
    assert (
        await admin.patch(f"/api/questions/{q2['id']}", json={"status": "closed"})
    ).status_code == 200
    flow = (await admin.get(f"/api/flows/{c.flow['id']}")).json()
    assert flow["hops"][0]["mapped"] == 1
    assert flow["hops"][0]["not_needed"] == 1


async def test_ask_on_an_unmapped_target_creates_the_row(admin: AsyncClient) -> None:
    """Review 2026-12-21: a question can be asked on a target with no mapping yet; the row is
    created as an unmapped placeholder and does not count as mapped."""
    c = await chain(admin)
    db = c.fields[2]
    url = f"{c.hop(1)}/targets/{db['status']}/questions"
    r = await admin.post(url, json={"text": "Which enum?"})
    assert r.status_code == 201, r.text
    row = _row((await admin.get(c.hop(1))).json(), db["status"])
    assert row is not None
    assert (row["mapped"], row["open_question"], row["note"]) == (False, True, None)
    assert r.json()["mapping_id"] == row["id"]

    # A second question reuses the same row.
    r = await admin.post(url, json={"text": "Who owns it?"})
    assert r.status_code == 201 and r.json()["mapping_id"] == row["id"]

    # A field that is not on the hop's target side is refused, and nothing is created.
    api = c.fields[1]
    bad = await admin.post(
        f"{c.hop(1)}/targets/{api['order.email']}/questions", json={"text": "Wrong side"}
    )
    assert bad.status_code == 422, bad.text


async def test_hop_save_flag_keeps_an_unmapped_row_and_asks_once(admin: AsyncClient) -> None:
    """Review 2026-12-21: open_question=true on a hop save is no longer silently dropped."""
    c = await chain(admin)
    db = c.fields[2]
    for _ in range(2):
        r = await admin.put(
            f"{c.hop(1)}/mappings",
            json={"rows": [{"target_field_id": db["status"], "open_question": True}]},
        )
        assert r.status_code == 200, r.text
    row = _row((await admin.get(c.hop(1))).json(), db["status"])
    assert row is not None and row["mapped"] is False
    questions = (await admin.get(f"/api/mappings/{row['id']}/questions")).json()
    assert [q["text"] for q in questions] == ["Open question"]


async def test_saving_other_fields_keeps_who_answered(
    admin: AsyncClient, login_as: LoginAs
) -> None:
    """Review 2026-12-21: the drawer sends the whole form; an unchanged answer is not
    re-stamped, and reopening an unanswered question clears answered_by."""
    c = await chain(admin)
    q = (
        await admin.post(f"/api/flows/{c.flow['id']}/questions", json={"text": "Who signs off?"})
    ).json()
    answered = (
        await admin.patch(
            f"/api/questions/{q['id']}", json={"answer": "Finance", "status": "answered"}
        )
    ).json()
    editor = await login_as("editor")
    r = await editor.patch(
        f"/api/questions/{q['id']}",
        json={"answer": "Finance", "status": "answered", "due_date": "2030-01-01"},
    )
    assert r.status_code == 200, r.text
    assert r.json()["answered_by"] == answered["answered_by"]
    assert r.json()["answered_at"] == answered["answered_at"]

    q2 = (await admin.post(f"/api/flows/{c.flow['id']}/questions", json={"text": "Parked?"})).json()
    closed = (await admin.patch(f"/api/questions/{q2['id']}", json={"status": "closed"})).json()
    assert closed["answered_at"] is not None
    reopened = (await admin.patch(f"/api/questions/{q2['id']}", json={"status": "open"})).json()
    assert (reopened["answered_by"], reopened["answered_at"]) == (None, None)


async def test_list_all_questions_is_capped(admin: AsyncClient, monkeypatch) -> None:
    """Review 2026-12-21: /questions returns at most the limit and says when it cut the list."""
    from src.questions import router

    c = await chain(admin)
    for i in range(3):
        await admin.post(f"/api/flows/{c.flow['id']}/questions", json={"text": f"Q{i}"})
    original = router.service.list_all_questions

    async def capped(db, **kw):
        return await original(db, **kw, limit=2)

    monkeypatch.setattr(router.service, "list_all_questions", capped)
    body = (await admin.get("/api/questions", params={"flow_id": c.flow["id"]})).json()
    assert len(body["questions"]) == 2 and body["truncated"] is True


async def test_home_completeness_matches_the_flow_page(admin: AsyncClient) -> None:
    """Review 2026-12-21: an open question keeps a row out of the Home page's % as well."""
    c = await chain(admin)
    await map_both_hops(admin, c)
    row = _row((await admin.get(c.hop(1))).json(), c.fields[2]["email"])
    assert row is not None
    await admin.post(f"/api/mappings/{row['id']}/questions", json={"text": "Lowercase?"})
    flow = (await admin.get(f"/api/flows/{c.flow['id']}")).json()
    ws = (await admin.get("/api/workspace")).json()
    recent = next(f for f in ws["recent_flows"] if f["id"] == c.flow["id"])
    assert recent["mapped"] == sum(h["mapped"] for h in flow["hops"])


async def test_in_progress_and_deferred_stay_unresolved(admin: AsyncClient) -> None:
    """2026-12-21 decision: In progress and Deferred block completeness like Open, and the
    unresolved filter returns all three."""
    c = await chain(admin)
    await map_both_hops(admin, c)
    before = (await admin.get(f"/api/flows/{c.flow['id']}")).json()["hops"][1]["mapped"]
    row = _row((await admin.get(c.hop(1))).json(), c.fields[2]["email"])
    assert row is not None
    q = (
        await admin.post(f"/api/mappings/{row['id']}/questions", json={"text": "Lowercase?"})
    ).json()
    for status in ("in_progress", "deferred"):
        r = await admin.patch(f"/api/questions/{q['id']}", json={"status": status})
        assert r.status_code == 200 and r.json()["answered_at"] is None, r.text
        hops = (await admin.get(f"/api/flows/{c.flow['id']}")).json()["hops"]
        assert hops[1]["mapped"] == before - 1
        listed = (
            await admin.get(
                "/api/questions", params={"flow_id": c.flow["id"], "unresolved": "true"}
            )
        ).json()["questions"]
        assert [x["status"] for x in listed] == [status]
    await admin.patch(f"/api/questions/{q['id']}", json={"status": "closed"})
    hops = (await admin.get(f"/api/flows/{c.flow['id']}")).json()["hops"]
    assert hops[1]["mapped"] == before
    listed = (
        await admin.get("/api/questions", params={"flow_id": c.flow["id"], "unresolved": "true"})
    ).json()["questions"]
    assert listed == []
