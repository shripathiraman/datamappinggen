from src.exceptions import Conflict, NotFound


class ConnectionNotFound(NotFound):
    DETAIL = "Connection not found"


class ConnectionNameTaken(Conflict):
    DETAIL = "This system already has a connection with that name"
