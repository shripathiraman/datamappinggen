"""Postgres metadata catalog discovery (US-602).

Queries ``information_schema`` catalogs only; never queries user table rows.
"""

from dataclasses import dataclass

import asyncpg

from src.connections.crypto import redact_secrets
from src.discovery.exceptions import DiscoveryConnectionFailed
from src.discovery.schemas import (
    ConnectionTestOut,
    DiscoveredSchema,
    DiscoveredTable,
    TableRef,
)

_EXCLUDED_SCHEMAS = ("pg_catalog", "information_schema")

_TABLES_SQL = """
SELECT table_schema, table_name, table_type
FROM information_schema.tables
WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
  AND table_type IN ('BASE TABLE', 'VIEW')
ORDER BY table_schema, table_name
"""

_COLUMNS_SQL = """
WITH pks AS (
    SELECT kcu.table_schema, kcu.table_name, kcu.column_name
    FROM information_schema.table_constraints tc
    JOIN information_schema.key_column_usage kcu
      ON tc.constraint_catalog = kcu.constraint_catalog
     AND tc.constraint_schema = kcu.constraint_schema
     AND tc.constraint_name = kcu.constraint_name
    WHERE tc.constraint_type = 'PRIMARY KEY'
      AND (kcu.table_schema, kcu.table_name) IN (
          SELECT unnest($1::text[]), unnest($2::text[])
      )
)
SELECT
    c.table_schema,
    c.table_name,
    c.column_name,
    c.data_type,
    c.udt_name,
    c.character_maximum_length,
    c.numeric_precision,
    c.numeric_scale,
    c.is_nullable,
    (pk.column_name IS NOT NULL) AS is_key
FROM information_schema.columns c
LEFT JOIN pks pk
  ON pk.table_schema = c.table_schema
 AND pk.table_name = c.table_name
 AND pk.column_name = c.column_name
WHERE (c.table_schema, c.table_name) IN (
    SELECT unnest($1::text[]), unnest($2::text[])
)
ORDER BY c.table_schema, c.table_name, c.ordinal_position
"""

_TYPE_ALIASES = {
    "character varying": "VARCHAR",
    "character": "CHAR",
    "integer": "INTEGER",
    "bigint": "BIGINT",
    "smallint": "SMALLINT",
    "boolean": "BOOLEAN",
    "timestamp without time zone": "TIMESTAMP",
    "timestamp with time zone": "TIMESTAMPTZ",
    "double precision": "DOUBLE PRECISION",
}


@dataclass(frozen=True)
class DiscoveredColumn:
    table_schema: str
    table_name: str
    name: str
    data_type: str
    length: int | None
    precision: int | None
    scale: int | None
    nullable: bool
    is_key: bool


def _normalize_type(data_type: str, udt_name: str) -> str:
    lower = data_type.lower()
    if lower in _TYPE_ALIASES:
        return _TYPE_ALIASES[lower]
    if lower == "user-defined":
        return udt_name.upper()
    if lower == "array":
        return f"{udt_name.lstrip('_').upper()}[]"
    return data_type.upper()


async def _connect(
    *, host: str, port: int, database: str, username: str, password: str
) -> asyncpg.Connection:
    try:
        return await asyncpg.connect(
            host=host,
            port=port,
            database=database,
            user=username,
            password=password,
            timeout=10.0,
            command_timeout=15.0,
        )
    except Exception as exc:
        msg = redact_secrets(str(exc), password)
        raise DiscoveryConnectionFailed(f"Could not connect to PostgreSQL: {msg}") from exc


async def list_postgres_tables(
    *, host: str, port: int, database: str, username: str, password: str
) -> list[DiscoveredSchema]:
    conn = await _connect(
        host=host, port=port, database=database, username=username, password=password
    )
    try:
        rows = await conn.fetch(_TABLES_SQL)
    except Exception as exc:
        msg = redact_secrets(str(exc), password)
        raise DiscoveryConnectionFailed(f"Failed to list schemas and tables: {msg}") from exc
    finally:
        await conn.close()

    by_schema: dict[str, list[DiscoveredTable]] = {}
    for r in rows:
        schema = r["table_schema"]
        if schema in _EXCLUDED_SCHEMAS:
            continue
        kind = "view" if r["table_type"] == "VIEW" else "table"
        by_schema.setdefault(schema, []).append(
            DiscoveredTable(schema_name=schema, name=r["table_name"], kind=kind)
        )
    return [
        DiscoveredSchema(schema_name=schema, tables=tables) for schema, tables in by_schema.items()
    ]


