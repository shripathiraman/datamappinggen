"""US-502: import catalogue fields from Excel/CSV (preview, then commit)."""

import csv
import io

from httpx import AsyncClient, Response
from openpyxl import Workbook

from src.imports.reader import MAX_BYTES, MAX_ROWS
from tests.conftest import LoginAs

HEADER = [
    "system",
    "system_kind",
    "dataset",
    "dataset_kind",
    "path",
    "data_type",
    "length",
    "precision",
    "scale",
    "nullable",
    "is_key",
    "description",
    "example",
]


def csv_file(rows: list[list[str]], header: list[str] = HEADER, delimiter: str = ",") -> bytes:
    buf = io.StringIO(newline="")
    w = csv.writer(buf, delimiter=delimiter, lineterminator="\r\n")
    w.writerow(header)
    w.writerows(rows)
    return buf.getvalue().encode("utf-8-sig")  # like the template, with a BOM


def xlsx_file(rows: list[list[object]], header: list[str] = HEADER) -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = "Fields"
    ws.append(header)
    for r in rows:
        ws.append(r)
    wb.create_sheet("README").append(["guide"])
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


def row(system: str, dataset: str, path: str, data_type: str = "string", **kw: str) -> list[str]:
    values = {"system": system, "dataset": dataset, "path": path, "data_type": data_type, **kw}
    return [values.get(c, "") for c in HEADER]


async def upload(
    client: AsyncClient, body: bytes, *, commit: bool = False, create_missing: bool = False
) -> Response:
    url = "/api/imports/fields" if commit else "/api/imports/fields/preview"
    return await client.post(
        url,
        params={"create_missing": str(create_missing).lower()},
        content=body,
        headers={"Content-Type": "application/octet-stream"},
    )


async def make_dataset(client: AsyncClient, system: str, dataset: str, kind: str = "table") -> str:
    r = await client.post("/api/systems", json={"name": system, "kind": "database"})
    assert r.status_code == 201, r.text
    r = await client.post(
        f"/api/systems/{r.json()['id']}/datasets", json={"name": dataset, "kind": kind}
    )
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def fields_of(client: AsyncClient, dataset_id: str) -> dict[str, dict]:
    r = await client.get(f"/api/datasets/{dataset_id}/fields")
    assert r.status_code == 200, r.text
    return {f["path"]: f for f in r.json()}


async def add_field(client: AsyncClient, dataset_id: str, **body: object) -> dict:
    r = await client.post(f"/api/datasets/{dataset_id}/fields", json=body)
    assert r.status_code == 201, r.text
    return r.json()


# --- AC1: preview marks each row new, update or error -------------------------------------


async def test_preview_marks_rows_new_update_and_error_and_saves_nothing(
    admin: AsyncClient,
) -> None:
    ds = await make_dataset(admin, "CRM", "customer")
    await add_field(admin, ds, name="id", data_type="int")
    body = csv_file(
        [
            row("crm", "CUSTOMER", "id", "bigint"),
            row("CRM", "customer", "email", length="255"),
            row("CRM", "customer", "bad path"),
            row("CRM", "customer", "age", "int", length="ten"),
        ]
    )
    r = await upload(admin, body)
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["committed"] is False
    assert [x["status"] for x in out["rows"]] == ["update", "new", "error", "error"]
    assert [x["row"] for x in out["rows"]] == [2, 3, 4, 5]
    assert out["counts"] == {"new": 1, "update": 1, "unchanged": 0, "error": 2}
    assert "isn't allowed in a plain name" in out["rows"][2]["messages"][0]
    assert out["rows"][3]["messages"] == ['length must be a whole number, not "ten"']
    # Names come back as the catalogue spells them.
    assert out["rows"][0]["system"] == "CRM" and out["rows"][0]["dataset"] == "customer"

    stored = await fields_of(admin, ds)
    assert set(stored) == {"id"} and stored["id"]["data_type"] == "int"


