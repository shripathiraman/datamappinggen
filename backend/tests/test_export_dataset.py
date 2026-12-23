"""US-802: export a dataset's fields to Excel (.xlsx) matching the US-501/US-502 template."""

import io

from httpx import AsyncClient
from openpyxl import load_workbook

from src.imports.templates import FIELDS
from tests.conftest import ZERO_UUID, LoginAs


async def _setup_dataset(admin: AsyncClient) -> tuple[dict, dict]:
    sys_r = await admin.post("/api/systems", json={"name": "Orders API", "kind": "api"})
    assert sys_r.status_code == 201, sys_r.text
    system = sys_r.json()

    ds_r = await admin.post(
        f"/api/systems/{system['id']}/datasets",
        json={"name": "OrderPayload", "kind": "api_endpoint"},
    )
    assert ds_r.status_code == 201, ds_r.text
    return system, ds_r.json()


async def _add_field(admin: AsyncClient, dataset_id: str, **body: object) -> dict:
    r = await admin.post(f"/api/datasets/{dataset_id}/fields", json=body)
    assert r.status_code == 201, r.text
    return r.json()


async def test_export_dataset_headers_and_field_values(admin: AsyncClient) -> None:
    """AC1: sheet name and columns match FIELDS; rows are ordered by path as text cells."""
    system, dataset = await _setup_dataset(admin)

    await _add_field(
        admin,
        dataset["id"],
        path="order_id",
        data_type="varchar",
        length=32,
        nullable=False,
        is_key=True,
        description="Primary order identifier",
        example="007",
    )
    await _add_field(
        admin,
        dataset["id"],
        path="amount",
        data_type="decimal",
        precision=12,
        scale=2,
        nullable=True,
        is_key=False,
    )
    await _add_field(
        admin,
        dataset["id"],
        path="customer.addresses[].postcode",
        data_type="string",
        length=10,
        nullable=True,
        is_key=False,
        description="Postal code",
        example="SW1A 1AA",
    )

    r = await admin.get(f"/api/datasets/{dataset['id']}/export.xlsx")
    assert r.status_code == 200
    assert (
        r.headers["content-type"]
        == "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    )
    assert "attachment;" in r.headers["content-disposition"]
    assert "OrderPayload-fields.xlsx" in r.headers["content-disposition"]

    wb = load_workbook(io.BytesIO(r.content))
    assert wb.sheetnames == [FIELDS.sheet]
    ws = wb[FIELDS.sheet]

    rows = list(ws.iter_rows(values_only=False))
    expected_headers = [c.name for c in FIELDS.columns]
    assert [cell.value for cell in rows[0]] == expected_headers
    for cell in rows[0]:
        assert cell.data_type in ("s", "inlineStr")
        assert cell.number_format == "@"

    # Sorted by Field.path:
    # amount, customer, customer.addresses[], customer.addresses[].postcode, order_id
    data_rows = [[cell.value or "" for cell in row] for row in rows[1:]]
    paths = [row[4] for row in data_rows]
    assert paths == [
        "amount",
        "customer",
        "customer.addresses[]",
        "customer.addresses[].postcode",
        "order_id",
    ]

    for row in rows[1:]:
        for cell in row:
            assert cell.data_type in ("s", "inlineStr")
            assert cell.number_format == "@"

    by_path = {row[4]: row for row in data_rows}
    assert by_path["order_id"] == [
        system["name"],
        system["kind"],
        dataset["name"],
        dataset["kind"],
        "order_id",
        "varchar",
        "32",
        "",
        "",
        "no",
        "yes",
        "no",
        "",
        "Primary order identifier",
        "007",
        "",
    ]
    assert by_path["amount"] == [
        system["name"],
        system["kind"],
        dataset["name"],
        dataset["kind"],
        "amount",
        "decimal",
        "",
        "12",
        "2",
        "yes",
        "no",
        "no",
        "",
        "",
        "",
        "",
    ]
    assert by_path["customer.addresses[].postcode"] == [
        system["name"],
        system["kind"],
        dataset["name"],
        dataset["kind"],
        "customer.addresses[].postcode",
        "string",
        "10",
        "",
        "",
        "yes",
        "no",
        "no",
        "",
        "Postal code",
        "SW1A 1AA",
        "",
    ]


async def test_export_dataset_round_trip_reimport(admin: AsyncClient) -> None:
    """Exported .xlsx can be re-imported via US-502 without errors or unexpected changes."""
    _, dataset = await _setup_dataset(admin)
    await _add_field(
        admin,
        dataset["id"],
        path="id",
        data_type="int",
        nullable=False,
        is_key=True,
        description="Row ID",
        example="42",
    )
    await _add_field(
        admin,
        dataset["id"],
        path="items[].sku",
        data_type="varchar",
        length=20,
        nullable=True,
        is_key=False,
        description="Stock keeping unit",
        example="SKU-007",
    )

    exported = await admin.get(f"/api/datasets/{dataset['id']}/export.xlsx")
    assert exported.status_code == 200

    preview = await admin.post(
        "/api/imports/fields/preview",
        params={"create_missing": "false"},
        content=exported.content,
        headers={"Content-Type": "application/octet-stream"},
    )
    assert preview.status_code == 200, preview.text
    result = preview.json()
    assert result["counts"]["error"] == 0
    assert result["counts"]["unchanged"] == 3  # id, items[], items[].sku

    commit = await admin.post(
        "/api/imports/fields",
        params={"create_missing": "false"},
        content=exported.content,
        headers={"Content-Type": "application/octet-stream"},
    )
    assert commit.status_code == 200, commit.text
    assert commit.json()["counts"]["error"] == 0


async def test_export_dataset_auth_and_not_found(
    admin: AsyncClient, anon: AsyncClient, login_as: LoginAs
) -> None:
    """Anonymous gets 401; viewer can export; unknown dataset returns 404."""
    _, dataset = await _setup_dataset(admin)

    anon_res = await anon.get(f"/api/datasets/{dataset['id']}/export.xlsx")
    assert anon_res.status_code == 401

    viewer = await login_as("viewer")
    viewer_res = await viewer.get(f"/api/datasets/{dataset['id']}/export.xlsx")
    assert viewer_res.status_code == 200

    missing_res = await viewer.get(f"/api/datasets/{ZERO_UUID}/export.xlsx")
    assert missing_res.status_code == 404
