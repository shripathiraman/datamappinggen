"""US-503: import one hop's mappings from Excel/CSV (preview, then commit)."""

import csv
import io

from httpx import AsyncClient, Response
from openpyxl import Workbook

from src.imports.mappings import export_rows, split_sources
from src.imports.templates import MAPPINGS
from src.mappings.schemas import HopOut
from tests.conftest import LoginAs
from tests.mapping_fixtures import Chain, chain, concat, save

HEADER = [c.name for c in MAPPINGS.columns]


def csv_file(rows: list[dict[str, str]], header: list[str] = HEADER) -> bytes:
    buf = io.StringIO(newline="")
    w = csv.writer(buf, lineterminator="\r\n")
    w.writerow(header)
    w.writerows([[r.get(c, "") for c in header] for r in rows])
    return buf.getvalue().encode("utf-8-sig")


def xlsx_file(rows: list[list[object]], header: list[str] = HEADER) -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = "Mappings"
    ws.append(header)
    for r in rows:
        ws.append(r)
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


def import_url(c: Chain, i: int = 1, *, commit: bool = False) -> str:
    base = f"/api/imports/flows/{c.flow['id']}/hops/{c.nodes[i]}/{c.nodes[i + 1]}/mappings"
    return base if commit else f"{base}/preview"


async def upload(
    client: AsyncClient,
    c: Chain,
    body: bytes,
    *,
    i: int = 1,
    commit: bool = False,
    create_missing: bool = False,
) -> Response:
    return await client.post(
        import_url(c, i, commit=commit),
        params={"create_missing": str(create_missing).lower()},
        content=body,
        headers={"Content-Type": "application/octet-stream"},
    )


async def hop(client: AsyncClient, c: Chain, i: int = 1) -> dict:
    r = await client.get(c.hop(i))
    assert r.status_code == 200, r.text
    return r.json()


def by_target(h: dict) -> dict[str, dict]:
    paths = {f["id"]: f["path"] for f in h["target_fields"]}
    return {paths[m["target_field_id"]]: m for m in h["mappings"]}


def sources_of(h: dict, m: dict) -> list[str]:
    paths = {f["id"]: f["path"] for f in h["source_fields"]}
    return [paths[s] for s in m["source_field_ids"]]


# --- AC1: rows become mappings against existing fields ------------------------------------


async def test_preview_then_import_creates_mappings_against_existing_fields(
    admin: AsyncClient,
) -> None:
    c = await chain(admin)
    body = csv_file(
        [
            {"source_paths": "order.email", "target_path": "email"},
            {
                "source_paths": "order.name; order.email",
                "target_path": "FULL_NAME",  # orders is a table: matched ignoring case
                "transform_type": "concat",
                "rule": "Name, a space, then email",
            },
            {"target_path": "status", "transform_type": "constant", "rule": "'NEW'"},
            {"target_path": "amount", "transform_type": "not_needed", "rule": "Filled later"},
        ]
    )
    r = await upload(admin, c, body)
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["committed"] is False
    assert [x["status"] for x in out["rows"]] == ["new"] * 4
    assert [x["row"] for x in out["rows"]] == [2, 3, 4, 5]
    assert out["rows"][1]["target_path"] == "full_name"
    assert out["rows"][1]["source_paths"] == ["order.name", "order.email"]
    assert out["counts"] == {"new": 4, "update": 0, "unchanged": 0, "skip": 0, "error": 0}
    assert (await hop(admin, c))["mappings"] == []  # preview saved nothing

    r = await upload(admin, c, body, commit=True)
    assert r.status_code == 200, r.text
    assert r.json()["committed"] is True
    h = await hop(admin, c)
    maps = by_target(h)
    assert set(maps) == {"email", "full_name", "status", "amount"}
    assert sources_of(h, maps["email"]) == ["order.email"]
    assert maps["email"]["transform_type"] == "direct"
    assert sources_of(h, maps["full_name"]) == ["order.name", "order.email"]  # file order kept
    assert maps["full_name"]["rule"] == "Name, a space, then email"
    assert maps["status"]["transform_type"] == "constant"
    assert maps["amount"]["transform_type"] == "not_needed"


