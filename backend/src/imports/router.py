"""E5 bulk import. US-501: template downloads and the column guide the import page shows.
US-502: preview and import of catalogue fields. US-503: preview and import of one hop's
mappings. US-504: the same as background jobs with progress, and the error report."""

import asyncio
import uuid
from collections import Counter
from dataclasses import asdict
from typing import Annotated

from fastapi import APIRouter, Query, Request, Response
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.dependencies import Admin, CurrentUser, DbSession, Writer
from src.imports import jobs, profiles, report
from src.imports.exceptions import (
    CatalogueChangedDuringImport,
    CatalogueChangedDuringPreview,
    ImportFileTooLarge,
    ImportJobFailed,
    ImportJobNotFinished,
)
from src.imports.fields import FieldImporter, ImportOutcome
from src.imports.mapper import (
    apply_column_map,
    normalize_header,
    parse_column_map_param,
)
from src.imports.mappings import MappingImporter, MappingImportOutcome, linked_hop
from src.imports.reader import MAX_BYTES, OnRow, Table, inspect_table, read_table
from src.imports.schemas import (
    FieldImportCounts,
    FieldImportResult,
    FieldImportRow,
    ImportInspectOut,
    ImportJobOut,
    ImportProfileCreate,
    ImportProfileOut,
    ImportProfileUpdate,
    InspectColumnOut,
    InspectTargetColumnOut,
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
NewSystemsProject = Annotated[
    uuid.UUID | None,
    Query(
        description="US-903: the project that the systems this import creates belong to. "
        "Only an admin may leave it out."
    ),
]
SheetParam = Annotated[
    str | None,
    Query(description="Worksheet name to read from an .xlsx workbook."),
]
HeaderRowParam = Annotated[
    int | None,
    Query(ge=1, description="1-based row number containing column headers."),
]
ColumnMapParam = Annotated[
    str | None,
    Query(
        description="Optional JSON object mapping incoming column indices or headers to template "
        "column names (empty string or 'ignore' skips a column)."
    ),
]


@router.post(
    "/inspect",
    response_model=ImportInspectOut,
    openapi_extra={"requestBody": _UPLOAD_BODY},
)
async def inspect_import_file(
    request: Request,
    _: Writer,
    db: DbSession,
    kind: TemplateKind,
    sheet: SheetParam = None,
    header_row: Annotated[int, Query(ge=1)] = 1,
    profile_id: uuid.UUID | None = None,
) -> ImportInspectOut:
    """US-1801/US-1802: inspect an uploaded workbook/CSV, return sheets, headers, 3 sample rows,
    and auto-matched or saved-profile target columns before running preview/validation."""
    profile_column_map: dict[str, str] | None = None
    effective_sheet = sheet
    effective_header_row = header_row
    if profile_id is not None:
        profile = await profiles.get_profile(db, profile_id)
        profile_column_map = profile.column_map
        if effective_sheet is None and profile.sheet_selector:
            effective_sheet = profile.sheet_selector
        if header_row == 1 and profile.header_row != 1:
            effective_header_row = profile.header_row
    body = await _read_body(request)
    template = TEMPLATES[kind]
    info = await asyncio.to_thread(
        inspect_table, body, template.sheet, effective_sheet, effective_header_row, 3
    )
    matches, missing, unmatched = profiles.inspect_headers_with_optional_profile(
        info.headers, kind, profile_column_map
    )
    columns = [
        InspectColumnOut(
            index=i,
            header=h,
            normalized=normalize_header(h),
            samples=[row[i] if i < len(row) else "" for row in info.sample_rows],
            suggested_target=matches[i][0],
            match_kind=matches[i][1],  # type: ignore[arg-type]
        )
        for i, h in enumerate(info.headers)
    ]
    return ImportInspectOut(
        kind=kind,
        format=info.format,
        sheets=info.sheets,
        sheet=info.sheet,
        header_row=info.header_row,
        columns=columns,
        target_columns=[
            InspectTargetColumnOut(name=c.name, required=c.required) for c in template.columns
        ],
        missing_required=missing,
        unmatched_headers=unmatched,
        profile_id=profile_id,
    )


# --- US-1802 reusable import profiles ---------------------------------------------------------


@router.get("/profiles", response_model=list[ImportProfileOut])
async def list_import_profiles(
    _: CurrentUser,
    db: DbSession,
    kind: TemplateKind | None = None,
    project_id: uuid.UUID | None = None,
) -> list[ImportProfileOut]:
    """US-1802: list global profiles plus private profiles belonging only to ``project_id``."""
    rows = await profiles.list_profiles(db, kind=kind, project_id=project_id)
    return [ImportProfileOut.model_validate(r) for r in rows]


@router.post("/profiles", response_model=ImportProfileOut, status_code=201)
async def create_import_profile(
    data: ImportProfileCreate, _: Writer, db: DbSession
) -> ImportProfileOut:
    """US-1802: save a reusable project-scoped import profile."""
    row = await profiles.create_profile(db, data)
    return ImportProfileOut.model_validate(row)


@router.patch("/profiles/{profile_id}", response_model=ImportProfileOut)
async def update_import_profile(
    profile_id: uuid.UUID, data: ImportProfileUpdate, _: Writer, db: DbSession
) -> ImportProfileOut:
    """US-1802: update an existing import profile."""
    row = await profiles.update_profile(db, profile_id, data)
    return ImportProfileOut.model_validate(row)


@router.delete("/profiles/{profile_id}", status_code=204)
async def delete_import_profile(profile_id: uuid.UUID, _: Writer, db: DbSession) -> Response:
    """US-1802: delete an import profile."""
    await profiles.delete_profile(db, profile_id)
    return Response(status_code=204)


@router.post("/profiles/{profile_id}/promote", response_model=ImportProfileOut)
async def promote_import_profile(
    profile_id: uuid.UUID, _: Admin, db: DbSession
) -> ImportProfileOut:
    """US-1802: admin-only promotion of a project-scoped import profile to Global."""
    row = await profiles.promote_profile(db, profile_id)
    return ImportProfileOut.model_validate(row)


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


async def run_field_import(
    db: AsyncSession,
    table: Table,
    create_missing: bool,
    commit: bool,
    on_row: OnRow | None = None,
    project_id: uuid.UUID | None = None,
) -> FieldImportResult:
    try:
        outcome = await FieldImporter(db, create_missing, project_id).run(table, on_row)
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


async def _import_fields(
    request: Request,
    db: DbSession,
    create_missing: bool,
    commit: bool,
    project_id: uuid.UUID | None,
    *,
    sheet: str | None = None,
    header_row: int | None = None,
    column_map: str | None = None,
) -> FieldImportResult:
    parsed_map = parse_column_map_param(column_map)
    # openpyxl parsing is CPU work; keep it off the event loop.
    table = await asyncio.to_thread(
        read_table, await _read_body(request), sheet or FIELDS.sheet, header_row
    )
    if parsed_map is not None:
        table = apply_column_map(table, parsed_map, TemplateKind.FIELDS)
    return await run_field_import(db, table, create_missing, commit, project_id=project_id)


@router.post(
    "/fields/preview", response_model=FieldImportResult, openapi_extra={"requestBody": _UPLOAD_BODY}
)
async def preview_field_import(
    request: Request,
    _: Writer,
    db: DbSession,
    create_missing: CreateMissing = False,
    project_id: NewSystemsProject = None,
    sheet: SheetParam = None,
    header_row: HeaderRowParam = None,
    column_map: ColumnMapParam = None,
) -> FieldImportResult:
    """US-502 AC1: every row marked new, update, unchanged or error. Saves nothing."""
    return await _import_fields(
        request,
        db,
        create_missing,
        commit=False,
        project_id=project_id,
        sheet=sheet,
        header_row=header_row,
        column_map=column_map,
    )


@router.post(
    "/fields", response_model=FieldImportResult, openapi_extra={"requestBody": _UPLOAD_BODY}
)
async def import_fields(
    request: Request,
    _: Writer,
    db: DbSession,
    create_missing: CreateMissing = False,
    project_id: NewSystemsProject = None,
    sheet: SheetParam = None,
    header_row: HeaderRowParam = None,
    column_map: ColumnMapParam = None,
) -> FieldImportResult:
    """US-502 AC2-4: writes the valid rows in one transaction and skips the rest. The file is
    checked again rather than trusting an earlier preview, since the catalogue may have moved."""
    return await _import_fields(
        request,
        db,
        create_missing,
        commit=True,
        project_id=project_id,
        sheet=sheet,
        header_row=header_row,
        column_map=column_map,
    )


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


async def run_mapping_import(
    db: AsyncSession,
    table: Table,
    hop: tuple[uuid.UUID, uuid.UUID, uuid.UUID],
    create_missing: bool,
    commit: bool,
    on_row: OnRow | None = None,
) -> MappingImportResult:
    importer = MappingImporter(db, *hop, create_missing)
    try:
        outcome = await importer.run(table, on_row)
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


async def _import_mappings(
    request: Request,
    db: DbSession,
    flow_id: uuid.UUID,
    source_node_id: uuid.UUID,
    target_node_id: uuid.UUID,
    create_missing: bool,
    commit: bool,
    *,
    sheet: str | None = None,
    header_row: int | None = None,
    column_map: str | None = None,
) -> MappingImportResult:
    parsed_map = parse_column_map_param(column_map)
    # openpyxl parsing is CPU work; keep it off the event loop.
    table = await asyncio.to_thread(
        read_table, await _read_body(request), sheet or MAPPINGS.sheet, header_row
    )
    if parsed_map is not None:
        table = apply_column_map(table, parsed_map, TemplateKind.MAPPINGS)
    hop = (flow_id, source_node_id, target_node_id)
    return await run_mapping_import(db, table, hop, create_missing, commit)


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
    sheet: SheetParam = None,
    header_row: HeaderRowParam = None,
    column_map: ColumnMapParam = None,
) -> MappingImportResult:
    """US-503: every row marked new, update, unchanged, skip or error. Saves nothing."""
    return await _import_mappings(
        request,
        db,
        flow_id,
        source_node_id,
        target_node_id,
        create_missing,
        commit=False,
        sheet=sheet,
        header_row=header_row,
        column_map=column_map,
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
    sheet: SheetParam = None,
    header_row: HeaderRowParam = None,
    column_map: ColumnMapParam = None,
) -> MappingImportResult:
    """US-503: writes the valid rows into the hop in one transaction and skips the rest, with
    the same rules as the mapping grid. Targets the file doesn't name are left as they are."""
    return await _import_mappings(
        request,
        db,
        flow_id,
        source_node_id,
        target_node_id,
        create_missing,
        commit=True,
        sheet=sheet,
        header_row=header_row,
        column_map=column_map,
    )


