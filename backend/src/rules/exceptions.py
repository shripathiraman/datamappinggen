from src.catalogue.schemas import MappingRef
from src.exceptions import Conflict, DetailedHTTPException, NotFound


class RuleNotFound(NotFound):
    DETAIL = "Reusable rule not found"


class RuleNameTaken(Conflict):
    DETAIL = "This project already has a reusable rule with that name"


class InvalidRule(DetailedHTTPException):
    STATUS_CODE = 422


class RuleInUse(Conflict):
    """The rule is used by mappings: an edit must confirm their count, a delete is blocked."""

    def __init__(self, count: int, mappings: list[MappingRef], advice: str) -> None:
        super().__init__()
        self.detail = {
            "message": f"This rule is used by {count} mapping{'s' if count != 1 else ''}. {advice}",
            "count": count,
            "mappings": [m.model_dump(mode="json") for m in mappings],
        }
