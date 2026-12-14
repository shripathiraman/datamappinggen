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
