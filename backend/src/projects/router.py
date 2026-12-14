import uuid
from typing import Annotated

from fastapi import APIRouter, Query, Response

from src.auth.dependencies import CurrentUser, DbSession, Writer
from src.projects import flows, service
from src.projects.schemas import (
    FlowCreate,
    FlowOut,
    FlowSummary,
    FlowTemplateOut,
    FlowUpdate,
    ProjectCreate,
    ProjectOut,
    ProjectUpdate,
)

router = APIRouter(prefix="/projects", tags=["projects"])


@router.get("", response_model=list[ProjectOut])
async def list_projects(_: CurrentUser, db: DbSession) -> list[ProjectOut]:
    """US-301: every project with its flow count."""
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
    await service.delete_project(db, project_id, confirm=confirm)
    return Response(status_code=204)


# --- Flows (US-302) -------------------------------------------------------------------------

flows_router = APIRouter(tags=["flows"])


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


@flows_router.delete("/flows/{flow_id}", status_code=204)
async def delete_flow(flow_id: uuid.UUID, _: Writer, db: DbSession) -> Response:
    """Deletes the flow with its nodes and mappings. Catalogue entries stay."""
    await flows.delete_flow(db, flow_id)
    return Response(status_code=204)
