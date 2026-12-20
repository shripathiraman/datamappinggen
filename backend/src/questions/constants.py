from enum import StrEnum


class QuestionStatus(StrEnum):
    """Lifecycle status of an open question (US-2101). Closing keeps the record as history."""

    OPEN = "open"
    ANSWERED = "answered"
    CLOSED = "closed"
    WONT_FIX = "wont_fix"


RESOLVED_STATUSES = frozenset(
    {QuestionStatus.ANSWERED, QuestionStatus.CLOSED, QuestionStatus.WONT_FIX}
)

MAX_QUESTION_LENGTH = 4000
MAX_ANSWER_LENGTH = 4000
