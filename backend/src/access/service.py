"""Project access (US-903): what the person behind a request may see and change.

Every read goes through one place. The auth dependency sets ``current_access``; the listener
below then limits each ORM query, update and delete to that person's projects, and to the systems
that belong to them, wherever the query is written. A hidden row looks like one that doesn't
exist. Admins and people with "All projects" have no limit. ``Model.__table__`` is NOT limited.

Every route with an id in its path is also checked once, before its code runs (``check_path``):
404 for what the person can't see, 403 for a change by someone who only reads the project. Ids in
a request's body need ``require_editor``.
"""

import uuid
from collections.abc import Awaitable, Callable, Iterable, Iterator, Mapping
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from typing import Any

from sqlalchemy import ColumnElement, Select, Uuid, bindparam, event, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import ORMExecuteState, Session, with_loader_criteria

from src.access.exceptions import OwnerOnly, ProjectReadOnly, SystemNotShared
from src.access.models import ProjectMember, ProjectRole, SystemProject
from src.catalogue.exceptions import DatasetNotFound, FieldNotFound, SystemNotFound
from src.catalogue.models import Dataset, Field, System
from src.connections.exceptions import ConnectionNotFound
from src.connections.models import DbConnection
from src.database import Base
from src.exceptions import NotFound
from src.imports.models import ImportProfile
from src.mappings.exceptions import MappingNotFound
from src.mappings.models import Mapping as FieldMapping
from src.projects.exceptions import FlowNotFound, NodeNotFound, ProjectNotFound
from src.projects.models import Flow, FlowEdge, FlowNode, HopNote, Project
from src.questions.exceptions import QuestionNotFound
from src.questions.models import Question
from src.rules.exceptions import RuleNotFound
from src.rules.models import MappingRule

# The ids that a path can hold: what they are, and the answer when there is no such thing.
PATH_IDS: dict[str, tuple[type[Any], type[NotFound]]] = {
    "project_id": (Project, ProjectNotFound),
    "flow_id": (Flow, FlowNotFound),
    "node_id": (FlowNode, NodeNotFound),
    "mapping_id": (FieldMapping, MappingNotFound),
    "rule_id": (MappingRule, RuleNotFound),
    "question_id": (Question, QuestionNotFound),
    "profile_id": (ImportProfile, NotFound),
    "system_id": (System, SystemNotFound),
    "dataset_id": (Dataset, DatasetNotFound),
    "field_id": (Field, FieldNotFound),
    "connection_id": (DbConnection, ConnectionNotFound),
}


@dataclass(frozen=True)
class Access:
    user_id: uuid.UUID | None = None
    is_admin: bool = False
    can_write: bool = False
    sees_all: bool = False


# Code outside a request (start-up, tests) works on everything. A request starts as NOBODY, who
# sees nothing, until the auth dependency has found its user.
SYSTEM = Access(is_admin=True, can_write=True, sees_all=True)
NOBODY = Access()
current_access: ContextVar[Access] = ContextVar("current_access", default=SYSTEM)

Condition = Callable[[type[Any]], ColumnElement[bool]]

# Read when a statement runs, so the conditions below are written once and hold for everyone.
_USER_ID = bindparam("access_user_id", callable_=lambda: current_access.get().user_id, type_=Uuid)


def _projects_of_user(roles: Iterable[ProjectRole]) -> Select[Any]:
    member = ProjectMember.__table__.c
    return (
        select(member.project_id)
        .where(member.user_id == _USER_ID, member.role.in_([r.value for r in roles]))
        .correlate(None)
    )


def _within(projects: Select[Any]) -> dict[type[Base], Condition]:
    """For each kind of record, the condition that it belongs to one of ``projects``. They are
    functions of the class, because a query may read an alias of it. The subqueries read the
    plain tables, so the listener doesn't limit them again."""

    def ids(column: ColumnElement[Any], condition: ColumnElement[bool]) -> Select[Any]:
        return select(column).where(condition).correlate(None)

    flow, mapping = Flow.__table__.c, FieldMapping.__table__.c
    link, dataset, field = SystemProject.__table__.c, Dataset.__table__.c, Field.__table__.c
    flows = ids(flow.id, flow.project_id.in_(projects))
    mappings = ids(mapping.id, mapping.flow_id.in_(flows))
    systems = ids(link.system_id, link.project_id.in_(projects))
    datasets = ids(dataset.id, dataset.system_id.in_(systems))
    fields = ids(field.id, field.dataset_id.in_(datasets))
    return {
        Project: lambda c: c.id.in_(projects),
        Flow: lambda c: c.project_id.in_(projects),
        FlowNode: lambda c: c.flow_id.in_(flows),
        FlowEdge: lambda c: c.flow_id.in_(flows),
        HopNote: lambda c: c.flow_id.in_(flows),
        FieldMapping: lambda c: c.flow_id.in_(flows),
        MappingRule: lambda c: c.project_id.in_(projects),
        System: lambda c: c.id.in_(systems),
        Dataset: lambda c: c.system_id.in_(systems),
        Field: lambda c: c.dataset_id.in_(datasets),
        DbConnection: lambda c: c.system_id.in_(systems),
        # A global profile belongs to everyone.
        ImportProfile: lambda c: or_(c.project_id.is_(None), c.project_id.in_(projects)),
        Question: lambda c: or_(
            c.flow_id.in_(flows),
            c.mapping_id.in_(mappings),
            c.dataset_id.in_(datasets),
            c.field_id.in_(fields),
        ),
    }


