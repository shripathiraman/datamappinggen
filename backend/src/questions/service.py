"""Question record operations (US-2101, US-2102)."""

import uuid
from datetime import UTC, date, datetime
from typing import Any

from sqlalchemy import ColumnElement, case, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from src.access.models import ProjectMember, ProjectRole, SystemProject
from src.access.schemas import PersonOut
from src.access.service import editable
from src.audit import AuditActor, load_audit_info
from src.auth.constants import Role
from src.auth.models import User
from src.catalogue.exceptions import DatasetNotFound, FieldNotFound
from src.catalogue.models import Dataset, Field, System
from src.mappings.exceptions import MappingNotFound
from src.mappings.models import Mapping
from src.projects.exceptions import FlowNotFound
from src.projects.models import Flow, FlowNode, Project
from src.questions.constants import (
    MAX_LIST_QUESTIONS,
    RESOLVED_STATUSES,
    UNRESOLVED_STATUS_VALUES,
    UNRESOLVED_STATUSES,
    QuestionStatus,
    QuestionTargetType,
)
from src.questions.exceptions import InvalidQuestionOwner, QuestionNotFound
from src.questions.models import Question
from src.questions.schemas import (
    GlobalQuestionList,
    GlobalQuestionOut,
    QuestionCreate,
    QuestionOut,
    QuestionUpdate,
)


def _escape_like(text: str) -> str:
    return text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _clean(text: str | None) -> str | None:
    return (text.strip() or None) if text is not None else None


async def _load_actors(db: AsyncSession, ids: set[uuid.UUID]) -> dict[uuid.UUID, AuditActor]:
    if not ids:
        return {}
    rows = await db.execute(select(User.id, User.username).where(User.id.in_(ids)))
    return {row.id: AuditActor(id=row.id, username=row.username) for row in rows}


def compute_days_open(
    asked_at: datetime,
    status: str,
    answered_at: datetime | None,
    now: datetime | None = None,
) -> int:
    """Whole days a question has been open (frozen once resolved)."""
    ref = now or datetime.now(UTC)
    end = (
        answered_at if (status not in UNRESOLVED_STATUS_VALUES and answered_at is not None) else ref
    )
    asked = asked_at if asked_at.tzinfo is not None else asked_at.replace(tzinfo=UTC)
    end_aware = end if end.tzinfo is not None else end.replace(tzinfo=UTC)
    return max(0, (end_aware - asked).days)


def is_overdue(status: str, due_date: date | None, today: date | None = None) -> bool:
    """True when an open question is past its due date."""
    if status not in UNRESOLVED_STATUS_VALUES or due_date is None:
        return False
    return due_date < (today or datetime.now(UTC).date())


def _can_answer(
    mapping_id: Any = None, flow_id: Any = None, field_id: Any = None, dataset_id: Any = None
) -> ColumnElement[bool]:
    """BUG-234: the condition that a ``User`` can answer a question about one of these: they are
    an admin, or an Editor who has all projects or edits one that it belongs to. Takes ids, or the
    columns of ``Question`` in a query that reads it."""
    of_flow = select(Flow.project_id).where(
        or_(
            Flow.id == flow_id,
            Flow.id.in_(
                select(Mapping.flow_id).where(Mapping.id == mapping_id).correlate(Question)
            ),
        )
    )
    # A dataset belongs to every project that its system is shared with.
    of_dataset = (
        select(SystemProject.project_id)
        .join(Dataset, Dataset.system_id == SystemProject.system_id)
        .where(
            or_(
                Dataset.id == dataset_id,
                Dataset.id.in_(
                    select(Field.dataset_id).where(Field.id == field_id).correlate(Question)
                ),
            )
        )
    )
    edits = select(ProjectMember.user_id).where(
        ProjectMember.role != ProjectRole.VIEWER,
        or_(
            ProjectMember.project_id.in_(of_flow.correlate(Question)),
            ProjectMember.project_id.in_(of_dataset.correlate(Question)),
        ),
    )
    return User.is_active.is_(True) & or_(
        User.role == Role.ADMIN,
        (User.role == Role.EDITOR)
        & or_(User.all_projects.is_(True), User.id.in_(edits.correlate(Question))),
    )


