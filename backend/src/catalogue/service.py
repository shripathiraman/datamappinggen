import uuid

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import load_audit_info
from src.catalogue.constants import DatasetKind, SystemKind
from src.catalogue.exceptions import (
    DatasetInUse,
    DatasetNameTaken,
    DatasetNotFound,
    SystemHasDatasets,
    SystemInUse,
    SystemNameTaken,
    SystemNotFound,
)
from src.catalogue.models import Dataset, System
from src.catalogue.schemas import (
    DatasetCreate,
    DatasetOut,
    DatasetUpdate,
    FlowRef,
    SystemCreate,
    SystemOut,
    SystemUpdate,
)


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
    datasets = list(
        await db.scalars(
            select(Dataset).where(Dataset.system_id == system.id).order_by(func.lower(Dataset.name))
        )
    )
    if datasets:
        raise SystemHasDatasets(datasets)
    await db.delete(system)
    await db.commit()


# --- Datasets (US-202) -------------------------------------------------------------------


async def datasets_to_out(db: AsyncSession, datasets: list[Dataset]) -> list[DatasetOut]:
    audits = await load_audit_info(db, datasets)
    return [
        DatasetOut(
            id=d.id,
            system_id=d.system_id,
            name=d.name,
            kind=DatasetKind(d.kind),
            physical_name=d.physical_name,
            description=d.description,
            audit=audits[id(d)],
        )
        for d in datasets
    ]


async def list_datasets(db: AsyncSession, system_id: uuid.UUID) -> list[Dataset]:
    await get_system(db, system_id)  # 404 for an unknown system, not an empty list
    stmt = select(Dataset).where(Dataset.system_id == system_id).order_by(func.lower(Dataset.name))
    return list(await db.scalars(stmt))


async def get_dataset(db: AsyncSession, dataset_id: uuid.UUID) -> Dataset:
    dataset = await db.get(Dataset, dataset_id)
    if dataset is None:
        raise DatasetNotFound()
    return dataset


async def _dataset_name_taken(
    db: AsyncSession, system_id: uuid.UUID, name: str, exclude: uuid.UUID | None = None
) -> bool:
    stmt = select(Dataset.id).where(
        Dataset.system_id == system_id, func.lower(Dataset.name) == name.lower()
    )
    if exclude is not None:
        stmt = stmt.where(Dataset.id != exclude)
    return (await db.scalar(stmt)) is not None


async def _commit_dataset(db: AsyncSession) -> None:
    try:
        await db.commit()
    except IntegrityError as e:
        await db.rollback()
        if "dataset_system_name_lower_key" in str(e.orig):  # same name written concurrently
            raise DatasetNameTaken() from e
        if "dataset_system_id_fkey" in str(e.orig):  # system deleted meanwhile
            raise SystemNotFound() from e
        raise


async def create_dataset(db: AsyncSession, system_id: uuid.UUID, data: DatasetCreate) -> Dataset:
    await get_system(db, system_id)
    if await _dataset_name_taken(db, system_id, data.name):
        raise DatasetNameTaken()
    dataset = Dataset(system_id=system_id, **data.model_dump())
    db.add(dataset)
    await _commit_dataset(db)
    await db.refresh(dataset)
    return dataset


async def update_dataset(db: AsyncSession, dataset_id: uuid.UUID, data: DatasetUpdate) -> Dataset:
    dataset = await get_dataset(db, dataset_id)
    changes = data.model_dump(exclude_unset=True)
    for required in ("name", "kind"):  # can't be cleared, only changed
        if changes.get(required, ...) is None:
            changes.pop(required)
    if "name" in changes and await _dataset_name_taken(
        db, dataset.system_id, changes["name"], exclude=dataset.id
    ):
        raise DatasetNameTaken()
    for key, value in changes.items():
        setattr(dataset, key, value)
    await _commit_dataset(db)
    await db.refresh(dataset)
    return dataset


async def flows_using_dataset(db: AsyncSession, dataset_id: uuid.UUID) -> list[FlowRef]:
    """Flows with a node on this dataset or a mapping on its fields.

    Same placeholder as ``flows_using_system``: flows don't exist yet (E3/E4). The flow and
    mapping stories replace this body with the real join.
    """
    return []


async def delete_dataset(db: AsyncSession, dataset_id: uuid.UUID) -> None:
    dataset = await get_dataset(db, dataset_id)
    flows = await flows_using_dataset(db, dataset.id)
    if flows:
        raise DatasetInUse(flows)
    await db.delete(dataset)
    await db.commit()
