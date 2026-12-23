import uuid

from src.catalogue.constants import DatasetKind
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
    nullable: bool
    is_key: bool
    sensitive: bool
    missing_in_source: bool
    dataset_id: uuid.UUID
    dataset_name: str
    dataset_kind: DatasetKind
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


class LineageDatasetRef(CustomModel):
    id: uuid.UUID
    name: str
    system_id: uuid.UUID
    system_name: str


class LineageGraphDataset(LineageDatasetRef):
    kind: DatasetKind
    flow_count: int  # of all flows, also those outside the scope


class LineageGraphHop(CustomModel):
    """A hop between two datasets, with or without mappings."""

    flow: FlowRef
    source_dataset_id: uuid.UUID
    target_dataset_id: uuid.UUID


class LineageGraphOut(CustomModel):
    """US-2307: how the datasets of all flows, a project or a flow connect. Steps have no start to
    count from, so their ``hop`` is 0."""

    datasets: list[LineageGraphDataset]
    hops: list[LineageGraphHop]
    steps: list[LineageHopEdge]
    has_cycles: bool
    truncated: bool


class DatasetLineageOut(CustomModel):
    """US-2301: lineage of all fields of a dataset. ``truncated``: only the nearest steps are in."""

    dataset: LineageDatasetRef
    upstream: list[LineageHopEdge]
    downstream: list[LineageHopEdge]
    has_cycles: bool
    truncated: bool