async def test_preview_lists_every_problem_of_a_row(admin: AsyncClient) -> None:
    body = csv_file([row("", "d", "x", "", length="-1", nullable="maybe", system_kind="mainframe")])
    out = (await upload(admin, body)).json()
    messages = out["rows"][0]["messages"]
    assert "system is required" in messages
    assert "data_type is required" in messages
    assert 'length must be a whole number, not "-1"' in messages
    assert 'nullable must be yes or no, not "maybe"' in messages


async def test_identical_row_is_unchanged(admin: AsyncClient) -> None:
    ds = await make_dataset(admin, "CRM", "customer")
    await add_field(admin, ds, name="id", data_type="int", is_key=True, nullable=False)
    body = csv_file([row("CRM", "customer", "id", "int", is_key="yes", nullable="no")])
    out = (await upload(admin, body)).json()
    assert out["rows"][0]["status"] == "unchanged"


async def test_excel_file_and_numbers_typed_into_non_text_cells(admin: AsyncClient) -> None:
    ds = await make_dataset(admin, "CRM", "customer")
    values = dict(zip(HEADER, row("CRM", "customer", "amount", "decimal"), strict=True))
    values.update(precision=18, scale=2.0, is_key=True)  # typed as numbers / TRUE in Excel
    body = xlsx_file([[values[c] or None for c in HEADER]])
    out = (await upload(admin, body, commit=True)).json()
    assert out["rows"][0]["status"] == "new", out
    f = (await fields_of(admin, ds))["amount"]
    assert (f["precision"], f["scale"], f["is_key"]) == (18, 2, True)


async def test_excel_template_with_text_cells_round_trips(admin: AsyncClient) -> None:
    template = await admin.get("/api/imports/templates/fields.xlsx")
    out = (await upload(admin, template.content, create_missing=True)).json()
    # The example row: CRM / GET /customers/{id} / customer.addresses[].postcode.
    assert out["counts"]["new"] == 1, out
    assert out["rows"][0]["creates_parents"] == ["customer", "customer.addresses[]"]


async def test_semicolon_csv_from_european_excel(admin: AsyncClient) -> None:
    await make_dataset(admin, "CRM", "customer")
    body = csv_file([row("CRM", "customer", "city", description="Ville; commune")], delimiter=";")
    out = (await upload(admin, body)).json()
    assert out["rows"][0]["status"] == "new", out


# --- AC2: commit writes only valid rows; create missing ------------------------------------


async def test_commit_writes_only_valid_rows(admin: AsyncClient) -> None:
    ds = await make_dataset(admin, "CRM", "customer")
    body = csv_file(
        [
            row("CRM", "customer", "email", "varchar", length="255", description="Email"),
            row("CRM", "customer", "age", "int", scale="3", precision="2"),
            row("CRM", "customer", "status", "varchar", nullable="no", is_key=""),
        ]
    )
    r = await upload(admin, body, commit=True)
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["committed"] is True
    assert [x["status"] for x in out["rows"]] == ["new", "error", "new"]
    assert out["rows"][1]["messages"] == ["scale can't be larger than precision"]
    stored = await fields_of(admin, ds)
    # Imported in file order, which the catalogue keeps.
    assert list(stored) == ["email", "status"]
    assert stored["email"]["length"] == 255 and stored["email"]["description"] == "Email"
    assert stored["status"]["nullable"] is False and stored["status"]["is_key"] is False
    assert stored["email"]["audit"]["created_by"]["username"] == "admin"


