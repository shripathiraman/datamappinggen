from enum import StrEnum


class QuestionStatus(StrEnum):
    """Lifecycle status of an open question (US-2101). Closing keeps the record as history."""

    OPEN = "open"
    ANSWERED = "answered"
    CLOSED = "closed"
    WONT_FIX = "wont_fix"


class QuestionTargetType(StrEnum):
    """What record a question is attached to (US-2102)."""

    MAPPING = "mapping"
    HOP = "hop"
    FLOW = "flow"
    FIELD = "field"
    DATASET = "dataset"


RESOLVED_STATUSES = frozenset(
    {QuestionStatus.ANSWERED, QuestionStatus.CLOSED, QuestionStatus.WONT_FIX}
)

MAX_QUESTION_LENGTH = 4000
MAX_ANSWER_LENGTH = 4000
MAX_OWNER_LENGTH = 200
