"""US-2201: mark fields that hold personal or sensitive data (PII)."""

import io
import json

from httpx import AsyncClient
from openpyxl import load_workbook

from src.imports.templates import FIELDS, MAPPINGS, SENSITIVE_COLUMN
from tests.conftest import LoginAs
from tests.mapping_fixtures import chain, map_both_hops
from tests.test_field_import import HEADER, csv_file, fields_of, make_dataset, row, upload


async def _dataset(client: AsyncClient, kind: str = "table") -> str:
    return await make_dataset(client, "CRM", "customer", kind)


async def _field(client: AsyncClient, dataset_id: str, **body: object) -> dict:
    r = await client.post(
        f"/api/datasets/{dataset_id}/fields", json={"data_type": "string", **body}
    )
    assert r.status_code == 201, r.text
    return r.json()


# --- AC1: a yes/no setting, default no, editable by editors -------------------------------


async def test_field_defaults_to_not_sensitive_and_can_be_flagged(admin: AsyncClient) -> None:
    ds = await _dataset(admin)
    plain = await _field(admin, ds, name="id")
    assert plain["sensitive"] is False

    email = await _field(admin, ds, name="email", sensitive=True)
    assert email["sensitive"] is True

    r = await admin.patch(f"/api/fields/{plain['id']}", json={"sensitive": True})
    assert r.status_code == 200, r.text
    assert r.json()["sensitive"] is True
    # Other edits leave the flag alone; null can't clear it.
    r = await admin.patch(
        f"/api/fields/{plain['id']}", json={"description": "x", "sensitive": None}
    )
    assert r.status_code == 200, r.text
    assert r.json()["sensitive"] is True
    r = await admin.patch(f"/api/fields/{plain['id']}", json={"sensitive": False})
    assert r.json()["sensitive"] is False


async def test_nested_path_flags_only_the_leaf(admin: AsyncClient) -> None:
    ds = await _dataset(admin, "api_endpoint")
    await _field(admin, ds, path="customer.contact.email", sensitive=True)
    fields = await fields_of(admin, ds)
    assert fields["customer.contact.email"]["sensitive"] is True
    assert fields["customer"]["sensitive"] is False
    assert fields["customer.contact"]["sensitive"] is False


async def test_viewer_cannot_flag_editor_can(login_as: LoginAs, admin: AsyncClient) -> None:
    ds = await _dataset(admin)
    f = await _field(admin, ds, name="email")
    viewer = await login_as("viewer")
    r = await viewer.patch(f"/api/fields/{f['id']}", json={"sensitive": True})
    assert r.status_code == 403
    editor = await login_as("editor")
    r = await editor.patch(f"/api/fields/{f['id']}", json={"sensitive": True})
    assert r.status_code == 200, r.text
    assert r.json()["sensitive"] is True


# --- AC2: the import template's sensitive column ------------------------------------------


async def test_template_has_a_sensitive_yes_no_column() -> None:
    column = next(c for c in FIELDS.columns if c.name == "sensitive")
    assert not column.required
    assert column.choices == ("yes", "no")


async def test_import_sets_clears_and_keeps_the_flag(admin: AsyncClient) -> None:
    ds = await _dataset(admin)
    header = [*HEADER, "sensitive"]

    def line(path: str, sensitive: str) -> list[str]:
        return [*row("CRM", "customer", path), sensitive]

    body = csv_file([line("email", "yes"), line("phone", "Y"), line("id", "")], header)
    r = await upload(admin, body, commit=True)
    assert r.status_code == 200, r.text
    fields = await fields_of(admin, ds)
    assert fields["email"]["sensitive"] is True
    assert fields["phone"]["sensitive"] is True
    assert fields["id"]["sensitive"] is False  # empty cell = no

    # Column absent = keep what is saved.
    r = await upload(
        admin, csv_file([row("CRM", "customer", "email", description="Mail")]), commit=True
    )
    assert r.status_code == 200, r.text
    assert (await fields_of(admin, ds))["email"]["sensitive"] is True

    # Empty cell in a present column = no.
    r = await upload(admin, csv_file([line("email", "")], header), commit=True)
    assert r.status_code == 200, r.text
    assert (await fields_of(admin, ds))["email"]["sensitive"] is False


