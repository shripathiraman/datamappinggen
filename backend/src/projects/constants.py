from enum import StrEnum


class FlowStatus(StrEnum):
    """``done`` is a label the team sets, not an approval (PRD domain model)."""

    DRAFT = "draft"
    DONE = "done"


# The five scenario templates (PRD); a flow with no scenario is custom/blank.
SCENARIOS = (1, 2, 3, 4, 5)
