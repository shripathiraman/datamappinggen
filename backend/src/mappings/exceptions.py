from src.exceptions import DetailedHTTPException, NotFound


class MappingNotFound(NotFound):
    DETAIL = "Mapping not found"


class InvalidMapping(DetailedHTTPException):
    """A mapping the schema accepts but the flow can't hold: nodes that aren't adjacent
    (US-401 AC3), a node with no dataset, or fields from another dataset."""

    STATUS_CODE = 422


class NotAdjacent(InvalidMapping):
    DETAIL = (
        "Mappings can only join adjacent nodes: the source must be the node right before "
        "the target."
    )
