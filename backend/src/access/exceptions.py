from src.exceptions import BadRequest, Conflict, DetailedHTTPException, NotFound, PermissionDenied


class ProjectReadOnly(PermissionDenied):
    DETAIL = "You can only read this project. Its Owner can make you an Editor."


class OwnerOnly(PermissionDenied):
    DETAIL = "Only an Owner of this project or an admin can do this"


class LastOwner(BadRequest):
    DETAIL = "A project needs an Owner. Make someone else Owner first, or ask an admin."


class ViewerAccount(BadRequest):
    DETAIL = (
        "This account's role is Viewer, so it can only be a Viewer of a project. "
        "An admin can change the account's role on the Users page."
    )


class NotAMember(NotFound):
    DETAIL = "This person isn't a member of the project"


class ChooseProject(DetailedHTTPException):
    STATUS_CODE = 422
    DETAIL = "Choose the project this system belongs to"


class SystemNotShared(Conflict):
    def __init__(self, names: list[str]) -> None:
        super().__init__(
            f"Not shared with this project: {', '.join(names)}. "
            "Ask an admin to share it on the system's page."
        )


class SystemUsedInProject(Conflict):
    def __init__(self, flows: int, lookups: int) -> None:
        super().__init__(
            f"The project still uses this system: {flows} flow{'s' if flows != 1 else ''} and "
            f"{lookups} reusable lookup{'s' if lookups != 1 else ''}. "
            "Remove it from those first."
        )
