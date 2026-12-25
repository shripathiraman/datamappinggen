"""Schema discovery and import service (US-602)."""

import uuid
from collections import defaultdict
from collections.abc import Awaitable, Callable
from dataclasses import dataclass

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.access.service import require_editor, unlimited
from src.catalogue import service as catalogue_service
from src.catalogue.constants import DatasetKind
from src.catalogue.models import Dataset, Field
from src.connections import engines
from src.connections import service as connections_service
from src.connections.constants import ConnectionEngine
from src.connections.crypto import decrypt_secret
from src.discovery import mysql, oracle, postgres, sqlserver
from src.discovery.base import DiscoveredColumn
from src.discovery.exceptions import DiscoveryConnectionFailed, PasswordRequired
from src.discovery.schemas import (
    ConnectionTestOut,
    DiscoveredSchema,
    DiscoverImportOut,
    DiscoverImportRequest,
    DiscoverPreviewOut,
    DriftColumnAdded,
    DriftColumnChanged,
    DriftColumnRemoved,
    TableDriftOut,
)
from src.mappings.models import Mapping, MappingSource
from src.rules.models import LOOKUP_FIELDS, MappingRule


@dataclass(frozen=True)
class _EngineAdapter:
    test: Callable[..., Awaitable[ConnectionTestOut]]
    list_tables: Callable[..., Awaitable[list[DiscoveredSchema]]]
    fetch_columns: Callable[
        ..., Awaitable[tuple[dict[tuple[str, str], str], list[DiscoveredColumn]]]
    ]


_ADAPTERS: dict[ConnectionEngine, _EngineAdapter] = {
    ConnectionEngine.POSTGRES: _EngineAdapter(
        test=postgres.test_postgres_connection,
        list_tables=postgres.list_postgres_tables,
        fetch_columns=postgres.fetch_postgres_columns,
    ),
    ConnectionEngine.MYSQL: _EngineAdapter(
        test=mysql.test_mysql_connection,
        list_tables=mysql.list_mysql_tables,
        fetch_columns=mysql.fetch_mysql_columns,
    ),
    ConnectionEngine.SQLSERVER: _EngineAdapter(
        test=sqlserver.test_sqlserver_connection,
        list_tables=sqlserver.list_sqlserver_tables,
        fetch_columns=sqlserver.fetch_sqlserver_columns,
    ),
    ConnectionEngine.ORACLE: _EngineAdapter(
        test=oracle.test_oracle_connection,
        list_tables=oracle.list_oracle_tables,
        fetch_columns=oracle.fetch_oracle_columns,
    ),
}