async def test_import_refuses_a_bad_sensitive_value(admin: AsyncClient) -> None:
    await _dataset(admin)
    header = [*HEADER, "sensitive"]
    r = await upload(admin, csv_file([[*row("CRM", "customer", "email"), "maybe"]], header))
    assert r.status_code == 200, r.text
    rows = r.json()["rows"]
    assert rows[0]["status"] == "error"
    assert any("sensitive" in m for m in rows[0]["messages"])


# --- AC3: schema discovery and API import start as no -------------------------------------


async def test_api_schema_import_starts_as_not_sensitive_and_keeps_flags(
    admin: AsyncClient,
) -> None:
    ds = await _dataset(admin, "api_endpoint")
    sample = json.dumps({"customer": {"email": "a@example.com", "id": 1}})
    r = await admin.post(
        f"/api/datasets/{ds}/schema/apply", json={"kind": "sample_json", "content": sample}
    )
    assert r.status_code == 200, r.text
    fields = await fields_of(admin, ds)
    assert fields and all(not f["sensitive"] for f in fields.values())

    # A later import of the same schema doesn't undo a person's flag.
    email = fields["customer.email"]
    await admin.patch(f"/api/fields/{email['id']}", json={"sensitive": True})
    r = await admin.post(
        f"/api/datasets/{ds}/schema/apply", json={"kind": "sample_json", "content": sample}
    )
    assert r.status_code == 200, r.text
    assert (await fields_of(admin, ds))["customer.email"]["sensitive"] is True


# --- AC4: badge data in the catalogue and the mapping grid --------------------------------


async def test_hop_fields_carry_the_flag(admin: AsyncClient) -> None:
    c = await chain(admin)
    email = c.fields[0]["customer.email"]
    await admin.patch(f"/api/fields/{email}", json={"sensitive": True})
    r = await admin.get(c.hop(0))
    assert r.status_code == 200, r.text
    by_id = {f["id"]: f for f in r.json()["source_fields"]}
    assert by_id[email]["sensitive"] is True
    assert by_id[c.fields[0]["total"]]["sensitive"] is False


# --- AC5: "Sensitive only" filter ---------------------------------------------------------


async def test_search_and_tree_filter_sensitive_fields_only(admin: AsyncClient) -> None:
    ds = await _dataset(admin)
    await _field(admin, ds, name="email", sensitive=True)
    await _field(admin, ds, name="status")

    r = await admin.get("/api/catalogue/search", params={"sensitive": "true"})
    assert r.status_code == 200, r.text
    hits = r.json()["hits"]
    assert [(h["entity"], h["name"], h["sensitive"]) for h in hits] == [("field", "email", True)]

    r = await admin.get("/api/catalogue/search", params={"q": "customer"})
    assert {h["entity"] for h in r.json()["hits"]} == {"dataset"}
    assert all(h["sensitive"] is False for h in r.json()["hits"])

    r = await admin.get("/api/catalogue/tree", params={"sensitive": "true"})
    assert r.status_code == 200, r.text
    tree = r.json()
    assert tree["filtered"] is True
    [system] = tree["systems"]
    [dataset] = system["datasets"]
    assert [(f["name"], f["sensitive"], f["matched"]) for f in dataset["fields"]] == [
        ("email", True, True)
    ]
    assert dataset["matched"] is False


# --- AC6: exports have a Sensitive column -------------------------------------------------


