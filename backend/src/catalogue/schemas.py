import unicodedata
import uuid
from typing import Annotated, Literal

from pydantic import AfterValidator, Field, model_validator

from src.audit import AuditInfo
from src.catalogue.constants import DatasetKind, SystemKind
from src.schemas import CustomModel, Name

# Blank optional text is stored as null, so "not set" has one representation.
OptionalText = Annotated[Name | None, AfterValidator(lambda v: v or None)]


class SystemCreate(CustomModel):
    name: Name = Field(min_length=1, max_length=128)
    kind: SystemKind
    owner: OptionalText = Field(default=None, max_length=128)
    description: OptionalText = Field(default=None, max_length=4000)
    project_id: uuid.UUID | None = Field(
        default=None,
        description="US-903: the project it belongs to. Only an admin may leave it out: then only "
        "admins and people with access to all projects see the system.",
    )


class SystemProjectRef(CustomModel):
    id: uuid.UUID
    name: str


class SystemUpdate(CustomModel):
    name: Name | None = Field(default=None, min_length=1, max_length=128)
    kind: SystemKind | None = None
    owner: OptionalText = Field(default=None, max_length=128)
    description: OptionalText = Field(default=None, max_length=4000)


class SystemOut(CustomModel):
    id: uuid.UUID
    name: str
    kind: SystemKind
    owner: str | None
    description: str | None
    projects: list[SystemProjectRef]  # US-903: those that the user can see
    hidden_projects: int  # BUG-234: how many more there are
    can_edit: bool
    audit: AuditInfo


class DatasetCreate(CustomModel):
    name: Name = Field(min_length=1, max_length=128)
    kind: DatasetKind
    physical_name: OptionalText = Field(default=None, max_length=512)
    description: OptionalText = Field(default=None, max_length=4000)


class DatasetUpdate(CustomModel):
    name: Name | None = Field(default=None, min_length=1, max_length=128)
    kind: DatasetKind | None = None
    physical_name: OptionalText = Field(default=None, max_length=512)
    description: OptionalText = Field(default=None, max_length=4000)


class DatasetOut(CustomModel):
    id: uuid.UUID
    system_id: uuid.UUID
    name: str
    kind: DatasetKind
    physical_name: str | None
    description: str | None
    can_edit: bool  # US-903
    audit: AuditInfo


# Sizes are optional; a type like VARCHAR(255) or DECIMAL(18,2) fills them in.
Size = Annotated[int, Field(ge=0, le=1_000_000_000)]
DataType = Annotated[Name, Field(min_length=1, max_length=64)]


def _no_control_chars(v: str | None) -> str | None:
    # Cc: control chars (tab, newline, DEL); Zl/Zp: Unicode line and paragraph separators.
    if v is not None and any(unicodedata.category(c) in ("Cc", "Zl", "Zp") for c in v):
        raise ValueError("Field name can't contain line breaks, tabs or control characters")
    return v


FieldName = Annotated[Name, Field(min_length=1, max_length=256), AfterValidator(_no_control_chars)]


class FieldCreate(CustomModel):
    """Give either ``name`` (optionally under ``parent_field_id``) or a full ``path``.

    A path such as ``order.items[].sku`` creates any missing ancestors (US-204, ADR-0002);
    the array flag of the new field then comes from the path's last segment.
    """

    name: FieldName | None = None
    path: str | None = Field(default=None, min_length=1, max_length=2048)
    # Nest under an existing field of the same dataset (ADR-0002).
    parent_field_id: uuid.UUID | None = None
    is_array: bool = False
    data_type: DataType
    length: Size | None = None
    precision: Size | None = None
    scale: Size | None = None
    nullable: bool = True
    is_key: bool = False
    sensitive: bool = False
    business_name: OptionalText = Field(default=None, max_length=256)
    description: OptionalText = Field(default=None, max_length=4000)
    example: OptionalText = Field(default=None, max_length=1000)
    allowed_values: OptionalText = Field(default=None, max_length=4000)

    @model_validator(mode="after")
    def _name_or_path(self) -> "FieldCreate":
        if self.name is None and self.path is None:
            raise ValueError("Give a name or a full path")
        if self.name is not None and self.path is not None:
            raise ValueError("Give either a name or a full path, not both")
        if self.path is not None:
            if self.parent_field_id is not None:
                raise ValueError(
                    "A full path already says where the field goes; leave out the parent"
                )
            if "is_array" in self.model_fields_set:
                raise ValueError("With a full path, end it with [] to mark an array")
        return self


