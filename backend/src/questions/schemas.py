import uuid
from datetime import date, datetime

from pydantic import Field, field_validator

from src.audit import AuditActor, AuditInfo
from src.questions.constants import (
    MAX_ANSWER_LENGTH,
    MAX_OWNER_LENGTH,
    MAX_QUESTION_LENGTH,
    QuestionStatus,
    QuestionTargetType,
)
from src.schemas import CustomModel


class QuestionCreate(CustomModel):
    text: str = Field(min_length=1, max_length=MAX_QUESTION_LENGTH)
    owner_user_id: uuid.UUID | None = None
    owner_text: str | None = Field(default=None, max_length=MAX_OWNER_LENGTH)
    due_date: date | None = None

    @field_validator("text")
    @classmethod
    def _strip_text(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Question text cannot be blank.")
        return cleaned

    @field_validator("owner_text")
    @classmethod
    def _strip_owner(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return value.strip() or None


class QuestionUpdate(CustomModel):
    text: str | None = Field(default=None, min_length=1, max_length=MAX_QUESTION_LENGTH)
    status: QuestionStatus | None = None
    answer: str | None = Field(default=None, max_length=MAX_ANSWER_LENGTH)
    owner_user_id: uuid.UUID | None = None
    owner_text: str | None = Field(default=None, max_length=MAX_OWNER_LENGTH)
    due_date: date | None = None

    @field_validator("text")
    @classmethod
    def _strip_text(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Question text cannot be blank.")
        return cleaned

    @field_validator("owner_text")
    @classmethod
    def _strip_owner(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return value.strip() or None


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
    owner_user: AuditActor | None = None
    owner_text: str | None = None
    due_date: date | None = None
    days_open: int = 0
    overdue: bool = False
    audit: AuditInfo
