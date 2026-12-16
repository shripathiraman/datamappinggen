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
    fields_removed: int = 0
    fields_flagged_missing: int = 0
    datasets: list[DatasetOut]


class DriftColumnAdded(CustomModel):
    name: str
    data_type: str
    length: int | None = None
    precision: int | None = None
    scale: int | None = None
    nullable: bool = True
    is_key: bool = False


class DriftColumnRemoved(CustomModel):
    field_id: uuid.UUID
    name: str
    data_type: str
    length: int | None = None
    precision: int | None = None
    scale: int | None = None
    is_mapped: bool = False


class DriftColumnChanged(CustomModel):
    field_id: uuid.UUID
    name: str
    old_data_type: str
    new_data_type: str
    old_length: int | None = None
    new_length: int | None = None
    old_precision: int | None = None
    new_precision: int | None = None
    old_scale: int | None = None
    new_scale: int | None = None
    old_nullable: bool
    new_nullable: bool
    old_is_key: bool
    new_is_key: bool


class TableDriftOut(CustomModel):
    schema_name: str
    name: str
    kind: Literal["table", "view"]
    dataset_id: uuid.UUID | None = None
    is_new_dataset: bool
    added: list[DriftColumnAdded]
    removed: list[DriftColumnRemoved]
    changed: list[DriftColumnChanged]
    unchanged_count: int


class DiscoverPreviewOut(CustomModel):
    """US-604: schema drift preview before applying re-discovery."""

    tables: list[TableDriftOut]


class ConnectionTestOut(CustomModel):
    """US-605: result of testing a saved database connection."""

    ok: bool
    error_kind: Literal["auth", "network", "database_not_found", "other"] | None = None
    message: str
    can_write: bool | None = None
    warning: str | None = None
