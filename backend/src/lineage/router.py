import uuid

from fastapi import APIRouter

from src.auth.dependencies import CurrentUser, DbSession
from src.lineage import service
from src.lineage.schemas import DatasetLineageOut, FieldLineageOut

router = APIRouter(tags=["lineage"])


@router.get("/fields/{field_id}/lineage", response_model=FieldLineageOut)
async def field_lineage(field_id: uuid.UUID, _: CurrentUser, db: DbSession) -> FieldLineageOut:
    """US-702: upstream and downstream field lineage across flows."""
    return await service.get_field_lineage(db, field_id)


@router.get("/datasets/{dataset_id}/lineage", response_model=DatasetLineageOut)
async def dataset_lineage(
    dataset_id: uuid.UUID, _: CurrentUser, db: DbSession
) -> DatasetLineageOut:
    """US-2301: upstream and downstream lineage of all fields of a dataset."""
    return await service.get_dataset_lineage(db, dataset_id)
