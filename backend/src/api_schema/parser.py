"""Parsers for sample JSON, OpenAPI 3.x (JSON/YAML), and JSON Schema (JSON/YAML)."""

import json
import unicodedata
from dataclasses import dataclass
from typing import Any

import yaml

from src.api_schema.exceptions import InvalidSchemaInput
from src.api_schema.schemas import (
    BodyKind,
    OpenApiBodyOption,
    OpenApiOperationOption,
    SchemaInspectResponse,
)
from src.catalogue.constants import PATH_SEPARATOR
from src.catalogue.paths import NAME_MAX
from src.catalogue.service import PATH_MAX, path_segment

_HTTP_METHODS = ("get", "put", "post", "delete", "options", "head", "patch", "trace")
_SCHEMA_KEYWORDS = frozenset(
    {"$schema", "$defs", "definitions", "properties", "type", "allOf", "anyOf", "oneOf", "$ref"}
)


@dataclass
class ParsedField:
    path: str
    name: str
    parent_path: str | None
    is_array: bool
    data_type: str
    nullable: bool = True
    description: str | None = None
    example: str | None = None


@dataclass
class ParseResult:
    fields: list[ParsedField]
    warnings: list[str]


def _validate_name_and_path(name: str, path: str) -> None:
    if not name or not name.strip():
        raise InvalidSchemaInput("Field name cannot be empty")
    if any(unicodedata.category(c) in ("Cc", "Zl", "Zp") for c in name):
        raise InvalidSchemaInput(
            f"Field name {name!r} contains line breaks, tabs, or control characters"
        )
    if len(name) > NAME_MAX:
        raise InvalidSchemaInput(f"Field name {name!r} exceeds {NAME_MAX} characters")
    if len(path.encode("utf-8")) > PATH_MAX:
        raise InvalidSchemaInput(f"Field path {path!r} exceeds {PATH_MAX} bytes")


def _join_path(parent_path: str | None, name: str, is_array: bool) -> str:
    seg = path_segment(name, is_array)
    path = f"{parent_path}{PATH_SEPARATOR}{seg}" if parent_path else seg
    _validate_name_and_path(name, path)
    return path


def _clean_text(value: Any, limit: int) -> str | None:
    if value is None:
        return None
    if isinstance(value, (dict, list)):
        text = json.dumps(value)
    else:
        text = str(value)
    text = text.strip()
    if not text:
        return None
    return text[:limit]


# --- Sample JSON (AC1) ------------------------------------------------------------------------


def _infer_primitive_type(value: Any) -> str:
    if isinstance(value, bool):
        return "boolean"
    if isinstance(value, int):
        return "integer"
    if isinstance(value, float):
        return "number"
    if isinstance(value, str):
        return "string"
    if isinstance(value, dict):
        return "object"
    if isinstance(value, list):
        return "array"
    return "string"


def _merge_object_samples(items: list[dict[str, Any]]) -> dict[str, Any]:
    merged: dict[str, Any] = {}
    for item in items:
        for k, v in item.items():
            if k not in merged or merged[k] is None:
                merged[k] = v
    return merged


def _walk_json_object(
    obj: dict[str, Any],
    parent_path: str | None,
    out: dict[str, ParsedField],
) -> None:
    for raw_key, value in obj.items():
        name = str(raw_key).strip()
        if isinstance(value, list):
            path = _join_path(parent_path, name, is_array=True)
            dict_items = [el for el in value if isinstance(el, dict)]
            non_null = [el for el in value if el is not None]

            if dict_items:
                data_type = "object"
            elif non_null:
                data_type = _infer_primitive_type(non_null[0])
            else:
                data_type = "array"

            if path not in out:
                out[path] = ParsedField(
                    path=path,
                    name=name,
                    parent_path=parent_path,
                    is_array=True,
                    data_type=data_type,
                    nullable=True,
                )
            if dict_items:
                _walk_json_object(_merge_object_samples(dict_items), path, out)
        elif isinstance(value, dict):
            path = _join_path(parent_path, name, is_array=False)
            if path not in out:
                out[path] = ParsedField(
                    path=path,
                    name=name,
                    parent_path=parent_path,
                    is_array=False,
                    data_type="object",
                    nullable=True,
                )
            _walk_json_object(value, path, out)
        else:
            path = _join_path(parent_path, name, is_array=False)
            data_type = _infer_primitive_type(value)
            if path not in out:
                out[path] = ParsedField(
                    path=path,
                    name=name,
                    parent_path=parent_path,
                    is_array=False,
                    data_type=data_type,
                    nullable=True,
                )


