from typing import Any

from src.exceptions import Conflict, DetailedHTTPException, NotFound


class ProjectNotFound(NotFound):
    DETAIL = "Project not found"


class ProjectNameTaken(Conflict):
    DETAIL = (
        "A project with that name already exists. If you can't see it, ask an admin for access."
    )


class FlowNotFound(NotFound):
    DETAIL = "Flow not found"


class FlowNameTaken(Conflict):
    DETAIL = "This project already has a flow with that name"


class FlowCloneFieldChanged(Conflict):
    DETAIL = "A field changed while cloning. Try again."


class ConnectionFieldChanged(Conflict):
    DETAIL = "A field changed while connecting. Choose the datasets again."


class ProjectHasFlows(Conflict):
    """US-301 AC2: deleting a project with flows must confirm their count (``?confirm=<n>``)."""

    def __init__(self, count: int, flows: list[Any]) -> None:
        super().__init__()
        self.detail = {
            "message": f"This project has {count} flow{'s' if count != 1 else ''}. "
            "Deleting it also deletes them and their mappings. Confirm to go ahead.",
            "flow_count": count,
            "flows": [f.model_dump(mode="json") for f in flows],
        }


class NodeNotFound(NotFound):
    DETAIL = "Node not found"


class EdgeNotFound(NotFound):
    DETAIL = "Edge not found"


class EdgeExists(Conflict):
    DETAIL = "This edge already exists in the flow"


class InvalidEdge(DetailedHTTPException):
    """US-1601: edge references unknown nodes, self-loop, or creates a cycle."""

    STATUS_CODE = 422
    DETAIL = "Invalid edge"


class InvalidNodeChange(Conflict):
    """The request no longer matches the flow (e.g. a stale node order) or breaks a limit."""


class NodeChangeDropsMappings(Conflict):
    """US-303 AC2: moving, removing, inserting next to or relinking a node breaks the mappings
    of the node pairs that stop being adjacent. The caller must confirm how many it saw
    (``?confirm=<n>``); a count that no longer matches is refused, like a project delete.
    US-2203: the filter and join notes of those pairs count too, one per hop."""

    def __init__(self, mappings: list[Any], note_count: int) -> None:
        super().__init__()
        n, k = len(mappings), note_count
        parts = []
        if n:
            parts.append(f"{n} mapping{'s' if n != 1 else ''}")
        if k:
            parts.append(f"the filter and join notes of {k} hop{'s' if k != 1 else ''}")
        self.detail = {
            "message": f"This change deletes {' and '.join(parts)}. Confirm to go ahead.",
            "mapping_count": n,
            "mappings": [m.model_dump(mode="json") for m in mappings],
            "note_count": k,
            "confirm_count": n + k,
        }
