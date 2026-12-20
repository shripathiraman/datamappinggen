"""Question record operations (US-2101, US-2102)."""

import uuid
from datetime import UTC, date, datetime

from sqlalchemy import case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import AuditActor, load_audit_info
from src.auth.models import User
from src.catalogue.exceptions import DatasetNotFound, FieldNotFound
from src.catalogue.models import Dataset, Field, System
from src.mappings.exceptions import MappingNotFound
from src.mappings.models import Mapping
from src.projects.exceptions import FlowNotFound
from src.projects.models import Flow, FlowNode, Project
from src.questions.constants import RESOLVED_STATUSES, QuestionStatus, QuestionTargetType
from src.questions.exceptions import InvalidQuestionOwner, QuestionNotFound
from src.questions.models import Question
from src.questions.schemas import GlobalQuestionOut, QuestionCreate, QuestionOut, QuestionUpdate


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
    end = answered_at if (status != QuestionStatus.OPEN.value and answered_at is not None) else ref
    asked = asked_at if asked_at.tzinfo is not None else asked_at.replace(tzinfo=UTC)
    end_aware = end if end.tzinfo is not None else end.replace(tzinfo=UTC)
    return max(0, (end_aware - asked).days)


def is_overdue(status: str, due_date: date | None, today: date | None = None) -> bool:
    """True when an open question is past its due date."""
    if status != QuestionStatus.OPEN.value or due_date is None:
        return False
    return due_date < (today or datetime.now(UTC).date())


async def list_owner_options(db: AsyncSession) -> list[AuditActor]:
    """Active user accounts eligible to be assigned as a question owner (US-2103)."""
    rows = await db.execute(
        select(User.id, User.username).where(User.is_active.is_(True)).order_by(User.username)
    )
    return [AuditActor(id=row.id, username=row.username) for row in rows]


async def list_all_questions(
    db: AsyncSession,
    *,
    project_id: uuid.UUID | None = None,
    flow_id: uuid.UUID | None = None,
    system_id: uuid.UUID | None = None,
    owner: str | None = None,
    owner_user_id: uuid.UUID | None = None,
    status: QuestionStatus | None = None,
) -> list[GlobalQuestionOut]:
    """US-2105: list questions across the workspace with optional filters."""
    query = select(Question).order_by(*_order_by_open())
    if status is not None:
        query = query.where(Question.status == status.value)
    if owner_user_id is not None:
        query = query.where(Question.owner_user_id == owner_user_id)
    questions = list(await db.scalars(query))
    if not questions:
        return []

    base_outs = await _to_outs(db, questions)

    # Batch-load target context for mapping, flow, hop, dataset, and field targets.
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

    # Map datasets -> flows that use them (so filtering by project/flow finds shared questions).
    ds_to_flow_ids: dict[uuid.UUID, set[uuid.UUID]] = {}
    if dataset_ids:
        node_rows = await db.execute(
            select(FlowNode.dataset_id, FlowNode.flow_id).where(
                FlowNode.dataset_id.in_(dataset_ids)
            )
        )
        for ds_id, fl_id in node_rows.all():
            if ds_id is not None:
                ds_to_flow_ids.setdefault(ds_id, set()).add(fl_id)
                if fl_id not in flows:
                    flow_obj = await db.get(Flow, fl_id)
                    if flow_obj is not None:
                        flows[fl_id] = flow_obj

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

    owner_needle = _clean(owner)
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

        related_flows: set[uuid.UUID] = set()
        if fl_id is not None:
            related_flows.add(fl_id)
        if ds_id is not None:
            related_flows |= ds_to_flow_ids.get(ds_id, set())

        if flow_id is not None and flow_id not in related_flows:
            continue
        if project_id is not None:
            related_projects = {flows[fid].project_id for fid in related_flows if fid in flows}
            if project_id not in related_projects:
                continue
        if system_id is not None and (ds is None or ds.system_id != system_id):
            continue
        if owner_needle is not None:
            lower = owner_needle.casefold()
            if lower == "unassigned":
                if out.owner_user is not None or out.owner_text is not None:
                    continue
            else:
                owner_name = (
                    out.owner_user.username if out.owner_user else (out.owner_text or "")
                ).casefold()
                if lower not in owner_name:
                    continue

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
            )
        )

    results.sort(
        key=lambda item: (
            0 if item.status == QuestionStatus.OPEN else 1,
            0 if item.overdue else 1,
            -item.asked_at.timestamp(),
        )
    )
    return results


async def _resolve_owner(
    db: AsyncSession, owner_user_id: uuid.UUID | None, owner_text: str | None
) -> tuple[uuid.UUID | None, str | None]:
    if owner_user_id is not None:
        exists = await db.scalar(select(User.id).where(User.id == owner_user_id))
        if exists is None:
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
            owner_text=q.owner_text,
            due_date=q.due_date,
            days_open=compute_days_open(q.asked_at, q.status, q.answered_at, now),
            overdue=is_overdue(q.status, q.due_date, today),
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
    owner_user_id, owner_text = await _resolve_owner(db, data.owner_user_id, data.owner_text)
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

    owner_user_set = "owner_user_id" in data.model_fields_set
    owner_text_set = "owner_text" in data.model_fields_set
    if owner_user_set or owner_text_set:
        next_user = data.owner_user_id if owner_user_set else question.owner_user_id
        next_text = data.owner_text if owner_text_set else question.owner_text
        if owner_user_set and data.owner_user_id is not None:
            next_text = None
        elif owner_text_set and _clean(data.owner_text) is not None:
            next_user = None
        question.owner_user_id, question.owner_text = await _resolve_owner(db, next_user, next_text)

    if "due_date" in data.model_fields_set:
        question.due_date = data.due_date

    await db.flush()
    if question.mapping_id is not None:
        await _sync_mapping_flag(db, question.mapping_id)
    await db.commit()
    await db.refresh(question)
    return (await _to_outs(db, [question]))[0]
