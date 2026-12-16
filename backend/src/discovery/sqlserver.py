"""SQL Server metadata catalog discovery (US-603).

Queries ``INFORMATION_SCHEMA`` catalogs only; never queries user table rows.
"""

import asyncio
from typing import Any

from src.connections.crypto import redact_secrets
from src.discovery.base import READ_ONLY_WARNING, DiscoveredColumn, group_tables
from src.discovery.exceptions import DiscoveryConnectionFailed
from src.discovery.schemas import ConnectionTestOut, DiscoveredSchema, TableRef

_TABLES_SQL = """
SELECT TABLE_SCHEMA, TABLE_NAME, TABLE_TYPE
FROM INFORMATION_SCHEMA.TABLES
WHERE TABLE_TYPE IN ('BASE TABLE', 'VIEW')
ORDER BY TABLE_SCHEMA, TABLE_NAME
"""

_WRITE_PERMS_SQL = """
SELECT COUNT(*)
FROM fn_my_permissions(NULL, 'DATABASE')
WHERE permission_name IN ('INSERT', 'UPDATE', 'DELETE', 'ALTER', 'CREATE TABLE', 'CONTROL')
"""


def _connect_sync(host: str, port: int, database: str, username: str, password: str) -> Any:
    import pytds

    return pytds.connect(
        server=host,
        port=port,
        database=database,
        user=username,
        password=password,
        login_timeout=5,
        timeout=15,
    )


def _classify_error(exc: Exception, password: str) -> tuple[str, str]:
    detail = redact_secrets(str(exc), password)
    lower = detail.lower()
    if "18456" in detail or "login failed" in lower:
        return "auth", f"Authentication failed: {detail}"
    if "4060" in detail or "cannot open database" in lower:
        return "database_not_found", f"Database not found: {detail}"
    if isinstance(exc, (OSError, TimeoutError)) or "timed out" in lower or "connect" in lower:
        return "network", f"Could not reach SQL Server: {detail}"
    return "other", f"Connection failed: {detail}"


def _test_sync(
    host: str, port: int, database: str, username: str, password: str
) -> ConnectionTestOut:
    try:
        conn = _connect_sync(host, port, database, username, password)
    except Exception as exc:
        kind, msg = _classify_error(exc, password)
        return ConnectionTestOut(ok=False, error_kind=kind, message=msg)  # type: ignore[arg-type]

    try:
        can_write = False
        with conn.cursor() as cur:
            cur.execute(_WRITE_PERMS_SQL)
            row = cur.fetchone()
            can_write = bool(row and row[0] > 0)
        return ConnectionTestOut(
            ok=True,
            message="Connected to SQL Server.",
            can_write=can_write,
            warning=READ_ONLY_WARNING if can_write else None,
        )
    finally:
        conn.close()


def _list_tables_sync(
    host: str, port: int, database: str, username: str, password: str
) -> list[DiscoveredSchema]:
    try:
        conn = _connect_sync(host, port, database, username, password)
    except Exception as exc:
        _, msg = _classify_error(exc, password)
        raise DiscoveryConnectionFailed(msg) from exc

    try:
        with conn.cursor() as cur:
            cur.execute(_TABLES_SQL)
            rows = [
                (str(r[0]), str(r[1]), "view" if str(r[2]).upper() == "VIEW" else "table")
                for r in cur.fetchall()
            ]
        return group_tables(rows)
    finally:
        conn.close()


