import uuid

from pydantic import Field

from src.catalogue.constants import DatasetKind, SystemKind
from src.projects.constants import FlowStatus
from src.schemas import CustomModel


class SearchGroup[T](CustomModel):
    """One entity group in a global search response."""

    items: list[T] = Field(default_factory=list)
    truncated: bool = False


class SystemSearchHit(CustomModel):
    id: uuid.UUID
    name: str
    kind: SystemKind
    description: str | None


class DatasetSearchHit(CustomModel):
    id: uuid.UUID
    name: str
    kind: DatasetKind
    physical_name: str | None
    system_id: uuid.UUID
    system_name: str
    description: str | None


class FieldSearchHit(CustomModel):
    id: uuid.UUID
    name: str
    path: str
    data_type: str
    dataset_id: uuid.UUID
    dataset_name: str
    system_id: uuid.UUID
    system_name: str
    description: str | None


class FlowSearchHit(CustomModel):
    id: uuid.UUID
    name: str
    status: FlowStatus
    project_id: uuid.UUID
    project_name: str
    description: str | None


class GlobalSearchResult(CustomModel):
    """US-701: grouped search hits across systems, datasets, fields and flows."""

    systems: SearchGroup[SystemSearchHit] = Field(default_factory=SearchGroup)
    datasets: SearchGroup[DatasetSearchHit] = Field(default_factory=SearchGroup)
    fields: SearchGroup[FieldSearchHit] = Field(default_factory=SearchGroup)
    flows: SearchGroup[FlowSearchHit] = Field(default_factory=SearchGroup)
