"""US-1802 unit tests for Import Profile header matching and drift detection."""

from src.imports.profiles import (
    inspect_headers_with_optional_profile,
    match_profile_to_headers,
)
from src.imports.templates import TemplateKind


def test_match_profile_to_headers_applies_saved_map_and_ignores_columns():
    column_map = {
        "source_system": "system",
        "table_name": "dataset",
        "attr_code": "path",
        "sql_type": "data_type",
        "extra_noise": "ignore",
    }
    headers = ["Source System", "Table Name", "Attr Code", "SQL Type", "Extra Noise"]
    matches, missing, unmatched = match_profile_to_headers(headers, column_map, TemplateKind.FIELDS)
    assert matches == [
        ("system", "profile"),
        ("dataset", "profile"),
        ("path", "profile"),
        ("data_type", "profile"),
        (None, "profile"),
    ]
    assert missing == []
    assert unmatched == []


def test_match_profile_detects_new_column_and_missing_required():
    column_map = {
        "source_system": "system",
        "table_name": "dataset",
        "attr_code": "path",
        "sql_type": "data_type",
    }
    # Attr Code was renamed -> path is missing; Is_PII is new -> unmatched.
    headers = ["Source System", "Table Name", "RenamedCode", "SQL Type", "Is_PII"]
    matches, missing, unmatched = match_profile_to_headers(headers, column_map, TemplateKind.FIELDS)
    assert matches == [
        ("system", "profile"),
        ("dataset", "profile"),
        (None, None),
        ("data_type", "profile"),
        (None, None),
    ]
    assert missing == ["path"]
    assert unmatched == ["RenamedCode", "Is_PII"]


def test_match_profile_skips_duplicate_and_unknown_targets():
    column_map = {
        "col_a": "path",
        "col_b": "path",
        "col_c": "unknown_field",
    }
    matches, missing, unmatched = match_profile_to_headers(
        ["col_a", "col_b", "col_c"], column_map, TemplateKind.MAPPINGS
    )
    assert matches == [
        (None, None),  # 'path' is not a valid mappings target
        (None, None),
        (None, None),
    ]
    assert missing == ["target_path"]
    assert unmatched == ["col_a", "col_b", "col_c"]


def test_match_profile_prevents_duplicate_target_binding():
    column_map = {
        "dest_1": "target_path",
        "dest_2": "target_path",
    }
    matches, missing, unmatched = match_profile_to_headers(
        ["dest_1", "dest_2"], column_map, TemplateKind.MAPPINGS
    )
    assert matches == [
        ("target_path", "profile"),
        (None, None),
    ]
    assert missing == []
    assert unmatched == ["dest_2"]


def test_inspect_headers_with_optional_profile_falls_back_to_auto_match():
    headers = ["Source System", "Table Name", "AttrCode", "SQL Type"]
    matches, missing, unmatched = inspect_headers_with_optional_profile(
        headers, TemplateKind.FIELDS, None
    )
    assert matches == [
        ("system", "synonym"),
        ("dataset", "synonym"),
        (None, None),
        ("data_type", "synonym"),
    ]
    assert missing == ["path"]
    assert unmatched == ["AttrCode"]


def test_inspect_headers_with_profile_uses_saved_map():
    profile_map = {
        "attrcode": "path",
        "source_system": "system",
        "table_name": "dataset",
        "sql_type": "data_type",
    }
    headers = ["Source System", "Table Name", "AttrCode", "SQL Type", "Is_PII"]
    matches, missing, unmatched = inspect_headers_with_optional_profile(
        headers, TemplateKind.FIELDS, profile_map
    )
    assert matches == [
        ("system", "profile"),
        ("dataset", "profile"),
        ("path", "profile"),
        ("data_type", "profile"),
        (None, None),
    ]
    assert missing == []
    assert unmatched == ["Is_PII"]
