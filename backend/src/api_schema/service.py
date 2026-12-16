"""Preview and apply API schema imports (US-606)."""

import uuid

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.api_schema.exceptions import InvalidSchemaInput
from src.api_schema.parser import (
    ParsedField,
    ParseResult,
    parse_json_schema,
    parse_openapi,
    parse_sample_json,
)
from src.api_schema.schemas import (
    SchemaApplyResponse,
    SchemaFieldDiff,
    SchemaImportRequest,
    SchemaPreviewCounts,
    SchemaPreviewResponse,
)
from src.catalogue.constants import CASE_INSENSITIVE_KINDS, PATH_SEPARATOR
from src.catalogue.models import Dataset, Field
from src.catalogue.service import fields_to_out, get_dataset, list_fields, path_segment


def extract_fields(req: SchemaImportRequest) -> ParseResult:
    if req.kind == "sample_json":
        return parse_sample_json(req.content)
    if req.kind == "openapi":
        return parse_openapi(
            req.content,
            req.method,
            req.operation_path,
            req.body_kind,
            req.status_code,
            req.content_type,
        )
    return parse_json_schema(req.content)


def _twin_path(pf: ParsedField) -> str:
    seg = path_segment(pf.name, not pf.is_array)
    return f"{pf.parent_path}{PATH_SEPARATOR}{seg}" if pf.parent_path else seg


def _compute_diff(
    dataset: Dataset,
    existing_fields: list[Field],
    parsed: ParseResult,
) -> tuple[list[SchemaFieldDiff], list[SchemaFieldDiff], list[SchemaFieldDiff]]:
    existing_by_path = {f.path: f for f in existing_fields}
    lower_by_path = (
        {f.path.lower(): f.path for f in existing_fields}
        if dataset.kind in CASE_INSENSITIVE_KINDS
        else {}
    )

    new_diffs: list[SchemaFieldDiff] = []
    changed_diffs: list[SchemaFieldDiff] = []
    unchanged_diffs: list[SchemaFieldDiff] = []

    for pf in parsed.fields:
        twin = _twin_path(pf)
        if twin in existing_by_path:
            raise InvalidSchemaInput(
                f"{twin} already exists, so {pf.path} would conflict with its array flag"
            )

        if pf.path not in existing_by_path:
            if dataset.kind in CASE_INSENSITIVE_KINDS:
                clash = lower_by_path.get(pf.path.lower())
                if clash is not None and clash != pf.path:
                    raise InvalidSchemaInput(
                        f"{pf.path} differs only in case from existing field {clash}"
                    )
            new_diffs.append(
                SchemaFieldDiff(
                    path=pf.path,
                    name=pf.name,
                    parent_path=pf.parent_path,
                    is_array=pf.is_array,
                    data_type=pf.data_type,
                    nullable=pf.nullable,
                    description=pf.description,
                    example=pf.example,
                )
            )
            continue

        ex = existing_by_path[pf.path]
        changes: list[str] = []
        if ex.data_type != pf.data_type:
            changes.append(f"type: {ex.data_type} -> {pf.data_type}")
        if ex.is_array != pf.is_array:
            changes.append(f"array: {ex.is_array} -> {pf.is_array}")
        if ex.nullable != pf.nullable:
            changes.append(f"nullable: {ex.nullable} -> {pf.nullable}")

        eff_desc = pf.description if pf.description is not None else ex.description
        if eff_desc != ex.description:
            changes.append("description")

        eff_example = pf.example if pf.example is not None else ex.example
        if eff_example != ex.example:
            changes.append("example")

        diff = SchemaFieldDiff(
            path=pf.path,
            name=pf.name,
            parent_path=pf.parent_path,
            is_array=pf.is_array,
            data_type=pf.data_type,
            nullable=pf.nullable,
            description=eff_desc,
            example=eff_example,
            changes=changes,
        )
        if changes:
            changed_diffs.append(diff)
        else:
            unchanged_diffs.append(diff)

    return new_diffs, changed_diffs, unchanged_diffs


async def preview_schema_import(
    db: AsyncSession, dataset_id: uuid.UUID, req: SchemaImportRequest
) -> SchemaPreviewResponse:
    dataset = await get_dataset(db, dataset_id)
    parsed = extract_fields(req)
    existing = list(await db.scalars(select(Field).where(Field.dataset_id == dataset_id)))
    new_diffs, changed_diffs, unchanged_diffs = _compute_diff(dataset, existing, parsed)
    return SchemaPreviewResponse(
        counts=SchemaPreviewCounts(
            new=len(new_diffs),
            changed=len(changed_diffs),
            unchanged=len(unchanged_diffs),
        ),
        new=new_diffs,
        changed=changed_diffs,
        unchanged=unchanged_diffs,
        warnings=parsed.warnings,
    )


async def apply_schema_import(
    db: AsyncSession, dataset_id: uuid.UUID, req: SchemaImportRequest
) -> SchemaApplyResponse:
    dataset = await get_dataset(db, dataset_id)
    parsed = extract_fields(req)
    existing = list(await db.scalars(select(Field).where(Field.dataset_id == dataset_id)))
    new_diffs, changed_diffs, unchanged_diffs = _compute_diff(dataset, existing, parsed)

    path_to_field: dict[str, Field] = {f.path: f for f in existing}
    changed_by_path = {d.path: d for d in changed_diffs}

    try:
        for diff in new_diffs:
            parent = path_to_field.get(diff.parent_path) if diff.parent_path else None
            field = Field(
                dataset_id=dataset.id,
                parent_field_id=parent.id if parent else None,
                name=diff.name,
                path=diff.path,
                is_array=diff.is_array,
                data_type=diff.data_type,
                nullable=diff.nullable,
                description=diff.description,
                example=diff.example,
            )
            db.add(field)
            await db.flush()
            path_to_field[diff.path] = field

        for path, diff in changed_by_path.items():
            field = path_to_field[path]
            field.data_type = diff.data_type
            field.is_array = diff.is_array
            field.nullable = diff.nullable
            field.description = diff.description
            field.example = diff.example

        await db.commit()
    except IntegrityError as e:
        await db.rollback()
        raise InvalidSchemaInput("Catalogue changed during schema import; please retry") from e

    all_fields = await list_fields(db, dataset_id)
    return SchemaApplyResponse(
        created=len(new_diffs),
        updated=len(changed_diffs),
        unchanged=len(unchanged_diffs),
        warnings=parsed.warnings,
        fields=await fields_to_out(db, all_fields),
    )