def parse_sample_json(content: str) -> ParseResult:
    try:
        data = json.loads(content)
    except json.JSONDecodeError as e:
        raise InvalidSchemaInput(
            f"Invalid JSON: {e.msg} (line {e.lineno}, column {e.colno})"
        ) from e

    if isinstance(data, list):
        dict_items = [el for el in data if isinstance(el, dict)]
        if not dict_items:
            raise InvalidSchemaInput("Sample JSON array must contain at least one JSON object")
        root = _merge_object_samples(dict_items)
    elif isinstance(data, dict):
        root = data
    else:
        raise InvalidSchemaInput("Sample JSON must be a JSON object or an array of objects")

    if not root:
        raise InvalidSchemaInput("Sample JSON object has no keys to import")

    out: dict[str, ParsedField] = {}
    _walk_json_object(root, None, out)
    return ParseResult(fields=list(out.values()), warnings=[])


# --- Shared YAML/JSON + $ref + OpenAPI / JSON Schema (AC2, AC3, AC6) ---------------------------


def _parse_yaml_or_json(content: str) -> dict[str, Any]:
    try:
        doc = yaml.safe_load(content)
    except yaml.YAMLError as e:
        raise InvalidSchemaInput(f"Invalid JSON or YAML: {e}") from e
    if not isinstance(doc, dict):
        raise InvalidSchemaInput("Schema document must be a JSON or YAML object")
    return doc


def _unescape_pointer(token: str) -> str:
    return token.replace("~1", "/").replace("~0", "~")


def _resolve_pointer(ref: str, root_doc: dict[str, Any]) -> Any:
    if ref == "#":
        return root_doc
    if not ref.startswith("#/"):
        return None
    cur: Any = root_doc
    for part in ref[2:].split("/"):
        key = _unescape_pointer(part)
        if isinstance(cur, dict) and key in cur:
            cur = cur[key]
        else:
            return None
    return cur


def _is_openapi_doc(doc: dict[str, Any]) -> bool:
    return "openapi" in doc or "swagger" in doc


def _validate_openapi_doc(doc: dict[str, Any]) -> None:
    version = doc.get("openapi")
    if not isinstance(version, str) or not version.startswith("3."):
        raise InvalidSchemaInput(
            "Expected an OpenAPI 3.x document (missing or unsupported 'openapi' version)"
        )
    paths = doc.get("paths")
    if paths is not None and not isinstance(paths, dict):
        raise InvalidSchemaInput("Invalid OpenAPI document: 'paths' must be an object")


def _is_json_schema_doc(doc: dict[str, Any]) -> bool:
    return any(k in doc for k in _SCHEMA_KEYWORDS)


def _deref_component(
    obj: Any, root_doc: dict[str, Any], active: frozenset[str] = frozenset()
) -> dict[str, Any] | None:
    """Resolve shallow $ref on OpenAPI requestBody / response objects."""
    if not isinstance(obj, dict):
        return None
    ref = obj.get("$ref")
    if isinstance(ref, str):
        if ref in active:
            return None
        target = _resolve_pointer(ref, root_doc)
        if isinstance(target, dict):
            merged = {**target, **{k: v for k, v in obj.items() if k != "$ref"}}
            return _deref_component(merged, root_doc, active | {ref})
        return None
    return obj


