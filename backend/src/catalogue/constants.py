from enum import StrEnum


class SystemKind(StrEnum):
    APPLICATION = "application"
    DATABASE = "database"
    DWH = "dwh"
    API = "api"
    FILE = "file"


class DatasetKind(StrEnum):
    """How a system exposes a group of fields (US-202)."""

    TABLE = "table"
    VIEW = "view"
    API_ENDPOINT = "api_endpoint"
    UI_SCREEN = "ui_screen"
    FILE = "file"
    MESSAGE = "message"


# ADR-0002 path grammar: a segment is either bare chars or a quoted string; `[]` marks an array.
BARE_SEGMENT = r"[A-Za-z0-9_$-]+"
PATH_SEPARATOR = "."
ARRAY_MARKER = "[]"
