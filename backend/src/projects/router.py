import uuid
from typing import Annotated

from fastapi import APIRouter, HTTPException, Query, Response

from src.access.service import require_owner
from src.auth.dependencies import Admin, CurrentUser, DbSession, Writer
from src.config import settings
from src.projects import edges, flows, nodes, sample_data, service, workspace
from src.projects.schemas import (
    ConnectionCreate,
    EdgeCreate,
    EdgeList,
    EdgeUpdate,
    FlowClone,
    FlowCreate,
    FlowOut,
    FlowSummary,
    FlowTemplateOut,
    FlowUpdate,
    NodeCreate,
    NodeOrder,
    NodeUpdate,
    ProjectCreate,
    ProjectOut,
    ProjectUpdate,
    WorkspaceSummary,
)

router = APIRouter(prefix="/projects", tags=["projects"])


def _require_sample_data_enabled() -> None:
    if not settings.DMG_ENABLE_SAMPLE_DATA:
        raise HTTPException(
            status_code=403,
            detail="Sample data is disabled by configuration (DMG_ENABLE_SAMPLE_DATA=false).",
        )


@router.get("/sample-data")
async def get_sample_data_status(_: Admin, db: DbSession) -> dict[str, int | bool]:
    return await sample_data.sample_status(db)


@router.post("/sample-data")
async def load_sample_data(_: Admin, db: DbSession) -> dict[str, int | bool]:
    _require_sample_data_enabled()
    return await sample_data.load_samples(db)


@router.post("/sample-data/datamappinggen")
async def load_datamappinggen_sample_data(_: Admin, db: DbSession) -> dict[str, int | bool]:
    """US-1406: seed the DataMappingGen UI -> API -> DB reference sample project."""
    _require_sample_data_enabled()
    return await sample_data.load_datamappinggen_sample(db)


@router.delete("/sample-data")
async def remove_sample_data(_: Admin, db: DbSession) -> dict[str, int | bool]:
    return await sample_data.remove_samples(db)


@router.get("", response_model=list[ProjectOut])
async def list_projects(_: CurrentUser, db: DbSession) -> list[ProjectOut]:
    """US-301: every project the user can see (US-903), with its flow count."""
    return await service.to_out(db, await service.list_projects(db))


@router.post("", response_model=ProjectOut, status_code=201)
async def create_project(body: ProjectCreate, _: Writer, db: DbSession) -> ProjectOut:
    return (await service.to_out(db, [await service.create_project(db, body)]))[0]


@router.get("/{project_id}", response_model=ProjectOut)
async def get_project(project_id: uuid.UUID, _: CurrentUser, db: DbSession) -> ProjectOut:
    return (await service.to_out(db, [await service.get_project(db, project_id)]))[0]


@router.patch("/{project_id}", response_model=ProjectOut)
async def update_project(
    project_id: uuid.UUID, body: ProjectUpdate, _: Writer, db: DbSession
) -> ProjectOut:
    await require_owner(db, project_id)
    return (await service.to_out(db, [await service.update_project(db, project_id, body)]))[0]


@router.delete(
    "/{project_id}",
    status_code=204,
    responses={
        409: {"description": "Project has flows and confirm isn't their count; detail lists them"}
    },
)
async def delete_project(
    project_id: uuid.UUID,
    _: Writer,
    db: DbSession,
    confirm: Annotated[
        int | None,
        Query(
            ge=0,
            description="How many flows the user agreed to delete with the project "
            "(and their mappings). Must match the current count.",
        ),
    ] = None,
) -> Response:
    await require_owner(db, project_id)
    await service.delete_project(db, project_id, confirm=confirm)
    return Response(status_code=204)


# --- Flows (US-302) -------------------------------------------------------------------------

flows_router = APIRouter(tags=["flows"])


