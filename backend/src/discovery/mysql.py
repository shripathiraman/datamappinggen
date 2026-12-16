"""MySQL metadata catalog discovery (US-603).

Queries ``information_schema`` catalogs only; never queries user table rows.
"""

import asyncio
from typing import Any

from src.connections.crypto import redact_secrets
from src.discovery.base import READ_ONLY_WARNING, DiscoveredColumn, group_tables
from src.discovery.exceptions import DiscoveryConnectionFailed
from src.discovery.schemas import ConnectionTestOut, DiscoveredSchema, TableRef

_EXCLUDED_SCHEMAS = ("mysql", "information_schema", "performance_schema", "sys")

_TABLES_SQL = """
SELECT table_schema, table_name, table_type
FROM information_schema.tables
WHERE table_schema NOT IN ('mysql', 'information_schema', 'performance_schema', 'sys')
  AND table_type IN ('BASE TABLE', 'VIEW')
ORDER BY table_schema, table_name
"""

_WRITE_KEYWORDS = ("ALL PRIVILEGES", "INSERT", "UPDATE", "DELETE", "CREATE", "DROP", "ALTER")


def _connect_sync(host: str, port: int, database: str, username: str, password: str) -> Any:
    import pymysql

    return pymysql.connect(
        host=host,
        port=port,
        user=username,
        password=password,
        database=database,
        connect_timeout=5,
        read_timeout=15,
        write_timeout=15,
    )


def _classify_error(exc: Exception, password: str) -> tuple[str, str]:
    detail = redact_secrets(str(exc), password)
    code = exc.args[0] if getattr(exc, "args", None) else None
    if code in (1044, 1045):
        return "auth", f"Authentication failed: {detail}"
    if code == 1049:
        return "database_not_found", f"Database not found: {detail}"
    if isinstance(exc, (OSError, TimeoutError)) or code in (2002, 2003, 2005, 2006, 2013):
        return "network", f"Could not reach MySQL: {detail}"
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
            cur.execute("SHOW GRANTS FOR CURRENT_USER()")
            for (grant,) in cur.fetchall():
                upper = str(grant).upper()
                if any(kw in upper for kw in _WRITE_KEYWORDS):
                    can_write = True
                    break
        return ConnectionTestOut(
            ok=True,
            message="Connected to MySQL.",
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
        pairs = ", ".join(["(%s, %s)"] * len(tables))
        params: list[str] = []
        for t in tables:
            params.extend([t.schema_name, t.name])

        kinds: dict[tuple[str, str], str] = {}
        columns: list[DiscoveredColumn] = []
        with conn.cursor() as cur:
            cur.execute(
                f"SELECT table_schema, table_name, table_type FROM information_schema.tables "  # noqa: S608
                f"WHERE (table_schema, table_name) IN ({pairs})",
                params,
            )
            for schema_name, table_name, table_type in cur.fetchall():
                kinds[(str(schema_name), str(table_name))] = (
                    "view" if str(table_type).upper() == "VIEW" else "table"
                )

            cur.execute(
                f"SELECT table_schema, table_name, column_name, data_type, "  # noqa: S608
                f"character_maximum_length, numeric_precision, numeric_scale, "
                f"is_nullable, column_key "
                f"FROM information_schema.columns "
                f"WHERE (table_schema, table_name) IN ({pairs}) "
                f"ORDER BY table_schema, table_name, ordinal_position",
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
                col_key,
            ) in cur.fetchall():
                dtype = str(data_type).upper()
                columns.append(
                    DiscoveredColumn(
                        table_schema=str(t_schema),
                        table_name=str(t_name),
                        name=str(col_name),
                        data_type=dtype,
                        length=int(char_len) if char_len is not None else None,
                        precision=int(num_prec) if num_prec is not None else None,
                        scale=int(num_scale) if num_scale is not None else None,
                        nullable=str(is_nullable).upper() == "YES",
                        is_key=str(col_key).upper() == "PRI",
                    )
                )
        return kinds, columns
    finally:
        conn.close()


async def test_mysql_connection(
    *, host: str, port: int, database: str, username: str, password: str
) -> ConnectionTestOut:
    return await asyncio.to_thread(_test_sync, host, port, database, username, password)


async def list_mysql_tables(
    *, host: str, port: int, database: str, username: str, password: str
) -> list[DiscoveredSchema]:
    return await asyncio.to_thread(_list_tables_sync, host, port, database, username, password)


async def fetch_mysql_columns(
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
