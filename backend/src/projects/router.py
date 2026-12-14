import uuid
from typing import Annotated

from fastapi import APIRouter, Query, Response

from src.auth.dependencies import CurrentUser, DbSession, Writer
from src.projects import service
from src.projects.schemas import ProjectCreate, ProjectOut, ProjectUpdate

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
