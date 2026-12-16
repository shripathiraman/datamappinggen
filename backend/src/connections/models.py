"""Saved database connections for schema auto-discovery (US-601, ADR-0003)."""

import uuid

from sqlalchemy import Boolean, CheckConstraint, ForeignKey, Index, Integer, String, Text, func
from sqlalchemy.orm import Mapped, mapped_column

from src.audit import AuditMixin
from src.connections.constants import ConnectionEngine
from src.database import Base

_ENGINES = ", ".join(f"'{e.value}'" for e in ConnectionEngine)


class DbConnection(AuditMixin, Base):
    __tablename__ = "db_connection"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    system_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("system.id", ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(String(128))
    engine: Mapped[str] = mapped_column(
        String(32),
        default=ConnectionEngine.POSTGRES.value,
        server_default=ConnectionEngine.POSTGRES.value,
    )
    host: Mapped[str] = mapped_column(String(255))
    port: Mapped[int] = mapped_column(Integer, default=5432, server_default="5432")
    database: Mapped[str] = mapped_column(String(128))
    username: Mapped[str] = mapped_column(String(128))
    encrypted_password: Mapped[str | None] = mapped_column(Text, nullable=True)
    save_password: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true")

    __table_args__ = (
        Index("db_connection_system_id_idx", system_id),
        Index("db_connection_system_name_lower_key", system_id, func.lower(name), unique=True),
        CheckConstraint(f"engine IN ({_ENGINES})", name="engine"),
        CheckConstraint("port >= 1 AND port <= 65535", name="port"),
    )

    def __repr__(self) -> str:
        return (
            f"<DbConnection id={self.id!r} system_id={self.system_id!r} "
            f"name={self.name!r} engine={self.engine!r} host={self.host!r} port={self.port!r}>"
        )