async def test_missing_system_is_an_error_unless_create_missing(admin: AsyncClient) -> None:
    body = csv_file(
        [
            row("Billing", "invoice", "number", system_kind="database", dataset_kind="table"),
            row("Billing", "invoice", "total", "decimal"),
        ]
    )
    out = (await upload(admin, body, commit=True)).json()
    assert [x["status"] for x in out["rows"]] == ["error", "error"]
    assert 'System "Billing" doesn\'t exist' in out["rows"][0]["messages"][0]
    assert (await admin.get("/api/systems")).json() == []

    out = (await upload(admin, body, commit=True, create_missing=True)).json()
    assert [x["status"] for x in out["rows"]] == ["new", "new"], out
    assert out["systems_created"] == ["Billing"]
    assert out["datasets_created"] == ["Billing / invoice"]
    assert out["rows"][0]["creates_system"] and out["rows"][0]["creates_dataset"]
    assert not out["rows"][1]["creates_system"]
    [system] = (await admin.get("/api/systems")).json()
    assert system["kind"] == "database"
    [dataset] = (await admin.get(f"/api/systems/{system['id']}/datasets")).json()
    assert dataset["kind"] == "table"
    assert list(await fields_of(admin, dataset["id"])) == ["number", "total"]


async def test_create_missing_needs_the_kind(admin: AsyncClient) -> None:
    await make_dataset(admin, "CRM", "customer")
    body = csv_file(
        [
            row("Billing", "invoice", "number", dataset_kind="table"),
            row("CRM", "orders", "id"),
            row("CRM", "orders", "total", dataset_kind="TABLE"),
        ]
    )
    out = (await upload(admin, body, commit=True, create_missing=True)).json()
    assert [x["status"] for x in out["rows"]] == ["error", "error", "new"]
    assert out["rows"][0]["messages"] == ['system_kind is needed to create system "Billing"']
    assert out["rows"][1]["messages"] == ['dataset_kind is needed to create dataset "CRM / orders"']
    # The failed row created nothing.
    assert [s["name"] for s in (await admin.get("/api/systems")).json()] == ["CRM"]
    assert out["datasets_created"] == ["CRM / orders"]


# --- AC3: an existing system + dataset + path updates the field --------------------------


async def test_existing_path_updates_instead_of_duplicating(admin: AsyncClient) -> None:
    ds = await make_dataset(admin, "CRM", "customer", kind="api_endpoint")
    old = await add_field(
        admin, ds, name="email", data_type="string", length=100, description="Old", example="a@b"
    )
    body = csv_file(
        [row("crm", "Customer", "email", "varchar", length="320", description="", example="x@y")]
    )
    out = (await upload(admin, body, commit=True)).json()
    assert out["rows"][0]["status"] == "update"
    stored = await fields_of(admin, ds)
    assert list(stored) == ["email"]
    f = stored["email"]
    assert f["id"] == old["id"]
    assert (f["data_type"], f["length"], f["description"], f["example"]) == (
        "varchar",
        320,
        None,
        "x@y",
    )


async def test_columns_left_out_of_the_file_keep_their_values(admin: AsyncClient) -> None:
    ds = await make_dataset(admin, "CRM", "customer")
    await add_field(admin, ds, name="email", data_type="string", length=100, description="Keep")
    header = ["system", "dataset", "path", "data_type"]
    body = csv_file([["CRM", "customer", "email", "varchar"]], header=header)
    out = (await upload(admin, body, commit=True)).json()
    assert out["rows"][0]["status"] == "update"
    f = (await fields_of(admin, ds))["email"]
    assert (f["data_type"], f["length"], f["description"]) == ("varchar", 100, "Keep")


async def test_same_field_twice_in_the_file(admin: AsyncClient) -> None:
    ds = await make_dataset(admin, "CRM", "customer")
    body = csv_file([row("CRM", "customer", "email"), row("CRM", "CUSTOMER", '"email"', "varchar")])
    out = (await upload(admin, body, commit=True)).json()
    assert [x["status"] for x in out["rows"]] == ["new", "error"]
    assert out["rows"][1]["messages"] == ["Row 2 already has this field; keep one of the two rows"]
    assert (await fields_of(admin, ds))["email"]["data_type"] == "string"


