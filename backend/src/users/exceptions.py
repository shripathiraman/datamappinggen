from src.exceptions import BadRequest, Conflict, NotFound


class UserNotFound(NotFound):
    DETAIL = "User not found"


class UsernameTaken(Conflict):
    DETAIL = "That username is already taken"


class LastAdmin(BadRequest):
    DETAIL = "At least one active admin must remain"


class UseMyAccount(BadRequest):
    DETAIL = "Change your own password in My account, where your current one is checked"


class CannotChangeSelf(BadRequest):
    DETAIL = "You can't deactivate yourself or remove your own admin role"