# --- US-504 background jobs and error report --------------------------------------------------

Preview = Annotated[bool, Query(description="Check the file and save nothing.")]
_JOB_ERRORS = {
    429: {"description": "The caller already has imports running"},
}


def _job_out(request: Request, job: jobs.ImportJob) -> ImportJobOut:
    error_rows = len(job.report.rows) if job.report else 0
    url = None
    if job.status == "done" and error_rows:
        root = request.scope.get("root_path", "")
        url = root + str(request.app.url_path_for("download_error_report", job_id=job.id))
    return ImportJobOut(
        id=job.id,
        kind=job.kind,
        preview=job.preview,
        status=job.status,
        processed=job.processed,
        total=job.total,
        error=job.error,
        result=job.result,
        error_rows=error_rows,
        error_report_url=url,
    )


def _errors(rows: list[FieldImportRow] | list[MappingImportRow]) -> dict[int, list[str]]:
    return {r.row: r.messages for r in rows if r.status == "error"}


@router.post(
    "/jobs/fields",
    status_code=202,
    response_model=ImportJobOut,
    responses=_JOB_ERRORS,
    openapi_extra={"requestBody": _UPLOAD_BODY},
)
async def start_field_import_job(
    request: Request,
    user: Writer,
    preview: Preview = True,
    create_missing: CreateMissing = False,
    project_id: NewSystemsProject = None,
    sheet: SheetParam = None,
    header_row: HeaderRowParam = None,
    column_map: ColumnMapParam = None,
) -> ImportJobOut:
    """US-504: the field preview or import (US-502) as a background job. Poll the job."""
    parsed_map = parse_column_map_param(column_map)
    body = await _read_body(request)

    async def work(db: AsyncSession, table: Table, on_row: OnRow):
        result = await run_field_import(db, table, create_missing, not preview, on_row, project_id)
        return result, _errors(result.rows)

    return _job_out(
        request,
        jobs.start(
            user.id,
            TemplateKind.FIELDS,
            preview,
            body,
            work,
            sheet=sheet,
            header_row=header_row,
            column_map=parsed_map,
        ),
    )


