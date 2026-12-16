import uuid

from pydantic import Field

from src.audit import AuditInfo
from src.connections.constants import ConnectionEngine
from src.schemas import CustomModel, Name


class ConnectionCreate(CustomModel):
    system_id: uuid.UUID
    name: Name = Field(min_length=1, max_length=128)
    engine: ConnectionEngine = ConnectionEngine.POSTGRES
    host: Name = Field(min_length=1, max_length=255)
    port: int = Field(default=5432, ge=1, le=65535)
    database: Name = Field(min_length=1, max_length=128)
    username: Name = Field(min_length=1, max_length=128)
    password: str | None = Field(default=None, max_length=1024)
    save_password: bool = True


class ConnectionUpdate(CustomModel):
    name: Name | None = Field(default=None, min_length=1, max_length=128)
    engine: ConnectionEngine | None = None
    host: Name | None = Field(default=None, min_length=1, max_length=255)
    port: int | None = Field(default=None, ge=1, le=65535)
    database: Name | None = Field(default=None, min_length=1, max_length=128)
    username: Name | None = Field(default=None, min_length=1, max_length=128)
    password: str | None = Field(default=None, max_length=1024)
    save_password: bool | None = None


class EngineOut(CustomModel):
    """US-603 AC2: engine capability and driver availability."""

    engine: ConnectionEngine
    label: str
    default_port: int
    available: bool
    message: str | None = None


class ConnectionOut(CustomModel):
    id: uuid.UUID
    system_id: uuid.UUID
    name: str
    engine: ConnectionEngine
    host: str
    port: int
    database: str
    username: str
    save_password: bool
    has_password: bool
    audit: AuditInfo