async def list_owner_options(db: AsyncSession, **about: uuid.UUID | None) -> list[PersonOut]:
    """Active people (US-2103); with an id in ``about``, only those who can answer a question
    about it (BUG-234)."""
    rows = await db.execute(
        select(User.id, User.username, (User.role == Role.VIEWER).label("read_only"))
        .where(_can_answer(**about) if any(about.values()) else User.is_active.is_(True))
        .order_by(User.username)
    )
    return [PersonOut(id=r.id, username=r.username, read_only=r.read_only) for r in rows]


async def list_all_questions(
    db: AsyncSession,
    *,
    project_id: uuid.UUID | None = None,
    flow_id: uuid.UUID | None = None,
    system_id: uuid.UUID | None = None,
    owner: str | None = None,
    owner_user_id: uuid.UUID | None = None,
    status: QuestionStatus | None = None,
    unresolved: bool = False,
    limit: int = MAX_LIST_QUESTIONS,
) -> GlobalQuestionList:
    """US-2105: list questions across the workspace with optional filters, unresolved and
    overdue first. Filters run in SQL; at most ``limit`` rows come back (``truncated`` says
    more matched). A dataset or field question belongs to every flow that uses its dataset."""
    m = aliased(Mapping)
    fld = aliased(Field)
    ds = aliased(Dataset)
    owner_user = aliased(User)
    eff_flow = func.coalesce(Question.flow_id, m.flow_id)
    eff_dataset = func.coalesce(Question.dataset_id, fld.dataset_id)
    query = (
        select(Question)
        .outerjoin(m, m.id == Question.mapping_id)
        .outerjoin(fld, fld.id == func.coalesce(Question.field_id, m.target_field_id))
        .outerjoin(ds, ds.id == eff_dataset)
        .outerjoin(owner_user, owner_user.id == Question.owner_user_id)
    )
    if status is not None:
        query = query.where(Question.status == status.value)
    if unresolved:  # open, in progress or deferred: everything still waiting on an answer
        query = query.where(Question.status.in_(UNRESOLVED_STATUS_VALUES))
    if owner_user_id is not None:
        query = query.where(Question.owner_user_id == owner_user_id)
    if system_id is not None:
        query = query.where(ds.system_id == system_id)
    if flow_id is not None:
        uses_dataset = (
            select(FlowNode.id)
            .where(FlowNode.flow_id == flow_id, FlowNode.dataset_id == eff_dataset)
            .exists()
        )
        query = query.where(or_(eff_flow == flow_id, uses_dataset))
    if project_id is not None:
        in_project = (
            select(Flow.id).where(Flow.id == eff_flow, Flow.project_id == project_id).exists()
        )
        dataset_in_project = (
            select(FlowNode.id)
            .join(Flow, Flow.id == FlowNode.flow_id)
            .where(FlowNode.dataset_id == eff_dataset, Flow.project_id == project_id)
            .exists()
        )
        query = query.where(or_(in_project, dataset_in_project))
    owner_needle = _clean(owner)
    if owner_needle is not None:
        if owner_needle.casefold() == "unassigned":
            query = query.where(Question.owner_user_id.is_(None), Question.owner_text.is_(None))
        else:
            pattern = f"%{_escape_like(owner_needle)}%"
            query = query.where(
                or_(
                    owner_user.username.ilike(pattern, escape="\\"),
                    Question.owner_text.ilike(pattern, escape="\\"),
                )
            )
    unresolved = Question.status.in_(UNRESOLVED_STATUS_VALUES)
    overdue = unresolved & (Question.due_date < datetime.now(UTC).date())
    query = query.order_by(
        case((unresolved, 0), else_=1),
        case((overdue, 0), else_=1),
        Question.asked_at.desc(),
        Question.id,
    ).limit(limit + 1)
    questions = list(await db.scalars(query))
    truncated = len(questions) > limit
    questions = questions[:limit]
    if not questions:
        return GlobalQuestionList(questions=[], truncated=False)

    base_outs = await _to_outs(db, questions)
    can_edit = await editable(db, Question, [q.id for q in questions])

    # Batch-load the context shown on each row (no filtering here: the query did that).
    mapping_ids = {q.mapping_id for q in questions if q.mapping_id}
    mappings: dict[uuid.UUID, Mapping] = {}
    if mapping_ids:
        mappings = {
            m.id: m for m in (await db.scalars(select(Mapping).where(Mapping.id.in_(mapping_ids))))
        }

    flow_ids = {q.flow_id for q in questions if q.flow_id} | {m.flow_id for m in mappings.values()}
    flows: dict[uuid.UUID, Flow] = {}
    if flow_ids:
        flows = {f.id: f for f in (await db.scalars(select(Flow).where(Flow.id.in_(flow_ids))))}

    field_ids = {q.field_id for q in questions if q.field_id} | {
        m.target_field_id for m in mappings.values()
    }
    fields: dict[uuid.UUID, Field] = {}
    if field_ids:
        fields = {f.id: f for f in (await db.scalars(select(Field).where(Field.id.in_(field_ids))))}

    dataset_ids = {q.dataset_id for q in questions if q.dataset_id} | {
        f.dataset_id for f in fields.values()
    }
    datasets: dict[uuid.UUID, Dataset] = {}
    if dataset_ids:
        datasets = {
            d.id: d for d in (await db.scalars(select(Dataset).where(Dataset.id.in_(dataset_ids))))
        }

    project_ids = {f.project_id for f in flows.values()}
    projects: dict[uuid.UUID, Project] = {}
    if project_ids:
        projects = {
            p.id: p for p in (await db.scalars(select(Project).where(Project.id.in_(project_ids))))
        }

    system_ids = {d.system_id for d in datasets.values()}
    systems: dict[uuid.UUID, System] = {}
    if system_ids:
        systems = {
            s.id: s for s in (await db.scalars(select(System).where(System.id.in_(system_ids))))
        }

    node_ids = {
        nid for q in questions for nid in (q.source_node_id, q.target_node_id) if nid is not None
    }
    node_pos: dict[uuid.UUID, int] = {}
    if node_ids:
        node_pos = {
            nid: pos
            for nid, pos in (
                await db.execute(
                    select(FlowNode.id, FlowNode.position).where(FlowNode.id.in_(node_ids))
                )
            ).all()
        }

    results: list[GlobalQuestionOut] = []
    for q, out in zip(questions, base_outs, strict=True):
        m = mappings.get(q.mapping_id) if q.mapping_id else None
        fl_id = q.flow_id or (m.flow_id if m else None)
        fl = flows.get(fl_id) if fl_id else None
        f_id = q.field_id or (m.target_field_id if m else None)
        fld = fields.get(f_id) if f_id else None
        ds_id = q.dataset_id or (fld.dataset_id if fld else None)
        ds = datasets.get(ds_id) if ds_id else None
        sys_obj = systems.get(ds.system_id) if ds else None
        proj = projects.get(fl.project_id) if fl else None

        label = out.target_label
        if out.target_type == QuestionTargetType.MAPPING and fld:
            label = fld.path
        elif out.target_type == QuestionTargetType.HOP:
            sp = node_pos.get(q.source_node_id, "?") if q.source_node_id else "?"
            tp = node_pos.get(q.target_node_id, "?") if q.target_node_id else "?"
            label = f"Hop {sp} → {tp}"
        elif out.target_type == QuestionTargetType.FLOW and fl:
            label = fl.name
        elif out.target_type == QuestionTargetType.FIELD and fld:
            label = f"{ds.name}.{fld.path}" if ds else fld.path
        elif out.target_type == QuestionTargetType.DATASET and ds:
            label = ds.name

        results.append(
            GlobalQuestionOut(
                **out.model_dump(
                    exclude={
                        "target_label",
                        "flow_id",
                        "source_node_id",
                        "target_node_id",
                        "field_id",
                        "dataset_id",
                    }
                ),
                flow_id=fl_id,
                source_node_id=q.source_node_id or (m.source_node_id if m else None),
                target_node_id=q.target_node_id or (m.target_node_id if m else None),
                field_id=f_id,
                dataset_id=ds_id,
                target_label=label,
                project_id=proj.id if proj else None,
                project_name=proj.name if proj else None,
                flow_name=fl.name if fl else None,
                system_id=sys_obj.id if sys_obj else None,
                system_name=sys_obj.name if sys_obj else None,
                dataset_name=ds.name if ds else None,
                target_path=fld.path if fld else None,
                can_edit=q.id in can_edit,
            )
        )

    return GlobalQuestionList(questions=results, truncated=truncated)


