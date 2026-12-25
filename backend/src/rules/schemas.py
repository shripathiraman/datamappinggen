import uuid
from typing import Annotated, Literal

from pydantic import Field, StringConstraints

from src.audit import AuditInfo
from src.mappings.constants import MAX_RULE_LENGTH, TransformType
from src.schemas import CustomModel

RuleName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=128)]
RuleText = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=MAX_RULE_LENGTH)
]


class RuleCreate(CustomModel):
    name: RuleName
    transform_type: Literal[TransformType.CONCAT, TransformType.CONSTANT, TransformType.EXPRESSION]
    rule: RuleText


class RuleUpdate(CustomModel):
    """What is left out stays. The type can't change: the mappings that use the rule have
    sources that fit it."""

    name: RuleName | None = None
    rule: RuleText | None = None


class RuleOut(CustomModel):
    id: uuid.UUID
    project_id: uuid.UUID
    name: str
    transform_type: TransformType
    rule: str
    mapping_count: int = Field(description="How many mappings use the rule")
    audit: AuditInfo
