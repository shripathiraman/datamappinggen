import uuid

from src.catalogue.schemas import FlowRef, NodeRef
from src.mappings.constants import TransformType
from src.schemas import CustomModel


class LineageFieldRef(CustomModel):
    """One catalogue field in a lineage hop, with its system and dataset names."""

    id: uuid.UUID
    name: str
    path: str
    business_name: str | None
    data_type: str
    dataset_id: uuid.UUID
    dataset_name: str
    system_id: uuid.UUID
    system_name: str


class LineageHopEdge(CustomModel):
    """One mapping edge at ``hop`` distance from the inspected field."""

    hop: int
    mapping_id: uuid.UUID
    flow: FlowRef
    source_node: NodeRef
    target_node: NodeRef
    source_field: LineageFieldRef
    target_field: LineageFieldRef
    transform_type: TransformType
    rule: str | None
    is_cycle: bool = False


class FieldLineageOut(CustomModel):
    """US-702: upstream and downstream lineage of a catalogue field across flows."""

    field: LineageFieldRef
    upstream: list[LineageHopEdge]
    downstream: list[LineageHopEdge]
    has_cycles: bool
