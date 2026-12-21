from enum import StrEnum


class QuestionStatus(StrEnum):
    """Lifecycle status of an open question (US-2101). Closing keeps the record as history."""

    OPEN = "open"
    IN_PROGRESS = "in_progress"  # someone is working on the answer
    DEFERRED = "deferred"  # parked for later; still unanswered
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


# Statuses that still need an answer: they block completeness and show as "open" counts.
UNRESOLVED_STATUSES = frozenset(
    {QuestionStatus.OPEN, QuestionStatus.IN_PROGRESS, QuestionStatus.DEFERRED}
)
UNRESOLVED_STATUS_VALUES = tuple(sorted(s.value for s in UNRESOLVED_STATUSES))

RESOLVED_STATUSES = frozenset(
    {QuestionStatus.ANSWERED, QuestionStatus.CLOSED, QuestionStatus.WONT_FIX}
)

MAX_QUESTION_LENGTH = 4000
MAX_ANSWER_LENGTH = 4000
MAX_OWNER_LENGTH = 200

# Text of an Open question raised by a flag (hop save) that carries no note.
DEFAULT_QUESTION_TEXT = "Open question"

# GET /questions returns at most this many rows; the page asks the user to filter for more.
MAX_LIST_QUESTIONS = 500
