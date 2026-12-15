"""US-802: Excel export endpoints."""

import re
import uuid

from fastapi import APIRouter, Response

from src.auth.dependencies import CurrentUser, DbSession
from src.exports.dataset import export_dataset_xlsx

router = APIRouter(tags=["exports"])

_XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def _safe_filename(stem: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "-", stem).strip("-") or "dataset"
    return f"{cleaned[:64]}-fields.xlsx"


@router.get(
    "/datasets/{dataset_id}/export.xlsx",
    response_class=Response,
    responses={200: {"content": {_XLSX: {}}, "description": "Excel dataset fields export"}},
)
async def export_dataset(dataset_id: uuid.UUID, _: CurrentUser, db: DbSession) -> Response:
    """US-802 AC1: export a dataset's fields to Excel using the field import template columns."""
    body, dataset = await export_dataset_xlsx(db, dataset_id)
    filename = _safe_filename(dataset.name)
    return Response(
        content=body,
        media_type=_XLSX,
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "no-store",
        },
    )
