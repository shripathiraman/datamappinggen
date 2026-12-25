import logging
from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import security
from src.auth.config import auth_settings
from src.auth.constants import MIN_PASSWORD_LENGTH, Role
from src.auth.exceptions import SamePassword, WrongCurrentPassword
from src.auth.models import User, UserSession

log = logging.getLogger(__name__)
_TOUCH_EVERY = timedelta(minutes=5)


async def get_user_by_username(db: AsyncSession, username: str) -> User | None:
    stmt = select(User).where(func.lower(User.username) == username.strip().lower())
    return await db.scalar(stmt)


async def authenticate(db: AsyncSession, username: str, password: str) -> User | None:
    user = await get_user_by_username(db, username)
    ok = await security.verify_password(user.password_hash if user else None, password)
    if not ok or user is None:
        return None
    # The password may have changed while it was being checked. Locked until the session is
    # saved, so a password change ends this session too instead of missing it (US-905).
    checked_hash = user.password_hash
    await db.refresh(user, with_for_update=True)
    if user.password_hash != checked_hash or not user.is_active:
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


async def change_password(
    db: AsyncSession, session: UserSession, current_password: str, new_password: str
) -> User:
    """US-905: people replace their own password. Their other sessions end, this one stays."""
    # The lock keeps an admin's reset at the same moment from being overwritten.
    user = await db.get_one(User, session.user_id, with_for_update=True, populate_existing=True)
    if not await security.verify_password(user.password_hash, current_password):
        raise WrongCurrentPassword()
    if new_password == current_password:
        raise SamePassword()
    user.password_hash = await security.hash_password(new_password)
    user.must_change_password = False
    await end_all_sessions(db, user.id, keep=session.id)
    await db.commit()
    return user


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
