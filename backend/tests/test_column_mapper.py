"""US-1801 unit tests for flexible column mapping, header-row selection, and inspection."""

import io

import pytest
from openpyxl import Workbook

from src.imports.exceptions import ImportFileInvalid
from src.imports.mapper import (
    apply_column_map,
    auto_match_headers,
    missing_required_columns,
    normalize_header,
    parse_column_map_param,
)
from src.imports.reader import Row, Table, inspect_table, read_table
from src.imports.templates import TemplateKind


def _xlsx_bytes(sheets: dict[str, list[list[object]]]) -> bytes:
    wb = Workbook()
    first = True
    for name, rows in sheets.items():
        ws = wb.active if first else wb.create_sheet(title=name)
        ws.title = name
        first = False
        for row in rows:
            ws.append(row)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def test_normalize_header():
    assert normalize_header("  Business Rule  ") == "business_rule"
    assert normalize_header("Source-Field/Name.1") == "source_field_name_1"
    assert normalize_header("Column___Name") == "column_name"


def test_auto_match_headers_fields_exact_normalized_and_synonym():
    headers = ["system", "Table Name", "Column Name", "SQL Type", "Custom Extra", "column"]
    matches = auto_match_headers(headers, TemplateKind.FIELDS)
    assert matches == [
        ("system", "exact"),
        ("dataset", "synonym"),
        ("path", "synonym"),
        ("data_type", "synonym"),
        (None, None),
        (None, None),  # 'path' already claimed by "Column Name"
    ]
    mapped = {target for target, _ in matches if target is not None}
    assert missing_required_columns(TemplateKind.FIELDS, mapped) == []


def test_auto_match_headers_mappings_and_missing_required():
    headers = ["From Field", "TARGET_PATH", "Business Rule", "Remarks"]
    matches = auto_match_headers(headers, TemplateKind.MAPPINGS)
    assert matches == [
        ("source_paths", "synonym"),
        ("target_path", "normalized"),
        ("rule", "synonym"),
        ("note", "synonym"),
    ]
    mapped = {target for target, _ in matches if target is not None}
    assert missing_required_columns(TemplateKind.MAPPINGS, mapped) == []

    missing = missing_required_columns(TemplateKind.MAPPINGS, {"source_paths"})
    assert missing == ["target_path"]


def test_apply_column_map_by_index_and_ignore_and_decimals():
    table = Table(
        header=["app", "col", "extra", "len"],
        rows=[
            Row(5, ["CRM", "email", "skip-me", "25.5"], frozenset({3})),
            Row(6, ["CRM", "phone"], frozenset()),
        ],
    )
    mapped = apply_column_map(
        table,
        {"0": "system", "1": "path", "2": "", "3": "length"},
        TemplateKind.FIELDS,
    )
    assert mapped.header == ["system", "path", "length"]
    assert mapped.rows == [
        Row(5, ["CRM", "email", "25.5"], frozenset({2})),
        Row(6, ["CRM", "phone", ""], frozenset()),
    ]


def test_apply_column_map_by_header_name_and_normalized_name():
    table = Table(
        header=["source system", "table name", "ignore_me"],
        rows=[Row(2, ["CRM", "orders", "x"])],
    )
    mapped = apply_column_map(
        table,
        {"source system": "system", "Table_Name": "dataset", "ignore_me": "ignore"},
        TemplateKind.FIELDS,
    )
    assert mapped.header == ["system", "dataset"]
    assert mapped.rows == [Row(2, ["CRM", "orders"])]


def test_apply_column_map_rejects_duplicate_and_unknown_targets():
    table = Table(header=["a", "b"], rows=[])
    with pytest.raises(ImportFileInvalid, match="mapped more than once"):
        apply_column_map(table, {"0": "path", "1": "path"}, TemplateKind.FIELDS)
    with pytest.raises(ImportFileInvalid, match="Unknown target column"):
        apply_column_map(table, {"0": "nonexistent"}, TemplateKind.FIELDS)


