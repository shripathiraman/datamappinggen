from typing import Any

from src.exceptions import Conflict, DetailedHTTPException, NotFound


def _hidden_part(hidden: int) -> str:
    """US-903: hidden projects can block a delete; say how many uses there are, not where."""
    return f", {hidden} of them in projects you can't see" if hidden else ""


class SystemNotFound(NotFound):
    DETAIL = "System not found"


class SystemNameTaken(Conflict):
    DETAIL = (
        "A system with that name already exists. If you can't see it, ask an admin to share it."
    )


class SystemInUse(Conflict):
    """Deletion is blocked while flows map fields of this system's datasets (US-201)."""

    def __init__(self, flows: list[Any], hidden: int = 0) -> None:
        super().__init__()
        n = len(flows) + hidden
        self.detail = {
            "message": f"This system is used by {n} flow{'s' if n != 1 else ''}"
            f"{_hidden_part(hidden)}. "
            "Remove it from those flows first.",
            "flows": [f.model_dump(mode="json") for f in flows],
        }


class SystemHasDatasets(Conflict):
    """Deletion is blocked while the system still has datasets (US-202, US-1303)."""

    def __init__(self, count: int, datasets: list[Any]) -> None:
        super().__init__()
        self.detail = {
            "message": f"This system has {count} dataset{'s' if count != 1 else ''}. "
            "Delete them first.",
            "count": count,
            "datasets": [{"id": str(d.id), "name": d.name} for d in datasets],
        }


class DatasetNotFound(NotFound):
    DETAIL = "Dataset not found"


class DatasetNameTaken(Conflict):
    DETAIL = "This system already has a dataset with that name"


class DatasetInUse(Conflict):
    """Deletion is blocked while flows map this dataset's fields (FR-7)."""

    def __init__(self, flows: list[Any], hidden: int = 0) -> None:
        super().__init__()
        n = len(flows) + hidden
        self.detail = {
            "message": f"This dataset is used by {n} flow{'s' if n != 1 else ''}"
            f"{_hidden_part(hidden)}. "
            "Remove it from those flows first.",
            "flows": [f.model_dump(mode="json") for f in flows],
        }


# How many blockers a 409 lists by name; the message always gives the full count.
BLOCKER_LIMIT = 50


class DatasetHasFields(Conflict):
    """Deletion is blocked while the dataset still has fields (decided 2026-12-14, US-203)."""

    def __init__(self, count: int, fields: list[Any]) -> None:
        super().__init__()
        self.detail = {
            "message": f"This dataset has {count} field{'s' if count != 1 else ''}. "
            "Delete them first.",
            "fields": [{"id": str(f.id), "name": f.path} for f in fields],
        }


class FieldNotFound(NotFound):
    DETAIL = "Field not found"


class ParentFieldNotFound(NotFound):
    DETAIL = "Parent field not found in this dataset"


class FieldPathTaken(Conflict):
    def __init__(self, path: str) -> None:
        super().__init__(f"This dataset already has a field at {path}")


class FieldInUse(Conflict):
    """Deletion is blocked while mappings use the field (US-203 AC3, FR-7)."""

    def __init__(self, mappings: list[Any], hidden: int = 0) -> None:
        super().__init__()
        n = len(mappings) + hidden
        self.detail = {
            "message": f"This field is used by {n} mapping{'s' if n != 1 else ''}"
            f"{_hidden_part(hidden)}. "
            "Remove those mappings first.",
            "mappings": [m.model_dump(mode="json") for m in mappings],
        }


class FieldInLookups(Conflict):
    """Deletion is blocked while reusable lookups read the field (US-1702)."""

    def __init__(self, lookups: list[tuple[Any, str]], hidden: int = 0) -> None:
        super().__init__()
        n = len(lookups) + hidden
        self.detail = {
            "message": f"This field is read by {n} reusable lookup{'s' if n != 1 else ''}"
            f"{_hidden_part(hidden)}. "
            "Change or delete them first.",
            "lookups": [{"id": str(i), "name": name} for i, name in lookups],
        }


class FieldHasChildren(Conflict):
    """Deletion is blocked while nested fields hang under this one (same rule as datasets)."""

    def __init__(self, count: int, children: list[Any]) -> None:
        super().__init__()
        self.detail = {
            "message": f"This field has {count} nested field{'s' if count != 1 else ''}. "
            "Delete them first.",
            "fields": [{"id": str(f.id), "name": f.path} for f in children],
        }


class InvalidField(DetailedHTTPException):
    """A field that passes the schema but breaks a rule across attributes or rows."""

    STATUS_CODE = 422


class FieldCaseClash(Conflict):
    """Tables and views can't hold two fields whose paths differ only in case (US-204)."""

    def __init__(self, path: str, existing: str) -> None:
        super().__init__(
            f"{path} differs only in case from {existing}, which already exists. "
            "Table and view columns can't differ only in case."
        )


class DatasetHasCaseTwins(Conflict):
    """A dataset can't become a table or view while it holds case-only twins."""

    def __init__(self, pairs: list[tuple[str, str]]) -> None:
        super().__init__()
        shown = ", ".join(f"{a} / {b}" for a, b in pairs[:5])
        self.detail = {
            "message": "Tables and views can't have fields that differ only in case. "
            f"Rename one of each pair first: {shown}.",
            "pairs": [list(p) for p in pairs],
        }
