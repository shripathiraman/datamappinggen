"""US-2203: the filter and join note of a hop, for linear and branching flows alike.

Notes hang off the (source, target) node pair, like mappings, so a flow that becomes branching
keeps them with nothing to copy. A connection's ``condition_expr`` is the same text as the hop's
filter: it is read from and written to the hop's row here, never stored twice.
"""

import uuid
from collections.abc import Iterable

from sqlalchemy import ColumnElement, delete, func, select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession

from src.projects.models import HopNote

Pair = tuple[uuid.UUID, uuid.UUID]


def _in_pairs(pairs: Iterable[Pair]) -> ColumnElement[bool]:
    return tuple_(HopNote.source_node_id, HopNote.target_node_id).in_(list(pairs))


async def flow_notes(db: AsyncSession, flow_id: uuid.UUID) -> dict[Pair, HopNote]:
    rows = await db.scalars(select(HopNote).where(HopNote.flow_id == flow_id))
    return {(n.source_node_id, n.target_node_id): n for n in rows}


async def count_between(db: AsyncSession, pairs: set[Pair]) -> int:
    return await db.scalar(select(func.count()).where(_in_pairs(pairs))) or 0


async def delete_between(db: AsyncSession, pairs: set[Pair]) -> None:
    await db.execute(delete(HopNote).where(_in_pairs(pairs)))


async def write_note(
    db: AsyncSession, flow_id: uuid.UUID, pair: Pair, changes: dict[str, str | None]
) -> None:
    """Sets the given texts (``filter_text``, ``join_text``) of one hop inside the caller's
    transaction, under the flow lock. A hop with neither text has no row."""
    note = await db.scalar(select(HopNote).where(_in_pairs([pair])))
    if note is None:
        if not any(changes.values()):
            return
        note = HopNote(flow_id=flow_id, source_node_id=pair[0], target_node_id=pair[1])
        db.add(note)
    for key, value in changes.items():
        setattr(note, key, value)
    if note.filter_text is None and note.join_text is None:
        await db.delete(note)