async def _resolve_owner(
    db: AsyncSession,
    owner_user_id: uuid.UUID | None,
    owner_text: str | None,
    **about: uuid.UUID | None,
) -> tuple[uuid.UUID | None, str | None]:
    if owner_user_id is not None:
        able = select(User.id).where(User.id == owner_user_id, _can_answer(**about))
        if await db.scalar(able) is None:
            raise InvalidQuestionOwner()
        return owner_user_id, None
    return None, _clean(owner_text)


async def _to_outs(db: AsyncSession, questions: list[Question]) -> list[QuestionOut]:
    if not questions:
        return []
    audits = await load_audit_info(db, questions)
    actor_ids = {
        aid
        for q in questions
        for aid in (q.asked_by_id, q.answered_by_id, q.owner_user_id)
        if aid is not None
    }
    actors = await _load_actors(db, actor_ids)
    able = _can_answer(
        Question.mapping_id, Question.flow_id, Question.field_id, Question.dataset_id
    )
    answerable = set(
        await db.scalars(
            select(Question.id)
            .join(User, User.id == Question.owner_user_id)
            .where(Question.id.in_([q.id for q in questions if q.owner_user_id]), able)
        )
    )
    now = datetime.now(UTC)
    today = now.date()
    return [
        QuestionOut(
            id=q.id,
            target_type=QuestionTargetType(q.target_type),
            mapping_id=q.mapping_id,
            flow_id=q.flow_id,
            source_node_id=q.source_node_id,
            target_node_id=q.target_node_id,
            field_id=q.field_id,
            dataset_id=q.dataset_id,
            text=q.text,
            status=QuestionStatus(q.status),
            answer=q.answer,
            asked_by=actors.get(q.asked_by_id) if q.asked_by_id else None,
            asked_at=q.asked_at,
            answered_by=actors.get(q.answered_by_id) if q.answered_by_id else None,
            answered_at=q.answered_at,
            owner_user=actors.get(q.owner_user_id) if q.owner_user_id else None,
            owner_can_answer=q.owner_user_id is None or q.id in answerable,
            owner_text=q.owner_text,
            due_date=q.due_date,
            days_open=compute_days_open(q.asked_at, q.status, q.answered_at, now),
            overdue=is_overdue(q.status, q.due_date, today),
            audit=audits[id(q)],
        )
        for q in questions
    ]


