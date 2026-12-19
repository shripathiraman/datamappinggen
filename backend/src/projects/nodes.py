"""US-303: add, edit, move and remove the nodes of a flow, and link them to catalogue datasets.

Rules every change here keeps:

* Positions are always 1..n with no gaps (AC3). Each change locks the flow row, rewrites the
  positions of the whole chain and commits once; the (flow_id, position) key is DEFERRED, so
  the renumbering may pass through duplicates inside the transaction.
* Mappings join two ADJACENT nodes (PRD: Flow → Nodes → Fields → Mappings between adjacent
  nodes). Any change that ends an adjacency (move, remove, insert between two nodes) or that
  swaps a node's dataset breaks the mappings of those pairs. The caller sees them in a 409 and
  repeats the call with ``?confirm=<count>`` to go ahead (AC2).
"""

import uuid
from collections.abc import Iterable
from itertools import pairwise

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.catalogue.exceptions import DatasetNotFound
from src.catalogue.models import Dataset, System
from src.catalogue.schemas import MappingRef
from src.mappings import queries
from src.projects.edges import materialise_chain
from src.projects.exceptions import (
    FlowNotFound,
    InvalidNodeChange,
    NodeChangeDropsMappings,
    NodeNotFound,
)
from src.projects.models import Flow, FlowEdge, FlowNode
from src.projects.schemas import NodeCreate, NodeDataset, NodeOrder, NodeOut, NodeUpdate

# Real flows have 2-3 nodes (the five scenarios); this only stops runaway chains.
MAX_NODES = 50

Pair = tuple[uuid.UUID, uuid.UUID]


def adjacent_pairs(order: list[uuid.UUID]) -> set[Pair]:
    """(source, target) node pairs that can hold mappings: each node and the next one."""
    return set(pairwise(order))


def broken_pairs(
    before: list[uuid.UUID], after: list[uuid.UUID], relinked: Iterable[uuid.UUID] = ()
) -> set[Pair]:
    """Pairs whose mappings a change deletes: adjacencies that end, plus every pair that
    touches a node whose dataset changes (its mapped fields belong to the old dataset)."""
    old = adjacent_pairs(before)
    gone = old - adjacent_pairs(after)
    for node_id in relinked:
        gone |= {p for p in old if node_id in p}
    return gone


async def mappings_between(db: AsyncSession, pairs: set[Pair]) -> list[MappingRef]:
    """Mappings whose source and target node form one of ``pairs`` (E4)."""
    return await queries.mappings_between(db, pairs)


async def delete_mappings_between(db: AsyncSession, pairs: set[Pair]) -> None:
    """Deletes the mappings of ``pairs`` inside the caller's transaction."""
    await queries.delete_mappings_between(db, pairs)


async def node_outs(db: AsyncSession, flow_id: uuid.UUID) -> list[NodeOut]:
    rows = await db.execute(
        select(FlowNode, Dataset, System)
        .outerjoin(Dataset, Dataset.id == FlowNode.dataset_id)
        .outerjoin(System, System.id == Dataset.system_id)
        .where(FlowNode.flow_id == flow_id)
        .order_by(FlowNode.position)
    )
    out = []
    for node, dataset, system in rows.all():
        ref = None
        if dataset is not None and system is not None:
            ref = NodeDataset(
                id=dataset.id,
                name=dataset.name,
                kind=dataset.kind,
                system_id=system.id,
                system_name=system.name,
            )
        out.append(
            NodeOut(
                id=node.id,
                position=node.position,
                node_type=node.node_type,  # type: ignore[arg-type]
                dataset_id=node.dataset_id,
                dataset=ref,
                label=node.label,
            )
        )
    return out


async def _lock_flow(db: AsyncSession, flow_id: uuid.UUID) -> Flow:
    """Serialises node changes per flow, so two editors can't interleave renumbering."""
    flow = await db.scalar(select(Flow).where(Flow.id == flow_id).with_for_update())
    if flow is None:
        raise FlowNotFound()
    return flow


async def _chain(db: AsyncSession, flow_id: uuid.UUID) -> list[FlowNode]:
    return list(
        await db.scalars(
            select(FlowNode).where(FlowNode.flow_id == flow_id).order_by(FlowNode.position)
        )
    )


async def _flow_of_node(db: AsyncSession, node_id: uuid.UUID) -> uuid.UUID:
    flow_id = await db.scalar(select(FlowNode.flow_id).where(FlowNode.id == node_id))
    if flow_id is None:
        raise NodeNotFound()
    return flow_id


async def _check_dataset(db: AsyncSession, dataset_id: uuid.UUID | None) -> None:
    if dataset_id is not None and await db.get(Dataset, dataset_id) is None:
        raise DatasetNotFound()


async def _explicit_edge_pairs(db: AsyncSession, flow_id: uuid.UUID) -> set[Pair] | None:
    """US-1601: a branching flow's edge pairs, or None for a linear flow."""
    if not await db.scalar(select(Flow.branching).where(Flow.id == flow_id)):
        return None
    rows = await db.execute(
        select(FlowEdge.source_node_id, FlowEdge.target_node_id).where(FlowEdge.flow_id == flow_id)
    )
    return {(s, t) for s, t in rows.all()}


async def _guard(db: AsyncSession, pairs: set[Pair], confirm: int | None) -> None:
    """AC2: refuse unless the caller confirmed exactly the mappings this change deletes."""
    if not pairs:
        return
    mappings = await mappings_between(db, pairs)
    if mappings and confirm != len(mappings):
        await db.rollback()
        raise NodeChangeDropsMappings(mappings)
    await delete_mappings_between(db, pairs)


def _renumber(chain: list[FlowNode]) -> None:
    for i, node in enumerate(chain, start=1):
        node.position = i