def _sort_content_types(types: list[str]) -> list[str]:
    def key(ct: str) -> tuple[int, str]:
        low = ct.lower()
        if low == "application/json":
            return (0, low)
        if "json" in low:
            return (1, low)
        return (2, low)

    return sorted(types, key=key)


def inspect_schema_document(content: str) -> SchemaInspectResponse:
    doc = _parse_yaml_or_json(content)
    if _is_openapi_doc(doc):
        _validate_openapi_doc(doc)
        paths = doc.get("paths") or {}
        operations: list[OpenApiOperationOption] = []
        for path_str, path_item in paths.items():
            if not isinstance(path_item, dict):
                continue
            for method in _HTTP_METHODS:
                op = path_item.get(method)
                if not isinstance(op, dict):
                    continue
                bodies: list[OpenApiBodyOption] = []

                req_body = _deref_component(op.get("requestBody"), doc)
                if req_body and isinstance(req_body.get("content"), dict):
                    req_desc = _clean_text(req_body.get("description"), 500)
                    for ct in _sort_content_types([str(k) for k in req_body["content"]]):
                        media = req_body["content"].get(ct)
                        if isinstance(media, dict) and "schema" in media:
                            bodies.append(
                                OpenApiBodyOption(
                                    id=f"request:{ct}",
                                    kind="request",
                                    status_code=None,
                                    content_type=ct,
                                    description=req_desc,
                                )
                            )

                responses = op.get("responses")
                if isinstance(responses, dict):
                    for raw_code, raw_resp in responses.items():
                        code = str(raw_code)
                        resp = _deref_component(raw_resp, doc)
                        if resp and isinstance(resp.get("content"), dict):
                            resp_desc = _clean_text(resp.get("description"), 500)
                            for ct in _sort_content_types([str(k) for k in resp["content"]]):
                                media = resp["content"].get(ct)
                                if isinstance(media, dict) and "schema" in media:
                                    bodies.append(
                                        OpenApiBodyOption(
                                            id=f"response:{code}:{ct}",
                                            kind="response",
                                            status_code=code,
                                            content_type=ct,
                                            description=resp_desc,
                                        )
                                    )

                if bodies:
                    operations.append(
                        OpenApiOperationOption(
                            method=method.upper(),
                            path=str(path_str),
                            operation_id=_clean_text(op.get("operationId"), 200),
                            summary=_clean_text(op.get("summary") or op.get("description"), 200),
                            bodies=bodies,
                        )
                    )
        return SchemaInspectResponse(format="openapi", operations=operations)

    if _is_json_schema_doc(doc):
        return SchemaInspectResponse(format="json_schema", operations=[])

    raise InvalidSchemaInput("Document is neither an OpenAPI 3.x specification nor a JSON Schema")


def _resolve_schema(
    schema: Any,
    root_doc: dict[str, Any],
    active_refs: frozenset[str],
    current_path: str,
    warnings: list[str],
) -> tuple[dict[str, Any], frozenset[str], bool]:
    """Resolve $ref chains, returning (resolved_schema, next_active_refs, is_circular)."""
    if not isinstance(schema, dict):
        return {}, active_refs, False

    cur = schema
    refs = active_refs
    while "$ref" in cur:
        ref = cur.get("$ref")
        if not isinstance(ref, str):
            break
        if ref in refs:
            loc = current_path or "root"
            msg = f"Circular $ref detected at '{loc}': {ref} (expansion stopped)"
            if msg not in warnings:
                warnings.append(msg)
            return {}, refs, True
        target = _resolve_pointer(ref, root_doc)
        if not isinstance(target, dict):
            loc = current_path or "root"
            msg = f"Unresolved $ref at '{loc}': {ref}"
            if msg not in warnings:
                warnings.append(msg)
            return {k: v for k, v in cur.items() if k != "$ref"}, refs, False
        refs = refs | {ref}
        siblings = {k: v for k, v in cur.items() if k != "$ref"}
        cur = {**target, **siblings}

    return cur, refs, False