def _order_by_open():
    is_open_first = case((Question.status.in_(UNRESOLVED_STATUS_VALUES), 0), else_=1)
    return (is_open_first, Question.asked_at.desc(), Question.id)


async def question_counts_for_mappings(
    db: AsyncSession, mapping_ids: list[uuid.UUID]
) -> dict[uuid.UUID, tuple[int, int]]:
    """Return ``{mapping_id: (open_count, total_count)}`` for the given mappings."""
    if not mapping_ids:
        return {}
    rows = await db.execute(
        select(
            Question.mapping_id,
            func.count().filter(Question.status.in_(UNRESOLVED_STATUS_VALUES)),
            func.count(),
        )
        .where(Question.mapping_id.in_(mapping_ids))
        .group_by(Question.mapping_id)
    )
    return {mid: (int(open_c), int(total_c)) for mid, open_c, total_c in rows.all() if mid}


async def _create_question(
    db: AsyncSession,
    *,
    target_type: QuestionTargetType,
    data: QuestionCreate,
    actor_id: uuid.UUID,
    mapping_id: uuid.UUID | None = None,
    flow_id: uuid.UUID | None = None,
    source_node_id: uuid.UUID | None = None,
    target_node_id: uuid.UUID | None = None,
    field_id: uuid.UUID | None = None,
    dataset_id: uuid.UUID | None = None,
) -> QuestionOut:
    owner_user_id, owner_text = await _resolve_owner(
        db,
        data.owner_user_id,
        data.owner_text,
        mapping_id=mapping_id,
        flow_id=flow_id,
        field_id=field_id,
        dataset_id=dataset_id,
    )
    question = Question(
        id=uuid.uuid4(),
        target_type=target_type.value,
        mapping_id=mapping_id,
        flow_id=flow_id,
        source_node_id=source_node_id,
        target_node_id=target_node_id,
        field_id=field_id,
        dataset_id=dataset_id,
        text=data.text,
        status=QuestionStatus.OPEN.value,
        answer=None,
        asked_by_id=actor_id,
        asked_at=datetime.now(UTC),
        owner_user_id=owner_user_id,
        owner_text=owner_text,
        due_date=data.due_date,
    )
    db.add(question)
    await db.flush()
    await db.commit()
    await db.refresh(question)
    return (await _to_outs(db, [question]))[0]


