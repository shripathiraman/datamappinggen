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
    side: Literal["source", "target"]
    field_id: uuid.UUID
    field_path: str
    source_paths: list[str]
    target_path: str
    transform_type: TransformType
    rule: str | None
    note: str | None
    open_question: bool


class ImpactReportOut(CustomModel):
    """US-703: affected projects, flows, hops, mappings and transform rules."""

    subject_kind: Literal["field", "dataset"]
    subject_id: uuid.UUID
    subject_name: str
    system_id: uuid.UUID
    system_name: str
    dataset_id: uuid.UUID
    dataset_name: str
    project_count: int
    flow_count: int
    mapping_count: int
    rows: list[ImpactRow]
