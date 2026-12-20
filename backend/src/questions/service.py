"""Question record operations (US-2101, US-2102)."""

import uuid
from datetime import UTC, datetime

from sqlalchemy import case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import AuditActor, load_audit_info
from src.auth.models import User
from src.catalogue.exceptions import DatasetNotFound, FieldNotFound
from src.catalogue.models import Dataset, Field
from src.mappings.exceptions import MappingNotFound
from src.mappings.models import Mapping
from src.projects.exceptions import FlowNotFound
from src.projects.models import Flow
from src.questions.constants import RESOLVED_STATUSES, QuestionStatus, QuestionTargetType
from src.questions.exceptions import QuestionNotFound
from src.questions.models import Question
from src.questions.schemas import QuestionCreate, QuestionOut, QuestionUpdate


def _clean(text: str | None) -> str | None:
    return (text.strip() or None) if text is not None else None


async def _load_actors(db: AsyncSession, ids: set[uuid.UUID]) -> dict[uuid.UUID, AuditActor]:
    if not ids:
        return {}
    rows = await db.execute(select(User.id, User.username).where(User.id.in_(ids)))
    return {row.id: AuditActor(id=row.id, username=row.username) for row in rows}


async def _to_outs(db: AsyncSession, questions: list[Question]) -> list[QuestionOut]:
    if not questions:
        return []
    audits = await load_audit_info(db, questions)
    actor_ids = {
        aid for q in questions for aid in (q.asked_by_id, q.answered_by_id) if aid is not None
    }
    actors = await _load_actors(db, actor_ids)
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
            audit=audits[id(q)],
        )
        for q in questions
    ]


def _order_by_open():
    is_open_first = case((Question.status == QuestionStatus.OPEN.value, 0), else_=1)
    return (is_open_first, Question.asked_at.desc(), Question.id)


async def _sync_mapping_flag(db: AsyncSession, mapping_id: uuid.UUID) -> None:
    """Option A compatibility mirror: keep ``mapping.open_question`` synced with whether the row
    has any ``open`` question record until US-2108 removes the column."""
    mapping = await db.get(Mapping, mapping_id)
    if mapping is None:
        return
    open_count = await db.scalar(
        select(func.count())
        .select_from(Question)
        .where(Question.mapping_id == mapping_id, Question.status == QuestionStatus.OPEN.value)
    )
    mapping.open_question = bool(open_count)


async def question_counts_for_mappings(
    db: AsyncSession, mapping_ids: list[uuid.UUID]
) -> dict[uuid.UUID, tuple[int, int]]:
    """Return ``{mapping_id: (open_count, total_count)}`` for the given mappings."""
    if not mapping_ids:
        return {}
    rows = await db.execute(
        select(
            Question.mapping_id,
            func.count().filter(Question.status == QuestionStatus.OPEN.value),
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
    )
    db.add(question)
    await db.flush()
    if mapping_id is not None:
        await _sync_mapping_flag(db, mapping_id)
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

    answer_touched = "answer" in data.model_fields_set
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

    await db.flush()
    if question.mapping_id is not None:
        await _sync_mapping_flag(db, question.mapping_id)
    await db.commit()
    await db.refresh(question)
    return (await _to_outs(db, [question]))[0]
