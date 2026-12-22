from enum import StrEnum


class FlowStatus(StrEnum):
    """``done`` is a label the team sets, not an approval (PRD domain model)."""

    DRAFT = "draft"
    DONE = "done"


class NodeType(StrEnum):
    """What a step of a flow is (PRD: FlowNode.node_type)."""

    UI = "UI"
    API = "API"
    DB = "DB"
    FILE = "File"


# The five scenario templates (PRD, US-302). A flow with no scenario is blank/custom.
# Templates 2 and 5 give the same chain; the scenario number is kept on the flow so the
# success metric (one real project per scenario) can still be counted.
SCENARIO_TEMPLATES: dict[int, tuple[str, tuple[NodeType, ...]]] = {
    1: ("UI → API → DB inside one app", (NodeType.UI, NodeType.API, NodeType.DB)),
    2: ("App → App", (NodeType.API, NodeType.API)),
    3: ("Source DB → DWH → destination DB", (NodeType.DB, NodeType.DB, NodeType.DB)),
    4: ("DB → DB", (NodeType.DB, NodeType.DB)),
    5: ("API → API", (NodeType.API, NodeType.API)),
}
SCENARIOS = tuple(SCENARIO_TEMPLATES)

# US-2203: a hop's filter and its join note, each.
MAX_HOP_NOTE_LENGTH = 4000