@router.post(
    f"/jobs{_HOP}",
    status_code=202,
    response_model=ImportJobOut,
    responses={**_HOP_ERRORS, **_JOB_ERRORS},
    openapi_extra={"requestBody": _UPLOAD_BODY},
)
async def start_mapping_import_job(
    flow_id: uuid.UUID,
    source_node_id: uuid.UUID,
    target_node_id: uuid.UUID,
    request: Request,
    user: Writer,
    db: DbSession,
    preview: Preview = True,
    create_missing: CreateMissingFields = False,
    sheet: SheetParam = None,
    header_row: HeaderRowParam = None,
    column_map: ColumnMapParam = None,
) -> ImportJobOut:
    """US-504: the mapping preview or import (US-503) as a background job. Poll the job. A
    missing or unusable hop is refused here, before the file is read."""
    parsed_map = parse_column_map_param(column_map)
    await linked_hop(db, flow_id, source_node_id, target_node_id)
    await db.rollback()
    body = await _read_body(request)
    hop = (flow_id, source_node_id, target_node_id)

    async def work(db: AsyncSession, table: Table, on_row: OnRow):
        result = await run_mapping_import(db, table, hop, create_missing, not preview, on_row)
        return result, _errors(result.rows)

    return _job_out(
        request,
        jobs.start(
            user.id,
            TemplateKind.MAPPINGS,
            preview,
            body,
            work,
            sheet=sheet,
            header_row=header_row,
            column_map=parsed_map,
        ),
    )