async def list_mapping_questions(db: AsyncSession, mapping_id: uuid.UUID) -> list[QuestionOut]:
    if await db.scalar(select(Mapping.id).where(Mapping.id == mapping_id)) is None:
        raise MappingNotFound()
    questions = list(
        await db.scalars(
            select(Question).where(Question.mapping_id == mapping_id).order_by(*_order_by_open())
        )
    )
    return await _to_outs(db, questions)


async def create_mapping_question(
    db: AsyncSession,
    mapping_id: uuid.UUID,
    data: QuestionCreate,
    actor_id: uuid.UUID,
) -> QuestionOut:
    if await db.get(Mapping, mapping_id) is None:
        raise MappingNotFound()
    return await _create_question(
        db,
        target_type=QuestionTargetType.MAPPING,
        mapping_id=mapping_id,
        data=data,
        actor_id=actor_id,
    )


async def create_row_question(
    db: AsyncSession,
    flow_id: uuid.UUID,
    source_node_id: uuid.UUID,
    target_node_id: uuid.UUID,
    target_field_id: uuid.UUID,
    data: QuestionCreate,
    actor_id: uuid.UUID,
) -> QuestionOut:
    """Ask about a target field of a hop, mapped or not. An unmapped field gets a placeholder
    row first (the same one a note makes, US-405), so the question has a row to live on."""
    from src.mappings.schemas import HopSave, MappingRow
    from src.mappings.service import write_hop

    mapping_id = await db.scalar(
        select(Mapping.id).where(
            Mapping.flow_id == flow_id,
            Mapping.source_node_id == source_node_id,
            Mapping.target_node_id == target_node_id,
            Mapping.target_field_id == target_field_id,
        )
    )
    if mapping_id is None:
        # Checks the hop and that the field is on its target side; keeps the row, adds no
        # question of its own.
        await write_hop(
            db,
            flow_id,
            source_node_id,
            target_node_id,
            HopSave(rows=[MappingRow(target_field_id=target_field_id, open_question=True)]),
            question_fallback=None,
        )
        mapping_id = await db.scalar(
            select(Mapping.id).where(
                Mapping.flow_id == flow_id,
                Mapping.source_node_id == source_node_id,
                Mapping.target_node_id == target_node_id,
                Mapping.target_field_id == target_field_id,
            )
        )
    return await _create_question(
        db,
        target_type=QuestionTargetType.MAPPING,
        mapping_id=mapping_id,
        data=data,
        actor_id=actor_id,
    )


async def list_flow_questions(db: AsyncSession, flow_id: uuid.UUID) -> list[QuestionOut]:
    if await db.scalar(select(Flow.id).where(Flow.id == flow_id)) is None:
        raise FlowNotFound()
    questions = list(
        await db.scalars(
            select(Question)
            .where(
                Question.target_type == QuestionTargetType.FLOW.value,
                Question.flow_id == flow_id,
            )
            .order_by(*_order_by_open())
        )
    )
    return await _to_outs(db, questions)


async def create_flow_question(
    db: AsyncSession,
    flow_id: uuid.UUID,
    data: QuestionCreate,
    actor_id: uuid.UUID,
) -> QuestionOut:
    if await db.scalar(select(Flow.id).where(Flow.id == flow_id)) is None:
        raise FlowNotFound()
    return await _create_question(
        db,
        target_type=QuestionTargetType.FLOW,
        flow_id=flow_id,
        data=data,
        actor_id=actor_id,
    )


async def list_hop_questions(
    db: AsyncSession,
    flow_id: uuid.UUID,
    source_node_id: uuid.UUID,
    target_node_id: uuid.UUID,
) -> list[QuestionOut]:
    from src.mappings.service import _hop_nodes

    await _hop_nodes(db, flow_id, source_node_id, target_node_id)
    questions = list(
        await db.scalars(
            select(Question)
            .where(
                Question.target_type == QuestionTargetType.HOP.value,
                Question.flow_id == flow_id,
                Question.source_node_id == source_node_id,
                Question.target_node_id == target_node_id,
            )
            .order_by(*_order_by_open())
        )
    )
    return await _to_outs(db, questions)


async def create_hop_question(
    db: AsyncSession,
    flow_id: uuid.UUID,
    source_node_id: uuid.UUID,
    target_node_id: uuid.UUID,
    data: QuestionCreate,
    actor_id: uuid.UUID,
) -> QuestionOut:
    from src.mappings.service import _hop_nodes

    await _hop_nodes(db, flow_id, source_node_id, target_node_id)
    return await _create_question(
        db,
        target_type=QuestionTargetType.HOP,
        flow_id=flow_id,
        source_node_id=source_node_id,
        target_node_id=target_node_id,
        data=data,
        actor_id=actor_id,
    )


