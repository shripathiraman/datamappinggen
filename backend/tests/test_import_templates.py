"""US-501: download import templates (Excel with README sheet, and CSV)."""

import csv
import io

import pytest
from httpx import AsyncClient
from openpyxl import load_workbook

from src.catalogue.constants import DatasetKind, SystemKind
from src.mappings.constants import TransformType
from tests.conftest import LoginAs

FIELD_COLUMNS = [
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
    "sensitive",
    "business_name",
    "description",
    "example",
    "allowed_values",
]
MAPPING_COLUMNS = [
    "source_paths",
    "target_path",
    "transform_type",
    "rule",
    "note",
    "open_question",
]
COLUMNS = {"fields": FIELD_COLUMNS, "mappings": MAPPING_COLUMNS}
SHEETS = {"fields": "Fields", "mappings": "Mappings"}


@pytest.mark.parametrize("kind", ["fields", "mappings"])
async def test_xlsx_has_header_example_and_readme(admin: AsyncClient, kind: str) -> None:
    r = await admin.get(f"/api/imports/templates/{kind}.xlsx")
    assert r.status_code == 200
    assert r.headers["content-type"].startswith(
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    )
    assert r.headers["content-disposition"] == (f'attachment; filename="dmg-{kind}-template.xlsx"')

    wb = load_workbook(io.BytesIO(r.content))
    assert wb.sheetnames == [SHEETS[kind], "README"]
    rows = [[c or "" for c in row] for row in wb[SHEETS[kind]].iter_rows(values_only=True)]
    assert rows[0] == COLUMNS[kind]
    assert len(rows) == 2, "header row plus one example row"
    assert any(rows[1]), "example row has values"

    readme = [row for row in wb["README"].iter_rows(values_only=True)]
    header_at = next(i for i, row in enumerate(readme) if row[0] == "Column")
    explained = {row[0]: row for row in readme[header_at + 1 :] if row[0]}
    assert list(explained) == COLUMNS[kind], "README explains every column, in order"
    assert all(row[2] for row in explained.values()), "every column has a description"


async def test_readme_lists_allowed_values(admin: AsyncClient) -> None:
    fields = load_workbook(
        io.BytesIO((await admin.get("/api/imports/templates/fields.xlsx")).content)
    )["README"]
    by_name = {row[0]: row for row in fields.iter_rows(values_only=True)}
    assert by_name["system_kind"][3] == ", ".join(k.value for k in SystemKind)
    assert by_name["dataset_kind"][3] == ", ".join(k.value for k in DatasetKind)
    assert by_name["path"][1] == "yes" and by_name["description"][1] == "no"

    mappings = load_workbook(
        io.BytesIO((await admin.get("/api/imports/templates/mappings.xlsx")).content)
    )["README"]
    by_name = {row[0]: row for row in mappings.iter_rows(values_only=True)}
    assert by_name["transform_type"][3] == ", ".join(t.value for t in TransformType)


async def test_xlsx_offers_dropdowns_for_choice_columns(admin: AsyncClient) -> None:
    wb = load_workbook(
        io.BytesIO((await admin.get("/api/imports/templates/mappings.xlsx")).content)
    )
    validations = wb["Mappings"].data_validations.dataValidation
    ranges = {str(v.sqref): v.formula1 for v in validations}
    assert ranges["C2:C1048576"] == '"' + ",".join(t.value for t in TransformType) + '"'
    assert ranges["F2:F1048576"] == '"yes,no"'


@pytest.mark.parametrize("kind", ["fields", "mappings"])
async def test_csv_has_header_and_example(admin: AsyncClient, kind: str) -> None:
    r = await admin.get(f"/api/imports/templates/{kind}.csv")
    assert r.status_code == 200
    assert r.headers["content-type"] == "text/csv; charset=utf-8"
    assert r.headers["content-disposition"] == f'attachment; filename="dmg-{kind}-template.csv"'
    assert r.content.startswith(b"\xef\xbb\xbf"), "BOM so Excel reads UTF-8"
    rows = list(csv.reader(io.StringIO(r.content.decode("utf-8-sig"))))
    assert rows[0] == COLUMNS[kind]
    assert len(rows) == 2
    assert len(rows[1]) == len(COLUMNS[kind])


async def test_csv_and_xlsx_examples_match(admin: AsyncClient) -> None:
    csv_rows = list(
        csv.reader(
            io.StringIO(
                (await admin.get("/api/imports/templates/fields.csv")).content.decode("utf-8-sig")
            )
        )
    )
    wb = load_workbook(io.BytesIO((await admin.get("/api/imports/templates/fields.xlsx")).content))
    xlsx_rows = [[c or "" for c in row] for row in wb["Fields"].iter_rows(values_only=True)]
    assert csv_rows == xlsx_rows


async def test_template_list_describes_columns(admin: AsyncClient) -> None:
    r = await admin.get("/api/imports/templates")
    assert r.status_code == 200
    body = {t["kind"]: t for t in r.json()}
    assert set(body) == {"fields", "mappings"}
    assert [c["name"] for c in body["fields"]["columns"]] == FIELD_COLUMNS
    assert [c["name"] for c in body["mappings"]["columns"]] == MAPPING_COLUMNS
    assert body["fields"]["xlsx_url"] == "/api/imports/templates/fields.xlsx"
    assert body["mappings"]["csv_url"] == "/api/imports/templates/mappings.csv"
    path = next(c for c in body["fields"]["columns"] if c["name"] == "path")
    assert path["required"] is True and path["description"] and path["example"]


async def test_viewer_can_download_templates(login_as: LoginAs) -> None:
    viewer = await login_as("viewer")
    assert (await viewer.get("/api/imports/templates")).status_code == 200
    assert (await viewer.get("/api/imports/templates/fields.xlsx")).status_code == 200


async def test_templates_need_sign_in(anon: AsyncClient) -> None:
    assert (await anon.get("/api/imports/templates")).status_code == 401
    assert (await anon.get("/api/imports/templates/fields.csv")).status_code == 401


async def test_unknown_template_is_rejected(admin: AsyncClient) -> None:
    r = await admin.get("/api/imports/templates/systems.xlsx")
    assert r.status_code == 422
