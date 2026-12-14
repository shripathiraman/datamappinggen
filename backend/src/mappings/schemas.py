import uuid

from pydantic import Field

from src.audit import AuditInfo
from src.mappings.constants import MAX_ROWS_PER_SAVE, TransformType
from src.projects.schemas import NodeOut
from src.schemas import CustomModel


class HopField(CustomModel):
    """A field of a hop's source or target dataset, enough to draw the grid's tree."""

    id: uuid.UUID
    parent_field_id: uuid.UUID | None
    name: str
    path: str
    is_array: bool
    data_type: str
    length: int | None


class MappingOut(CustomModel):
    id: uuid.UUID
    target_field_id: uuid.UUID
    source_field_ids: list[uuid.UUID] = Field(description="In the order they were picked")
    transform_type: TransformType
    rule: str | None
    audit: AuditInfo


class HopOut(CustomModel):
    """US-401: one hop of a flow (node N → node N+1) with both datasets' fields and its
    mappings. Target fields are the grid rows; source fields feed the picker."""

    flow_id: uuid.UUID
    source_node: NodeOut
    target_node: NodeOut
    source_fields: list[HopField]
    target_fields: list[HopField]
    mappings: list[MappingOut]


class MappingRow(CustomModel):
    target_field_id: uuid.UUID
    source_field_ids: list[uuid.UUID] = Field(
        max_length=100,
        description="Source fields in order. An empty list removes the row's mapping.",
    )


class HopSave(CustomModel):
    rows: list[MappingRow] = Field(min_length=1, max_length=MAX_ROWS_PER_SAVE)
