import uuid

from src.catalogue.constants import DatasetKind
from src.catalogue.schemas import FlowRef, NodeRef
from src.mappings.constants import TransformType
from src.mappings.schemas import MappingSuggestion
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


class LineageDatasetRef(CustomModel):
    id: uuid.UUID
    name: str
    system_id: uuid.UUID
    system_name: str


class LineageDataset(LineageDatasetRef):
    kind: DatasetKind
    flows: list[FlowRef]  # all that use it, also those outside the picture
    has_more: bool = False  # US-2310: the depth hides steps that go on from here


class LineageHop(CustomModel):
    """A hop between two datasets, with or without mappings, and how far it is (US-403)."""

    flow: FlowRef
    source_node: NodeRef
    target_node: NodeRef
    source_dataset_id: uuid.UUID
    target_dataset_id: uuid.UUID
    mapped: int
    not_needed: int
    total: int
    percent: int | None


class LineagePicture(CustomModel):
    """What a lineage diagram draws besides the steps: its datasets, and the hops between them."""

    datasets: list[LineageDataset]
    hops: list[LineageHop]


class FieldLineageOut(LineagePicture):
    """US-702: upstream and downstream lineage of a catalogue field across flows."""

    field: LineageFieldRef
    upstream: list[LineageHopEdge]
    downstream: list[LineageHopEdge]
    has_cycles: bool


class LineageGraphOut(LineagePicture):
    """US-2307: how the datasets of all flows, a project or a flow connect. Steps have no start to
    count from, so their ``hop`` is 0."""

    steps: list[LineageHopEdge]
    has_cycles: bool
    truncated: bool


class DatasetConnectionOut(CustomModel):
    """US-2208: the flows with a hop from one dataset to the other, and columns alike by name."""

    flows: list[FlowRef]
    suggestions: list[MappingSuggestion]


class DatasetLineageOut(LineagePicture):
    """US-2301: lineage of all fields of a dataset. ``truncated``: only the nearest steps are in."""

    dataset: LineageDatasetRef
    upstream: list[LineageHopEdge]
    downstream: list[LineageHopEdge]
    has_cycles: bool
    truncated: bool