def _merge_all_of(
    subschemas: list[Any],
    root_doc: dict[str, Any],
    active_refs: frozenset[str],
    current_path: str,
    warnings: list[str],
) -> tuple[dict[str, Any], frozenset[str], bool]:
    merged_props: dict[str, Any] = {}
    merged_required: list[str] = []
    merged_type: Any = None
    merged_desc: Any = None
    merged_nullable: bool | None = None
    refs = active_refs

    for sub in subschemas:
        resolved, sub_refs, is_circ = _resolve_schema(
            sub, root_doc, active_refs, current_path, warnings
        )
        if is_circ:
            return {}, refs, True
        refs = refs | sub_refs
        if isinstance(resolved.get("allOf"), list):
            nested, sub_refs2, is_circ2 = _merge_all_of(
                resolved["allOf"], root_doc, refs, current_path, warnings
            )
            if is_circ2:
                return {}, refs, True
            resolved = {**resolved, **nested}
            refs = refs | sub_refs2
        if isinstance(resolved.get("properties"), dict):
            merged_props.update(resolved["properties"])
        if isinstance(resolved.get("required"), list):
            for r in resolved["required"]:
                if isinstance(r, str) and r not in merged_required:
                    merged_required.append(r)
        if merged_type is None and "type" in resolved:
            merged_type = resolved["type"]
        if merged_desc is None and "description" in resolved:
            merged_desc = resolved["description"]
        if resolved.get("nullable") is True:
            merged_nullable = True

    out: dict[str, Any] = {}
    if merged_type is not None:
        out["type"] = merged_type
    if merged_props:
        out["properties"] = merged_props
    if merged_required:
        out["required"] = merged_required
    if merged_desc is not None:
        out["description"] = merged_desc
    if merged_nullable is not None:
        out["nullable"] = merged_nullable
    return out, refs, False


def _extract_type_and_nullability(
    schema: dict[str, Any],
    is_required: bool,
    root_doc: dict[str, Any],
    active_refs: frozenset[str],
    current_path: str,
    warnings: list[str],
) -> tuple[str, bool, dict[str, Any], frozenset[str], bool]:
    """Determine (data_type, nullable, effective_schema, next_refs, is_circular)."""
    effective = schema
    refs = active_refs
    explicit_nullable = bool(schema.get("nullable") is True)

    if isinstance(schema.get("allOf"), list):
        merged, refs, is_circ = _merge_all_of(
            schema["allOf"], root_doc, refs, current_path, warnings
        )
        if is_circ:
            return "object", True, {}, refs, True
        effective = {**schema, **merged}
        if effective.get("nullable") is True:
            explicit_nullable = True

    for combiner in ("oneOf", "anyOf"):
        variants = effective.get(combiner)
        if isinstance(variants, list) and variants:
            non_null: list[dict[str, Any]] = []
            for v in variants:
                res_v, v_refs, is_circ = _resolve_schema(v, root_doc, refs, current_path, warnings)
                if is_circ:
                    return "object", True, {}, refs, True
                if res_v.get("type") == "null":
                    explicit_nullable = True
                else:
                    non_null.append((res_v, v_refs))  # type: ignore[arg-type]
            if len(non_null) == 1:
                chosen, chosen_refs = non_null[0]  # type: ignore[misc]
                effective = {**effective, **chosen}
                refs = refs | chosen_refs
            elif non_null:
                chosen, chosen_refs = non_null[0]  # type: ignore[misc]
                effective = {**effective, **chosen}
                refs = refs | chosen_refs

    raw_type = effective.get("type")
    if isinstance(raw_type, list):
        if "null" in raw_type:
            explicit_nullable = True
        non_null_types = [t for t in raw_type if t != "null" and isinstance(t, str)]
        data_type = non_null_types[0] if non_null_types else "string"
    elif isinstance(raw_type, str):
        data_type = raw_type
    elif "properties" in effective:
        data_type = "object"
    elif "items" in effective:
        data_type = "array"
    else:
        data_type = "string"

    nullable = True if explicit_nullable else (not is_required)
    return data_type, nullable, effective, refs, False


