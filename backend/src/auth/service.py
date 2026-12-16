import logging
from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import security
from src.auth.config import auth_settings
from src.auth.constants import MIN_PASSWORD_LENGTH, Role
from src.auth.models import User, UserSession

log = logging.getLogger(__name__)
_TOUCH_EVERY = timedelta(minutes=5)


async def get_user_by_username(db: AsyncSession, username: str) -> User | None:
    stmt = select(User).where(func.lower(User.username) == username.strip().lower())
    return await db.scalar(stmt)


async def authenticate(db: AsyncSession, username: str, password: str) -> User | None:
    user = await get_user_by_username(db, username)
    ok = await security.verify_password(user.password_hash if user else None, password)
    if not ok or user is None or not user.is_active:
        return None
    if security.needs_rehash(user.password_hash):
        user.password_hash = await security.hash_password(password)
    return user


async def create_session(db: AsyncSession, user: User) -> tuple[str, UserSession]:
    token = security.new_token()
    now = datetime.now(UTC)
    session = UserSession(
        id=security.token_digest(token),
        user_id=user.id,
        csrf_token=security.new_token(),
        created_at=now,
        last_seen_at=now,
        expires_at=now + timedelta(hours=auth_settings.SESSION_IDLE_HOURS),
    )
    db.add(session)
    await db.commit()
    return token, session


async def resolve_session(db: AsyncSession, token: str) -> tuple[UserSession, User] | None:
    row = (
        await db.execute(
            select(UserSession, User)
            .join(User, User.id == UserSession.user_id)
            .where(UserSession.id == security.token_digest(token))
        )
    ).first()
    if row is None:
        return None
    session, user = row
    now = datetime.now(UTC)
    hard_cap = session.created_at + timedelta(days=auth_settings.SESSION_MAX_DAYS)
    if not user.is_active or session.expires_at <= now or hard_cap <= now:
        await db.delete(session)
        await db.commit()
        return None
    if now - session.last_seen_at > _TOUCH_EVERY:
        session.last_seen_at = now
        session.expires_at = min(now + timedelta(hours=auth_settings.SESSION_IDLE_HOURS), hard_cap)
        await db.commit()
    return session, user


async def end_session(db: AsyncSession, token: str) -> None:
    await db.execute(delete(UserSession).where(UserSession.id == security.token_digest(token)))
    await db.commit()


async def end_all_sessions(db: AsyncSession, user_id: object, keep: str | None = None) -> None:
    stmt = delete(UserSession).where(UserSession.user_id == user_id)
    if keep:
        stmt = stmt.where(UserSession.id != keep)
    await db.execute(stmt)


async def bootstrap_admin(db: AsyncSession) -> None:
    """US-103: create the first admin from env vars when the user table is empty."""
    if await db.scalar(select(func.count()).select_from(User)):
        return
    password = auth_settings.ADMIN_PASSWORD
    if not password or len(password) < MIN_PASSWORD_LENGTH:
        raise RuntimeError(
            f"No users exist yet. Run `cp .env.example .env` and set ADMIN_PASSWORD "
            f"(at least {MIN_PASSWORD_LENGTH} characters) so the first admin can be created."
        )
    db.add(
        User(
            username=auth_settings.ADMIN_USERNAME,
            display_name="Administrator",
            password_hash=await security.hash_password(password),
            role=Role.ADMIN,
        )
    )
    await db.commit()
    log.info("Created first admin user %r", auth_settings.ADMIN_USERNAME)
