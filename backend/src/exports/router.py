"""US-802: Excel export endpoints."""

import re
import uuid

from fastapi import APIRouter, Response

from src.auth.dependencies import CurrentUser, DbSession
from src.exports import service
from src.exports.dataset import export_dataset_xlsx

router = APIRouter(tags=["exports"])

_XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def _safe_filename(stem: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "-", stem).strip("-") or "flow"
    return f"{cleaned[:64]}.xlsx"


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
    return Response(
        content=body,
        media_type=_XLSX,
        headers={
            "Content-Disposition": f'attachment; filename="{_safe_filename(flow_name)}"',
            "Cache-Control": "no-store",
        },
    )
