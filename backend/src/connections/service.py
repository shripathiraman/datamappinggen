import logging
import uuid

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import load_audit_info
from src.catalogue.exceptions import SystemNotFound
from src.catalogue.models import System
from src.connections.constants import ConnectionEngine
from src.connections.crypto import encrypt_secret
from src.connections.exceptions import ConnectionNameTaken, ConnectionNotFound
from src.connections.models import DbConnection
from src.connections.schemas import ConnectionCreate, ConnectionOut, ConnectionUpdate

log = logging.getLogger(__name__)


async def to_out(db: AsyncSession, connections: list[DbConnection]) -> list[ConnectionOut]:
    audits = await load_audit_info(db, connections)
    return [
        ConnectionOut(
            id=c.id,
            system_id=c.system_id,
            name=c.name,
            engine=ConnectionEngine(c.engine),
            host=c.host,
            port=c.port,
            database=c.database,
            username=c.username,
            save_password=c.save_password,
            has_password=c.encrypted_password is not None,
            audit=audits[id(c)],
        )
        for c in connections
    ]


async def _require_system(db: AsyncSession, system_id: uuid.UUID) -> System:
    system = await db.get(System, system_id)
    if system is None:
        raise SystemNotFound()
    return system


async def list_connections(
    db: AsyncSession, system_id: uuid.UUID | None = None
) -> list[DbConnection]:
    stmt = select(DbConnection).order_by(func.lower(DbConnection.name))
    if system_id is not None:
        stmt = stmt.where(DbConnection.system_id == system_id)
    return list(await db.scalars(stmt))


async def get_connection(db: AsyncSession, connection_id: uuid.UUID) -> DbConnection:
    conn = await db.get(DbConnection, connection_id)
    if conn is None:
        raise ConnectionNotFound()
    return conn


async def create_connection(db: AsyncSession, body: ConnectionCreate) -> DbConnection:
    await _require_system(db, body.system_id)
    encrypted_password: str | None = None
    if body.save_password and body.password:
        encrypted_password = encrypt_secret(body.password)
    conn = DbConnection(
        system_id=body.system_id,
        name=body.name,
        engine=body.engine.value,
        host=body.host,
        port=body.port,
        database=body.database,
        username=body.username,
        encrypted_password=encrypted_password,
        save_password=body.save_password,
    )
    db.add(conn)
    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise ConnectionNameTaken() from exc
    await db.refresh(conn)
    log.info("Created connection %s (%s) for system %s", conn.id, conn.name, conn.system_id)
    return conn


async def update_connection(
    db: AsyncSession, connection_id: uuid.UUID, body: ConnectionUpdate
) -> DbConnection:
    conn = await get_connection(db, connection_id)
    data = body.model_dump(exclude_unset=True)
    new_password = data.pop("password", None)
    for field, value in data.items():
        if field == "engine" and value is not None:
            setattr(conn, field, value.value)
        else:
            setattr(conn, field, value)

    if not conn.save_password:
        conn.encrypted_password = None
    elif new_password:
        conn.encrypted_password = encrypt_secret(new_password)

    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise ConnectionNameTaken() from exc
    await db.refresh(conn)
    log.info("Updated connection %s (%s)", conn.id, conn.name)
    return conn


async def delete_connection(db: AsyncSession, connection_id: uuid.UUID) -> None:
    conn = await get_connection(db, connection_id)
    await db.delete(conn)
    await db.commit()
    log.info("Deleted connection %s (%s)", conn.id, conn.name)
