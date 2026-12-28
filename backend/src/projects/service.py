import uuid

from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.access.models import ProjectMember, ProjectRole
from src.access.service import current_access, editable, my_roles, owned
from src.audit import load_audit_info
from src.auth.constants import Role
from src.auth.models import User
from src.catalogue.exceptions import BLOCKER_LIMIT
from src.catalogue.schemas import FlowRef
from src.projects.exceptions import ProjectHasFlows, ProjectNameTaken, ProjectNotFound
from src.projects.models import Flow, Project
from src.projects.schemas import ProjectCreate, ProjectOut, ProjectUpdate


async def to_out(db: AsyncSession, projects: list[Project]) -> list[ProjectOut]:
    audits = await load_audit_info(db, projects)
    counts: dict[uuid.UUID, int] = {}
    if projects:
        rows = await db.execute(
            select(Flow.project_id, func.count())
            .where(Flow.project_id.in_([p.id for p in projects]))
            .group_by(Flow.project_id)
        )
        counts = {pid: n for pid, n in rows.all()}
    ids = [p.id for p in projects]
    can_edit, can_manage = await editable(db, Project, ids), await owned(db, ids)
    roles = await my_roles(db, ids)
    return [
        ProjectOut(
            id=p.id,
            name=p.name,
            description=p.description,
            flow_count=counts.get(p.id, 0),
            can_edit=p.id in can_edit,
            can_manage=p.id in can_manage,
            my_role=roles.get(p.id),
            audit=audits[id(p)],
        )
        for p in projects
    ]


async def list_projects(db: AsyncSession) -> list[Project]:
    return list(await db.scalars(select(Project).order_by(func.lower(Project.name))))


async def get_project(db: AsyncSession, project_id: uuid.UUID) -> Project:
    project = await db.get(Project, project_id)
    if project is None:
        raise ProjectNotFound()
    return project


async def _name_taken(db: AsyncSession, name: str, exclude: uuid.UUID | None = None) -> bool:
    stmt = select(Project.id).where(func.lower(Project.name) == name.lower())
    if exclude is not None:
        stmt = stmt.where(Project.id != exclude)
    return (await db.scalar(stmt)) is not None


async def _commit(db: AsyncSession) -> None:
    try:
        await db.commit()
    except IntegrityError as e:  # same name written concurrently
        await db.rollback()
        raise ProjectNameTaken() from e


async def create_project(db: AsyncSession, data: ProjectCreate) -> Project:
    if await _name_taken(db, data.name):
        raise ProjectNameTaken()
    project = Project(id=uuid.uuid4(), **data.model_dump())
    db.add(project)
    try:
        await db.flush()  # no ORM relationship, so insert the project before its Owner
    except IntegrityError as e:  # the name of a project that the user can't see
        await db.rollback()
        raise ProjectNameTaken() from e
    if creator := current_access.get().user_id:
        # BUG-232: an admin may be making this account a Viewer right now. The lock waits for that.
        account = await db.scalar(
            select(User.role).where(User.id == creator).with_for_update(read=True)
        )
        role = ProjectRole.VIEWER if account == Role.VIEWER else ProjectRole.OWNER
        db.add(ProjectMember(project_id=project.id, user_id=creator, role=role))
    await _commit(db)
    await db.refresh(project)
    return project


async def update_project(db: AsyncSession, project_id: uuid.UUID, data: ProjectUpdate) -> Project:
    project = await get_project(db, project_id)
    changes = data.model_dump(exclude_unset=True)
    if changes.get("name", ...) is None:  # can't be cleared, only changed
        changes.pop("name")
    if "name" in changes and await _name_taken(db, changes["name"], exclude=project.id):
        raise ProjectNameTaken()
    for key, value in changes.items():
        setattr(project, key, value)
    await _commit(db)
    await db.refresh(project)
    return project


async def delete_project(db: AsyncSession, project_id: uuid.UUID, *, confirm: int | None) -> None:
    """US-301 AC2. A project with flows is deleted only when the caller confirms how many flows
    it saw (``confirm``); its flows go with it (and, via ON DELETE CASCADE on flow children,
    their nodes and mappings). Catalogue systems, datasets and fields are only referenced, so
    they stay. A count that no longer matches is refused, so nobody deletes a flow unseen."""
    # Lock the row: a flow insert needs a key-share lock on its project, so no flow can be
    # added between the count below and the delete.
    project = await db.scalar(select(Project).where(Project.id == project_id).with_for_update())
    if project is None:
        raise ProjectNotFound()
    count = await db.scalar(select(func.count()).where(Flow.project_id == project.id)) or 0
    if count and confirm != count:
        flows = await db.scalars(
            select(Flow)
            .where(Flow.project_id == project.id)
            .order_by(func.lower(Flow.name))
            .limit(BLOCKER_LIMIT)
        )
        refs = [
            FlowRef(id=f.id, name=f.name, project_id=project.id, project_name=project.name)
            for f in flows
        ]
        await db.rollback()
        raise ProjectHasFlows(count, refs)
    await db.execute(delete(Project).where(Project.id == project.id))
    await db.commit()