_EDITABLE = _within(_projects_of_user([ProjectRole.EDITOR, ProjectRole.OWNER]))
_LIMITS = [
    with_loader_criteria(model, condition, include_aliases=True)
    for model, condition in _within(_projects_of_user(ProjectRole)).items()
]


@event.listens_for(Session, "do_orm_execute")
def _limit_to_access(state: ORMExecuteState) -> None:
    # A column load only reloads a row that the session already holds.
    if not current_access.get().sees_all and not state.is_column_load:
        state.statement = state.statement.options(*_LIMITS)


@contextmanager
def unlimited() -> Iterator[None]:
    """For work that must also reach hidden projects: counting what blocks a delete, or writing
    a new name to every lookup that shows it. Never return names from here."""
    token = current_access.set(SYSTEM)
    try:
        yield
    finally:
        current_access.reset(token)


async def seen_and_hidden[T](load: Callable[[], Awaitable[list[T]]]) -> tuple[list[T], int]:
    """What ``load`` finds, and how many more it finds in projects that the user can't see."""
    seen = await load()
    with unlimited():
        return seen, len(await load()) - len(seen)


async def editable(db: AsyncSession, model: type[Any], ids: Iterable[uuid.UUID]) -> set[uuid.UUID]:
    """Those of the visible ``ids`` that the user may change."""
    access, wanted = current_access.get(), set(ids)
    if not access.can_write or not wanted:
        return set()
    if access.sees_all:
        return wanted
    mine = _EDITABLE[model](model)
    return set(await db.scalars(select(model.id).where(model.id.in_(wanted), mine)))


async def _require(
    db: AsyncSession, model: type[Any], missing: type[NotFound], id_: uuid.UUID, *, write: bool
) -> None:
    if await db.scalar(select(model.id).where(model.id == id_)) is None:
        raise missing()
    if write and not await editable(db, model, [id_]):
        raise ProjectReadOnly()


async def require_editor(db: AsyncSession, param: str, id_: uuid.UUID) -> None:
    """For an id in a request's body; ``param`` is its name in ``PATH_IDS``."""
    await _require(db, *PATH_IDS[param], id_, write=True)


async def check_path(db: AsyncSession, params: Mapping[str, Any], *, write: bool) -> None:
    access = current_access.get()
    # The service answers for an id that nobody has; a Viewer's write gets its own 403.
    if access.sees_all or (write and not access.can_write):
        return
    for name, value in params.items():
        if name in PATH_IDS:
            try:
                id_ = uuid.UUID(str(value))
            except ValueError:
                continue  # the route answers 422
            await _require(db, *PATH_IDS[name], id_, write=write)


async def owned(db: AsyncSession, project_ids: Iterable[uuid.UUID]) -> set[uuid.UUID]:
    """Those of the projects that the user may rename, delete and manage the members of."""
    access = current_access.get()
    if access.is_admin:
        return set(project_ids)
    if not access.can_write:
        return set()
    mine = await db.scalars(_projects_of_user([ProjectRole.OWNER]))
    return set(mine) & set(project_ids)


async def my_roles(
    db: AsyncSession, project_ids: Iterable[uuid.UUID]
) -> dict[uuid.UUID, ProjectRole]:
    """The user's own role in those of the projects where it decides what they may do. An admin
    has none, and someone with all projects only has "owner"."""
    access = current_access.get()
    if access.is_admin:
        return {}
    member = ProjectMember
    query = select(member.project_id, member.role).where(
        member.user_id == access.user_id, member.project_id.in_(set(project_ids))
    )
    if access.sees_all:
        query = query.where(member.role == ProjectRole.OWNER)
    return {project_id: role for project_id, role in (await db.execute(query)).all()}


async def require_owner(db: AsyncSession, project_id: uuid.UUID) -> None:
    if not await owned(db, [project_id]):
        raise OwnerOnly()


async def use_in_project(
    db: AsyncSession, project_id: uuid.UUID, dataset_ids: Iterable[uuid.UUID]
) -> None:
    """Call before a flow or lookup of the project reads these datasets: their systems must
    belong to it, or its members would see a flow with holes. An admin shares them by doing so;
    anyone else is refused. The lock makes a "stop sharing" wait and then see the new use."""
    used = await db.execute(
        select(System.id, System.name)
        .join(Dataset, Dataset.system_id == System.id)
        .where(Dataset.id.in_(set(dataset_ids)))
    )
    systems = {i: name for i, name in used.all()}
    shared = await db.scalars(
        select(SystemProject.system_id)
        .where(SystemProject.project_id == project_id, SystemProject.system_id.in_(systems))
        .with_for_update(read=True)
    )
    missing = systems.keys() - set(shared)
    if missing and not current_access.get().is_admin:
        raise SystemNotShared(sorted(systems[i] for i in missing))
    await share(db, project_id, missing)


async def share(db: AsyncSession, project_id: uuid.UUID, system_ids: Iterable[uuid.UUID]) -> None:
    rows = [{"system_id": i, "project_id": project_id} for i in system_ids]
    if rows:
        await db.execute(insert(SystemProject).values(rows).on_conflict_do_nothing())
