from src.exceptions import BadRequest, Conflict, NotFound


class ConnectionNotFound(NotFound):
    DETAIL = "Connection not found"


class ConnectionNameTaken(Conflict):
    DETAIL = "This system already has a connection with that name"


class PasswordNeededAgain(BadRequest):
    DETAIL = "Enter the password again: the saved one is only for the server it was saved for"
