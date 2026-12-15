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

from src.auth.dependencies import CurrentUser, DbSession, Writer
from src.imports import jobs, report
from src.imports.exceptions import (
    CatalogueChangedDuringImport,
    CatalogueChangedDuringPreview,
    ImportFileTooLarge,
    ImportJobFailed,
    ImportJobNotFinished,
)
from src.imports.fields import FieldImporter, ImportOutcome
from src.imports.mappings import MappingImporter, MappingImportOutcome, linked_hop
from src.imports.reader import MAX_BYTES, OnRow, Table, read_table
from src.imports.schemas import (
    FieldImportCounts,
    FieldImportResult,
    FieldImportRow,
    ImportJobOut,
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


async def run_field_import(
    db: AsyncSession, table: Table, create_missing: bool, commit: bool, on_row: OnRow | None = None
) -> FieldImportResult:
    try:
        outcome = await FieldImporter(db, create_missing).run(table, on_row)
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
    request: Request, db: DbSession, create_missing: bool, commit: bool
) -> FieldImportResult:
    # openpyxl parsing is CPU work; keep it off the event loop.
    table = await asyncio.to_thread(read_table, await _read_body(request), FIELDS.sheet)
    return await run_field_import(db, table, create_missing, commit)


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
) -> MappingImportResult:
    # openpyxl parsing is CPU work; keep it off the event loop.
    table = await asyncio.to_thread(read_table, await _read_body(request), MAPPINGS.sheet)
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
) -> ImportJobOut:
    """US-504: the field preview or import (US-502) as a background job. Poll the job."""
    body = await _read_body(request)

    async def work(db: AsyncSession, table: Table, on_row: OnRow):
        result = await run_field_import(db, table, create_missing, not preview, on_row)
        return result, _errors(result.rows)

    return _job_out(request, jobs.start(user.id, TemplateKind.FIELDS, preview, body, work))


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
) -> ImportJobOut:
    """US-504: the mapping preview or import (US-503) as a background job. Poll the job. A
    missing or unusable hop is refused here, before the file is read."""
    await linked_hop(db, flow_id, source_node_id, target_node_id)
    await db.rollback()
    body = await _read_body(request)
    hop = (flow_id, source_node_id, target_node_id)

    async def work(db: AsyncSession, table: Table, on_row: OnRow):
        result = await run_mapping_import(db, table, hop, create_missing, not preview, on_row)
        return result, _errors(result.rows)

    return _job_out(request, jobs.start(user.id, TemplateKind.MAPPINGS, preview, body, work))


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
