from typing import Any

from src.exceptions import Conflict, NotFound


class ProjectNotFound(NotFound):
    DETAIL = "Project not found"


class ProjectNameTaken(Conflict):
    DETAIL = "A project with that name already exists"


class FlowNotFound(NotFound):
    DETAIL = "Flow not found"


class FlowNameTaken(Conflict):
    DETAIL = "This project already has a flow with that name"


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
