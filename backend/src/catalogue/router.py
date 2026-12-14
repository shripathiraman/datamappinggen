import uuid

from fastapi import APIRouter, Response

from src.auth.dependencies import CurrentUser, DbSession, Writer
from src.catalogue import service
from src.catalogue.schemas import SystemCreate, SystemOut, SystemUpdate

router = APIRouter(prefix="/systems", tags=["catalogue"])


@router.get("", response_model=list[SystemOut])
async def list_systems(_: CurrentUser, db: DbSession) -> list[SystemOut]:
    return await service.to_out(db, await service.list_systems(db))


@router.post("", response_model=SystemOut, status_code=201)
async def create_system(body: SystemCreate, _: Writer, db: DbSession) -> SystemOut:
    return (await service.to_out(db, [await service.create_system(db, body)]))[0]


@router.get("/{system_id}", response_model=SystemOut)
async def get_system(system_id: uuid.UUID, _: CurrentUser, db: DbSession) -> SystemOut:
    return (await service.to_out(db, [await service.get_system(db, system_id)]))[0]


@router.patch("/{system_id}", response_model=SystemOut)
async def update_system(
    system_id: uuid.UUID, body: SystemUpdate, _: Writer, db: DbSession
) -> SystemOut:
    return (await service.to_out(db, [await service.update_system(db, system_id, body)]))[0]


@router.delete(
    "/{system_id}",
    status_code=204,
    responses={409: {"description": "Used by flows; detail lists them"}},
)
async def delete_system(system_id: uuid.UUID, _: Writer, db: DbSession) -> Response:
    await service.delete_system(db, system_id)
    return Response(status_code=204)
