"""Audit stamps (US-104): created_by/at and updated_by/at on every business record.

Any model that mixes in ``AuditMixin`` is stamped automatically on flush with the
user of the current request, so services never set these columns by hand.
The current user is carried in a context variable set by the auth dependency.
"""

import uuid
from contextvars import ContextVar
from datetime import UTC, datetime

from pydantic import BaseModel
from sqlalchemy import ForeignKey, event, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Mapped, Session, declared_attr, mapped_column

current_actor_id: ContextVar[uuid.UUID | None] = ContextVar("current_actor_id", default=None)


class AuditMixin:
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(server_default=func.now())

    @declared_attr
    def created_by_id(cls) -> Mapped[uuid.UUID | None]:
        return mapped_column(ForeignKey("app_user.id", ondelete="SET NULL"), nullable=True)

    @declared_attr
    def updated_by_id(cls) -> Mapped[uuid.UUID | None]:
        return mapped_column(ForeignKey("app_user.id", ondelete="SET NULL"), nullable=True)


@event.listens_for(Session, "before_flush")
def _stamp_audit_columns(session: Session, _ctx: object, _instances: object) -> None:
    actor = current_actor_id.get()
    now = datetime.now(UTC)
    for obj in session.new:
        if isinstance(obj, AuditMixin):
            obj.created_at = obj.created_at or now
            obj.updated_at = now
            obj.created_by_id = obj.created_by_id or actor
            obj.updated_by_id = actor
    if actor is None:
        # System-side changes (password rehash on sign-in) are not user edits: keep the stamps.
        return
    for obj in session.dirty:
        if isinstance(obj, AuditMixin) and session.is_modified(obj, include_collections=False):
            obj.updated_at = now
            obj.updated_by_id = actor


class AuditActor(BaseModel):
    id: uuid.UUID
    username: str


class AuditInfo(BaseModel):
    created_at: datetime
    created_by: AuditActor | None
    updated_at: datetime
    updated_by: AuditActor | None


async def load_audit_info(db: AsyncSession, records: list[AuditMixin]) -> dict[int, AuditInfo]:
    """Resolve actor usernames for many records in one query. Keyed by id(record)."""
    from src.auth.models import User  # local import: auth depends on this module

    ids = {i for r in records for i in (r.created_by_id, r.updated_by_id) if i}
    names: dict[uuid.UUID, str] = {}
    if ids:
        rows = await db.execute(select(User.id, User.username).where(User.id.in_(ids)))
        names = {row.id: row.username for row in rows}

    def actor(i: uuid.UUID | None) -> AuditActor | None:
        return AuditActor(id=i, username=names[i]) if i and i in names else None

    return {
        id(r): AuditInfo(
            created_at=r.created_at,
            created_by=actor(r.created_by_id),
            updated_at=r.updated_at,
            updated_by=actor(r.updated_by_id),
        )
        for r in records
    }
