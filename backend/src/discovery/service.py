"""Schema discovery and import service (US-602)."""

import uuid
from collections import defaultdict

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.catalogue import service as catalogue_service
from src.catalogue.constants import DatasetKind
from src.catalogue.models import Dataset, Field
from src.connections import service as connections_service
from src.connections.crypto import decrypt_secret
from src.discovery import postgres
from src.discovery.exceptions import DiscoveryConnectionFailed, PasswordRequired
from src.discovery.schemas import (
    ConnectionTestOut,
    DiscoveredSchema,
    DiscoverImportOut,
    DiscoverImportRequest,
)


def _resolve_password(encrypted: str | None, supplied: str | None) -> str:
    if supplied:
        return supplied
    if encrypted:
        return decrypt_secret(encrypted)
    raise PasswordRequired()


async def test_connection(
    db: AsyncSession,
    connection_id: uuid.UUID,
    *,
    password: str | None = None,
) -> ConnectionTestOut:
    """US-605: test a saved connection and advise if the account has write privileges."""
    conn = await connections_service.get_connection(db, connection_id)
    secret = _resolve_password(conn.encrypted_password, password)
    return await postgres.test_postgres_connection(
        host=conn.host,
        port=conn.port,
        database=conn.database,
        username=conn.username,
        password=secret,
    )


async def discover_tables(
    db: AsyncSession,
    connection_id: uuid.UUID,
    *,
    password: str | None = None,
) -> list[DiscoveredSchema]:
    """US-602 AC1/AC3: list schemas and tables from metadata catalogs only."""
    conn = await connections_service.get_connection(db, connection_id)
    secret = _resolve_password(conn.encrypted_password, password)
    return await postgres.list_postgres_tables(
        host=conn.host,
        port=conn.port,
        database=conn.database,
        username=conn.username,
        password=secret,
    )


async def import_discovered_tables(
    db: AsyncSession,
    connection_id: uuid.UUID,
    body: DiscoverImportRequest,
) -> DiscoverImportOut:
    """US-602 AC2: create/update one dataset per table and one field per column."""
    conn = await connections_service.get_connection(db, connection_id)
    target_system_id = body.system_id or conn.system_id
    await catalogue_service.get_system(db, target_system_id)
    secret = _resolve_password(conn.encrypted_password, body.password)

    kinds, columns = await postgres.fetch_postgres_columns(
        host=conn.host,
        port=conn.port,
        database=conn.database,
        username=conn.username,
        password=secret,
        tables=body.tables,
    )

    cols_by_table: dict[tuple[str, str], list[postgres.DiscoveredColumn]] = defaultdict(list)
    for col in columns:
        cols_by_table[(col.table_schema, col.table_name)].append(col)

    for t in body.tables:
        if (t.schema_name, t.name) not in kinds:
            raise DiscoveryConnectionFailed(
                f"Table {t.schema_name}.{t.name} was not found in {conn.database}."
            )

    datasets_created = 0
    datasets_updated = 0
    fields_created = 0
    fields_updated = 0
    touched_datasets: list[Dataset] = []

    for t in body.tables:
        key = (t.schema_name, t.name)
        ds_name = f"{t.schema_name}.{t.name}"
        ds_kind = DatasetKind.VIEW.value if kinds[key] == "view" else DatasetKind.TABLE.value

        existing_ds = await db.scalar(
            select(Dataset).where(
                Dataset.system_id == target_system_id,
                func.lower(Dataset.name) == ds_name.lower(),
            )
        )
        if existing_ds is None:
            ds = Dataset(
                system_id=target_system_id,
                name=ds_name,
                kind=ds_kind,
                physical_name=ds_name,
            )
            db.add(ds)
            await db.flush()
            datasets_created += 1
        else:
            ds = existing_ds
            ds.kind = ds_kind
            ds.physical_name = ds_name
            datasets_updated += 1

        existing_fields = {
            f.path.lower(): f
            for f in await db.scalars(select(Field).where(Field.dataset_id == ds.id))
        }
        for col in cols_by_table.get(key, []):
            existing_f = existing_fields.get(col.name.lower())
            if existing_f is None:
                db.add(
                    Field(
                        dataset_id=ds.id,
                        parent_field_id=None,
                        name=col.name,
                        path=col.name,
                        is_array=False,
                        data_type=col.data_type,
                        length=col.length,
                        precision=col.precision,
                        scale=col.scale,
                        nullable=col.nullable,
                        is_key=col.is_key,
                    )
                )
                fields_created += 1
            else:
                existing_f.data_type = col.data_type
                existing_f.length = col.length
                existing_f.precision = col.precision
                existing_f.scale = col.scale
                existing_f.nullable = col.nullable
                existing_f.is_key = col.is_key
                fields_updated += 1

        touched_datasets.append(ds)

    await db.commit()
    for ds in touched_datasets:
        await db.refresh(ds)

    return DiscoverImportOut(
        datasets_created=datasets_created,
        datasets_updated=datasets_updated,
        fields_created=fields_created,
        fields_updated=fields_updated,
        datasets=await catalogue_service.datasets_to_out(db, touched_datasets),
    )