def _fetch_columns_sync(
    host: str,
    port: int,
    database: str,
    username: str,
    password: str,
    tables: list[TableRef],
) -> tuple[dict[tuple[str, str], str], list[DiscoveredColumn]]:
    if not tables:
        return {}, []
    try:
        conn = _connect_sync(host, port, database, username, password)
    except Exception as exc:
        _, msg = _classify_error(exc, password)
        raise DiscoveryConnectionFailed(msg) from exc

    try:
        clauses = " OR ".join(["(TABLE_SCHEMA = %s AND TABLE_NAME = %s)"] * len(tables))
        col_clauses = " OR ".join(["(c.TABLE_SCHEMA = %s AND c.TABLE_NAME = %s)"] * len(tables))
        params: list[str] = []
        for t in tables:
            params.extend([t.schema_name, t.name])

        kinds: dict[tuple[str, str], str] = {}
        columns: list[DiscoveredColumn] = []
        with conn.cursor() as cur:
            cur.execute(
                f"SELECT TABLE_SCHEMA, TABLE_NAME, TABLE_TYPE FROM INFORMATION_SCHEMA.TABLES "  # noqa: S608
                f"WHERE {clauses}",
                params,
            )
            for schema_name, table_name, table_type in cur.fetchall():
                kinds[(str(schema_name), str(table_name))] = (
                    "view" if str(table_type).upper() == "VIEW" else "table"
                )

            cur.execute(
                f"SELECT c.TABLE_SCHEMA, c.TABLE_NAME, c.COLUMN_NAME, c.DATA_TYPE, "  # noqa: S608
                f"c.CHARACTER_MAXIMUM_LENGTH, c.NUMERIC_PRECISION, c.NUMERIC_SCALE, "
                f"c.IS_NULLABLE, "
                f"CASE WHEN kcu.COLUMN_NAME IS NOT NULL THEN 1 ELSE 0 END AS is_key "
                f"FROM INFORMATION_SCHEMA.COLUMNS c "
                f"LEFT JOIN INFORMATION_SCHEMA.KEY_COLUMN_USAGE kcu "
                f"  ON kcu.TABLE_SCHEMA = c.TABLE_SCHEMA AND kcu.TABLE_NAME = c.TABLE_NAME "
                f"  AND kcu.COLUMN_NAME = c.COLUMN_NAME "
                f"LEFT JOIN INFORMATION_SCHEMA.TABLE_CONSTRAINTS tc "
                f"  ON tc.CONSTRAINT_SCHEMA = kcu.CONSTRAINT_SCHEMA "
                f"  AND tc.CONSTRAINT_NAME = kcu.CONSTRAINT_NAME "
                f"  AND tc.CONSTRAINT_TYPE = 'PRIMARY KEY' "
                f"WHERE {col_clauses} "
                f"ORDER BY c.TABLE_SCHEMA, c.TABLE_NAME, c.ORDINAL_POSITION",
                params,
            )
            for (
                t_schema,
                t_name,
                col_name,
                data_type,
                char_len,
                num_prec,
                num_scale,
                is_nullable,
                is_key,
            ) in cur.fetchall():
                length = int(char_len) if char_len is not None and int(char_len) >= 0 else None
                columns.append(
                    DiscoveredColumn(
                        table_schema=str(t_schema),
                        table_name=str(t_name),
                        name=str(col_name),
                        data_type=str(data_type).upper(),
                        length=length,
                        precision=int(num_prec) if num_prec is not None else None,
                        scale=int(num_scale) if num_scale is not None else None,
                        nullable=str(is_nullable).upper() == "YES",
                        is_key=bool(is_key),
                    )
                )
        return kinds, columns
    finally:
        conn.close()


async def test_sqlserver_connection(
    *, host: str, port: int, database: str, username: str, password: str
) -> ConnectionTestOut:
    return await asyncio.to_thread(_test_sync, host, port, database, username, password)


async def list_sqlserver_tables(
    *, host: str, port: int, database: str, username: str, password: str
) -> list[DiscoveredSchema]:
    return await asyncio.to_thread(_list_tables_sync, host, port, database, username, password)


async def fetch_sqlserver_columns(
    *,
    host: str,
    port: int,
    database: str,
    username: str,
    password: str,
    tables: list[TableRef],
) -> tuple[dict[tuple[str, str], str], list[DiscoveredColumn]]:
    return await asyncio.to_thread(
        _fetch_columns_sync, host, port, database, username, password, tables
    )
