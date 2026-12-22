"""US-1601: directed edges of a flow (N:1, 1:N, DAG validation, cycle rejection)."""

import uuid
from collections import defaultdict
from collections.abc import Iterable
from itertools import pairwise

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from src.mappings import queries
from src.projects import hop_notes
from src.projects.exceptions import (
    EdgeExists,
    EdgeNotFound,
    FlowNotFound,
    InvalidEdge,
    NodeChangeDropsMappings,
)
from src.projects.models import Flow, FlowEdge, FlowNode
from src.projects.schemas import EdgeCreate, EdgeOut, EdgeUpdate

Pair = tuple[uuid.UUID, uuid.UUID]


def has_cycle(pairs: Iterable[Pair]) -> bool:
    """Return True if the directed graph formed by ``pairs`` contains a cycle."""
    adj: dict[uuid.UUID, list[uuid.UUID]] = defaultdict(list)
    nodes: set[uuid.UUID] = set()
    for s, t in pairs:
        adj[s].append(t)
        nodes.add(s)
        nodes.add(t)

    # 0 = unvisited, 1 = visiting (on current stack), 2 = done
    state: dict[uuid.UUID, int] = {}

    def dfs(u: uuid.UUID) -> bool:
        state[u] = 1
        for v in adj.get(u, ()):
            st = state.get(v, 0)
            if st == 1:
                return True
            if st == 0 and dfs(v):
                return True
        state[u] = 2
        return False

    return any(state.get(n, 0) == 0 and dfs(n) for n in nodes)


async def flow_edges(db: AsyncSession, flow_id: uuid.UUID) -> list[FlowEdge]:
    """A flow's edges in a stable reading order: by source, then target node position (edges
    written in one flush share ``created_at``, so it can't order them)."""
    source, target = aliased(FlowNode), aliased(FlowNode)
    return list(
        await db.scalars(
            select(FlowEdge)
            .join(source, source.id == FlowEdge.source_node_id)
            .join(target, target.id == FlowEdge.target_node_id)
            .where(FlowEdge.flow_id == flow_id)
            .order_by(source.position, target.position)
        )
    )


async def edge_outs(db: AsyncSession, flow_id: uuid.UUID) -> list[EdgeOut]:
    rows = await flow_edges(db, flow_id)
    notes = await hop_notes.flow_notes(db, flow_id)
    filters = {pair: n.filter_text for pair, n in notes.items()}
    return [
        EdgeOut(
            id=e.id,
            source_node_id=e.source_node_id,
            target_node_id=e.target_node_id,
            edge_label=e.edge_label,
            condition_expr=filters.get((e.source_node_id, e.target_node_id)),
        )
        for e in rows
    ]


async def _lock_flow(db: AsyncSession, flow_id: uuid.UUID) -> Flow:
    flow = await db.scalar(select(Flow).where(Flow.id == flow_id).with_for_update())
    if flow is None:
        raise FlowNotFound()
    return flow


async def _flow_node_ids(db: AsyncSession, flow_id: uuid.UUID) -> list[uuid.UUID]:
    return list(
        await db.scalars(
            select(FlowNode.id).where(FlowNode.flow_id == flow_id).order_by(FlowNode.position)
        )
    )


def materialise_chain(db: AsyncSession, flow: Flow, order: list[uuid.UUID]) -> None:
    """US-2005: turn a linear flow's implicit hops (adjacent nodes in ``order``) into explicit
    edges, so later node changes only touch the connections they name. Hops and their mappings
    stay exactly as they were; a branching flow is left alone."""
    if flow.branching:
        return
    for s, t in pairwise(order):
        db.add(FlowEdge(flow_id=flow.id, source_node_id=s, target_node_id=t))
    flow.branching = True


async def guard_pairs(
    db: AsyncSession, pairs: set[Pair], confirm: int | None, *, keep_notes: bool = False
) -> None:
    """US-303 AC2 / US-2203: refuse unless the caller confirmed exactly the mappings and hop
    notes this change deletes. ``keep_notes`` is for a change that breaks the mappings of hops
    that stay (a relinked dataset): their filter and join notes stay too."""
    if not pairs:
        return
    mappings = await queries.mappings_between(db, pairs)
    notes = 0 if keep_notes else await hop_notes.count_between(db, pairs)
    if (mappings or notes) and confirm != len(mappings) + notes:
        await db.rollback()
        raise NodeChangeDropsMappings(mappings, notes)
    await queries.delete_mappings_between(db, pairs)
    if not keep_notes:
        await hop_notes.delete_between(db, pairs)