async def test_import_updates_leaves_unnamed_targets_and_reports_unchanged(
    admin: AsyncClient,
) -> None:
    c = await chain(admin)
    api, db = c.fields[1], c.fields[2]
    await save(
        admin,
        c.hop(1),
        {db["email"]: [api["order.email"]], db["amount"]: [api["order.amount"]]},
    )
    body = csv_file(
        [
            {"source_paths": "order.email", "target_path": "email"},
            {
                "source_paths": "order.amount",
                "target_path": "full_name",
                "transform_type": "expression",
                "rule": "to_text(amount)",
            },
        ]
    )
    out = (await upload(admin, c, body, commit=True)).json()
    assert [x["status"] for x in out["rows"]] == ["unchanged", "new"]
    maps = by_target(await hop(admin, c))
    assert set(maps) == {"email", "amount", "full_name"}  # amount untouched

    body = csv_file([{"source_paths": "order.name", "target_path": "email"}])
    out = (await upload(admin, c, body, commit=True)).json()
    assert out["rows"][0]["status"] == "update"
    h = await hop(admin, c)
    assert sources_of(h, by_target(h)["email"]) == ["order.name"]


async def test_left_out_columns_keep_saved_values_and_empty_cells_clear(
    admin: AsyncClient,
) -> None:
    c = await chain(admin)
    api, db = c.fields[1], c.fields[2]
    h = await save(
        admin, c.hop(1), {db["full_name"]: concat(api["order.name"], api["order.email"])}
    )
    m_id = by_target(h)["full_name"]["id"]
    await save(admin, c.hop(1), {db["full_name"]: {"note": "From the web form"}})
    assert (
        await admin.post(f"/api/mappings/{m_id}/questions", json={"text": "From the web form"})
    ).status_code == 201
    # Only target + note: sources, type, rule and question are kept; the note is cleared.
    body = csv_file([{"target_path": "full_name"}], header=["target_path", "note"])
    out = (await upload(admin, c, body, commit=True)).json()
    assert out["rows"][0]["status"] == "update", out
    m = by_target(await hop(admin, c))["full_name"]
    assert m["transform_type"] == "concat" and m["rule"] == "Join with a space"
    assert m["note"] is None and m["open_question"] is True
    assert len(m["source_field_ids"]) == 2


async def test_note_only_row_is_a_placeholder_and_empty_row_is_skipped(
    admin: AsyncClient,
) -> None:
    c = await chain(admin)
    api, db = c.fields[1], c.fields[2]
    await save(admin, c.hop(1), {db["amount"]: [api["order.amount"]]})
    body = csv_file(
        [
            {"target_path": "email", "note": "Which email?", "open_question": "yes"},
            {"target_path": "amount"},  # empty: never removes the saved mapping
            {"target_path": "status"},
        ]
    )
    out = (await upload(admin, c, body, commit=True)).json()
    assert [x["status"] for x in out["rows"]] == ["new", "skip", "skip"]
    assert "saved row is kept" in out["rows"][1]["messages"][0]
    maps = by_target(await hop(admin, c))
    assert maps["email"]["mapped"] is False and maps["email"]["open_question"] is True
    assert maps["amount"]["mapped"] is True
    assert "status" not in maps


async def test_rows_break_grid_rules_are_errors_and_the_rest_imports(
    admin: AsyncClient,
) -> None:
    c = await chain(admin)
    body = csv_file(
        [
            {"source_paths": "order.name; order.email", "target_path": "full_name"},
            {"target_path": "status", "transform_type": "constant"},
            {"source_paths": "order.email", "target_path": "email", "transform_type": "magic"},
            {"source_paths": "order.email", "target_path": "email"},
            {"source_paths": "order.amount", "target_path": "email"},
            {"source_paths": "order.amount", "target_path": "amount", "open_question": "maybe"},
            {"source_paths": "order.amount", "target_path": ""},
            {"source_paths": "order.amount", "target_path": "bad path"},
        ]
    )
    out = (await upload(admin, c, body, commit=True)).json()
    statuses = [x["status"] for x in out["rows"]]
    assert statuses == ["error", "error", "error", "new", "error", "error", "error", "error"]
    msgs = [x["messages"] for x in out["rows"]]
    assert "direct mapping takes one source field" in msgs[0][0]
    assert msgs[1] == ["A constant mapping needs a rule"]
    assert msgs[2][0].startswith('transform_type "magic" isn\'t one of')
    assert msgs[4] == ["Row 5 already maps email; keep one of the two rows"]
    assert msgs[5] == ['open_question must be yes or no, not "maybe"']
    assert msgs[6] == ["target_path is required"]
    assert "isn't allowed in a plain name" in msgs[7][0]
    assert set(by_target(await hop(admin, c))) == {"email"}


