"""Oracle metadata catalog discovery (US-603).

Queries ``ALL_OBJECTS`` and ``ALL_TAB_COLUMNS`` catalogs only; never queries user table rows.
"""

import asyncio
from typing import Any

from src.connections.crypto import redact_secrets
from src.discovery.base import READ_ONLY_WARNING, DiscoveredColumn, group_tables
from src.discovery.exceptions import DiscoveryConnectionFailed
from src.discovery.schemas import ConnectionTestOut, DiscoveredSchema, TableRef

_TABLES_SQL = """
SELECT OWNER, OBJECT_NAME, OBJECT_TYPE
FROM ALL_OBJECTS
WHERE OBJECT_TYPE IN ('TABLE', 'VIEW')
  AND OWNER NOT IN (
    'SYS', 'SYSTEM', 'OUTLN', 'DBSNMP', 'CTXSYS', 'MDSYS', 'XDB',
    'WMSYS', 'ORDSYS', 'ORDDATA', 'GSMADMIN_INTERNAL', 'APPQOSSYS', 'OJVMSYS'
  )
ORDER BY OWNER, OBJECT_NAME
"""

_WRITE_PRIVS_SQL = """
SELECT COUNT(*)
FROM SESSION_PRIVS
WHERE PRIVILEGE IN (
    'CREATE TABLE', 'INSERT ANY TABLE', 'UPDATE ANY TABLE',
    'DELETE ANY TABLE', 'ALTER ANY TABLE', 'DROP ANY TABLE'
)
"""


def _connect_sync(host: str, port: int, database: str, username: str, password: str) -> Any:
    import oracledb

    return oracledb.connect(
        user=username,
        password=password,
        dsn=f"{host}:{port}/{database}",
        tcp_connect_timeout=5,
    )


def _classify_error(exc: Exception, password: str) -> tuple[str, str]:
    detail = redact_secrets(str(exc), password)
    if "ORA-01017" in detail or "ORA-01005" in detail:
        return "auth", f"Authentication failed: {detail}"
    if "ORA-12514" in detail or "ORA-12505" in detail:
        return "database_not_found", f"Service/database not found: {detail}"
    if (
        isinstance(exc, (OSError, TimeoutError))
        or "ORA-12541" in detail
        or "ORA-12170" in detail
        or "DPY-6005" in detail
    ):
        return "network", f"Could not reach Oracle: {detail}"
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
            cur.execute(_WRITE_PRIVS_SQL)
            row = cur.fetchone()
            can_write = bool(row and row[0] > 0)
        return ConnectionTestOut(
            ok=True,
            message="Connected to Oracle.",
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
        obj_clauses: list[str] = []
        col_clauses: list[str] = []
        params: dict[str, str] = {}
        for idx, t in enumerate(tables):
            params[f"s{idx}"] = t.schema_name
            params[f"n{idx}"] = t.name
            obj_clauses.append(f"(OWNER = :s{idx} AND OBJECT_NAME = :n{idx})")
            col_clauses.append(f"(c.OWNER = :s{idx} AND c.TABLE_NAME = :n{idx})")

        kinds: dict[tuple[str, str], str] = {}
        columns: list[DiscoveredColumn] = []
        with conn.cursor() as cur:
            cur.execute(
                f"SELECT OWNER, OBJECT_NAME, OBJECT_TYPE FROM ALL_OBJECTS "  # noqa: S608
                f"WHERE OBJECT_TYPE IN ('TABLE', 'VIEW') AND ({' OR '.join(obj_clauses)})",
                params,
            )
            for owner, obj_name, obj_type in cur.fetchall():
                kinds[(str(owner), str(obj_name))] = (
                    "view" if str(obj_type).upper() == "VIEW" else "table"
                )

            cur.execute(
                f"SELECT c.OWNER, c.TABLE_NAME, c.COLUMN_NAME, c.DATA_TYPE, "  # noqa: S608
                f"c.CHAR_LENGTH, c.DATA_PRECISION, c.DATA_SCALE, c.NULLABLE, "
                f"CASE WHEN pks.COLUMN_NAME IS NOT NULL THEN 1 ELSE 0 END AS is_key "
                f"FROM ALL_TAB_COLUMNS c "
                f"LEFT JOIN ("
                f"  SELECT DISTINCT cc.OWNER, cc.TABLE_NAME, cc.COLUMN_NAME "
                f"  FROM ALL_CONSTRAINTS ac "
                f"  JOIN ALL_CONS_COLUMNS cc "
                f"    ON ac.OWNER = cc.OWNER AND ac.CONSTRAINT_NAME = cc.CONSTRAINT_NAME "
                f"  WHERE ac.CONSTRAINT_TYPE = 'P'"
                f") pks ON pks.OWNER = c.OWNER AND pks.TABLE_NAME = c.TABLE_NAME "
                f"  AND pks.COLUMN_NAME = c.COLUMN_NAME "
                f"WHERE ({' OR '.join(col_clauses)}) "
                f"ORDER BY c.OWNER, c.TABLE_NAME, c.COLUMN_ID",
                params,
            )
            for (
                owner,
                t_name,
                col_name,
                data_type,
                char_len,
                num_prec,
                num_scale,
                nullable,
                is_key,
            ) in cur.fetchall():
                length = int(char_len) if char_len is not None and int(char_len) > 0 else None
                columns.append(
                    DiscoveredColumn(
                        table_schema=str(owner),
                        table_name=str(t_name),
                        name=str(col_name),
                        data_type=str(data_type).upper(),
                        length=length,
                        precision=int(num_prec) if num_prec is not None else None,
                        scale=int(num_scale) if num_scale is not None else None,
                        nullable=str(nullable).upper() == "Y",
                        is_key=bool(is_key),
                    )
                )
        return kinds, columns
    finally:
        conn.close()


async def test_oracle_connection(
    *, host: str, port: int, database: str, username: str, password: str
) -> ConnectionTestOut:
    return await asyncio.to_thread(_test_sync, host, port, database, username, password)


async def list_oracle_tables(
    *, host: str, port: int, database: str, username: str, password: str
) -> list[DiscoveredSchema]:
    return await asyncio.to_thread(_list_tables_sync, host, port, database, username, password)


async def fetch_oracle_columns(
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
