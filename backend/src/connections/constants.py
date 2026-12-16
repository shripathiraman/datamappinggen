from enum import StrEnum


class ConnectionEngine(StrEnum):
    """Supported database engines for schema discovery (US-601, US-603, ADR-0003)."""

    POSTGRES = "postgres"
    MYSQL = "mysql"
    SQLSERVER = "sqlserver"
    ORACLE = "oracle"
