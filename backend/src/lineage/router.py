import uuid

from fastapi import APIRouter

from src.auth.dependencies import CurrentUser, DbSession
from src.lineage import service
from src.lineage.schemas import FieldLineageOut

router = APIRouter(tags=["lineage"])


@router.get("/fields/{field_id}/lineage", response_model=FieldLineageOut)
async def field_lineage(field_id: uuid.UUID, _: CurrentUser, db: DbSession) -> FieldLineageOut:
    """US-702: upstream and downstream field lineage across flows."""
    return await service.get_field_lineage(db, field_id)
