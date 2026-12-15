from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.catalogue.models import Dataset, Field, System
from src.catalogue.service import _any_contains, _contains, _rank
from src.projects.models import Flow, Project
from src.search.schemas import (
    DatasetSearchHit,
    FieldSearchHit,
    FlowSearchHit,
    GlobalSearchResult,
    SearchGroup,
    SystemSearchHit,
)

GLOBAL_SEARCH_LIMIT_MAX = 50


async def global_search(
    db: AsyncSession,
    *,
    q: str,
    limit: int,
) -> GlobalSearchResult:
    """US-701: search systems, datasets, fields and flows, grouped by type."""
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
            Field.description,
        )
        .join(Dataset, Dataset.id == Field.dataset_id)
        .join(System, System.id == Dataset.system_id)
        .where(_any_contains(pattern, Field.name, Field.path, Field.description))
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
    )
