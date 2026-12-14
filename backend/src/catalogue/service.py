import uuid

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import load_audit_info
from src.catalogue.constants import SystemKind
from src.catalogue.exceptions import SystemInUse, SystemNameTaken, SystemNotFound
from src.catalogue.models import System
from src.catalogue.schemas import FlowRef, SystemCreate, SystemOut, SystemUpdate


async def to_out(db: AsyncSession, systems: list[System]) -> list[SystemOut]:
    audits = await load_audit_info(db, systems)
    return [
        SystemOut(
            id=s.id,
            name=s.name,
            kind=SystemKind(s.kind),
            owner=s.owner,
            description=s.description,
            audit=audits[id(s)],
        )
        for s in systems
    ]


async def list_systems(db: AsyncSession) -> list[System]:
    return list(await db.scalars(select(System).order_by(func.lower(System.name))))


async def get_system(db: AsyncSession, system_id: uuid.UUID) -> System:
    system = await db.get(System, system_id)
    if system is None:
        raise SystemNotFound()
    return system


async def _name_taken(db: AsyncSession, name: str, exclude: uuid.UUID | None = None) -> bool:
    stmt = select(System.id).where(func.lower(System.name) == name.lower())
    if exclude is not None:
        stmt = stmt.where(System.id != exclude)
    return (await db.scalar(stmt)) is not None


async def _commit(db: AsyncSession) -> None:
    try:
        await db.commit()
    except IntegrityError as e:  # same name written concurrently
        await db.rollback()
        raise SystemNameTaken() from e


async def create_system(db: AsyncSession, data: SystemCreate) -> System:
    if await _name_taken(db, data.name):
        raise SystemNameTaken()
    system = System(**data.model_dump())
    db.add(system)
    await _commit(db)
    await db.refresh(system)
    return system


async def update_system(db: AsyncSession, system_id: uuid.UUID, data: SystemUpdate) -> System:
    system = await get_system(db, system_id)
    changes = data.model_dump(exclude_unset=True)
    for required in ("name", "kind"):  # can't be cleared, only changed
        if changes.get(required, ...) is None:
            changes.pop(required)
    if "name" in changes and await _name_taken(db, changes["name"], exclude=system.id):
        raise SystemNameTaken()
    for key, value in changes.items():
        setattr(system, key, value)
    await _commit(db)
    await db.refresh(system)
    return system


async def flows_using_system(db: AsyncSession, system_id: uuid.UUID) -> list[FlowRef]:
    """Flows whose mappings touch any field of this system's datasets.

    Flows and mappings don't exist yet (E3/E4), so nothing can reference a system and this
    returns no flows. The mapping story replaces the body with the real join; the delete
    contract (409 + flow list) is already in place and tested.
    """
    return []


async def delete_system(db: AsyncSession, system_id: uuid.UUID) -> None:
    system = await get_system(db, system_id)
    flows = await flows_using_system(db, system.id)
    if flows:
        raise SystemInUse(flows)
    await db.delete(system)
    await db.commit()
