import uuid
from typing import Annotated, Literal, Self

from pydantic import Field, StringConstraints, field_validator, model_validator

from src.audit import AuditInfo
from src.mappings.constants import MAX_RULE_LENGTH, TransformType
from src.projects.schemas import NodeDataset
from src.schemas import CustomModel

RuleName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=128)]
RuleText = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=MAX_RULE_LENGTH)
]


class LookupSpec(CustomModel):
    """US-1702: find the row of the reference dataset whose match key equals the mapping's
    source, and take its return field, or the default value when there is no such row."""

    reference_dataset_id: uuid.UUID
    match_key_field_id: uuid.UUID
    return_field_id: uuid.UUID
    default_value: (
        Annotated[str, StringConstraints(strip_whitespace=True, max_length=255)] | None
    ) = None

    @field_validator("default_value")
    @classmethod
    def _blank_is_none(cls, value: str | None) -> str | None:
        return value or None


class LookupOut(LookupSpec):
    reference_dataset: NodeDataset


class RuleCreate(CustomModel):
    name: RuleName
    transform_type: Literal[
        TransformType.CONCAT,
        TransformType.CONSTANT,
        TransformType.EXPRESSION,
        TransformType.LOOKUP,
    ]
    rule: RuleText | None = Field(None, description="The text; a lookup's is written for it")
    lookup: LookupSpec | None = Field(None, description="What a lookup reads (US-1702)")

    @model_validator(mode="after")
    def _text_or_lookup(self) -> Self:
        is_lookup = self.transform_type == TransformType.LOOKUP
        if (self.lookup is not None, self.rule is not None) != (is_lookup, not is_lookup):
            raise ValueError("a lookup needs 'lookup' and no 'rule'; every other type needs 'rule'")
        return self


class RuleUpdate(CustomModel):
    """What is left out stays. The type can't change: the mappings that use the rule have
    sources that fit it."""

    name: RuleName | None = None
    rule: RuleText | None = None
    lookup: LookupSpec | None = None


class RuleOut(CustomModel):
    id: uuid.UUID
    project_id: uuid.UUID
    name: str
    transform_type: TransformType
    rule: str
    lookup: LookupOut | None
    mapping_count: int = Field(description="How many mappings use the rule")
    audit: AuditInfo
