import uuid

from fastapi import APIRouter

from src.auth.dependencies import DbSession, Writer
from src.discovery import service
from src.discovery.schemas import (
    ConnectionTestOut,
    DiscoveredSchema,
    DiscoverImportOut,
    DiscoverImportRequest,
    DiscoverTablesRequest,
)

router = APIRouter(prefix="/connections", tags=["discovery"])


@router.post("/{connection_id}/test", response_model=ConnectionTestOut)
async def test_connection(
    connection_id: uuid.UUID,
    _: Writer,
    db: DbSession,
    body: DiscoverTablesRequest | None = None,
) -> ConnectionTestOut:
    """US-605: test a saved connection and warn if the account can write."""
    return await service.test_connection(
        db, connection_id, password=body.password if body else None
    )


@router.post("/{connection_id}/discover/tables", response_model=list[DiscoveredSchema])
async def discover_tables(
    connection_id: uuid.UUID,
    _: Writer,
    db: DbSession,
    body: DiscoverTablesRequest | None = None,
) -> list[DiscoveredSchema]:
    """US-602: list schemas and tables for a saved connection (metadata catalogs only)."""
    return await service.discover_tables(
        db, connection_id, password=body.password if body else None
    )


@router.post("/{connection_id}/discover/import", response_model=DiscoverImportOut)
async def import_discovered_tables(
    connection_id: uuid.UUID,
    body: DiscoverImportRequest,
    _: Writer,
    db: DbSession,
) -> DiscoverImportOut:
    """US-602: import selected tables and columns as datasets and fields."""
    return await service.import_discovered_tables(db, connection_id, body)