def _adapter_for(engine_name: str) -> _EngineAdapter:
    engine = ConnectionEngine(engine_name)
    engines.require_engine(engine)
    return _ADAPTERS[engine]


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
    """US-605/US-603: test a saved connection and advise if the account has write privileges."""
    conn = await connections_service.get_connection(db, connection_id)
    adapter = _adapter_for(conn.engine)
    secret = _resolve_password(conn.encrypted_password, password)
    return await adapter.test(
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
    """US-602/US-603: list schemas and tables from metadata catalogs only."""
    conn = await connections_service.get_connection(db, connection_id)
    adapter = _adapter_for(conn.engine)
    secret = _resolve_password(conn.encrypted_password, password)
    return await adapter.list_tables(
        host=conn.host,
        port=conn.port,
        database=conn.database,
        username=conn.username,
        password=secret,
    )


async def _fetch_table_columns(
    db: AsyncSession,
    connection_id: uuid.UUID,
    body: DiscoverImportRequest,
) -> tuple[
    uuid.UUID,
    dict[tuple[str, str], str],
    dict[tuple[str, str], list[DiscoveredColumn]],
]:
    conn = await connections_service.get_connection(db, connection_id)
    adapter = _adapter_for(conn.engine)
    target_system_id = body.system_id or conn.system_id
    await require_editor(db, "system_id", target_system_id)
    secret = _resolve_password(conn.encrypted_password, body.password)

    kinds, columns = await adapter.fetch_columns(
        host=conn.host,
        port=conn.port,
        database=conn.database,
        username=conn.username,
        password=secret,
        tables=body.tables,
    )

    cols_by_table: dict[tuple[str, str], list[DiscoveredColumn]] = defaultdict(list)
    for col in columns:
        cols_by_table[(col.table_schema, col.table_name)].append(col)

    for t in body.tables:
        if (t.schema_name, t.name) not in kinds:
            raise DiscoveryConnectionFailed(
                f"Table {t.schema_name}.{t.name} was not found in {conn.database}."
            )
    return target_system_id, kinds, cols_by_table


async def _mapped_field_ids(db: AsyncSession, field_ids: list[uuid.UUID]) -> set[uuid.UUID]:
    if not field_ids:
        return set()
    # US-903: a field that only a hidden project uses must be kept too.
    with unlimited():
        return await _used_field_ids(db, field_ids)


async def _used_field_ids(db: AsyncSession, field_ids: list[uuid.UUID]) -> set[uuid.UUID]:
    targets = set(
        await db.scalars(
            select(Mapping.target_field_id).where(Mapping.target_field_id.in_(field_ids))
        )
    )
    sources = set(
        await db.scalars(
            select(MappingSource.field_id).where(MappingSource.field_id.in_(field_ids))
        )
    )
    lookups = set(
        await db.scalars(
            select(Field.id)
            .join(MappingRule, Field.id.in_(LOOKUP_FIELDS))
            .where(Field.id.in_(field_ids))
        )
    )
    return targets | sources | lookups


def _column_changed(existing: Field, col: DiscoveredColumn) -> bool:
    return (
        existing.data_type.lower() != col.data_type.lower()
        or existing.length != col.length
        or existing.precision != col.precision
        or existing.scale != col.scale
        or existing.nullable != col.nullable
        or existing.is_key != col.is_key
    )


async def preview_discovered_tables(
    db: AsyncSession,
    connection_id: uuid.UUID,
    body: DiscoverImportRequest,
) -> DiscoverPreviewOut:
    """US-604 AC1: compare live table columns with existing catalogue fields before applying."""
    target_system_id, kinds, cols_by_table = await _fetch_table_columns(db, connection_id, body)
    table_drifts: list[TableDriftOut] = []

    for t in body.tables:
        key = (t.schema_name, t.name)
        ds_name = f"{t.schema_name}.{t.name}"
        ds_kind = "view" if kinds[key] == "view" else "table"
        live_cols = cols_by_table.get(key, [])

        existing_ds = await db.scalar(
            select(Dataset).where(
                Dataset.system_id == target_system_id,
                func.lower(Dataset.name) == ds_name.lower(),
            )
        )
        if existing_ds is None:
            table_drifts.append(
                TableDriftOut(
                    schema_name=t.schema_name,
                    name=t.name,
                    kind=ds_kind,
                    dataset_id=None,
                    is_new_dataset=True,
                    added=[
                        DriftColumnAdded(
                            name=c.name,
                            data_type=c.data_type,
                            length=c.length,
                            precision=c.precision,
                            scale=c.scale,
                            nullable=c.nullable,
                            is_key=c.is_key,
                        )
                        for c in live_cols
                    ],
                    removed=[],
                    changed=[],
                    unchanged_count=0,
                )
            )
            continue

        existing_list = list(
            await db.scalars(
                select(Field)
                .where(Field.dataset_id == existing_ds.id)
                .order_by(Field.created_at, Field.path)
            )
        )
        existing_fields = {f.path.lower(): f for f in existing_list}
        mapped_ids = await _mapped_field_ids(db, [f.id for f in existing_list])

        added: list[DriftColumnAdded] = []
        changed: list[DriftColumnChanged] = []
        unchanged_count = 0
        seen_paths: set[str] = set()

        for col in live_cols:
            seen_paths.add(col.name.lower())
            existing_f = existing_fields.get(col.name.lower())
            if existing_f is None:
                added.append(
                    DriftColumnAdded(
                        name=col.name,
                        data_type=col.data_type,
                        length=col.length,
                        precision=col.precision,
                        scale=col.scale,
                        nullable=col.nullable,
                        is_key=col.is_key,
                    )
                )
            elif _column_changed(existing_f, col):
                changed.append(
                    DriftColumnChanged(
                        field_id=existing_f.id,
                        name=existing_f.name,
                        old_data_type=existing_f.data_type,
                        new_data_type=col.data_type,
                        old_length=existing_f.length,
                        new_length=col.length,
                        old_precision=existing_f.precision,
                        new_precision=col.precision,
                        old_scale=existing_f.scale,
                        new_scale=col.scale,
                        old_nullable=existing_f.nullable,
                        new_nullable=col.nullable,
                        old_is_key=existing_f.is_key,
                        new_is_key=col.is_key,
                    )
                )
            else:
                unchanged_count += 1

        removed = [
            DriftColumnRemoved(
                field_id=f.id,
                name=f.name,
                data_type=f.data_type,
                length=f.length,
                precision=f.precision,
                scale=f.scale,
                is_mapped=f.id in mapped_ids,
            )
            for path_lower, f in existing_fields.items()
            if path_lower not in seen_paths
        ]

        table_drifts.append(
            TableDriftOut(
                schema_name=t.schema_name,
                name=t.name,
                kind=ds_kind,
                dataset_id=existing_ds.id,
                is_new_dataset=False,
                added=added,
                removed=removed,
                changed=changed,
                unchanged_count=unchanged_count,
            )
        )

    return DiscoverPreviewOut(tables=table_drifts)


async def import_discovered_tables(
    db: AsyncSession,
    connection_id: uuid.UUID,
    body: DiscoverImportRequest,
) -> DiscoverImportOut:
    """US-602/US-604: create/update datasets and fields, flagging mapped removed columns."""
    target_system_id, kinds, cols_by_table = await _fetch_table_columns(db, connection_id, body)

    datasets_created = 0
    datasets_updated = 0
    fields_created = 0
    fields_updated = 0
    fields_removed = 0
    fields_flagged_missing = 0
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

        existing_list = list(await db.scalars(select(Field).where(Field.dataset_id == ds.id)))
        existing_fields = {f.path.lower(): f for f in existing_list}
        live_cols = cols_by_table.get(key, [])
        seen_paths: set[str] = set()

        for col in live_cols:
            seen_paths.add(col.name.lower())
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
                        missing_in_source=False,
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
                existing_f.missing_in_source = False
                fields_updated += 1

        missing_fields = [
            f for path_lower, f in existing_fields.items() if path_lower not in seen_paths
        ]
        if missing_fields:
            mapped_ids = await _mapped_field_ids(db, [f.id for f in missing_fields])
            parent_ids = {f.parent_field_id for f in existing_list if f.parent_field_id is not None}
            for f in missing_fields:
                if f.id in mapped_ids or f.id in parent_ids:
                    f.missing_in_source = True
                    fields_flagged_missing += 1
                else:
                    await db.delete(f)
                    fields_removed += 1

        touched_datasets.append(ds)

    await db.commit()
    for ds in touched_datasets:
        await db.refresh(ds)

    return DiscoverImportOut(
        datasets_created=datasets_created,
        datasets_updated=datasets_updated,
        fields_created=fields_created,
        fields_updated=fields_updated,
        fields_removed=fields_removed,
        fields_flagged_missing=fields_flagged_missing,
        datasets=await catalogue_service.datasets_to_out(db, touched_datasets),
    )
