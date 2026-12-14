from enum import StrEnum


class TransformType(StrEnum):
    """How a target is derived from its sources (PRD FR-13). US-402 makes them editable and
    checks the rule; US-401 creates every mapping as ``direct``."""

    DIRECT = "direct"
    CONCAT = "concat"
    LOOKUP = "lookup"
    CONSTANT = "constant"
    EXPRESSION = "expression"


# Types that need a rule saying how the target is derived (US-402 AC2).
NEEDS_RULE = frozenset(
    {TransformType.CONCAT, TransformType.LOOKUP, TransformType.CONSTANT, TransformType.EXPRESSION}
)
# Types that read at least one source field. ``constant`` takes none (AC4) and ``expression``
# may take none (a generated value such as a timestamp or a sequence).
NEEDS_SOURCE = frozenset({TransformType.CONCAT, TransformType.LOOKUP})

MAX_RULE_LENGTH = 4000

# One grid save (a pasted Excel column) may touch at most this many rows.
MAX_ROWS_PER_SAVE = 5000
