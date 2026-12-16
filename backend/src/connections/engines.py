"""Database engine registry and driver availability checks (US-603 AC2)."""

import importlib
from dataclasses import dataclass

from src.connections.constants import ConnectionEngine
from src.discovery.exceptions import DiscoveryConnectionFailed


@dataclass(frozen=True)
class EngineSpec:
    engine: ConnectionEngine
    label: str
    default_port: int
    module: str


ENGINE_SPECS: tuple[EngineSpec, ...] = (
    EngineSpec(ConnectionEngine.POSTGRES, "PostgreSQL", 5432, "asyncpg"),
    EngineSpec(ConnectionEngine.MYSQL, "MySQL", 3306, "pymysql"),
    EngineSpec(ConnectionEngine.SQLSERVER, "SQL Server", 1433, "pytds"),
    EngineSpec(ConnectionEngine.ORACLE, "Oracle", 1521, "oracledb"),
)
_SPEC_BY_ENGINE = {s.engine: s for s in ENGINE_SPECS}


@dataclass(frozen=True)
class EngineStatus:
    engine: ConnectionEngine
    label: str
    default_port: int
    available: bool
    message: str | None = None


def check_engine(spec: EngineSpec) -> EngineStatus:
    """Probe whether the Python driver for ``spec`` can be imported without crashing."""
    try:
        importlib.import_module(spec.module)
    except (ImportError, OSError) as exc:
        return EngineStatus(
            engine=spec.engine,
            label=spec.label,
            default_port=spec.default_port,
            available=False,
            message=f"Driver '{spec.module}' is unavailable ({exc}); {spec.label} is hidden.",
        )
    return EngineStatus(
        engine=spec.engine,
        label=spec.label,
        default_port=spec.default_port,
        available=True,
        message=None,
    )


def list_engine_statuses() -> list[EngineStatus]:
    return [check_engine(spec) for spec in ENGINE_SPECS]


def require_engine(engine: ConnectionEngine) -> None:
    """Raise HTTP 422 with a clear message if the driver for ``engine`` is unavailable."""
    spec = _SPEC_BY_ENGINE[engine]
    status = check_engine(spec)
    if not status.available:
        raise DiscoveryConnectionFailed(
            status.message or f"Driver for {spec.label} is unavailable."
        )