def _walk_schema_properties(
    schema: dict[str, Any],
    parent_path: str | None,
    root_doc: dict[str, Any],
    active_refs: frozenset[str],
    out: dict[str, ParsedField],
    warnings: list[str],
) -> None:
    props = schema.get("properties")
    if not isinstance(props, dict):
        return
    required_set = {
        str(r) for r in schema.get("required", []) if isinstance(r, (str, int, float, bool))
    }

    for raw_key, raw_prop in props.items():
        name = str(raw_key).strip()
        is_req = name in required_set
        prelim_path = _join_path(parent_path, name, is_array=False)

        resolved, next_refs, is_circ = _resolve_schema(
            raw_prop, root_doc, active_refs, prelim_path, warnings
        )
        if is_circ:
            if prelim_path not in out:
                out[prelim_path] = ParsedField(
                    path=prelim_path,
                    name=name,
                    parent_path=parent_path,
                    is_array=False,
                    data_type="object",
                    nullable=not is_req,
                    description=_clean_text(
                        raw_prop.get("description") if isinstance(raw_prop, dict) else None, 4000
                    ),
                )
            continue

        data_type, nullable, effective, next_refs, is_circ2 = _extract_type_and_nullability(
            resolved, is_req, root_doc, next_refs, prelim_path, warnings
        )
        if is_circ2:
            if prelim_path not in out:
                out[prelim_path] = ParsedField(
                    path=prelim_path,
                    name=name,
                    parent_path=parent_path,
                    is_array=False,
                    data_type="object",
                    nullable=nullable,
                )
            continue

        desc = _clean_text(effective.get("description"), 4000)
        example = _clean_text(effective.get("example"), 1000)

        if data_type == "array":
            path = _join_path(parent_path, name, is_array=True)
            items_raw = effective.get("items")
            if isinstance(items_raw, dict):
                items_res, item_refs, item_circ = _resolve_schema(
                    items_raw, root_doc, next_refs, path, warnings
                )
                if item_circ:
                    if path not in out:
                        out[path] = ParsedField(
                            path=path,
                            name=name,
                            parent_path=parent_path,
                            is_array=True,
                            data_type="object",
                            nullable=nullable,
                            description=desc,
                            example=example,
                        )
                    continue
                item_type, _, item_eff, item_refs, item_circ2 = _extract_type_and_nullability(
                    items_res, False, root_doc, item_refs, path, warnings
                )
                elem_type = item_type if item_type else "array"
                if path not in out:
                    out[path] = ParsedField(
                        path=path,
                        name=name,
                        parent_path=parent_path,
                        is_array=True,
                        data_type=elem_type,
                        nullable=nullable,
                        description=desc,
                        example=example,
                    )
                if not item_circ2 and isinstance(item_eff.get("properties"), dict):
                    _walk_schema_properties(item_eff, path, root_doc, item_refs, out, warnings)
            else:
                if path not in out:
                    out[path] = ParsedField(
                        path=path,
                        name=name,
                        parent_path=parent_path,
                        is_array=True,
                        data_type="array",
                        nullable=nullable,
                        description=desc,
                        example=example,
                    )
        else:
            path = prelim_path
            if path not in out:
                out[path] = ParsedField(
                    path=path,
                    name=name,
                    parent_path=parent_path,
                    is_array=False,
                    data_type=data_type,
                    nullable=nullable,
                    description=desc,
                    example=example,
                )
            if isinstance(effective.get("properties"), dict):
                _walk_schema_properties(effective, path, root_doc, next_refs, out, warnings)