async def test_case_twin_refused_for_tables(admin: AsyncClient) -> None:
    ds = await make_dataset(admin, "CRM", "customer", kind="table")
    await add_field(admin, ds, name="Status", data_type="varchar")
    out = (await upload(admin, csv_file([row("CRM", "customer", "status")]))).json()
    assert out["rows"][0]["status"] == "error"
    assert "Status already exists" in out["rows"][0]["messages"][0]


# --- AC4: nested paths create parents as in US-204 ---------------------------------------


async def test_nested_paths_create_parents(admin: AsyncClient) -> None:
    ds = await make_dataset(admin, "Shop", "order", kind="message")
    existing = await add_field(admin, ds, name="order", data_type="object")
    body = csv_file(
        [
            row("Shop", "order", "order.items[].sku", length="20"),
            row("Shop", "order", "order.items[].qty", "int"),
            row("Shop", "order", 'order."ship to".city'),
            row("Shop", "order", "order.items", "object"),
        ]
    )
    out = (await upload(admin, body, commit=True)).json()
    assert [x["status"] for x in out["rows"]] == ["new", "new", "new", "error"], out
    assert out["rows"][0]["creates_parents"] == ["order.items[]"]
    assert out["rows"][1]["creates_parents"] == []
    assert out["rows"][2]["creates_parents"] == ['order."ship to"']
    assert "order.items[] already exists" in out["rows"][3]["messages"][0]

    stored = await fields_of(admin, ds)
    items = stored["order.items[]"]
    assert items["data_type"] == "object" and items["is_array"] is True
    assert items["parent_field_id"] == existing["id"]
    assert stored["order.items[].sku"]["parent_field_id"] == items["id"]
    assert stored["order.items[].qty"]["parent_field_id"] == items["id"]
    assert stored['order."ship to".city']["parent_field_id"] == stored['order."ship to"']["id"]
    assert stored["order.items[].sku"]["name"] == "sku"


async def test_parent_row_after_child_updates_the_created_parent(admin: AsyncClient) -> None:
    ds = await make_dataset(admin, "Shop", "order", kind="message")
    body = csv_file(
        [
            row("Shop", "order", "customer.name"),
            row("Shop", "order", "customer", "object", description="Buyer"),
        ]
    )
    out = (await upload(admin, body, commit=True)).json()
    # A parent the import itself created is filled in by a later row that names it; both
    # rows are new to the catalogue.
    assert [x["status"] for x in out["rows"]] == ["new", "new"], out
    assert out["counts"]["update"] == 0
    stored = await fields_of(admin, ds)
    assert stored["customer"]["description"] == "Buyer"
    assert set(await fields_of(admin, ds)) == {"customer", "customer.name"}


# --- File-level checks --------------------------------------------------------------------


async def test_header_problems_reject_the_whole_file(admin: AsyncClient) -> None:
    r = await upload(admin, csv_file([], header=["system", "dataset", "path", "datatype"]))
    assert r.status_code == 422
    assert 'Unknown columns in the header: "datatype"' in r.json()["detail"]

    r = await upload(admin, csv_file([], header=["system", "dataset", "path"]))
    assert r.status_code == 422
    assert r.json()["detail"] == "The header is missing required columns: data_type."

    r = await upload(admin, b"")
    assert r.status_code == 422

    r = await upload(admin, b"\xd0\xcf\x11\xe0rest-of-xls")
    assert r.status_code == 422 and ".xlsx" in r.json()["detail"]

    r = await upload(admin, "system,dataset,path,data_type\r\né".encode("latin-1"))
    assert r.status_code == 422 and "UTF-8" in r.json()["detail"]

    r = await upload(admin, b"PK\x03\x04not-a-zip")
    assert r.status_code == 422 and "Excel" in r.json()["detail"]


