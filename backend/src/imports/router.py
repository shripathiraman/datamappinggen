"""E5 bulk import. US-501: template downloads and the column guide the import page shows.
US-502: preview and import of catalogue fields. US-503: preview and import of one hop's
mappings."""

import uuid
from collections import Counter
from dataclasses import asdict
from typing import Annotated

from fastapi import APIRouter, Query, Request, Response
from sqlalchemy.exc import IntegrityError

from src.auth.dependencies import CurrentUser, DbSession, Writer
from src.imports.exceptions import (
    CatalogueChangedDuringImport,
    CatalogueChangedDuringPreview,
    ImportFileTooLarge,
)
from src.imports.fields import FieldImporter, ImportOutcome
from src.imports.mappings import MappingImporter, MappingImportOutcome
from src.imports.reader import MAX_BYTES, read_table
from src.imports.schemas import (
    FieldImportCounts,
    FieldImportResult,
    FieldImportRow,
    MappingImportCounts,
    MappingImportResult,
    MappingImportRow,
    TemplateColumnOut,
    TemplateOut,
)
from src.imports.templates import (
    FIELDS,
    MAPPINGS,
    TEMPLATES,
    Template,
    TemplateKind,
    to_csv,
    to_xlsx,
)

router = APIRouter(prefix="/imports", tags=["imports"])

_XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def _out(request: Request, t: Template) -> TemplateOut:
    def url(route: str) -> str:
        # Relative to the site, and follows the router prefix if it ever moves.
        root = request.scope.get("root_path", "")
        return root + str(request.app.url_path_for(route, kind=t.kind.value))

    return TemplateOut(
        kind=t.kind,
        title=t.title,
        summary=t.summary,
        xlsx_url=url("download_xlsx_template"),
        csv_url=url("download_csv_template"),
        columns=[
            TemplateColumnOut(
                name=c.name,
                required=c.required,
                description=c.description,
                example=c.example,
                choices=list(c.choices),
            )
            for c in t.columns
        ],
    )


def _download(body: bytes, media_type: str, filename: str) -> Response:
    return Response(
        content=body,
        media_type=media_type,
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "no-store",
        },
    )


@router.get("/templates", response_model=list[TemplateOut])
async def list_templates(request: Request, _: CurrentUser) -> list[TemplateOut]:
    """US-501: each import template with its columns, so the page can explain them."""
    return [_out(request, t) for t in TEMPLATES.values()]


@router.get(
    "/templates/{kind}.xlsx",
    response_class=Response,
    responses={200: {"content": {_XLSX: {}}, "description": "Excel workbook"}},
)
async def download_xlsx_template(kind: TemplateKind, _: CurrentUser) -> Response:
    """US-501: header row, example row and a README sheet explaining each column."""
    t = TEMPLATES[kind]
    return _download(to_xlsx(t), _XLSX, f"{t.filename_stem}.xlsx")


@router.get(
    "/templates/{kind}.csv",
    response_class=Response,
    responses={200: {"content": {"text/csv": {}}, "description": "CSV file"}},
)
async def download_csv_template(kind: TemplateKind, _: CurrentUser) -> Response:
    """US-501: header row and example row. CSV has no sheets, so the column guide is on the
    import page and in the Excel template's README sheet."""
    t = TEMPLATES[kind]
    return _download(to_csv(t), "text/csv; charset=utf-8", f"{t.filename_stem}.csv")


# --- US-502 field import ----------------------------------------------------------------------

_UPLOAD_BODY = {
    "required": True,
    "description": "The file's bytes as the request body: an .xlsx workbook or a CSV file.",
    "content": {
        _XLSX: {"schema": {"type": "string", "format": "binary"}},
        "text/csv": {"schema": {"type": "string", "format": "binary"}},
        "application/octet-stream": {"schema": {"type": "string", "format": "binary"}},
    },
}
CreateMissing = Annotated[
    bool, Query(description="Create systems and datasets the file names but the catalogue lacks.")
]


async def _read_body(request: Request) -> bytes:
    """The raw upload, refused past MAX_BYTES without reading the rest."""
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > MAX_BYTES:
        raise ImportFileTooLarge()
    body = bytearray()
    async for chunk in request.stream():
        body += chunk
        if len(body) > MAX_BYTES:
            raise ImportFileTooLarge()
    return bytes(body)


def _result(outcome: ImportOutcome, committed: bool) -> FieldImportResult:
    counts = Counter(r.status for r in outcome.rows)
    return FieldImportResult(
        committed=committed,
        counts=FieldImportCounts(**{s: counts[s] for s in FieldImportCounts.model_fields}),
        systems_created=outcome.systems_created,
        datasets_created=outcome.datasets_created,
        rows=[FieldImportRow(**asdict(r)) for r in outcome.rows],
    )


