"""Mapping lookups the catalogue and node services use (FR-7 guards, US-205 "Used in",
US-303 node-change confirm). Imports only models, so lower layers can import it lazily."""

import uuid
from collections.abc import Iterable

from sqlalchemy import ColumnElement, delete, func, literal, or_, select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from src.catalogue.models import Dataset, Field, System
from src.catalogue.schemas import FieldUsage, FlowRef, MappingRef, NodeRef
from src.mappings.constants import TransformType
from src.mappings.models import Mapping, MappingSource
from src.projects.models import Flow, FlowNode, Project
from src.questions.constants import UNRESOLVED_STATUS_VALUES
from src.questions.models import Question
from src.rules.models import LOOKUP_FIELDS, MappingRule

Pair = tuple[uuid.UUID, uuid.UUID]


def node_name(node_type: str, dataset: str | None, system: str | None) -> str:
    """``DB · Shop > orders`` (with a right angle quote), or just the type when the node has no
    dataset; mirrors ``nodeName`` in the frontend."""
    if dataset is None:
        return node_type
    return f"{node_type} \u00b7 {system} \u203a {dataset}"


def _in_pairs(pairs: Iterable[Pair]) -> ColumnElement[bool]:
    return tuple_(Mapping.source_node_id, Mapping.target_node_id).in_(list(pairs))


async def mapping_refs(
    db: AsyncSession, where: ColumnElement[bool], *, limit: int | None = None
) -> list[MappingRef]:
    """The mappings that match ``where``, by target path."""
    rows = await db.execute(
        select(Mapping.id, Field.path, Flow.id, Flow.name, Project.id, Project.name)
        .join(Field, Field.id == Mapping.target_field_id)
        .join(Flow, Flow.id == Mapping.flow_id)
        .join(Project, Project.id == Flow.project_id)
        .where(where)
        .order_by(Field.path, Mapping.id)
        .limit(limit)
    )
    return [
        MappingRef(
            id=mid,
            flow=FlowRef(id=fid, name=fname, project_id=pid, project_name=pname),
            target_path=path,
        )
        for mid, path, fid, fname, pid, pname in rows.all()
    ]


async def mappings_between(db: AsyncSession, pairs: set[Pair]) -> list[MappingRef]:
    """Mappings whose (source, target) node pair is one of ``pairs``, target path order."""
    return await mapping_refs(db, _in_pairs(pairs)) if pairs else []


def _is_leaf(field: type[Field] = Field) -> ColumnElement[bool]:
    """A field with no nested children. Only leaves count towards completeness: a parent
    object or array (``order`` above ``order.email``) is done when its children are."""
    child = aliased(Field)
    return ~select(child.id).where(child.parent_field_id == field.id).exists()


def hop_count_exprs() -> tuple[ColumnElement[bool], ColumnElement[bool]]:
    """US-304/403/2104: (mapped, not needed) conditions on a Mapping row, shared by every
    completeness count. A ``not_needed`` row counts as not needed, every other type as mapped,
    except a direct row with no sources (US-405) or any row with an Open question (US-2104)."""
    has_open_question = (
        select(Question.id)
        .where(
            Question.mapping_id == Mapping.id,
            Question.status.in_(UNRESOLVED_STATUS_VALUES),
        )
        .exists()
    )
    not_needed = (Mapping.transform_type == TransformType.NOT_NEEDED.value) & ~has_open_question
    has_source = select(MappingSource.mapping_id).where(MappingSource.mapping_id == Mapping.id)
    mapped = (
        (Mapping.transform_type != TransformType.NOT_NEEDED.value)
        & ~has_open_question
        & ((Mapping.transform_type != TransformType.DIRECT.value) | has_source.exists())
    )
    return mapped, not_needed


async def hop_counts(db: AsyncSession, *flow_ids: uuid.UUID) -> dict[Pair, tuple[int, int]]:
    """US-304/403/2104: (mapped, not needed) LEAF target fields per (source, target) node pair of
    the flows. One mapping is one target field (unique per hop); see ``hop_count_exprs``."""
    mapped, not_needed = hop_count_exprs()
    rows = await db.execute(
        select(
            Mapping.source_node_id,
            Mapping.target_node_id,
            func.count().filter(mapped),
            func.count().filter(not_needed),
        )
        .join(Field, Field.id == Mapping.target_field_id)
        .where(Mapping.flow_id.in_(flow_ids), _is_leaf())
        .group_by(Mapping.source_node_id, Mapping.target_node_id)
    )
    return {(s, t): (m, n) for s, t, m, n in rows.all()}


async def used_source_counts(db: AsyncSession, flow_id: uuid.UUID) -> dict[Pair, int]:
    """US-2204: LEAF source fields that at least one mapping reads, per hop of the flow."""
    rows = await db.execute(
        select(
            Mapping.source_node_id,
            Mapping.target_node_id,
            func.count(MappingSource.field_id.distinct()),
        )
        .join(MappingSource, MappingSource.mapping_id == Mapping.id)
        .join(Field, Field.id == MappingSource.field_id)
        .where(Mapping.flow_id == flow_id, _is_leaf())
        .group_by(Mapping.source_node_id, Mapping.target_node_id)
    )
    return {(s, t): n for s, t, n in rows.all()}


