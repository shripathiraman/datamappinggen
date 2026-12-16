"""US-801 / US-802: Excel export endpoints."""

import re
import uuid

from fastapi import APIRouter, Response

from src.auth.dependencies import CurrentUser, DbSession
from src.exports import service
from src.exports.dataset import export_dataset_xlsx

router = APIRouter(tags=["exports"])

_XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def _safe_filename(stem: str, fallback: str, suffix: str = "") -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "-", stem).strip("-") or fallback
    return f"{cleaned[:64]}{suffix}.xlsx"


def _xlsx_response(body: bytes, filename: str) -> Response:
    return Response(
        content=body,
        media_type=_XLSX,
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "no-store",
        },
    )


@router.get(
    "/datasets/{dataset_id}/export.xlsx",
    response_class=Response,
    responses={200: {"content": {_XLSX: {}}, "description": "Excel dataset fields export"}},
)
async def export_dataset(dataset_id: uuid.UUID, _: CurrentUser, db: DbSession) -> Response:
    """US-802 AC1: export a dataset's fields to Excel using the field import template columns."""
    body, dataset = await export_dataset_xlsx(db, dataset_id)
    return _xlsx_response(body, _safe_filename(dataset.name, "dataset", "-fields"))


@router.get(
    "/flows/{flow_id}/export.xlsx",
    response_class=Response,
    responses={
        200: {"content": {_XLSX: {}}, "description": "Excel flow export"},
        404: {"description": "Flow not found"},
    },
)
async def export_flow(flow_id: uuid.UUID, _: CurrentUser, db: DbSession) -> Response:
    """US-801: export a flow's mappings to an .xlsx workbook (one sheet per hop + Summary)."""
    body, flow_name = await service.export_flow_xlsx(db, flow_id)
    return _xlsx_response(body, _safe_filename(flow_name, "flow"))


@router.get(
    "/projects/{project_id}/export.xlsx",
    response_class=Response,
    responses={
        200: {"content": {_XLSX: {}}, "description": "Excel project export"},
        404: {"description": "Project not found"},
    },
)
async def export_project(project_id: uuid.UUID, _: CurrentUser, db: DbSession) -> Response:
    """US-803: export all flows of a project to an .xlsx workbook (one sheet per hop + Summary)."""
    body, project_name = await service.export_project_xlsx(db, project_id)
    return _xlsx_response(body, _safe_filename(project_name, "project"))