async def test_excel_file_reads_like_csv(admin: AsyncClient) -> None:
    c = await chain(admin)
    body = xlsx_file([["order.email", "email", "", "", "", False]])
    out = (await upload(admin, c, body, commit=True)).json()
    assert out["rows"][0]["status"] == "new", out
    assert by_target(await hop(admin, c))["email"]["open_question"] is False


async def test_header_and_hop_problems(admin: AsyncClient) -> None:
    c = await chain(admin)
    r = await upload(admin, c, csv_file([], header=["source_paths", "rule"]))
    assert r.status_code == 422
    assert "missing required columns: target_path" in r.text
    r = await upload(admin, c, csv_file([], header=["target_path", "system"]))
    assert r.status_code == 422
    assert 'Unknown columns in the header: "system"' in r.json()["detail"]

    # Not adjacent: node 0 -> node 2.
    url = f"/api/imports/flows/{c.flow['id']}/hops/{c.nodes[0]}/{c.nodes[2]}/mappings/preview"
    r = await admin.post(url, content=csv_file([{"target_path": "email"}]))
    assert r.status_code == 422, r.text

    r = await admin.patch(f"/api/nodes/{c.nodes[2]}", json={"dataset_id": None})
    assert r.status_code == 200, r.text
    r = await upload(admin, c, csv_file([{"target_path": "email"}]))
    assert r.status_code == 422 and "Link a dataset to node 3" in r.text


async def test_viewer_cannot_import(admin: AsyncClient, login_as: LoginAs) -> None:
    c = await chain(admin)
    viewer = await login_as("viewer")
    r = await upload(viewer, c, csv_file([{"target_path": "email"}]))
    assert r.status_code == 403


# --- AC2: unknown fields are errors unless "create missing fields" -------------------------


async def test_unknown_field_is_an_error_row(admin: AsyncClient) -> None:
    c = await chain(admin)
    body = csv_file(
        [
            {"source_paths": "order.missing", "target_path": "email"},
            {"source_paths": "order.email", "target_path": "nickname"},
        ]
    )
    out = (await upload(admin, c, body, commit=True)).json()
    assert [x["status"] for x in out["rows"]] == ["error", "error"]
    assert out["rows"][0]["messages"] == [
        'order.missing isn\'t a field of the source dataset "POST /orders". '
        'Add it in the catalogue, or tick "Create missing fields".'
    ]
    assert 'target dataset "orders"' in out["rows"][1]["messages"][0]
    assert out["fields_created"] == 0
    assert by_target(await hop(admin, c)) == {}


async def test_create_missing_fields_makes_them_and_maps(admin: AsyncClient) -> None:
    c = await chain(admin)
    body = csv_file(
        [
            {
                "source_paths": "order.customer.id; order.email",
                "target_path": "customer_ref",
                "transform_type": "concat",
                "rule": "id-email",
            },
            {"source_paths": "order.customer.id", "target_path": "customer_ref2"},
        ]
    )
    preview = (await upload(admin, c, body, create_missing=True)).json()
    assert [x["status"] for x in preview["rows"]] == ["new", "new"]
    assert preview["rows"][0]["creates_target"] is True
    assert preview["rows"][0]["creates_fields"] == ["order.customer", "order.customer.id"]
    assert preview["rows"][1]["creates_fields"] == []  # row 2 reuses row 1's new field
    assert preview["fields_created"] == 4
    r = await admin.get(f"/api/datasets/{c.datasets[1]['id']}/fields")
    assert "order.customer.id" not in {f["path"] for f in r.json()}  # preview rolled back

    out = (await upload(admin, c, body, commit=True, create_missing=True)).json()
    assert out["counts"]["new"] == 2
    h = await hop(admin, c)
    created = {f["path"]: f for f in h["source_fields"]}
    assert created["order.customer.id"]["data_type"] == "unknown"
    assert created["order.customer"]["data_type"] == "object"
    assert {f["path"]: f for f in h["target_fields"]}["customer_ref"]["data_type"] == "unknown"
    assert sources_of(h, by_target(h)["customer_ref"]) == ["order.customer.id", "order.email"]


