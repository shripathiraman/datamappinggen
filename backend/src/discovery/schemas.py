import uuid
from typing import Literal

from pydantic import Field

from src.catalogue.schemas import DatasetOut
from src.schemas import CustomModel


class DiscoverTablesRequest(CustomModel):
    password: str | None = Field(default=None, max_length=512)


class DiscoveredTable(CustomModel):
    schema_name: str
    name: str
    kind: Literal["table", "view"]


class DiscoveredSchema(CustomModel):
    schema_name: str
    tables: list[DiscoveredTable]


class TableRef(CustomModel):
    schema_name: str = Field(min_length=1, max_length=128)
    name: str = Field(min_length=1, max_length=128)


class DiscoverImportRequest(CustomModel):
    password: str | None = Field(default=None, max_length=512)
    system_id: uuid.UUID | None = None
    tables: list[TableRef] = Field(min_length=1, max_length=200)


class DiscoverImportOut(CustomModel):
    datasets_created: int
    datasets_updated: int
    fields_created: int
    fields_updated: int
    datasets: list[DatasetOut]


class ConnectionTestOut(CustomModel):
    """US-605: result of testing a saved database connection."""

    ok: bool
    error_kind: Literal["auth", "network", "database_not_found", "other"] | None = None
    message: str
    can_write: bool | None = None
    warning: str | None = None