async def field_counts(db: AsyncSession, dataset_ids: set[uuid.UUID]) -> dict[uuid.UUID, int]:
    """US-304: leaf fields per dataset (parents are grid rows but aren't counted)."""
    if not dataset_ids:
        return {}
    rows = await db.execute(
        select(Field.dataset_id, func.count())
        .where(Field.dataset_id.in_(dataset_ids), _is_leaf())
        .group_by(Field.dataset_id)
    )
    return {d: n for d, n in rows.all()}


async def delete_mappings_between(db: AsyncSession, pairs: set[Pair]) -> None:
    if pairs:
        await db.execute(delete(Mapping).where(_in_pairs(pairs)))


async def usages_for_fields(db: AsyncSession, field_ids: list[uuid.UUID]) -> list[FieldUsage]:
    """Every (mapping, side) where one of ``field_ids`` is the target or a source (US-205), or
    is read by the reusable lookup that the mapping uses (US-1702)."""
    if not field_ids:
        return []
    src_node, dst_node = aliased(FlowNode), aliased(FlowNode)
    src_ds, dst_ds = aliased(Dataset), aliased(Dataset)
    src_sys, dst_sys = aliased(System), aliased(System)
    used = aliased(Field)
    as_target = select(
        Mapping.id.label("mapping_id"),
        Mapping.target_field_id.label("field_id"),
        literal("target").label("side"),
    ).where(Mapping.target_field_id.in_(field_ids))
    as_source = select(
        MappingSource.mapping_id,
        MappingSource.field_id,
        literal("source").label("side"),
    ).where(MappingSource.field_id.in_(field_ids))
    looked_up = aliased(Field)
    as_lookup = (
        select(Mapping.id, looked_up.id, literal("lookup"))
        .select_from(Mapping)
        .join(MappingRule, MappingRule.id == Mapping.rule_id)
        .join(looked_up, looked_up.id.in_(LOOKUP_FIELDS))
        .where(looked_up.id.in_(field_ids))
    )
    hits = as_target.union_all(as_source, as_lookup).subquery()
    rows = await db.execute(
        select(
            hits.c.mapping_id,
            hits.c.side,
            used.id,
            used.path,
            Flow.id,
            Flow.name,
            Project.id,
            Project.name,
            src_node.id,
            src_node.node_type,
            src_ds.name,
            src_sys.name,
            dst_node.id,
            dst_node.node_type,
            dst_ds.name,
            dst_sys.name,
        )
        .select_from(hits)
        .join(Mapping, Mapping.id == hits.c.mapping_id)
        .join(used, used.id == hits.c.field_id)
        .join(Flow, Flow.id == Mapping.flow_id)
        .join(Project, Project.id == Flow.project_id)
        .join(src_node, src_node.id == Mapping.source_node_id)
        .join(dst_node, dst_node.id == Mapping.target_node_id)
        .outerjoin(src_ds, src_ds.id == src_node.dataset_id)
        .outerjoin(src_sys, src_sys.id == src_ds.system_id)
        .outerjoin(dst_ds, dst_ds.id == dst_node.dataset_id)
        .outerjoin(dst_sys, dst_sys.id == dst_ds.system_id)
    )
    return [
        FieldUsage(
            mapping_id=r[0],
            side=r[1],
            field_id=r[2],
            field_path=r[3],
            flow=FlowRef(id=r[4], name=r[5], project_id=r[6], project_name=r[7]),
            source_node=NodeRef(id=r[8], name=node_name(r[9], r[10], r[11])),
            target_node=NodeRef(id=r[12], name=node_name(r[13], r[14], r[15])),
        )
        for r in rows.all()
    ]


async def mappings_using_field(db: AsyncSession, field_id: uuid.UUID) -> list[MappingRef]:
    """Mappings that read or write this field (FR-7 delete guard), target path order."""
    used_as_source = select(MappingSource.mapping_id).where(MappingSource.field_id == field_id)
    rows = await db.execute(
        select(Mapping.id, Field.path, Flow.id, Flow.name, Project.id, Project.name)
        .join(Field, Field.id == Mapping.target_field_id)
        .join(Flow, Flow.id == Mapping.flow_id)
        .join(Project, Project.id == Flow.project_id)
        .where(or_(Mapping.target_field_id == field_id, Mapping.id.in_(used_as_source)))
        .order_by(func.lower(Project.name), func.lower(Flow.name), Field.path, Mapping.id)
    )
    return [
        MappingRef(
            id=mid,
            flow=FlowRef(id=fid, name=fname, project_id=pid, project_name=pname),
            target_path=path,
        )
        for mid, path, fid, fname, pid, pname in rows.all()
    ]