class FieldUpdate(CustomModel):
    """Partial update. The parent can't change here: moving a field is a later story."""

    name: FieldName | None = None
    is_array: bool | None = None
    data_type: DataType | None = None
    length: Size | None = None
    precision: Size | None = None
    scale: Size | None = None
    nullable: bool | None = None
    is_key: bool | None = None
    sensitive: bool | None = None
    business_name: OptionalText = Field(default=None, max_length=256)
    description: OptionalText = Field(default=None, max_length=4000)
    example: OptionalText = Field(default=None, max_length=1000)
    allowed_values: OptionalText = Field(default=None, max_length=4000)


class FieldOut(CustomModel):
    id: uuid.UUID
    dataset_id: uuid.UUID
    parent_field_id: uuid.UUID | None
    name: str
    path: str
    is_array: bool
    data_type: str
    length: int | None
    precision: int | None
    scale: int | None
    nullable: bool
    is_key: bool
    sensitive: bool = False
    business_name: str | None = None
    description: str | None
    example: str | None
    allowed_values: str | None = None
    missing_in_source: bool = False
    audit: AuditInfo


class FlowRef(CustomModel):
    """A flow that uses a catalogue entry (blocked deletes, "Used in")."""

    id: uuid.UUID
    name: str
    project_id: uuid.UUID
    project_name: str


class MappingRef(CustomModel):
    """A mapping that uses a field, named by its target path (FR-7 delete guard)."""

    id: uuid.UUID
    flow: FlowRef
    target_path: str


class NodeRef(CustomModel):
    """A node (UI, API, DB or file step) of a flow. Filled in once flows exist (E3)."""

    id: uuid.UUID
    name: str


class FieldUsage(CustomModel):
    """US-205: one mapping that reads or writes a catalogue field.

    ``side`` says whether the field is the mapping's source or its target, so the screen can
    show the hop as ``source_node → target_node``; or ``lookup``, when the reusable lookup it
    uses reads the field (US-1702).
    """

    mapping_id: uuid.UUID
    flow: FlowRef
    source_node: NodeRef
    target_node: NodeRef
    side: Literal["source", "target", "lookup"]
    field_id: uuid.UUID
    field_path: str


class Usage(CustomModel):
    """Where a field or dataset is used, and how much more there is in projects that the user
    can't see (BUG-234)."""

    usages: list[FieldUsage]
    hidden_mappings: int
    hidden_flows: int


SearchEntity = Literal["system", "dataset", "field"]


class SearchHit(CustomModel):
    """US-206: one system, dataset or field that matches a catalogue filter.

    Every hit carries its system (and dataset, for fields) so the screen can show the full
    path (system, dataset, field path) without another request.
    """

    entity: SearchEntity
    id: uuid.UUID
    name: str
    system_id: uuid.UUID
    system_name: str
    system_kind: SystemKind
    dataset_id: uuid.UUID | None
    dataset_name: str | None
    dataset_kind: DatasetKind | None
    # Fields only: the full field path (``order.items[].sku``) and its data type.
    path: str | None
    data_type: str | None
    description: str | None
    # Fields only (US-2207).
    business_name: str | None = None
    # Fields only (US-2201): holds personal or sensitive data.
    sensitive: bool = False


class SearchResult(CustomModel):
    hits: list[SearchHit]
    # More hits exist than ``limit``; the screen asks the user to narrow the filter.
    truncated: bool


class TreeField(CustomModel):
    """US-207: field node inside the catalogue tree payload."""

    id: uuid.UUID
    dataset_id: uuid.UUID
    parent_field_id: uuid.UUID | None
    name: str
    path: str
    is_array: bool
    data_type: str
    length: int | None
    precision: int | None
    scale: int | None
    nullable: bool
    is_key: bool
    sensitive: bool = False
    business_name: str | None = None
    description: str | None
    example: str | None
    missing_in_source: bool = False
    matched: bool = False


class TreeDataset(CustomModel):
    """US-207: dataset node inside the catalogue tree payload."""

    id: uuid.UUID
    system_id: uuid.UUID
    name: str
    kind: DatasetKind
    physical_name: str | None
    description: str | None
    matched: bool = False
    field_count: int = 0
    fields: list[TreeField]


class TreeSystem(CustomModel):
    """US-207: system root node inside the catalogue tree payload."""

    id: uuid.UUID
    name: str
    kind: SystemKind
    owner: str | None
    description: str | None
    matched: bool = False
    dataset_count: int = 0
    field_count: int = 0
    datasets: list[TreeDataset]


class CatalogueTreeResult(CustomModel):
    """US-207: filtered System -> Dataset -> Field hierarchy for the Tree View."""

    systems: list[TreeSystem]
    filtered: bool
