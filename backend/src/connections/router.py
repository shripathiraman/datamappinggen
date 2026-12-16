import uuid

from fastapi import APIRouter, Query, Response

from src.auth.dependencies import CurrentUser, DbSession, Writer
from src.connections import engines, service
from src.connections.schemas import ConnectionCreate, ConnectionOut, ConnectionUpdate, EngineOut

router = APIRouter(prefix="/connections", tags=["connections"])


@router.get("/engines", response_model=list[EngineOut])
async def list_engines(_: CurrentUser) -> list[EngineOut]:
    """US-603 AC2: list supported database engines and whether each driver is available."""
    return [
        EngineOut(
            engine=s.engine,
            label=s.label,
            default_port=s.default_port,
            available=s.available,
            message=s.message,
        )
        for s in engines.list_engine_statuses()
    ]


@router.get("", response_model=list[ConnectionOut])
async def list_connections(
    _: CurrentUser,
    db: DbSession,
    system_id: uuid.UUID | None = Query(default=None),
) -> list[ConnectionOut]:
    return await service.to_out(db, await service.list_connections(db, system_id))


@router.post("", response_model=ConnectionOut, status_code=201)
async def create_connection(body: ConnectionCreate, _: Writer, db: DbSession) -> ConnectionOut:
    conn = await service.create_connection(db, body)
    return (await service.to_out(db, [conn]))[0]


@router.get("/{connection_id}", response_model=ConnectionOut)
async def get_connection(connection_id: uuid.UUID, _: CurrentUser, db: DbSession) -> ConnectionOut:
    conn = await service.get_connection(db, connection_id)
    return (await service.to_out(db, [conn]))[0]


@router.patch("/{connection_id}", response_model=ConnectionOut)
async def update_connection(
    connection_id: uuid.UUID, body: ConnectionUpdate, _: Writer, db: DbSession
) -> ConnectionOut:
    conn = await service.update_connection(db, connection_id, body)
    return (await service.to_out(db, [conn]))[0]


@router.delete("/{connection_id}", status_code=204)
async def delete_connection(connection_id: uuid.UUID, _: Writer, db: DbSession) -> Response:
    await service.delete_connection(db, connection_id)
    return Response(status_code=204)