@router.get(
    "/jobs/{job_id}",
    response_model=ImportJobOut,
    responses={404: {"description": "No such import for this user, or it expired"}},
)
async def get_import_job(job_id: uuid.UUID, request: Request, user: CurrentUser) -> ImportJobOut:
    """US-504: how far an import has got, and its result once done. Only its starter sees it."""
    return _job_out(request, jobs.get(job_id, user.id))


@router.get(
    "/jobs/{job_id}/errors",
    response_class=Response,
    responses={
        200: {
            "content": {_XLSX: {}, "text/csv": {}},
            "description": "The rejected rows in the uploaded format",
        },
        404: {"description": "No such import for this user, or it expired"},
        409: {"description": "The import hasn't finished, or it failed"},
    },
)
async def download_error_report(job_id: uuid.UUID, user: CurrentUser) -> Response:
    """US-504 AC1: the rows the import rejected, as they were in the file, plus an ``error``
    column with the reasons. Same format as the upload; fix the rows and upload it again."""
    job = jobs.get(job_id, user.id)
    if job.status == "failed":
        raise ImportJobFailed()
    if job.status != "done" or job.report is None:
        raise ImportJobNotFinished()
    t = TEMPLATES[job.kind]
    stem = f"dmg-{t.kind.value}-{'preview-' if job.preview else ''}errors"
    if job.format == "xlsx":
        return _download(report.to_xlsx(job.report, t.sheet), _XLSX, f"{stem}.xlsx")
    return _download(report.to_csv(job.report), "text/csv; charset=utf-8", f"{stem}.csv")
