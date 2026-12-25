import uuid
from typing import Literal

from src.catalogue.schemas import NodeRef
from src.mappings.constants import TransformType
from src.schemas import CustomModel


class ImpactRow(CustomModel):
    """US-703: one mapping affected by a change to a field or dataset."""

    mapping_id: uuid.UUID
    project_id: uuid.UUID
    project_name: str
    flow_id: uuid.UUID
    flow_name: str
    source_node: NodeRef
    target_node: NodeRef
    # "lookup": the reusable lookup that the mapping uses reads the field (US-1702).
    side: Literal["source", "target", "lookup"]
    field_id: uuid.UUID
    field_path: str
    # US-2207
    field_business_name: str | None = None
    # US-2201: the impacted field holds personal or sensitive data.
    field_sensitive: bool = False
    dataset_id: uuid.UUID
    source_paths: list[str]
    target_path: str
    transform_type: TransformType
    rule: str | None
    note: str | None
    open_question: bool


class ImpactReportOut(CustomModel):
    """US-703 / US-706: affected projects, flows, hops, mappings and transform rules."""

    subject_kind: Literal["field", "dataset", "flow"]
    subject_id: uuid.UUID
    subject_name: str
    system_id: uuid.UUID | None = None
    system_name: str | None = None
    dataset_id: uuid.UUID | None = None
    dataset_name: str | None = None
    project_id: uuid.UUID | None = None
    project_name: str | None = None
    project_count: int
    flow_count: int
    mapping_count: int
    rows: list[ImpactRow]
