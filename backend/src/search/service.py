from sqlalchemy import Uuid, func, literal, null, select, union_all
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from src.catalogue.models import Dataset, Field, System
from src.catalogue.service import _any_contains, _contains, _rank
from src.mappings.models import Mapping
from src.projects.models import Flow, FlowNode, HopNote, Project
from src.questions.constants import UNRESOLVED_STATUS_VALUES, QuestionTargetType
from src.questions.models import Question
from src.search.schemas import (
    DatasetSearchHit,
    FieldSearchHit,
    FlowSearchHit,
    GlobalSearchResult,
    MappingSearchHit,
    SearchGroup,
    SystemSearchHit,
)

GLOBAL_SEARCH_LIMIT_MAX = 50
SNIPPET_CONTEXT = 60


def _snippet(text: str, q: str) -> str:
    """The match with some text on both sides, on one line."""
    at = max(text.lower().find(q.lower()), 0)
    start, end = max(at - SNIPPET_CONTEXT, 0), at + len(q) + SNIPPET_CONTEXT
    line = " ".join(text[start:end].split())
    return f"{'…' if start else ''}{line}{'…' if end < len(text) else ''}"


async def _mapping_group(
    db: AsyncSession, q: str, pattern: str, limit: int
) -> SearchGroup[MappingSearchHit]:
    """US-2205: rules, notes and unresolved questions of mapping rows, plus the filter, join and
    unresolved questions of hops. One hit per matching text."""

    def texts(kind: str, record, text, hop, mapping_id):
        return select(
            record.id,
            literal(kind).label("kind"),
            text.label("text"),
            hop.flow_id,
            hop.source_node_id,
            hop.target_node_id,
            mapping_id.label("mapping_id"),
        ).where(_any_contains(pattern, text))

    whole_hop = null().cast(Uuid)
    unresolved = Question.status.in_(UNRESOLVED_STATUS_VALUES)
    hits = union_all(
        texts("rule", Mapping, Mapping.rule, Mapping, Mapping.id),
        texts("note", Mapping, Mapping.note, Mapping, Mapping.id),
        texts("question", Question, Question.text, Mapping, Mapping.id).where(
            unresolved, Question.mapping_id == Mapping.id
        ),
        texts("question", Question, Question.text, Question, whole_hop).where(
            unresolved, Question.target_type == QuestionTargetType.HOP.value
        ),
        texts("filter", HopNote, HopNote.filter_text, HopNote, whole_hop),
        texts("join", HopNote, HopNote.join_text, HopNote, whole_hop),
    ).subquery()

    source, target = aliased(FlowNode), aliased(FlowNode)
    source_ds, target_ds = aliased(Dataset), aliased(Dataset)
    stmt = (
        select(
            hits,
            Project.name.label("project_name"),
            Flow.name.label("flow_name"),
            func.coalesce(source.label, source_ds.name, source.node_type).label("source_name"),
            func.coalesce(target.label, target_ds.name, target.node_type).label("target_name"),
            Field.path.label("target_path"),
        )
        .join(Flow, Flow.id == hits.c.flow_id)
        .join(Project, Project.id == Flow.project_id)
        .join(source, source.id == hits.c.source_node_id)
        .join(target, target.id == hits.c.target_node_id)
        .outerjoin(source_ds, source_ds.id == source.dataset_id)
        .outerjoin(target_ds, target_ds.id == target.dataset_id)
        .outerjoin(Mapping, Mapping.id == hits.c.mapping_id)
        .outerjoin(Field, Field.id == Mapping.target_field_id)
        .order_by(
            func.lower(Project.name),
            func.lower(Flow.name),
            target.position,
            source.position,
            Field.path.nulls_first(),
            hits.c.kind,
            hits.c.id,
        )
        .limit(limit + 1)
    )
    rows = (await db.execute(stmt)).mappings().all()
    return SearchGroup(
        items=[
            MappingSearchHit.model_validate({**r, "snippet": _snippet(r["text"], q)})
            for r in rows[:limit]
        ],
        truncated=len(rows) > limit,
    )


async def global_search(
    db: AsyncSession,
    *,
    q: str,
    limit: int,
) -> GlobalSearchResult:
    """US-701: search systems, datasets, fields, flows and mapping texts, grouped by type."""
    cleaned = q.strip()
    if not cleaned:
        return GlobalSearchResult()

    pattern = _contains(cleaned)

    sys_stmt = (
        select(
            System.id,
            System.name,
            System.kind,
            System.description,
        )
        .where(_any_contains(pattern, System.name, System.description))
        .order_by(_rank(System.name, cleaned), func.lower(System.name), System.id)
        .limit(limit + 1)
    )
    sys_rows = (await db.execute(sys_stmt)).mappings().all()

    ds_stmt = (
        select(
            Dataset.id,
            Dataset.name,
            Dataset.kind,
            Dataset.physical_name,
            System.id.label("system_id"),
            System.name.label("system_name"),
            Dataset.description,
        )
        .join(System, System.id == Dataset.system_id)
        .where(_any_contains(pattern, Dataset.name, Dataset.physical_name, Dataset.description))
        .order_by(
            _rank(Dataset.name, cleaned),
            func.lower(System.name),
            func.lower(Dataset.name),
            Dataset.id,
        )
        .limit(limit + 1)
    )
    ds_rows = (await db.execute(ds_stmt)).mappings().all()

    fld_stmt = (
        select(
            Field.id,
            Field.name,
            Field.path,
            Field.data_type,
            Dataset.id.label("dataset_id"),
            Dataset.name.label("dataset_name"),
            System.id.label("system_id"),
            System.name.label("system_name"),
            Field.business_name,
            Field.description,
        )
        .join(Dataset, Dataset.id == Field.dataset_id)
        .join(System, System.id == Dataset.system_id)
        .where(
            _any_contains(
                pattern,
                Field.name,
                Field.path,
                Field.description,
                Field.business_name,
                Field.allowed_values,
            )
        )
        .order_by(
            _rank(Field.name, cleaned),
            func.lower(System.name),
            func.lower(Dataset.name),
            Field.path,
            Field.id,
        )
        .limit(limit + 1)
    )
    fld_rows = (await db.execute(fld_stmt)).mappings().all()

    flow_stmt = (
        select(
            Flow.id,
            Flow.name,
            Flow.status,
            Project.id.label("project_id"),
            Project.name.label("project_name"),
            Flow.description,
        )
        .join(Project, Project.id == Flow.project_id)
        .where(_any_contains(pattern, Flow.name, Flow.description))
        .order_by(
            _rank(Flow.name, cleaned),
            func.lower(Project.name),
            func.lower(Flow.name),
            Flow.id,
        )
        .limit(limit + 1)
    )
    flow_rows = (await db.execute(flow_stmt)).mappings().all()

    return GlobalSearchResult(
        systems=SearchGroup(
            items=[SystemSearchHit.model_validate(r) for r in sys_rows[:limit]],
            truncated=len(sys_rows) > limit,
        ),
        datasets=SearchGroup(
            items=[DatasetSearchHit.model_validate(r) for r in ds_rows[:limit]],
            truncated=len(ds_rows) > limit,
        ),
        fields=SearchGroup(
            items=[FieldSearchHit.model_validate(r) for r in fld_rows[:limit]],
            truncated=len(fld_rows) > limit,
        ),
        flows=SearchGroup(
            items=[FlowSearchHit.model_validate(r) for r in flow_rows[:limit]],
            truncated=len(flow_rows) > limit,
        ),
        mappings=await _mapping_group(db, cleaned, pattern, limit),
    )
