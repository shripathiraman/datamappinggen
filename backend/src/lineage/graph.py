"""US-2307: how the datasets of many flows connect, for the Lineage page."""

import uuid
from collections import defaultdict
from itertools import pairwise
from typing import NamedTuple

from sqlalchemy import func, select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession

from src.catalogue.exceptions import DatasetNotFound
from src.catalogue.models import Dataset
from src.catalogue.schemas import FlowRef
from src.lineage import service
from src.lineage.schemas import DatasetConnectionOut, LineageGraphOut
from src.mappings.models import Mapping
from src.mappings.service import dataset_suggestions
from src.projects.exceptions import FlowNotFound, ProjectNotFound
from src.projects.models import Flow, FlowEdge, FlowNode, Project


class _Hop(NamedTuple):
    flow_id: uuid.UUID
    source_node_id: uuid.UUID
    target_node_id: uuid.UUID
    source_dataset_id: uuid.UUID
    target_dataset_id: uuid.UUID


async def all_flows(db: AsyncSession) -> list[FlowRef]:
    rows = await db.execute(
        service.flow_select().order_by(func.lower(Project.name), func.lower(Flow.name))
    )
    return [FlowRef.model_validate(r) for r in rows.mappings()]


async def _nodes(db: AsyncSession) -> list[FlowNode]:
    return list(await db.scalars(select(FlowNode).order_by(FlowNode.flow_id, FlowNode.position)))


async def _hops(db: AsyncSession, nodes: list[FlowNode]) -> list[_Hop]:
    """Every hop between two nodes that both have a dataset. ``nodes`` in flow and chain order."""
    branching = set(await db.scalars(select(Flow.id).where(Flow.branching)))
    edges = await db.execute(select(FlowEdge.source_node_id, FlowEdge.target_node_id))
    by_id = {n.id: n for n in nodes}
    pairs = [
        (s, t) for s, t in pairwise(nodes) if s.flow_id == t.flow_id and s.flow_id not in branching
    ]
    pairs += [(by_id[s], by_id[t]) for s, t in edges.all()]
    return [
        _Hop(s.flow_id, s.id, t.id, s.dataset_id, t.dataset_id)
        for s, t in pairs
        if s.dataset_id and t.dataset_id
    ]


def _connected(
    hops: list[_Hop], start: set[uuid.UUID], depth: int | None
) -> tuple[set[_Hop], set[uuid.UUID]]:
    """The hops at most ``depth`` upstream of the ``start`` datasets and downstream of them, and
    the datasets where the depth hides further ones."""
    into: dict[uuid.UUID, list[_Hop]] = defaultdict(list)
    out_of: dict[uuid.UUID, list[_Hop]] = defaultdict(list)
    for h in hops:
        into[h.target_dataset_id].append(h)
        out_of[h.source_dataset_id].append(h)
    found: set[_Hop] = set()
    beyond: list[tuple[uuid.UUID, _Hop]] = []
    for following, far in ((into, 3), (out_of, 4)):
        seen, last, level = set(start), start, 0
        while last and level != depth:
            level += 1
            nearby = {h for d in last for h in following[d]}
            found |= nearby
            last = {h[far] for h in nearby} - seen
            seen |= last
        beyond += [(d, h) for d in last for h in following[d]]
    # In a loop, a hop beyond the depth on one side can be in the picture on the other.
    return found, {d for d, h in beyond if h not in found}


async def get_graph(
    db: AsyncSession,
    *,
    project_id: uuid.UUID | None,
    flow_id: uuid.UUID | None,
    depth: int | None = None,
) -> LineageGraphOut:
    flows = {f.id: f for f in await all_flows(db)}
    if flow_id and flow_id not in flows:
        raise FlowNotFound()
    if project_id and await db.get(Project, project_id) is None:
        raise ProjectNotFound()
    in_scope = {
        f.id
        for f in flows.values()
        if flow_id in (None, f.id) and project_id in (None, f.project_id)
    }

    nodes = await _nodes(db)
    dataset_ids = {n.dataset_id for n in nodes if n.dataset_id and n.flow_id in in_scope}

    hops = await _hops(db, nodes)
    more_ids: set[uuid.UUID] = set()
    if flow_id:
        connected, more_ids = _connected(hops, dataset_ids, depth)
        hops = [h for h in hops if h.flow_id == flow_id or h in connected]
    else:
        hops = [h for h in hops if h.flow_id in in_scope]
    dataset_ids |= {d for h in hops for d in (h.source_dataset_id, h.target_dataset_id)}

    rows = await db.execute(
        service.step_select()
        .where(
            tuple_(Mapping.source_node_id, Mapping.target_node_id).in_(
                [(h.source_node_id, h.target_node_id) for h in hops]
            )
        )
        # When the answer is cut, the chosen flow's own steps stay in.
        .order_by(Mapping.flow_id != flow_id, Flow.name, Mapping.id)
        .limit(service.MAX_STEPS + 1)
    )
    edges = [service.raw_edge(r, hop=0, is_cycle=True) for r in rows.mappings()]
    truncated = len(edges) > service.MAX_STEPS
    # Without a start, every step inside a loop is part of the cycle.
    edges = service.mark_cycles(edges[: service.MAX_STEPS], "downstream")
    fields = await service.load_fields(
        db, {i for e in edges for i in (e.source_field_id, e.target_field_id)}
    )

    picture = await service.get_picture(
        db, [(h.source_node_id, h.target_node_id) for h in hops], dataset_ids, more_ids
    )
    return LineageGraphOut(
        **dict(picture),
        steps=service.materialize(edges, fields),
        has_cycles=any(e.is_cycle for e in edges),
        truncated=truncated,
    )


async def get_connection(
    db: AsyncSession, source_id: uuid.UUID, target_id: uuid.UUID
) -> DatasetConnectionOut:
    if await db.get(Dataset, source_id) is None or await db.get(Dataset, target_id) is None:
        raise DatasetNotFound()
    ends = (source_id, target_id)
    flow_ids = {h.flow_id for h in await _hops(db, await _nodes(db)) if h[3:] == ends}
    return DatasetConnectionOut(
        flows=[f for f in await all_flows(db) if f.id in flow_ids],
        suggestions=await dataset_suggestions(db, source_id, target_id),
    )
