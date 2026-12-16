import re
import uuid

from fastapi import APIRouter, Response

from src.auth.dependencies import CurrentUser, DbSession
from src.impact import service
from src.impact.schemas import ImpactReportOut

router = APIRouter(tags=["impact"])

_XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def _safe_filename(stem: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "-", stem).strip("-") or "impact"
    return f"impact-{cleaned[:64]}.xlsx"


def _xlsx_response(body: bytes, filename: str) -> Response:
    return Response(
        content=body,
        media_type=_XLSX,
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "no-store",
        },
    )


@router.get("/fields/{field_id}/impact", response_model=ImpactReportOut)
async def field_impact(field_id: uuid.UUID, _: CurrentUser, db: DbSession) -> ImpactReportOut:
    """US-703: impact report for a field."""
    return await service.get_field_impact(db, field_id)


@router.get(
    "/fields/{field_id}/impact.xlsx",
    response_class=Response,
    responses={200: {"content": {_XLSX: {}}, "description": "Excel impact report"}},
)
async def export_field_impact(field_id: uuid.UUID, _: CurrentUser, db: DbSession) -> Response:
    """US-703 AC2: download a field's impact report as an .xlsx workbook."""
    report = await service.get_field_impact(db, field_id)
    return _xlsx_response(
        service.impact_to_xlsx(report),
        _safe_filename(f"{report.dataset_name}-{report.subject_name}"),
    )


@router.get("/datasets/{dataset_id}/impact", response_model=ImpactReportOut)
async def dataset_impact(dataset_id: uuid.UUID, _: CurrentUser, db: DbSession) -> ImpactReportOut:
    """US-703: impact report for a dataset."""
    return await service.get_dataset_impact(db, dataset_id)


@router.get(
    "/datasets/{dataset_id}/impact.xlsx",
    response_class=Response,
    responses={200: {"content": {_XLSX: {}}, "description": "Excel impact report"}},
)
async def export_dataset_impact(dataset_id: uuid.UUID, _: CurrentUser, db: DbSession) -> Response:
    """US-703 AC2: download a dataset's impact report as an .xlsx workbook."""
    report = await service.get_dataset_impact(db, dataset_id)
    return _xlsx_response(
        service.impact_to_xlsx(report),
        _safe_filename(report.subject_name),
    )


@router.get("/flows/{flow_id}/impact", response_model=ImpactReportOut)
async def flow_impact(flow_id: uuid.UUID, _: CurrentUser, db: DbSession) -> ImpactReportOut:
    """US-706: external impact report for a flow."""
    return await service.get_flow_impact(db, flow_id)


@router.get(
    "/flows/{flow_id}/impact.xlsx",
    response_class=Response,
    responses={200: {"content": {_XLSX: {}}, "description": "Excel impact report"}},
)
async def export_flow_impact(flow_id: uuid.UUID, _: CurrentUser, db: DbSession) -> Response:
    """US-706: download a flow's impact report as an .xlsx workbook."""
    report = await service.get_flow_impact(db, flow_id)
    return _xlsx_response(
        service.impact_to_xlsx(report),
        _safe_filename(f"flow-{report.subject_name}"),
    )
