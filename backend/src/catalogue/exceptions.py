from typing import Any

from src.exceptions import Conflict, NotFound


class SystemNotFound(NotFound):
    DETAIL = "System not found"


class SystemNameTaken(Conflict):
    DETAIL = "A system with that name already exists"


class SystemInUse(Conflict):
    """Deletion is blocked while flows map fields of this system's datasets (US-201)."""

    def __init__(self, flows: list[Any]) -> None:
        super().__init__()
        n = len(flows)
        self.detail = {
            "message": f"This system is used by {n} flow{'s' if n != 1 else ''}. "
            "Remove it from those flows first.",
            "flows": [f.model_dump(mode="json") for f in flows],
        }


class SystemHasDatasets(Conflict):
    """Deletion is blocked while the system still has datasets (decided 2026-12-14, US-202)."""

    def __init__(self, datasets: list[Any]) -> None:
        super().__init__()
        n = len(datasets)
        self.detail = {
            "message": f"This system has {n} dataset{'s' if n != 1 else ''}. Delete them first.",
            "datasets": [{"id": str(d.id), "name": d.name} for d in datasets],
        }


class DatasetNotFound(NotFound):
    DETAIL = "Dataset not found"


class DatasetNameTaken(Conflict):
    DETAIL = "This system already has a dataset with that name"


class DatasetInUse(Conflict):
    """Deletion is blocked while flows map this dataset's fields (FR-7)."""

    def __init__(self, flows: list[Any]) -> None:
        super().__init__()
        n = len(flows)
        self.detail = {
            "message": f"This dataset is used by {n} flow{'s' if n != 1 else ''}. "
            "Remove it from those flows first.",
            "flows": [f.model_dump(mode="json") for f in flows],
        }