async def test_create_missing_refuses_twins_and_leaves_nothing_behind(
    admin: AsyncClient,
) -> None:
    c = await chain(admin)
    body = csv_file(
        [
            # order is an object, so order[] would start a second branch.
            {"source_paths": "order[].x", "target_path": "email"},
            # Error row (constant needs a rule): its new target must not be created.
            {"target_path": "ghost", "transform_type": "constant"},
            # Two new paths in one row that clash with each other.
            {
                "source_paths": "lines.a; lines[].b",
                "target_path": "status",
                "transform_type": "concat",
                "rule": "r",
            },
        ]
    )
    out = (await upload(admin, c, body, commit=True, create_missing=True)).json()
    assert [x["status"] for x in out["rows"]] == ["error", "error", "error"], out
    assert "order already exists" in out["rows"][0]["messages"][0]
    assert "can't both be created" in out["rows"][2]["messages"][0]
    assert out["fields_created"] == 0
    r = await admin.get(f"/api/datasets/{c.datasets[2]['id']}/fields")
    assert "ghost" not in {f["path"] for f in r.json()}
    r = await admin.get(f"/api/datasets/{c.datasets[1]['id']}/fields")
    assert not {"lines", "lines[]"} & {f["path"] for f in r.json()}


# --- AC3: an exported hop imports back unchanged ------------------------------------------


async def test_export_then_import_round_trip(admin: AsyncClient) -> None:
    c = await chain(admin)
    api = c.fields[1]
    # A source name with a ; and a space in it: quoted in the path, not a separator.
    r = await admin.post(
        f"/api/datasets/{c.datasets[1]['id']}/fields",
        json={"path": 'order."ref; legacy"', "data_type": "string"},
    )
    assert r.status_code == 201, r.text
    odd = r.json()["id"]
    db = c.fields[2]
    await save(
        admin,
        c.hop(1),
        {
            db["email"]: [api["order.email"]],
            db["full_name"]: concat(odd, api["order.name"], rule="ref; then name"),
            db["status"]: {"transform_type": "constant", "rule": "'NEW'", "note": "Always"},
            db["amount"]: {"transform_type": "not_needed", "rule": "Not stored"},
        },
    )
    await save(admin, c.hop(1), {db["email"]: {"note": "Check case", "open_question": True}})
    original = HopOut.model_validate(await hop(admin, c))
    body = csv_file(export_rows(original))

    # Into the same hop: nothing changes and nothing is restamped.
    out = (await upload(admin, c, body, commit=True)).json()
    assert {x["status"] for x in out["rows"]} == {"unchanged"}, out
    assert (await hop(admin, c))["mappings"] == original.model_dump(mode="json")["mappings"]

    # Into an empty flow over the same datasets: the same mappings come out.
    r = await admin.post(
        f"/api/projects/{c.flow['project_id']}/flows", json={"name": "Copy", "scenario": 1}
    )
    assert r.status_code == 201, r.text
    copy = r.json()
    for node, ds in zip(copy["nodes"], c.datasets, strict=True):
        r = await admin.patch(f"/api/nodes/{node['id']}", json={"dataset_id": ds["id"]})
        assert r.status_code == 200, r.text
    c2 = Chain(flow=copy, nodes=[n["id"] for n in copy["nodes"]], systems=[], datasets=[])
    out = (await upload(admin, c2, body, commit=True)).json()
    assert out["counts"]["error"] == 0, out

    def shape(h: dict) -> list[tuple]:
        return sorted(
            (
                m["target_field_id"],
                tuple(m["source_field_ids"]),
                m["transform_type"],
                m["rule"],
                m["note"],
                m["open_question"],
            )
            for m in h["mappings"]
        )

    assert shape(await hop(admin, c2)) == shape(original.model_dump(mode="json"))


def test_split_sources_respects_quotes() -> None:
    assert split_sources('a; "x;y".b ;c;') == ["a", '"x;y".b', "c"]
    assert split_sources('"say \\"hi;\\"" ; b') == ['"say \\"hi;\\""', "b"]
    assert split_sources("") == []


async def test_new_paths_sharing_a_new_parent_are_created_once(admin: AsyncClient) -> None:
    c = await chain(admin)
    body = csv_file(
        [
            {
                "source_paths": "lines.a; lines.b",
                "target_path": "full_name",
                "transform_type": "concat",
                "rule": "a then b",
            }
        ]
    )
    out = (await upload(admin, c, body, commit=True, create_missing=True)).json()
    assert out["rows"][0]["status"] == "new", out
    assert out["rows"][0]["creates_fields"] == ["lines", "lines.a", "lines.b"]
    assert out["fields_created"] == 3


async def test_skipped_row_does_not_block_a_later_row_for_its_target(
    admin: AsyncClient,
) -> None:
    c = await chain(admin)
    body = csv_file(
        [{"target_path": "email"}, {"source_paths": "order.email", "target_path": "email"}]
    )
    out = (await upload(admin, c, body, commit=True)).json()
    assert [x["status"] for x in out["rows"]] == ["skip", "new"], out


