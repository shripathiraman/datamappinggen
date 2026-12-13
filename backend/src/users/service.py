import uuid

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import load_audit_info
from src.auth import security
from src.auth.constants import Role
from src.auth.models import User
from src.auth.schemas import Principal
from src.auth.service import end_all_sessions, get_user_by_username
from src.users.exceptions import CannotChangeSelf, LastAdmin, UsernameTaken, UserNotFound
from src.users.schemas import UserCreate, UserOut, UserUpdate


async def to_out(db: AsyncSession, users: list[User]) -> list[UserOut]:
    audits = await load_audit_info(db, users)
    return [
        UserOut(
            id=u.id,
            username=u.username,
            display_name=u.display_name,
            role=Role(u.role),
            is_active=u.is_active,
            audit=audits[id(u)],
        )
        for u in users
    ]


async def list_users(db: AsyncSession) -> list[User]:
    return list(await db.scalars(select(User).order_by(func.lower(User.username))))


async def get_user(db: AsyncSession, user_id: uuid.UUID) -> User:
    user = await db.get(User, user_id)
    if user is None:
        raise UserNotFound()
    return user


async def create_user(db: AsyncSession, data: UserCreate) -> User:
    if await get_user_by_username(db, data.username):
        raise UsernameTaken()
    user = User(
        username=data.username,
        display_name=data.display_name,
        password_hash=await security.hash_password(data.password),
        role=data.role,
    )
    db.add(user)
    try:
        await db.commit()
    except IntegrityError as e:  # same username created concurrently
        await db.rollback()
        raise UsernameTaken() from e
    await db.refresh(user)
    return user


async def _other_active_admins(db: AsyncSession, user_id: uuid.UUID) -> int:
    # FOR UPDATE serialises concurrent demotions: two admins demoting each other at the
    # same time can't both see "one other admin left" and leave none.
    stmt = (
        select(User.id)
        .where(User.role == Role.ADMIN, User.is_active.is_(True))
        .order_by(User.id)
        .with_for_update()
    )
    ids = list(await db.scalars(stmt))
    return sum(1 for i in ids if i != user_id)


async def update_user(
    db: AsyncSession, actor: Principal, user_id: uuid.UUID, data: UserUpdate
) -> User:
    user = await get_user(db, user_id)
    losing_admin = user.role == Role.ADMIN and (
        (data.role is not None and data.role != Role.ADMIN) or data.is_active is False
    )
    if losing_admin and user.id == actor.id:
        raise CannotChangeSelf()
    if losing_admin and await _other_active_admins(db, user.id) == 0:
        raise LastAdmin()

    if data.display_name is not None:
        user.display_name = data.display_name
    if data.role is not None:
        user.role = data.role
    if data.is_active is not None:
        user.is_active = data.is_active
        if not data.is_active:
            await end_all_sessions(db, user.id)  # US-103: deactivation ends sessions now
    await db.commit()
    await db.refresh(user)
    return user


async def reset_password(
    db: AsyncSession, user_id: uuid.UUID, password: str, keep_session_id: str | None = None
) -> User:
    """Ends the user's sessions. When admins reset their own password, the session making
    the request is kept so they aren't silently signed out mid-task."""
    user = await get_user(db, user_id)
    user.password_hash = await security.hash_password(password)
    await end_all_sessions(db, user.id, keep=keep_session_id)
    await db.commit()
    await db.refresh(user)
    return user
