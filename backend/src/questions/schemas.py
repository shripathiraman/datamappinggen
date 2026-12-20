import uuid
from datetime import datetime

from pydantic import Field, field_validator

from src.audit import AuditActor, AuditInfo
from src.questions.constants import (
    MAX_ANSWER_LENGTH,
    MAX_QUESTION_LENGTH,
    QuestionStatus,
    QuestionTargetType,
)
from src.schemas import CustomModel


class QuestionCreate(CustomModel):
    text: str = Field(min_length=1, max_length=MAX_QUESTION_LENGTH)

    @field_validator("text")
    @classmethod
    def _strip_text(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Question text cannot be blank.")
        return cleaned


class QuestionUpdate(CustomModel):
    text: str | None = Field(default=None, min_length=1, max_length=MAX_QUESTION_LENGTH)
    status: QuestionStatus | None = None
    answer: str | None = Field(default=None, max_length=MAX_ANSWER_LENGTH)

    @field_validator("text")
    @classmethod
    def _strip_text(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Question text cannot be blank.")
        return cleaned


class QuestionOut(CustomModel):
    id: uuid.UUID
    target_type: QuestionTargetType = QuestionTargetType.MAPPING
    mapping_id: uuid.UUID | None = None
    flow_id: uuid.UUID | None = None
    source_node_id: uuid.UUID | None = None
    target_node_id: uuid.UUID | None = None
    field_id: uuid.UUID | None = None
    dataset_id: uuid.UUID | None = None
    target_label: str | None = None
    text: str
    status: QuestionStatus
    answer: str | None
    asked_by: AuditActor | None
    asked_at: datetime
    answered_by: AuditActor | None
    answered_at: datetime | None
    audit: AuditInfo
