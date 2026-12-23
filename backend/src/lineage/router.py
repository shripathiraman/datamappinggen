import uuid

from fastapi import APIRouter

from src.auth.dependencies import CurrentUser, DbSession
from src.catalogue.schemas import FlowRef
from src.lineage import graph, service
from src.lineage.schemas import DatasetLineageOut, FieldLineageOut, LineageGraphOut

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


@router.get("/lineage/flows", response_model=list[FlowRef])
async def lineage_flows(_: CurrentUser, db: DbSession) -> list[FlowRef]:
    """US-2307: every flow with its project, for the Scope list."""
    return await graph.all_flows(db)


@router.get("/lineage/graph", response_model=LineageGraphOut)
async def lineage_graph(
    _: CurrentUser,
    db: DbSession,
    project_id: uuid.UUID | None = None,
    flow_id: uuid.UUID | None = None,
) -> LineageGraphOut:
    """US-2307: datasets, hops and mapping steps of all flows, of one project, or of one flow with
    everything upstream and downstream of it in other flows."""
    return await graph.get_graph(db, project_id=project_id, flow_id=flow_id)