@flows_router.get("/workspace", response_model=WorkspaceSummary)
async def get_workspace(user: CurrentUser, db: DbSession) -> WorkspaceSummary:
    """US-1901: role- and state-aware Workspace command center summary."""
    return await workspace.get_workspace_summary(db, is_admin=user.role == "admin")


@flows_router.get("/flows/templates", response_model=list[FlowTemplateOut])
async def list_templates(_: CurrentUser) -> list[FlowTemplateOut]:
    """The five scenario templates and the node chain each one creates."""
    return flows.templates()


@flows_router.get("/projects/{project_id}/flows", response_model=list[FlowSummary])
async def list_flows(project_id: uuid.UUID, _: CurrentUser, db: DbSession) -> list[FlowSummary]:
    return await flows.list_flows(db, project_id)


@flows_router.post("/projects/{project_id}/flows", response_model=FlowOut, status_code=201)
async def create_flow(project_id: uuid.UUID, body: FlowCreate, _: Writer, db: DbSession) -> FlowOut:
    """US-302: ``scenario`` 1-5 creates that template's empty nodes; null creates none."""
    return await flows.flow_out(db, await flows.create_flow(db, project_id, body))


@flows_router.get("/flows/{flow_id}", response_model=FlowOut)
async def get_flow(flow_id: uuid.UUID, _: CurrentUser, db: DbSession) -> FlowOut:
    return await flows.flow_out(db, await flows.get_flow(db, flow_id))


@flows_router.patch("/flows/{flow_id}", response_model=FlowOut)
async def update_flow(flow_id: uuid.UUID, body: FlowUpdate, _: Writer, db: DbSession) -> FlowOut:
    return await flows.flow_out(db, await flows.update_flow(db, flow_id, body))


@flows_router.post(
    "/flows/{flow_id}/clone",
    response_model=FlowOut,
    status_code=201,
    responses={409: {"description": "The given name is taken in the target project"}},
)
async def clone_flow(flow_id: uuid.UUID, body: FlowClone, _: Writer, db: DbSession) -> FlowOut:
    """US-305: copies the flow, its nodes (same datasets) and its mappings (same catalogue
    fields, transform type and rule) into ``project_id`` (default: the same project)."""
    return await flows.flow_out(db, await flows.clone_flow(db, flow_id, body))


@flows_router.post(
    "/projects/{project_id}/connections",
    response_model=FlowOut,
    status_code=201,
    responses={409: {"description": "The given name is taken in the project"}},
)
async def connect_datasets(
    project_id: uuid.UUID, body: ConnectionCreate, _: Writer, db: DbSession
) -> FlowOut:
    """US-2208: a new draft flow from one dataset to another, with only the given mappings.
    No existing flow changes. ``GET /lineage/connection`` says which flows connect them already."""
    return await flows.flow_out(db, await flows.connect_datasets(db, project_id, body))


@flows_router.delete("/flows/{flow_id}", status_code=204)
async def delete_flow(flow_id: uuid.UUID, _: Writer, db: DbSession) -> Response:
    """Deletes the flow with its nodes and mappings. Catalogue entries stay."""
    await flows.delete_flow(db, flow_id)
    return Response(status_code=204)


# --- Nodes (US-303) -------------------------------------------------------------------------

ConfirmMappings = Annotated[
    int | None,
    Query(
        ge=0,
        description="How many mappings and hop notes the user agreed to delete with this change "
        "(``confirm_count`` in the 409). Must match the current count.",
    ),
]
_DROPS = {
    409: {"description": "The change deletes mappings or hop notes and confirm isn't their count"}
}


@flows_router.post(
    "/flows/{flow_id}/nodes", response_model=FlowOut, status_code=201, responses=_DROPS
)
async def add_node(
    flow_id: uuid.UUID, body: NodeCreate, _: Writer, db: DbSession, confirm: ConfirmMappings = None
) -> FlowOut:
    """Adds a node at ``position`` (default: the end) and returns the whole flow."""
    await nodes.add_node(db, flow_id, body, confirm=confirm)
    return await flows.flow_out(db, await flows.get_flow(db, flow_id))


