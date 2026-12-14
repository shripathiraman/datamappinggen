from enum import StrEnum


class SystemKind(StrEnum):
    APPLICATION = "application"
    DATABASE = "database"
    DWH = "dwh"
    API = "api"
    FILE = "file"
