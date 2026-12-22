import uuid

from fastapi import APIRouter

from src.auth.dependencies import CurrentUser, DbSession, Writer
from src.mappings import service
from src.mappings.schemas import HopOut, HopSave, MappingSuggestion, OpenQuestion
from src.projects import flows
from src.projects.schemas import FlowOut, HopNotesUpdate

router = APIRouter(tags=["mappings"])

_HOP = "/flows/{flow_id}/hops/{source_node_id}/{target_node_id}"
_INVALID = {
    422: {
        "description": "Nodes aren't adjacent, a node has no dataset, or a field "
        "belongs to another dataset"
    }
}


@router.get(_HOP, response_model=HopOut, responses=_INVALID)
async def get_hop(
    flow_id: uuid.UUID,
    source_node_id: uuid.UUID,
    target_node_id: uuid.UUID,
    _: CurrentUser,
    db: DbSession,
) -> HopOut:
    """US-401: both datasets' fields and the mappings of one hop (node N → node N+1)."""
    return await service.get_hop(db, flow_id, source_node_id, target_node_id)


@router.get(f"{_HOP}/suggestions", response_model=list[MappingSuggestion], responses=_INVALID)
async def get_mapping_suggestions(
    flow_id: uuid.UUID,
    source_node_id: uuid.UUID,
    target_node_id: uuid.UUID,
    _: CurrentUser,
    db: DbSession,
) -> list[MappingSuggestion]:
    """US-406: suggest unique normalized-name matches for unmapped target fields."""
    return await service.mapping_suggestions(db, flow_id, source_node_id, target_node_id)


@router.put(f"{_HOP}/mappings", response_model=HopOut, responses=_INVALID)
async def save_hop(
    flow_id: uuid.UUID,
    source_node_id: uuid.UUID,
    target_node_id: uuid.UUID,
    body: HopSave,
    _: Writer,
    db: DbSession,
) -> HopOut:
    """Sets the source fields of the given target rows in one transaction; an empty list
    removes that row's mapping. Rows not in the body stay as they are."""
    await service.save_hop(db, flow_id, source_node_id, target_node_id, body)
    return await service.get_hop(db, flow_id, source_node_id, target_node_id)


@router.patch(f"{_HOP}/notes", response_model=FlowOut, responses=_INVALID)
async def save_hop_notes(
    flow_id: uuid.UUID,
    source_node_id: uuid.UUID,
    target_node_id: uuid.UUID,
    body: HopNotesUpdate,
    _: Writer,
    db: DbSession,
) -> FlowOut:
    """US-2203: set the hop's filter and join note; returns the whole flow. In a branching flow
    the filter is the connection's condition."""
    await service.save_hop_notes(db, flow_id, source_node_id, target_node_id, body)
    return await flows.flow_out(db, await flows.get_flow(db, flow_id))


@router.get("/flows/{flow_id}/open-questions", response_model=list[OpenQuestion])
async def list_open_questions(
    flow_id: uuid.UUID, _: CurrentUser, db: DbSession
) -> list[OpenQuestion]:
    """US-405: every row of the flow flagged as an open question, in chain order."""
    return await service.open_questions(db, flow_id)