def test_parse_column_map_param():
    assert parse_column_map_param(None) is None
    assert parse_column_map_param("   ") is None
    assert parse_column_map_param('{"0": "path", "1": null}') == {"0": "path", "1": ""}
    with pytest.raises(ImportFileInvalid, match="valid JSON"):
        parse_column_map_param("{not json")
    with pytest.raises(ImportFileInvalid, match="JSON object"):
        parse_column_map_param('["path"]')
    with pytest.raises(ImportFileInvalid, match="must be strings"):
        parse_column_map_param('{"0": 123}')


def test_inspect_validation_errors():
    with pytest.raises(ImportFileInvalid, match="empty"):
        inspect_table(b"   ", "Fields")
    with pytest.raises(ImportFileInvalid, match=r"old \.xls"):
        inspect_table(b"\xd0\xcf\x11\xe0\x00\x00", "Fields")
    with pytest.raises(ImportFileInvalid, match="Header row must be 1 or greater"):
        inspect_table(b"a,b\n1,2\n", "Fields", header_row=0)
    with pytest.raises(ImportFileInvalid, match="Header row must be 1 or greater"):
        read_table(b"a,b\n1,2\n", "Fields", header_row=0)
    with pytest.raises(ImportFileInvalid, match="Row 2 is empty"):
        inspect_table(b"banner\n   \na,b\n", "Fields", header_row=2)
    with pytest.raises(ImportFileInvalid, match="Row 10 could not be found"):
        inspect_table(b"a,b\n1,2\n", "Fields", header_row=10)
    with pytest.raises(ImportFileInvalid, match="no sheet named"):
        inspect_table(
            _xlsx_bytes({"Sheet1": [["a", "b"]]}),
            "Fields",
            sheet="Missing",
            header_row=1,
        )


def test_inspect_and_read_xlsx_with_header_row_4_and_sheet_choice():
    body = _xlsx_bytes(
        {
            "Overview": [["Export summary"]],
            "VendorData": [
                ["Vendor Extract v2"],
                ["Generated 2026-12-21"],
                [""],
                ["Source System", "Table Name", "Column Name", "SQL Type", "Vendor Note"],
                ["CRM", "customers", "email", "varchar", "Primary email"],
                ["CRM", "customers", "phone", "varchar", "Mobile"],
                ["CRM", "customers", "id", "uuid", "Key"],
                ["CRM", "customers", "status", "varchar", "Active flag"],
            ],
        }
    )
    info = inspect_table(body, "Fields", sheet="VendorData", header_row=4, sample_limit=3)
    assert info.format == "xlsx"
    assert info.sheets == ["Overview", "VendorData"]
    assert info.sheet == "VendorData"
    assert info.header_row == 4
    assert info.headers == ["Source System", "Table Name", "Column Name", "SQL Type", "Vendor Note"]
    assert len(info.sample_rows) == 3
    assert info.sample_rows[0][2] == "email"

    table = read_table(body, "VendorData", header_row=4)
    assert table.header == ["source system", "table name", "column name", "sql type", "vendor note"]
    assert len(table.rows) == 4
    assert table.rows[0].number == 5
    assert table.rows[0].cells[2] == "email"


def test_inspect_and_read_csv_with_banner_rows():
    body = (
        b"Banner line 1\n"
        b"Banner line 2\n"
        b"\n"
        b"From Field,To Field,Business Rule\n"
        b"first_name,full_name,Concatenate\n"
        b"email,email_addr,Direct copy\n"
    )

    info = inspect_table(body, "Mappings", header_row=4, sample_limit=3)
    assert info.format == "csv"
    assert info.sheets == ["CSV"]
    assert info.headers == ["From Field", "To Field", "Business Rule"]
    assert len(info.sample_rows) == 2

    table = read_table(body, "Mappings", header_row=4)
    assert table.header == ["from field", "to field", "business rule"]
    assert table.rows[0].number == 5