@flows_router.patch("/nodes/{node_id}", response_model=FlowOut, responses=_DROPS)
async def update_node(
    node_id: uuid.UUID, body: NodeUpdate, _: Writer, db: DbSession, confirm: ConfirmMappings = None
) -> FlowOut:
    """Changes a node's type or label, or links it to another dataset (null unlinks)."""
    flow_id = await nodes.update_node(db, node_id, body, confirm=confirm)
    return await flows.flow_out(db, await flows.get_flow(db, flow_id))


@flows_router.put("/flows/{flow_id}/node-order", response_model=FlowOut, responses=_DROPS)
async def reorder_nodes(
    flow_id: uuid.UUID, body: NodeOrder, _: Writer, db: DbSession, confirm: ConfirmMappings = None
) -> FlowOut:
    """Puts the flow's nodes in the given order; positions become 1..n."""
    await nodes.reorder_nodes(db, flow_id, body, confirm=confirm)
    return await flows.flow_out(db, await flows.get_flow(db, flow_id))


@flows_router.delete("/nodes/{node_id}", response_model=FlowOut, responses=_DROPS)
async def delete_node(
    node_id: uuid.UUID,
    _: Writer,
    db: DbSession,
    confirm: ConfirmMappings = None,
    detach: Annotated[
        bool,
        Query(
            description="US-2005: remove only this node's connections. In a linear flow the "
            "other hops are kept as connections instead of joining the node's neighbours."
        ),
    ] = False,
) -> FlowOut:
    """Removes a node (and its mappings) and returns the renumbered flow."""
    flow_id = await nodes.delete_node(db, node_id, confirm=confirm, detach=detach)
    return await flows.flow_out(db, await flows.get_flow(db, flow_id))


# --- Edges (US-1601) ------------------------------------------------------------------------


@flows_router.post("/flows/{flow_id}/edges", response_model=FlowOut, status_code=201)
async def add_edge(flow_id: uuid.UUID, body: EdgeCreate, _: Writer, db: DbSession) -> FlowOut:
    """US-1601: add a directed edge between two nodes of a flow; rejects cycles with 422."""
    await edges.add_edge(db, flow_id, body)
    return await flows.flow_out(db, await flows.get_flow(db, flow_id))


@flows_router.put("/flows/{flow_id}/edges", response_model=FlowOut, responses=_DROPS)
async def set_edges(
    flow_id: uuid.UUID, body: EdgeList, _: Writer, db: DbSession, confirm: ConfirmMappings = None
) -> FlowOut:
    """US-1601: replace the flow's directed edges; rejects cycles with 422."""
    await edges.set_edges(db, flow_id, body.edges, confirm=confirm)
    return await flows.flow_out(db, await flows.get_flow(db, flow_id))


@flows_router.patch("/flows/{flow_id}/edges/{edge_id}", response_model=FlowOut)
async def update_edge(
    flow_id: uuid.UUID, edge_id: uuid.UUID, body: EdgeUpdate, _: Writer, db: DbSession
) -> FlowOut:
    """US-2005: change a connection's branch label."""
    await edges.update_edge(db, flow_id, edge_id, body)
    return await flows.flow_out(db, await flows.get_flow(db, flow_id))


@flows_router.delete("/flows/{flow_id}/edges/{edge_id}", response_model=FlowOut, responses=_DROPS)
async def delete_edge(
    flow_id: uuid.UUID,
    edge_id: uuid.UUID,
    _: Writer,
    db: DbSession,
    confirm: ConfirmMappings = None,
) -> FlowOut:
    """US-1601: remove a directed edge (and its mappings if confirmed)."""
    await edges.delete_edge(db, flow_id, edge_id, confirm=confirm)
    return await flows.flow_out(db, await flows.get_flow(db, flow_id))