async def list_field_questions(db: AsyncSession, field_id: uuid.UUID) -> list[QuestionOut]:
    if await db.scalar(select(Field.id).where(Field.id == field_id)) is None:
        raise FieldNotFound()
    questions = list(
        await db.scalars(
            select(Question)
            .where(
                Question.target_type == QuestionTargetType.FIELD.value,
                Question.field_id == field_id,
            )
            .order_by(*_order_by_open())
        )
    )
    return await _to_outs(db, questions)


async def create_field_question(
    db: AsyncSession,
    field_id: uuid.UUID,
    data: QuestionCreate,
    actor_id: uuid.UUID,
) -> QuestionOut:
    if await db.scalar(select(Field.id).where(Field.id == field_id)) is None:
        raise FieldNotFound()
    return await _create_question(
        db,
        target_type=QuestionTargetType.FIELD,
        field_id=field_id,
        data=data,
        actor_id=actor_id,
    )


async def list_dataset_questions(db: AsyncSession, dataset_id: uuid.UUID) -> list[QuestionOut]:
    if await db.scalar(select(Dataset.id).where(Dataset.id == dataset_id)) is None:
        raise DatasetNotFound()
    questions = list(
        await db.scalars(
            select(Question)
            .where(
                Question.target_type == QuestionTargetType.DATASET.value,
                Question.dataset_id == dataset_id,
            )
            .order_by(*_order_by_open())
        )
    )
    return await _to_outs(db, questions)


async def create_dataset_question(
    db: AsyncSession,
    dataset_id: uuid.UUID,
    data: QuestionCreate,
    actor_id: uuid.UUID,
) -> QuestionOut:
    if await db.scalar(select(Dataset.id).where(Dataset.id == dataset_id)) is None:
        raise DatasetNotFound()
    return await _create_question(
        db,
        target_type=QuestionTargetType.DATASET,
        dataset_id=dataset_id,
        data=data,
        actor_id=actor_id,
    )


async def update_question(
    db: AsyncSession,
    question_id: uuid.UUID,
    data: QuestionUpdate,
    actor_id: uuid.UUID,
) -> QuestionOut:
    question = await db.get(Question, question_id)
    if question is None:
        raise QuestionNotFound()

    now = datetime.now(UTC)
    if data.text is not None:
        question.text = data.text

    # Only a changed answer re-stamps who answered and when: the drawer sends the whole form.
    answer_touched = "answer" in data.model_fields_set and _clean(data.answer) != question.answer
    if answer_touched:
        question.answer = _clean(data.answer)
        if question.answer is not None:
            question.answered_by_id = actor_id
            question.answered_at = now
        else:
            question.answered_by_id = None
            question.answered_at = None

    if data.status is not None:
        question.status = data.status.value
        if data.status in RESOLVED_STATUSES and question.answered_at is None:
            question.answered_by_id = actor_id
            question.answered_at = now
        elif data.status in UNRESOLVED_STATUSES and question.answer is None:
            # Reopened with no answer: it is unanswered again, so days open keeps counting.
            question.answered_by_id = None
            question.answered_at = None

    owner_user_set = "owner_user_id" in data.model_fields_set
    owner_text_set = "owner_text" in data.model_fields_set
    if owner_user_set or owner_text_set:
        next_user = data.owner_user_id if owner_user_set else question.owner_user_id
        next_text = data.owner_text if owner_text_set else question.owner_text
        if owner_user_set and data.owner_user_id is not None:
            next_text = None
        elif owner_text_set and _clean(data.owner_text) is not None:
            next_user = None
        # An owner who can no longer answer stays until someone picks another (BUG-234).
        if next_user is None or next_user != question.owner_user_id:
            next_user, next_text = await _resolve_owner(
                db,
                next_user,
                next_text,
                mapping_id=question.mapping_id,
                flow_id=question.flow_id,
                field_id=question.field_id,
                dataset_id=question.dataset_id,
            )
        question.owner_user_id, question.owner_text = next_user, next_text

    if "due_date" in data.model_fields_set:
        question.due_date = data.due_date

    await db.flush()
    await db.commit()
    await db.refresh(question)
    return (await _to_outs(db, [question]))[0]
