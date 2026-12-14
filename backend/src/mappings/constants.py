from enum import StrEnum


class TransformType(StrEnum):
    """How a target is derived from its sources (PRD FR-13). US-402 makes them editable and
    checks the rule; US-401 creates every mapping as ``direct``."""

    DIRECT = "direct"
    CONCAT = "concat"
    LOOKUP = "lookup"
    CONSTANT = "constant"
    EXPRESSION = "expression"


# One grid save (a pasted Excel column) may touch at most this many rows.
MAX_ROWS_PER_SAVE = 5000