async def test_size_and_row_limits(admin: AsyncClient) -> None:
    r = await upload(admin, b"x" * (MAX_BYTES + 1))
    assert r.status_code == 413
    body = csv_file([row("CRM", "c", f"f{i}") for i in range(MAX_ROWS + 1)])
    r = await upload(admin, body)
    assert r.status_code == 422 and "more than" in r.json()["detail"]


async def test_viewer_cannot_preview_or_import(login_as: LoginAs) -> None:
    viewer = await login_as("viewer")
    body = csv_file([row("CRM", "customer", "id")])
    assert (await upload(viewer, body)).status_code == 403
    assert (await upload(viewer, body, commit=True)).status_code == 403


async def test_editor_can_import(login_as: LoginAs, admin: AsyncClient) -> None:
    await make_dataset(admin, "CRM", "customer")
    editor = await login_as("editor")
    out = (await upload(editor, csv_file([row("CRM", "customer", "id")]), commit=True)).json()
    assert out["rows"][0]["status"] == "new"


# --- Review fixes ---------------------------------------------------------------------------


async def test_kind_columns_are_ignored_for_existing_systems(admin: AsyncClient) -> None:
    await make_dataset(admin, "CRM", "customer")
    body = csv_file([row("CRM", "customer", "id", system_kind="crm-app", dataset_kind="tbl")])
    out = (await upload(admin, body, create_missing=True)).json()
    assert out["rows"][0]["status"] == "new", out
    body = csv_file([row("New", "d", "id", system_kind="crm-app", dataset_kind="table")])
    out = (await upload(admin, body, create_missing=True)).json()
    assert out["rows"][0]["messages"][0].startswith('system_kind "crm-app" isn\'t one of')


async def test_decimal_path_typed_as_a_number_in_excel_is_refused(admin: AsyncClient) -> None:
    await make_dataset(admin, "CRM", "customer")
    values = dict(zip(HEADER, row("CRM", "customer", "x"), strict=True))
    values["path"] = 2.1  # the user typed 2.10 into a General cell
    out = (await upload(admin, xlsx_file([[values[c] or None for c in HEADER]]))).json()
    assert out["rows"][0]["status"] == "error"
    assert "stored as a number in Excel" in out["rows"][0]["messages"][0]


async def test_zip_bomb_is_refused_before_parsing(admin: AsyncClient, monkeypatch) -> None:
    import zipfile

    from src.imports import reader

    # The real limit is 300 MB; a smaller one keeps the test quick.
    monkeypatch.setattr(reader, "MAX_UNZIPPED", 100 * 1024 * 1024)

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("xl/sharedStrings.xml", b"\0" * (101 * 1024 * 1024))
    body = buf.getvalue()
    assert len(body) < MAX_BYTES
    r = await upload(admin, body)
    assert r.status_code == 422 and "100 MB" in r.json()["detail"]


async def test_workbook_openpyxl_cant_read_is_a_422(admin: AsyncClient) -> None:
    wb = Workbook()
    wb.remove(wb.active)
    wb.create_chartsheet("Chart1")
    wb.create_sheet("Data").append(HEADER)
    out = io.BytesIO()
    wb.save(out)
    r = await upload(admin, out.getvalue())
    assert r.status_code == 422, r.text


async def test_semicolon_csv_with_blank_first_line(admin: AsyncClient) -> None:
    await make_dataset(admin, "CRM", "customer")
    body = "\ufeff\r\n".encode() + csv_file([row("CRM", "customer", "city")], delimiter=";")[3:]
    out = (await upload(admin, body)).json()
    assert out["rows"][0]["status"] == "new", out


async def test_unicode_line_separator_is_refused(admin: AsyncClient) -> None:
    await make_dataset(admin, "CRM", "customer")
    out = (await upload(admin, csv_file([row("CRM", "customer", "x", "str\u2028ing")]))).json()
    assert out["rows"][0]["messages"] == ["data_type has a line break, tab or control character"]
