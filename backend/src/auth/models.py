import uuid
from datetime import datetime

from sqlalchemy import CheckConstraint, ForeignKey, Index, String, false, func
from sqlalchemy.orm import Mapped, mapped_column

from src.audit import AuditMixin
from src.database import Base


class User(AuditMixin, Base):
    __tablename__ = "app_user"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    username: Mapped[str] = mapped_column(String(64))
    display_name: Mapped[str] = mapped_column(String(128))
    password_hash: Mapped[str] = mapped_column(String(255))
    role: Mapped[str] = mapped_column(String(16))
    is_active: Mapped[bool] = mapped_column(default=True)
    # US-905: an admin knows this password, so its owner must replace it at the next sign-in.
    must_change_password: Mapped[bool] = mapped_column(default=False, server_default=false())
    # US-903: sees every project, new ones too, without being a member. Admins always do.
    all_projects: Mapped[bool] = mapped_column(default=False, server_default=false())

    __table_args__ = (
        # Usernames are case-insensitive: "Dana" and "dana" are the same person.
        Index("app_user_username_lower_key", func.lower(username), unique=True),
        CheckConstraint("role IN ('admin', 'editor', 'viewer')", name="role"),
    )


class UserSession(Base):
    """Server-side session (ADR-0004). Only a SHA-256 of the cookie token is stored."""

    __tablename__ = "user_session"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)  # sha256 hex of token
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("app_user.id", ondelete="CASCADE"), index=True
    )
    csrf_token: Mapped[str] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())
    last_seen_at: Mapped[datetime] = mapped_column(server_default=func.now())
    expires_at: Mapped[datetime]