def _extract_from_root_schema(root_schema: Any, root_doc: dict[str, Any]) -> ParseResult:
    warnings: list[str] = []
    active = frozenset({"#"}) if root_schema is root_doc else frozenset()
    resolved, next_refs, is_circ = _resolve_schema(root_schema, root_doc, active, "", warnings)
    if is_circ:
        return ParseResult(fields=[], warnings=warnings)

    data_type, _, effective, next_refs, is_circ2 = _extract_type_and_nullability(
        resolved, True, root_doc, next_refs, "", warnings
    )
    if is_circ2:
        return ParseResult(fields=[], warnings=warnings)

    if data_type == "array" and isinstance(effective.get("items"), dict):
        items_res, item_refs, item_circ = _resolve_schema(
            effective["items"], root_doc, next_refs, "", warnings
        )
        if item_circ:
            return ParseResult(fields=[], warnings=warnings)
        _, _, effective, next_refs, _ = _extract_type_and_nullability(
            items_res, True, root_doc, item_refs, "", warnings
        )

    out: dict[str, ParsedField] = {}
    _walk_schema_properties(effective, None, root_doc, next_refs, out, warnings)
    if not out and not warnings:
        raise InvalidSchemaInput("Selected schema has no object properties to import")
    return ParseResult(fields=list(out.values()), warnings=warnings)


def parse_openapi(
    content: str,
    method: str | None,
    operation_path: str | None,
    body_kind: BodyKind | None,
    status_code: str | None,
    content_type: str | None,
) -> ParseResult:
    doc = _parse_yaml_or_json(content)
    _validate_openapi_doc(doc)

    if not method or not operation_path or not body_kind:
        raise InvalidSchemaInput(
            "OpenAPI import requires operation method, operation_path, and body_kind"
        )

    paths = doc.get("paths") or {}
    path_item = paths.get(operation_path)
    if not isinstance(path_item, dict):
        raise InvalidSchemaInput(f"Operation path {operation_path!r} not found in OpenAPI spec")

    op = path_item.get(method.lower())
    if not isinstance(op, dict):
        raise InvalidSchemaInput(f"Method {method.upper()} not found for path {operation_path!r}")

    if body_kind == "request":
        container = _deref_component(op.get("requestBody"), doc)
        if not container:
            raise InvalidSchemaInput(f"No requestBody found on {method.upper()} {operation_path}")
    else:
        responses = op.get("responses")
        if not isinstance(responses, dict) or not status_code:
            raise InvalidSchemaInput("Response status_code is required for response body import")
        raw_resp = responses.get(status_code)
        if raw_resp is None and status_code.isdigit():
            raw_resp = responses.get(int(status_code))
        container = _deref_component(raw_resp, doc)
        if not container:
            raise InvalidSchemaInput(
                f"Response {status_code!r} not found on {method.upper()} {operation_path}"
            )

    content_map = container.get("content")
    if not isinstance(content_map, dict) or not content_map:
        raise InvalidSchemaInput("Selected OpenAPI body has no content media types")

    ct = content_type
    if not ct or ct not in content_map:
        ct = _sort_content_types([str(k) for k in content_map])[0]
    media = content_map.get(ct)
    if not isinstance(media, dict) or "schema" not in media:
        raise InvalidSchemaInput(f"Media type {ct!r} has no schema")

    return _extract_from_root_schema(media["schema"], doc)


def parse_json_schema(content: str) -> ParseResult:
    doc = _parse_yaml_or_json(content)
    if _is_openapi_doc(doc):
        raise InvalidSchemaInput(
            "This looks like an OpenAPI specification; use the OpenAPI mode instead"
        )
    if not _is_json_schema_doc(doc):
        raise InvalidSchemaInput(
            "Invalid JSON Schema: expected 'type', 'properties', or schema keywords"
        )
    return _extract_from_root_schema(doc, doc)