async def test_dataset_export_has_the_sensitive_column(admin: AsyncClient) -> None:
    ds = await _dataset(admin)
    await _field(admin, ds, name="email", sensitive=True)
    await _field(admin, ds, name="status")
    r = await admin.get(f"/api/datasets/{ds}/export.xlsx")
    assert r.status_code == 200
    ws = load_workbook(io.BytesIO(r.content))[FIELDS.sheet]
    rows = list(ws.iter_rows(values_only=True))
    col = rows[0].index("sensitive")
    assert {r[4]: r[col] for r in rows[1:]} == {"email": "yes", "status": "no"}


async def _hop_sheets(content: bytes) -> list[list[tuple]]:
    wb = load_workbook(io.BytesIO(content))
    return [
        list(wb[n].iter_rows(values_only=True))
        for n in wb.sheetnames
        if n not in ("Unused source fields", "Summary")
    ]


async def test_flow_and_project_exports_flag_rows_with_sensitive_data(admin: AsyncClient) -> None:
    c = await chain(admin)
    await map_both_hops(admin, c)
    ui, _api, db = c.fields
    # Source side flags a row; target side flags a row even if it is unmapped.
    await admin.patch(f"/api/fields/{ui['customer.email']}", json={"sensitive": True})
    await admin.patch(f"/api/fields/{db['status']}", json={"sensitive": True})

    header = (*(col.name for col in MAPPINGS.columns), SENSITIVE_COLUMN)
    r = await admin.get(f"/api/flows/{c.flow['id']}/export.xlsx")
    assert r.status_code == 200, r.text
    first, second = await _hop_sheets(r.content)
    assert first[0] == header
    flags = {line[1]: line[-1] for line in first[1:]}
    assert flags["order.email"] == "yes"
    assert flags["order.amount"] == "no"
    flags = {line[1]: line[-1] for line in second[1:]}
    assert flags["status"] == "yes"
    assert flags["email"] == "no"

    r = await admin.get(f"/api/projects/{c.flow['project_id']}/export.xlsx")
    assert r.status_code == 200, r.text
    assert all(sheet[0] == header for sheet in await _hop_sheets(r.content))


async def test_flow_export_with_the_sensitive_column_imports_back(admin: AsyncClient) -> None:
    c = await chain(admin)
    await map_both_hops(admin, c)
    await admin.patch(f"/api/fields/{c.fields[1]['order.email']}", json={"sensitive": True})
    r = await admin.get(f"/api/flows/{c.flow['id']}/export.xlsx")
    wb = load_workbook(io.BytesIO(r.content))
    sheet = next(n for n in wb.sheetnames if n != "Summary")
    out = io.BytesIO()
    for name in list(wb.sheetnames):
        if name != sheet:
            del wb[name]
    wb.save(out)
    r = await admin.post(
        f"/api/imports{c.hop(0).removeprefix('/api')}/mappings/preview",
        content=out.getvalue(),
        headers={"Content-Type": "application/octet-stream"},
    )
    assert r.status_code == 200, r.text
    assert {row["status"] for row in r.json()["rows"]} <= {"unchanged", "skip"}


async def test_impact_export_has_the_sensitive_column(admin: AsyncClient) -> None:
    c = await chain(admin)
    await map_both_hops(admin, c)
    email = c.fields[1]["order.email"]
    await admin.patch(f"/api/fields/{email}", json={"sensitive": True})
    r = await admin.get(f"/api/fields/{email}/impact")
    assert r.status_code == 200, r.text
    assert {row["field_sensitive"] for row in r.json()["rows"]} == {True}

    r = await admin.get(f"/api/datasets/{c.datasets[1]['id']}/impact.xlsx")
    assert r.status_code == 200, r.text
    ws = load_workbook(io.BytesIO(r.content))["Impact report"]
    rows = list(ws.iter_rows(values_only=True))
    col = rows[0].index("Sensitive")
    impacted = rows[0].index("Impacted field")
    flags = {(line[impacted], line[col]) for line in rows[1:]}
    assert ("order.email", "Yes") in flags
    assert ("order.amount", "No") in flags