async def _import_fields(
    request: Request, db: DbSession, create_missing: bool, commit: bool
) -> FieldImportResult:
    table = read_table(await _read_body(request), FIELDS.sheet)
    try:
        outcome = await FieldImporter(db, create_missing).run(table)
        if commit:
            await db.commit()
        else:
            await db.rollback()
    except IntegrityError as e:  # a name or path written by someone else meanwhile
        await db.rollback()
        if commit:
            raise CatalogueChangedDuringImport() from e
        raise CatalogueChangedDuringPreview() from e
    return _result(outcome, committed=commit)


@router.post(
    "/fields/preview", response_model=FieldImportResult, openapi_extra={"requestBody": _UPLOAD_BODY}
)
async def preview_field_import(
    request: Request, _: Writer, db: DbSession, create_missing: CreateMissing = False
) -> FieldImportResult:
    """US-502 AC1: every row marked new, update, unchanged or error. Saves nothing."""
    return await _import_fields(request, db, create_missing, commit=False)


@router.post(
    "/fields", response_model=FieldImportResult, openapi_extra={"requestBody": _UPLOAD_BODY}
)
async def import_fields(
    request: Request, _: Writer, db: DbSession, create_missing: CreateMissing = False
) -> FieldImportResult:
    """US-502 AC2-4: writes the valid rows in one transaction and skips the rest. The file is
    checked again rather than trusting an earlier preview, since the catalogue may have moved."""
    return await _import_fields(request, db, create_missing, commit=True)


# --- US-503 mapping import --------------------------------------------------------------------

_HOP = "/flows/{flow_id}/hops/{source_node_id}/{target_node_id}/mappings"
CreateMissingFields = Annotated[
    bool,
    Query(
        description="Create fields the file names but the hop's datasets lack (data type "
        '"unknown"), instead of reporting those rows as errors.'
    ),
]
_HOP_ERRORS = {
    404: {"description": "Flow or node not found"},
    422: {
        "description": "The file can't be read, the nodes aren't adjacent, or a node has no dataset"
    },
}


def _mapping_result(outcome: MappingImportOutcome, committed: bool) -> MappingImportResult:
    counts = Counter(r.status for r in outcome.rows)
    return MappingImportResult(
        committed=committed,
        counts=MappingImportCounts(**{s: counts[s] for s in MappingImportCounts.model_fields}),
        fields_created=outcome.fields_created,
        rows=[MappingImportRow(**asdict(r)) for r in outcome.rows],
    )


async def _import_mappings(
    request: Request,
    db: DbSession,
    flow_id: uuid.UUID,
    source_node_id: uuid.UUID,
    target_node_id: uuid.UUID,
    create_missing: bool,
    commit: bool,
) -> MappingImportResult:
    table = read_table(await _read_body(request), MAPPINGS.sheet)
    importer = MappingImporter(db, flow_id, source_node_id, target_node_id, create_missing)
    try:
        outcome = await importer.run(table)
        if commit:
            await db.commit()
        else:
            await db.rollback()
    except IntegrityError as e:  # a field or mapping changed by someone else meanwhile
        await db.rollback()
        if commit:
            raise CatalogueChangedDuringImport() from e
        raise CatalogueChangedDuringPreview() from e
    return _mapping_result(outcome, committed=commit)


@router.post(
    f"{_HOP}/preview",
    response_model=MappingImportResult,
    responses=_HOP_ERRORS,
    openapi_extra={"requestBody": _UPLOAD_BODY},
)
async def preview_mapping_import(
    flow_id: uuid.UUID,
    source_node_id: uuid.UUID,
    target_node_id: uuid.UUID,
    request: Request,
    _: Writer,
    db: DbSession,
    create_missing: CreateMissingFields = False,
) -> MappingImportResult:
    """US-503: every row marked new, update, unchanged, skip or error. Saves nothing."""
    return await _import_mappings(
        request, db, flow_id, source_node_id, target_node_id, create_missing, commit=False
    )


@router.post(
    _HOP,
    response_model=MappingImportResult,
    responses=_HOP_ERRORS,
    openapi_extra={"requestBody": _UPLOAD_BODY},
)
async def import_mappings(
    flow_id: uuid.UUID,
    source_node_id: uuid.UUID,
    target_node_id: uuid.UUID,
    request: Request,
    _: Writer,
    db: DbSession,
    create_missing: CreateMissingFields = False,
) -> MappingImportResult:
    """US-503: writes the valid rows into the hop in one transaction and skips the rest, with
    the same rules as the mapping grid. Targets the file doesn't name are left as they are."""
    return await _import_mappings(
        request, db, flow_id, source_node_id, target_node_id, create_missing, commit=True
    )