async def fetch_postgres_columns(
    *,
    host: str,
    port: int,
    database: str,
    username: str,
    password: str,
    tables: list[TableRef],
) -> tuple[dict[tuple[str, str], str], list[DiscoveredColumn]]:
    """Fetch table kinds and column metadata for ``tables`` from ``information_schema``."""
    schemas = [t.schema_name for t in tables]
    names = [t.name for t in tables]
    conn = await _connect(
        host=host, port=port, database=database, username=username, password=password
    )
    try:
        table_rows = await conn.fetch(_TABLES_SQL)
        col_rows = await conn.fetch(_COLUMNS_SQL, schemas, names)
    except Exception as exc:
        msg = redact_secrets(str(exc), password)
        raise DiscoveryConnectionFailed(f"Failed to read column metadata: {msg}") from exc
    finally:
        await conn.close()

    kinds: dict[tuple[str, str], str] = {
        (r["table_schema"], r["table_name"]): ("view" if r["table_type"] == "VIEW" else "table")
        for r in table_rows
    }
    columns: list[DiscoveredColumn] = []
    for r in col_rows:
        dtype_raw = r["data_type"]
        norm = _normalize_type(dtype_raw, r["udt_name"])
        length = r["character_maximum_length"]
        is_decimal = dtype_raw.lower() in ("numeric", "decimal")
        precision = r["numeric_precision"] if is_decimal else None
        scale = r["numeric_scale"] if is_decimal else None
        columns.append(
            DiscoveredColumn(
                table_schema=r["table_schema"],
                table_name=r["table_name"],
                name=r["column_name"],
                data_type=norm[:64],
                length=length,
                precision=precision,
                scale=scale,
                nullable=r["is_nullable"] == "YES",
                is_key=bool(r["is_key"]),
            )
        )
    return kinds, columns


_WRITE_PRIV_SQL = """
SELECT (
    pg_has_role(current_user, 'pg_write_all_data', 'MEMBER')
    OR has_database_privilege(current_user, current_database(), 'CREATE')
    OR EXISTS (
        SELECT 1
        FROM information_schema.table_privileges
        WHERE grantee = current_user
          AND table_schema NOT IN ('pg_catalog', 'information_schema')
          AND privilege_type IN ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE')
    )
    OR EXISTS (
        SELECT 1
        FROM information_schema.schemata s
        WHERE s.schema_name NOT IN ('pg_catalog', 'information_schema')
          AND has_schema_privilege(current_user, s.schema_name, 'CREATE')
    )
) AS can_write
"""


async def test_postgres_connection(
    *, host: str, port: int, database: str, username: str, password: str
) -> ConnectionTestOut:
    """US-605: test connectivity, classify errors, and warn if the account can write."""
    try:
        conn = await asyncpg.connect(
            host=host,
            port=port,
            database=database,
            user=username,
            password=password,
            timeout=10.0,
            command_timeout=15.0,
        )
    except (asyncpg.InvalidPasswordError, asyncpg.InvalidAuthorizationSpecificationError):
        return ConnectionTestOut(
            ok=False,
            error_kind="auth",
            message="Authentication failed — check username and password.",
        )
    except asyncpg.InvalidCatalogNameError:
        return ConnectionTestOut(
            ok=False,
            error_kind="database_not_found",
            message=f"Database '{database}' was not found.",
        )
    except (OSError, TimeoutError, asyncpg.CannotConnectNowError):
        return ConnectionTestOut(
            ok=False,
            error_kind="network",
            message=f"Could not reach {host}:{port} — check host, port, and network.",
        )
    except Exception as exc:
        msg = redact_secrets(str(exc), password)
        return ConnectionTestOut(
            ok=False,
            error_kind="other",
            message=f"Could not connect to PostgreSQL: {msg}",
        )

    can_write: bool | None = None
    try:
        val = await conn.fetchval(_WRITE_PRIV_SQL)
        if isinstance(val, bool):
            can_write = val
    except Exception:
        can_write = None
    finally:
        await conn.close()

    if can_write is True:
        return ConnectionTestOut(
            ok=True,
            message="Connection succeeded.",
            can_write=True,
            warning=(
                "This account has write privileges. "
                "We recommend using a read-only account for schema discovery."
            ),
        )
    return ConnectionTestOut(
        ok=True,
        message="Connection succeeded.",
        can_write=can_write,
        warning=None,
    )
