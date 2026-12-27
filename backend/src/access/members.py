"""A project's members, and which projects a system belongs to (US-903)."""

import uuid

from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.access.exceptions import LastOwner, NotAMember, SystemUsedInProject, ViewerAccount
from src.access.models import ProjectMember, ProjectRole, SystemProject
from src.access.schemas import MemberOut
from src.access.service import current_access, share
from src.auth.constants import Role
from src.auth.models import User
from src.catalogue.exceptions import SystemNotFound
from src.catalogue.models import Dataset, System
from src.projects.exceptions import ProjectNotFound
from src.projects.models import Flow, FlowNode, Project
from src.rules.models import MappingRule
from src.users.exceptions import UserNotFound


async def list_members(db: AsyncSession, project_id: uuid.UUID) -> list[MemberOut]:
    if await db.get(Project, project_id) is None:
        raise ProjectNotFound()
    rows = await db.execute(
        select(User.id.label("user_id"), User.username, User.display_name, User.is_active)
        .add_columns(ProjectMember.role, (User.role == Role.VIEWER).label("read_only"))
        .join(ProjectMember, ProjectMember.user_id == User.id)
        .where(ProjectMember.project_id == project_id)
        .order_by(func.lower(User.username))
    )
    return [MemberOut.model_validate(r) for r in rows]


async def _change_member(
    db: AsyncSession, project_id: uuid.UUID, user_id: uuid.UUID, role: ProjectRole | None
) -> None:
    """``role`` None removes the member. The project row is locked, so two Owners who step down
    at the same time can't leave the project without one."""
    if (
        await db.scalar(select(Project.id).where(Project.id == project_id).with_for_update())
    ) is None:
        raise ProjectNotFound()
    member = await db.get(ProjectMember, (project_id, user_id))
    if member is None and role is None:
        raise NotAMember()
    if (
        member is not None
        and member.role == ProjectRole.OWNER != role
        and not current_access.get().is_admin
    ):
        others = await db.scalar(
            select(func.count())
            .select_from(ProjectMember)
            .join(User, User.id == ProjectMember.user_id)
            .where(
                ProjectMember.project_id == project_id,
                ProjectMember.role == ProjectRole.OWNER,
                ProjectMember.user_id != user_id,
                User.is_active,
            )
        )
        if not others:
            raise LastOwner()
    if role is None:
        await db.delete(member)
    elif member is not None:
        member.role = role
    else:
        db.add(ProjectMember(project_id=project_id, user_id=user_id, role=role))
    await db.commit()


async def set_member(
    db: AsyncSession, project_id: uuid.UUID, user_id: uuid.UUID, role: ProjectRole
) -> list[MemberOut]:
    # The lock makes an admin who turns the account into a Viewer wait, and then correct this role.
    account = await db.scalar(
        select(User.role).where(User.id == user_id).with_for_update(read=True)
    )
    if account is None:
        raise UserNotFound()
    if account == Role.VIEWER and role != ProjectRole.VIEWER:
        raise ViewerAccount()
    await _change_member(db, project_id, user_id, role)
    return await list_members(db, project_id)


async def remove_member(db: AsyncSession, project_id: uuid.UUID, user_id: uuid.UUID) -> None:
    await _change_member(db, project_id, user_id, None)


async def share_system(db: AsyncSession, project_id: uuid.UUID, system_id: uuid.UUID) -> None:
    if await db.get(System, system_id) is None:
        raise SystemNotFound()
    if await db.get(Project, project_id) is None:
        raise ProjectNotFound()
    await share(db, project_id, [system_id])
    await db.commit()


async def stop_sharing(db: AsyncSession, project_id: uuid.UUID, system_id: uuid.UUID) -> None:
    # Delete first: it waits for someone who is adding the system to a flow (use_in_project).
    await db.execute(
        delete(SystemProject).where(
            SystemProject.project_id == project_id, SystemProject.system_id == system_id
        )
    )
    flows = await db.scalar(
        select(func.count(Flow.id.distinct()))
        .join(FlowNode, FlowNode.flow_id == Flow.id)
        .join(Dataset, Dataset.id == FlowNode.dataset_id)
        .where(Flow.project_id == project_id, Dataset.system_id == system_id)
    )
    lookups = await db.scalar(
        select(func.count(MappingRule.id))
        .join(Dataset, Dataset.id == MappingRule.reference_dataset_id)
        .where(MappingRule.project_id == project_id, Dataset.system_id == system_id)
    )
    if flows or lookups:
        await db.rollback()
        raise SystemUsedInProject(flows or 0, lookups or 0)
    await db.commit()