async def _commit(db: AsyncSession) -> None:
    try:
        await db.commit()
    except IntegrityError as e:
        await db.rollback()
        if "flow_node_dataset_id_fkey" in str(e.orig):  # dataset deleted meanwhile
            raise DatasetNotFound() from e
        raise


async def add_node(
    db: AsyncSession, flow_id: uuid.UUID, data: NodeCreate, *, confirm: int | None
) -> uuid.UUID:
    flow = await _lock_flow(db, flow_id)
    chain = await _chain(db, flow_id)
    if len(chain) >= MAX_NODES:
        raise InvalidNodeChange(f"A flow can have at most {MAX_NODES} nodes.")
    if data.receives_from is not None:
        return await _add_connected_node(db, flow, chain, data)
    position = data.position or len(chain) + 1
    if position > len(chain) + 1:
        raise InvalidNodeChange(f"Position must be between 1 and {len(chain) + 1}.")
    await _check_dataset(db, data.dataset_id)
    node = FlowNode(
        id=uuid.uuid4(),
        flow_id=flow_id,
        position=position,
        node_type=data.node_type.value,
        dataset_id=data.dataset_id,
        label=data.label,
    )
    before = [n.id for n in chain]
    chain.insert(position - 1, node)
    if await _explicit_edge_pairs(db, flow_id) is None:
        await _guard(db, broken_pairs(before, [n.id for n in chain]), confirm)
    db.add(node)
    _renumber(chain)
    await _commit(db)
    return flow_id


async def _add_connected_node(
    db: AsyncSession, flow: Flow, chain: list[FlowNode], data: NodeCreate
) -> uuid.UUID:
    """US-2005: add a node at the end, connected from exactly ``data.receives_from``. A new
    node has no outgoing edges, so these connections can never close a loop, and no existing
    hop changes, so no mapping is touched."""
    if data.position is not None:
        raise InvalidNodeChange("Give either position or receives_from, not both.")
    sources = list(dict.fromkeys(data.receives_from or []))
    known = {n.id for n in chain}
    if any(s not in known for s in sources):
        raise InvalidNodeChange("Every node in receives_from must belong to this flow.")
    await _check_dataset(db, data.dataset_id)
    node = FlowNode(
        id=uuid.uuid4(),
        flow_id=flow.id,
        position=len(chain) + 1,
        node_type=data.node_type.value,
        dataset_id=data.dataset_id,
        label=data.label,
    )
    materialise_chain(db, flow, [n.id for n in chain])
    db.add(node)
    await db.flush()
    for s in sources:
        db.add(FlowEdge(flow_id=flow.id, source_node_id=s, target_node_id=node.id))
    await _commit(db)
    return flow.id


async def update_node(
    db: AsyncSession, node_id: uuid.UUID, data: NodeUpdate, *, confirm: int | None
) -> uuid.UUID:
    flow_id = await _flow_of_node(db, node_id)
    await _lock_flow(db, flow_id)
    node = await db.get(FlowNode, node_id)
    if node is None or node.flow_id != flow_id:  # deleted or moved meanwhile
        raise NodeNotFound()
    changes = data.model_dump(exclude_unset=True)
    if changes.get("node_type", ...) is None:  # can be changed, not cleared
        changes.pop("node_type")
    if "dataset_id" in changes and changes["dataset_id"] != node.dataset_id:
        await _check_dataset(db, changes["dataset_id"])
        explicit = await _explicit_edge_pairs(db, flow_id)
        if explicit is not None:
            gone = {p for p in explicit if node.id in p}
        else:
            order = [n.id for n in await _chain(db, flow_id)]
            gone = broken_pairs(order, order, relinked=[node.id])
        await _guard(db, gone, confirm)
    for key, value in changes.items():
        setattr(node, key, value.value if key == "node_type" else value)
    await _commit(db)
    return flow_id


async def reorder_nodes(
    db: AsyncSession, flow_id: uuid.UUID, data: NodeOrder, *, confirm: int | None
) -> uuid.UUID:
    await _lock_flow(db, flow_id)
    chain = await _chain(db, flow_id)
    by_id = {n.id: n for n in chain}
    if len(data.node_ids) != len(chain) or set(data.node_ids) != set(by_id):
        raise InvalidNodeChange(
            "The node list doesn't match this flow any more. Reload the flow and try again."
        )
    before = [n.id for n in chain]
    if await _explicit_edge_pairs(db, flow_id) is None:
        await _guard(db, broken_pairs(before, data.node_ids), confirm)
    _renumber([by_id[i] for i in data.node_ids])
    await _commit(db)
    return flow_id


async def delete_node(
    db: AsyncSession, node_id: uuid.UUID, *, confirm: int | None, detach: bool = False
) -> uuid.UUID:
    """Removes a node. In a linear flow its neighbours become adjacent (a new hop), unless
    ``detach`` (US-2005): then the flow keeps its other hops as connections and only the
    node's own connections go, the same as in a branching flow."""
    flow_id = await _flow_of_node(db, node_id)
    flow = await _lock_flow(db, flow_id)
    chain = await _chain(db, flow_id)
    node = next((n for n in chain if n.id == node_id), None)
    if node is None:
        raise NodeNotFound()
    before = [n.id for n in chain]
    chain.remove(node)
    if detach and not flow.branching:
        materialise_chain(db, flow, before)
        await db.flush()
    explicit = await _explicit_edge_pairs(db, flow_id)
    gone = (
        {p for p in explicit if node.id in p}
        if explicit is not None
        else broken_pairs(before, [n.id for n in chain])
    )
    await _guard(db, gone, confirm)
    await db.delete(node)
    await db.flush()
    _renumber(chain)
    await _commit(db)
    return flow_id