async def test_import_creates_questions_and_never_deletes_history(admin: AsyncClient) -> None:
    """US-2106: importing open_question=yes creates an Open question record (deduped if identical
    open question already exists); re-importing no/blank never deletes or closes questions."""
    c = await chain(admin)
    rows = [
        {
            "source_paths": "order.email",
            "target_path": "email",
            "note": "Check lowercasing rule",
            "open_question": "yes",
        },
        {
            "source_paths": "order.name",
            "target_path": "full_name",
            "note": "",
            "open_question": "yes",
        },
    ]
    r = await upload(admin, c, csv_file(rows), commit=True)
    assert r.status_code == 200, r.text

    hop = (await admin.get(c.hop(1))).json()
    by_target = {m["target_field_id"]: m for m in hop["mappings"]}
    email_m = by_target[c.fields[2]["email"]]
    name_m = by_target[c.fields[2]["full_name"]]

    q_email = (await admin.get(f"/api/mappings/{email_m['id']}/questions")).json()
    assert len(q_email) == 1
    assert q_email[0]["status"] == "open"
    assert q_email[0]["text"] == "Check lowercasing rule"

    q_name = (await admin.get(f"/api/mappings/{name_m['id']}/questions")).json()
    assert len(q_name) == 1
    assert q_name[0]["status"] == "open"
    assert q_name[0]["text"] == "Open question (imported)"

    # Re-importing the exact same row with open_question=yes does NOT duplicate the open question
    r = await upload(admin, c, csv_file(rows), commit=True)
    assert r.status_code == 200, r.text
    assert len((await admin.get(f"/api/mappings/{email_m['id']}/questions")).json()) == 1

    # Re-importing with open_question=no / blank NEVER closes or deletes existing questions
    rows_clear = [
        {
            "source_paths": "order.email",
            "target_path": "email",
            "note": "Check lowercasing rule",
            "open_question": "no",
        },
        {
            "source_paths": "order.name",
            "target_path": "full_name",
            "note": "",
            "open_question": "",
        },
    ]
    r = await upload(admin, c, csv_file(rows_clear), commit=True)
    assert r.status_code == 200, r.text
    assert len((await admin.get(f"/api/mappings/{email_m['id']}/questions")).json()) == 1
    assert (await admin.get(f"/api/mappings/{email_m['id']}/questions")).json()[0][
        "status"
    ] == "open"

    # Template help text clarifies open_question only adds and never closes/deletes
    oq_col = next(col for col in MAPPINGS.columns if col.name == "open_question")
    assert "never closes or deletes" in oq_col.description.lower()


async def test_import_question_on_an_unmapped_target_is_kept(admin: AsyncClient) -> None:
    """Review 2026-12-21: open_question=yes on a row with no source used to report "new" and
    then drop both the row and its question."""
    c = await chain(admin)
    body = csv_file([{"target_path": "status", "open_question": "yes"}])
    out = (await upload(admin, c, body, commit=True)).json()
    assert [x["status"] for x in out["rows"]] == ["new"], out
    m = by_target(await hop(admin, c))["status"]
    assert (m["mapped"], m["open_question"]) == (False, True)
    qs = (await admin.get(f"/api/mappings/{m['id']}/questions")).json()
    assert [q["text"] for q in qs] == ["Open question (imported)"]


async def test_reimporting_an_export_adds_no_duplicate_question(admin: AsyncClient) -> None:
    """Review 2026-12-21: a row that already has an open question (asked in the UI, so its
    text differs from the note) gets no extra question when its export is re-imported."""
    c = await chain(admin)
    api, db = c.fields[1], c.fields[2]
    saved = await save(admin, c.hop(1), {db["email"]: [api["order.email"]]})
    row = next(m for m in saved["mappings"] if m["target_field_id"] == db["email"])
    await admin.post(f"/api/mappings/{row['id']}/questions", json={"text": "Which currency?"})
    body = csv_file(
        [
            {
                "source_paths": "order.email",
                "target_path": "email",
                "rule": "lower(x)",
                "transform_type": "expression",
                "note": "Check with finance",
                "open_question": "yes",
            }
        ]
    )
    out = (await upload(admin, c, body, commit=True)).json()
    assert [x["status"] for x in out["rows"]] == ["update"], out
    qs = (await admin.get(f"/api/mappings/{row['id']}/questions")).json()
    assert [q["text"] for q in qs] == ["Which currency?"]
