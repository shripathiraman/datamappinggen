import uuid

from sqlalchemy import func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.access.models import ProjectMember, ProjectRole
from src.audit import load_audit_info
from src.auth import security
from src.auth.constants import Role
from src.auth.models import User
from src.auth.schemas import Principal
from src.auth.service import end_all_sessions, get_user_by_username
from src.projects.models import Project
from src.users.exceptions import (
    CannotChangeSelf,
    LastAdmin,
    UseMyAccount,
    UsernameTaken,
    UserNotFound,
)
from src.users.schemas import UserCreate, UserOut, UserProject, UserUpdate


async def to_out(db: AsyncSession, users: list[User]) -> list[UserOut]:
    audits = await load_audit_info(db, users)
    projects: dict[uuid.UUID, list[UserProject]] = {u.id: [] for u in users}
    for user_id, project_id, name, role in await db.execute(
        select(ProjectMember.user_id, Project.id, Project.name, ProjectMember.role)
        .join(Project, Project.id == ProjectMember.project_id)
        .where(ProjectMember.user_id.in_(projects))
        .order_by(func.lower(Project.name))
    ):
        projects[user_id].append(UserProject(id=project_id, name=name, role=role))
    return [
        UserOut(
            id=u.id,
            username=u.username,
            display_name=u.display_name,
            role=Role(u.role),
            is_active=u.is_active,
            all_projects=u.all_projects,
            projects=projects[u.id],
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
        must_change_password=True,
        all_projects=data.all_projects,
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
        if data.role == Role.VIEWER:  # BUG-232: no project role that a later promotion wakes up
            await db.execute(
                update(ProjectMember)
                .where(ProjectMember.user_id == user.id)
                .values(role=ProjectRole.VIEWER)
            )
    if data.all_projects is not None:
        user.all_projects = data.all_projects
    if data.is_active is not None:
        user.is_active = data.is_active
        if not data.is_active:
            await end_all_sessions(db, user.id)  # US-103: deactivation ends sessions now
    await db.commit()
    await db.refresh(user)
    return user


async def reset_password(
    db: AsyncSession, actor: Principal, user_id: uuid.UUID, password: str
) -> User:
    """Ends the user's sessions. The password is temporary: an admin knows it (US-905)."""
    if user_id == actor.id:
        raise UseMyAccount()
    # Same lock as change_password, so the later of the two wins as a whole.
    user = await db.get(User, user_id, with_for_update=True, populate_existing=True)
    if user is None:
        raise UserNotFound()
    user.password_hash = await security.hash_password(password)
    user.must_change_password = True
    await end_all_sessions(db, user.id)
    await db.commit()
    await db.refresh(user)
    return user
