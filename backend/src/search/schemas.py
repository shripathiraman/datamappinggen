import uuid
from typing import Literal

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
    business_name: str | None
    description: str | None


class FlowSearchHit(CustomModel):
    id: uuid.UUID
    name: str
    status: FlowStatus
    project_id: uuid.UUID
    project_name: str
    description: str | None


class MappingSearchHit(CustomModel):
    """US-2205: one matching text on a mapping row or on a hop."""

    id: uuid.UUID = Field(description="Of the mapping, question or hop note that holds the text")
    kind: Literal["rule", "note", "question", "filter", "join"]
    snippet: str = Field(description="The text around the match, on one line")
    project_name: str
    flow_id: uuid.UUID
    flow_name: str
    source_node_id: uuid.UUID
    source_name: str
    target_node_id: uuid.UUID
    target_name: str
    mapping_id: uuid.UUID | None = Field(description="Null when the text is about the whole hop")
    target_path: str | None


class GlobalSearchResult(CustomModel):
    """US-701: grouped search hits across systems, datasets, fields, flows and mapping texts."""

    systems: SearchGroup[SystemSearchHit] = Field(default_factory=SearchGroup)
    datasets: SearchGroup[DatasetSearchHit] = Field(default_factory=SearchGroup)
    fields: SearchGroup[FieldSearchHit] = Field(default_factory=SearchGroup)
    flows: SearchGroup[FlowSearchHit] = Field(default_factory=SearchGroup)
    mappings: SearchGroup[MappingSearchHit] = Field(default_factory=SearchGroup)
