from enum import StrEnum


class TransformType(StrEnum):
    """How a target is derived from its sources (PRD FR-13). US-402 makes them editable and
    checks the rule; US-401 creates every mapping as ``direct``."""

    DIRECT = "direct"
    CONCAT = "concat"
    LOOKUP = "lookup"
    CONSTANT = "constant"
    EXPRESSION = "expression"
    # US-403: the target field is deliberately left empty; the rule holds the reason. Counts as
    # complete, like a mapping (agreed "mapped" definition, PRD FR-14).
    NOT_NEEDED = "not_needed"


# Types that need a rule saying how the target is derived (US-402 AC2).
# For ``not_needed`` the rule is the reason (US-403 AC1).
NEEDS_RULE = frozenset(
    {
        TransformType.CONCAT,
        TransformType.LOOKUP,
        TransformType.CONSTANT,
        TransformType.EXPRESSION,
        TransformType.NOT_NEEDED,
    }
)
# Types that read at least one source field. ``constant`` takes none (AC4) and ``expression``
# may take none (a generated value such as a timestamp or a sequence).
NEEDS_SOURCE = frozenset({TransformType.CONCAT, TransformType.LOOKUP})
# Types that take no source field at all.
NO_SOURCE = frozenset({TransformType.CONSTANT, TransformType.NOT_NEEDED})

MAX_RULE_LENGTH = 4000
MAX_NOTE_LENGTH = 4000

# One grid save (a pasted Excel column) may touch at most this many rows.
MAX_ROWS_PER_SAVE = 5000