async def add_edge(db: AsyncSession, flow_id: uuid.UUID, data: EdgeCreate) -> FlowEdge:
    flow = await _lock_flow(db, flow_id)
    if data.source_node_id == data.target_node_id:
        raise InvalidEdge("A node cannot connect to itself.")
    node_ids = set(await _flow_node_ids(db, flow_id))
    if data.source_node_id not in node_ids or data.target_node_id not in node_ids:
        raise InvalidEdge("Both source and target nodes must belong to this flow.")

    existing = await flow_edges(db, flow_id)
    existing_pairs = [(e.source_node_id, e.target_node_id) for e in existing]
    # A linear (MVP1) flow's hops are implicit. Its first explicit edge must not silently drop
    # them (nor orphan their mappings), so the chain is materialised as edges first.
    seeded = [] if flow.branching else list(pairwise(await _flow_node_ids(db, flow_id)))
    pair = (data.source_node_id, data.target_node_id)
    if pair in existing_pairs:
        raise EdgeExists()
    if has_cycle([*existing_pairs, *seeded, pair]):
        raise InvalidEdge("Adding this edge would create a cycle in the flow.")

    for s, t in seeded:
        if (s, t) != pair:
            db.add(FlowEdge(flow_id=flow_id, source_node_id=s, target_node_id=t))
    edge = FlowEdge(
        flow_id=flow_id,
        source_node_id=data.source_node_id,
        target_node_id=data.target_node_id,
        edge_label=data.edge_label,
    )
    db.add(edge)
    if data.condition_expr is not None:
        await hop_notes.write_note(db, flow_id, pair, {"filter_text": data.condition_expr})
    flow.branching = True
    await db.commit()
    return edge


async def set_edges(
    db: AsyncSession, flow_id: uuid.UUID, edges_in: list[EdgeCreate], *, confirm: int | None
) -> None:
    flow = await _lock_flow(db, flow_id)
    ordered_nodes = await _flow_node_ids(db, flow_id)
    node_ids = set(ordered_nodes)

    new_pairs_list: list[Pair] = []
    seen: set[Pair] = set()
    for item in edges_in:
        if item.source_node_id == item.target_node_id:
            raise InvalidEdge("A node cannot connect to itself.")
        if item.source_node_id not in node_ids or item.target_node_id not in node_ids:
            raise InvalidEdge("Both source and target nodes must belong to this flow.")
        pair = (item.source_node_id, item.target_node_id)
        if pair in seen:
            raise InvalidEdge("Duplicate edge in request.")
        seen.add(pair)
        new_pairs_list.append(pair)

    if has_cycle(new_pairs_list):
        raise InvalidEdge("These edges would create a cycle in the flow.")

    existing = await flow_edges(db, flow_id)
    old_pairs = (
        {(e.source_node_id, e.target_node_id) for e in existing}
        if flow.branching
        else set(pairwise(ordered_nodes))
    )
    gone = old_pairs - seen
    await guard_pairs(db, gone, confirm)

    await db.execute(delete(FlowEdge).where(FlowEdge.flow_id == flow_id))
    for item in edges_in:
        db.add(
            FlowEdge(
                flow_id=flow_id,
                source_node_id=item.source_node_id,
                target_node_id=item.target_node_id,
                edge_label=item.edge_label,
            )
        )
        # Left out: the hop keeps its filter, so a relabel or a removal elsewhere never loses it.
        if "condition_expr" in item.model_fields_set:
            pair = (item.source_node_id, item.target_node_id)
            await hop_notes.write_note(db, flow_id, pair, {"filter_text": item.condition_expr})
    # Even an empty list keeps the flow branching: its nodes are then simply unconnected,
    # rather than silently turning back into an implicit chain.
    flow.branching = True
    await db.commit()


async def delete_edge(
    db: AsyncSession, flow_id: uuid.UUID, edge_id: uuid.UUID, *, confirm: int | None
) -> None:
    await _lock_flow(db, flow_id)
    edge = await db.get(FlowEdge, edge_id)
    if edge is None or edge.flow_id != flow_id:
        raise EdgeNotFound()
    await guard_pairs(db, {(edge.source_node_id, edge.target_node_id)}, confirm)
    await db.delete(edge)
    await db.commit()


async def update_edge(
    db: AsyncSession, flow_id: uuid.UUID, edge_id: uuid.UUID, data: EdgeUpdate
) -> None:
    """US-2005: set a connection's branch label."""
    await _lock_flow(db, flow_id)
    edge = await db.get(FlowEdge, edge_id)
    if edge is None or edge.flow_id != flow_id:
        raise EdgeNotFound()
    edge.edge_label = data.edge_label
    await db.commit()
