"""US-1801: Column normalization, auto-matching, and remapping for flexible imports."""

from __future__ import annotations

import json
import re

from src.imports.exceptions import ImportFileInvalid
from src.imports.reader import Row, Table
from src.imports.templates import TEMPLATES, TemplateKind

_SEP_RE = re.compile(r"[\s\-/.]+")
_MULTI_UNDERSCORE_RE = re.compile(r"_+")

# Built-in header synonyms mapped to canonical template column names.
_SYNONYMS: dict[TemplateKind, dict[str, tuple[str, ...]]] = {
    TemplateKind.FIELDS: {
        "system": ("system_name", "source_system", "app", "application", "application_name"),
        "system_kind": ("sys_kind", "system_type", "app_type"),
        "dataset": (
            "dataset_name",
            "table",
            "table_name",
            "entity",
            "entity_name",
            "endpoint",
            "screen",
            "file",
            "object",
            "object_name",
        ),
        "dataset_kind": ("table_type", "dataset_type", "object_type", "entity_type"),
        "path": (
            "column",
            "column_name",
            "col",
            "col_name",
            "field",
            "field_name",
            "field_path",
            "attribute",
            "attribute_name",
            "name",
        ),
        "data_type": ("type", "datatype", "col_type", "column_type", "sql_type", "field_type"),
        "length": ("len", "max_length", "max_len", "size", "char_length"),
        "precision": ("prec", "numeric_precision", "digits"),
        "scale": ("numeric_scale", "decimal_places", "decimals"),
        "nullable": ("is_nullable", "null", "allow_null", "allows_null", "optional"),
        "is_key": ("key", "pk", "primary_key", "is_pk", "is_primary_key", "key_field"),
        "sensitive": ("pii", "is_pii", "is_sensitive", "personal_data", "confidential"),
        "business_name": ("business_term", "display_name", "friendly_name"),
        "description": (
            "desc",
            "comment",
            "comments",
            "definition",
            "business_description",
            "notes",
            "note",
        ),
        "example": ("sample", "sample_value", "example_value"),
        "allowed_values": ("code_list", "valid_values", "permitted_values"),
    },
    TemplateKind.MAPPINGS: {
        "source_paths": (
            "source",
            "source_path",
            "source_field",
            "source_fields",
            "source_column",
            "source_columns",
            "from",
            "from_field",
            "input",
            "input_field",
            "src",
            "src_path",
            "src_field",
        ),
        "target_path": (
            "target",
            "target_field",
            "target_column",
            "to",
            "to_field",
            "output",
            "output_field",
            "dst",
            "dst_path",
            "destination",
            "destination_field",
        ),
        "transform_type": (
            "transform",
            "transformation",
            "transformation_type",
            "mapping_type",
            "rule_type",
        ),
        "rule": (
            "business_rule",
            "transform_rule",
            "transformation_rule",
            "logic",
            "expression",
            "formula",
            "reason",
            "derivation",
        ),
        "note": ("notes", "comment", "comments", "remark", "remarks"),
        "open_question": ("question", "has_question", "is_question", "flag"),
    },
}


def normalize_header(raw: str) -> str:
    """Lowercase and collapse whitespace/punctuation separators to underscores."""
    cleaned = raw.strip().lower()
    cleaned = _SEP_RE.sub("_", cleaned)
    cleaned = _MULTI_UNDERSCORE_RE.sub("_", cleaned).strip("_")
    return cleaned


def auto_match_headers(
    headers: list[str], kind: TemplateKind
) -> list[tuple[str | None, str | None]]:
    """Return ``(target_column, match_kind)`` for each incoming header.

    ``match_kind`` is one of ``"exact"``, ``"normalized"``, ``"synonym"``, or ``None``.
    Each target column is auto-bound at most once (first match wins).
    """
    template = TEMPLATES[kind]
    canonical = [c.name for c in template.columns]
    canonical_set = set(canonical)
    synonym_lookup: dict[str, str] = {}
    for target, syns in _SYNONYMS[kind].items():
        for syn in syns:
            synonym_lookup[normalize_header(syn)] = target

    used: set[str] = set()
    results: list[tuple[str | None, str | None]] = [(None, None)] * len(headers)

    # Pass 1: exact matches (case-sensitive stripped)
    for i, h in enumerate(headers):
        stripped = h.strip()
        if stripped in canonical_set and stripped not in used:
            results[i] = (stripped, "exact")
            used.add(stripped)

    # Pass 2: normalized matches (case, whitespace, hyphen/underscore/slash/dot)
    for i, h in enumerate(headers):
        if results[i][0] is not None:
            continue
        norm = normalize_header(h)
        if norm in canonical_set and norm not in used:
            results[i] = (norm, "normalized")
            used.add(norm)

    # Pass 3: synonym matches
    for i, h in enumerate(headers):
        if results[i][0] is not None:
            continue
        norm = normalize_header(h)
        target = synonym_lookup.get(norm)
        if target is not None and target not in used:
            results[i] = (target, "synonym")
            used.add(target)

    return results


def missing_required_columns(kind: TemplateKind, mapped_targets: set[str]) -> list[str]:
    """Return canonical names of required target columns missing from ``mapped_targets``."""
    return [c.name for c in TEMPLATES[kind].columns if c.required and c.name not in mapped_targets]


def parse_column_map_param(raw: str | None) -> dict[str, str] | None:
    """Parse an optional JSON object query parameter into ``dict[str, str]``."""
    if raw is None or not raw.strip():
        return None
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError as e:
        raise ImportFileInvalid("column_map must be valid JSON.") from e
    if not isinstance(parsed, dict):
        raise ImportFileInvalid("column_map must be a JSON object mapping columns to fields.")
    result: dict[str, str] = {}
    for k, v in parsed.items():
        if not isinstance(k, str) or (v is not None and not isinstance(v, str)):
            raise ImportFileInvalid("column_map keys and values must be strings.")
        result[k] = "" if v is None else v.strip()
    return result


def apply_column_map(table: Table, column_map: dict[str, str], kind: TemplateKind) -> Table:
    """Remap ``table`` columns onto canonical template names.

    ``column_map`` keys may be 0-based column index strings (e.g. ``"0"``) or header names
    (matched exactly or normalized). Values set to ``""`` or ``"ignore"`` are dropped.
    """
    template = TEMPLATES[kind]
    allowed = {c.name for c in template.columns} | set(template.export_only)

    norm_map = {normalize_header(k): v for k, v in column_map.items()}
    new_header: list[str] = []
    keep_indices: list[int] = []
    seen_targets: set[str] = set()

    for idx, raw_header in enumerate(table.header):
        target = column_map.get(str(idx))
        if target is None:
            target = column_map.get(raw_header)
        if target is None:
            target = norm_map.get(normalize_header(raw_header))
        if not target or target.lower() == "ignore":
            continue
        target_clean = target.strip().lower()
        if target_clean not in allowed:
            raise ImportFileInvalid(f'Unknown target column "{target}".')
        if target_clean in seen_targets:
            raise ImportFileInvalid(f'Target column "{target_clean}" is mapped more than once.')
        seen_targets.add(target_clean)
        new_header.append(target_clean)
        keep_indices.append(idx)

    remapped_rows: list[Row] = []
    for row in table.rows:
        cells = [row.cells[i] if i < len(row.cells) else "" for i in keep_indices]
        decimals = frozenset(
            new_i for new_i, old_i in enumerate(keep_indices) if old_i in row.decimal_cells
        )
        remapped_rows.append(Row(row.number, cells, decimals))

    return Table(header=new_header, rows=remapped_rows)
