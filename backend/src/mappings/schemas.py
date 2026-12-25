import uuid
from datetime import date, datetime

from pydantic import Field

from src.audit import AuditActor, AuditInfo
from src.mappings.constants import (
    MAX_NOTE_LENGTH,
    MAX_ROWS_PER_SAVE,
    MAX_RULE_LENGTH,
    TransformType,
)
from src.mappings.fit import WarningKind
from src.projects.schemas import NodeOut
from src.questions.constants import QuestionStatus, QuestionTargetType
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
    precision: int | None
    scale: int | None
    missing_in_source: bool = False
    # US-2207
    business_name: str | None = None
    # US-2202
    allowed_values: str | None = None
    # US-2201: holds personal or sensitive data.
    sensitive: bool = False


class MappingWarning(CustomModel):
    """US-404: a source that may not fit its target. Shown, never blocks a save."""

    kind: WarningKind
    message: str
    source_field_id: uuid.UUID | None = Field(
        description="The source it is about; null when it is about all of them (a concat)"
    )


class ReusableRuleRef(CustomModel):
    id: uuid.UUID
    name: str
    sensitive: bool = Field(False, description="A lookup that reads a sensitive field (US-1702)")


class MappingOut(CustomModel):
    id: uuid.UUID
    target_field_id: uuid.UUID
    source_field_ids: list[uuid.UUID] = Field(description="In the order they were picked")
    transform_type: TransformType
    rule: str | None
    reusable_rule: ReusableRuleRef | None = Field(
        description="US-1701: the reusable rule the row uses; its type and rule are then the "
        "rule's own and can't be edited on the row"
    )
    note: str | None = Field(description="US-405: a free-text note on the row")
    open_question: bool = Field(
        description="US-405/US-2101: derived read-only flag; true when at least one Open question "
        "record exists on the row (deprecated for removal in US-2108)."
    )
    open_question_count: int = Field(
        default=0, description="US-2101: number of questions with status 'open' on this row"
    )
    question_count: int = Field(
        default=0,
        description="US-2101: total questions (open and historical) on this row",
    )
    mapped: bool = Field(
        description="False for a row that only holds a note or an open question (a direct "
        "row with no sources): its target field is still unmapped"
    )
    warnings: list[MappingWarning] = Field(
        default_factory=list, description="US-404: type and length warnings"
    )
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


class MappingSuggestion(CustomModel):
    """US-406: an unambiguous exact field-name match for an unmapped target leaf."""

    target_field_id: uuid.UUID
    target_path: str
    source_field_id: uuid.UUID
    source_path: str


class MappingRow(CustomModel):
    target_field_id: uuid.UUID
    source_field_ids: list[uuid.UUID] | None = Field(
        default=None,
        max_length=100,
        description="Source fields in order. An empty list on a direct row removes its mapping; "
        "constant and expression rows may have none (US-402). Left out: the row keeps its "
        "sources (US-405: a note or flag edit).",
    )
    transform_type: TransformType | None = Field(
        default=None,
        description="US-402. Left out: an existing mapping keeps its type, a new one is direct.",
    )
    rule: str | None = Field(
        default=None,
        max_length=MAX_RULE_LENGTH,
        description="US-402. How the target is derived; required unless the type is direct. "
        "For not_needed (US-403) it is the reason. "
        "Left out: an existing mapping keeps its rule. Blank or null clears it.",
    )
    rule_id: uuid.UUID | None = Field(
        default=None,
        description="US-1701. A reusable rule of the flow's project: the row takes its type and "
        "text. Null detaches the row, which keeps the text as its own. Left out: the row keeps "
        "its link, and changing its type or rule is refused.",
    )

    note: str | None = Field(
        default=None,
        max_length=MAX_NOTE_LENGTH,
        description="US-405. Left out: the row keeps its note. Blank or null clears it.",
    )
    open_question: bool | None = Field(
        default=None,
        description="US-2106. true asks for an Open question on the row (text = its note, or "
        "'Open question'), unless it already has an unresolved one; the row is then kept even "
        "if unmapped. false or left out changes nothing: questions are closed on the question "
        "itself, never through this flag.",
    )


class HopSave(CustomModel):
    rows: list[MappingRow] = Field(min_length=1, max_length=MAX_ROWS_PER_SAVE)


class OpenQuestion(CustomModel):
    """US-405/US-2101/US-2102: an open question visible in a flow (row, hop, flow, field,
    or dataset)."""

    target_type: QuestionTargetType = QuestionTargetType.MAPPING
    mapping_id: uuid.UUID | None = None
    source_node_id: uuid.UUID | None = None
    target_node_id: uuid.UUID | None = None
    target_position: int = Field(default=0, description="Position of the hop's target node")
    target_field_id: uuid.UUID | None = None
    target_path: str = ""
    field_id: uuid.UUID | None = None
    dataset_id: uuid.UUID | None = None
    target_label: str | None = None
    note: str | None
    mapped: bool = False
    updated_at: datetime
    # US-2101 fields populated from the `question` table
    question_id: uuid.UUID | None = None
    text: str | None = None
    status: QuestionStatus | None = None
    answer: str | None = None
    asked_by: AuditActor | None = None
    asked_at: datetime | None = None
    # US-2103 owner, due date, days open and overdue indicator
    owner_user: AuditActor | None = None
    owner_text: str | None = None
    due_date: date | None = None
    days_open: int = 0
    overdue: bool = False
