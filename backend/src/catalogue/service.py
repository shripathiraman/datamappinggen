import re
import uuid
from collections.abc import Callable

from sqlalchemy import (
    ColumnElement,
    String,
    Uuid,
    case,
    func,
    literal,
    or_,
    select,
    union_all,
    update,
)
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.access.exceptions import ChooseProject
from src.access.models import SystemProject
from src.access.service import (
    current_access,
    editable,
    require_editor,
    seen_and_hidden,
    share,
    unlimited,
)
from src.audit import current_actor_id, load_audit_info
from src.catalogue.constants import (
    ARRAY_MARKER,
    BARE_SEGMENT,
    CASE_INSENSITIVE_KINDS,
    PATH_SEPARATOR,
    DatasetKind,
    SystemKind,
)
from src.catalogue.exceptions import (
    BLOCKER_LIMIT,
    DatasetHasCaseTwins,
    DatasetHasFields,
    DatasetInUse,
    DatasetNameTaken,
    DatasetNotFound,
    FieldCaseClash,
    FieldHasChildren,
    FieldInLookups,
    FieldInUse,
    FieldNotFound,
    FieldPathTaken,
    InvalidField,
    ParentFieldNotFound,
    SystemHasDatasets,
    SystemInUse,
    SystemNameTaken,
    SystemNotFound,
)
from src.catalogue.models import Dataset, Field, System
from src.catalogue.paths import PathError, Segment, parse_path
from src.catalogue.schemas import (
    CatalogueTreeResult,
    DatasetCreate,
    DatasetOut,
    DatasetUpdate,
    FieldCreate,
    FieldOut,
    FieldUpdate,
    FieldUsage,
    FlowRef,
    MappingRef,
    SearchHit,
    SearchResult,
    SystemCreate,
    SystemOut,
    SystemProjectRef,
    SystemUpdate,
    TreeDataset,
    TreeField,
    TreeSystem,
    Usage,
)


async def to_out(db: AsyncSession, systems: list[System]) -> list[SystemOut]:
    audits = await load_audit_info(db, systems)
    ids = [s.id for s in systems]
    can_edit = await editable(db, System, ids)
    projects = await projects_of_systems(db, ids)
    shared = await db.execute(
        select(SystemProject.system_id, func.count())
        .where(SystemProject.system_id.in_(ids))
        .group_by(SystemProject.system_id)
    )
    counts = {system_id: n for system_id, n in shared.all()}
    return [
        SystemOut(
            id=s.id,
            name=s.name,
            kind=SystemKind(s.kind),
            owner=s.owner,
            description=s.description,
            projects=projects[s.id],
            hidden_projects=counts.get(s.id, 0) - len(projects[s.id]),
            can_edit=s.id in can_edit,
            audit=audits[id(s)],
        )
        for s in systems
    ]


async def projects_of_systems(
    db: AsyncSession, system_ids: list[uuid.UUID]
) -> dict[uuid.UUID, list[SystemProjectRef]]:
    """US-903: the projects each system belongs to, of those that the user can see."""
    from src.projects.models import Project  # projects depend on the catalogue

    found: dict[uuid.UUID, list[SystemProjectRef]] = {i: [] for i in system_ids}
    rows = await db.execute(
        select(SystemProject.system_id, Project.id, Project.name)
        .join(Project, Project.id == SystemProject.project_id)
        .where(SystemProject.system_id.in_(system_ids))
        .order_by(func.lower(Project.name))
    )
    for system_id, project_id, name in rows.all():
        found[system_id].append(SystemProjectRef(id=project_id, name=name))
    return found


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


async def _commit(db: AsyncSession, *, renamed: ColumnElement[bool] | None = None) -> None:
    """``renamed``: the datasets whose own, system's or fields' names this commit changes. The
    reusable lookups that read them take the new names (US-1702)."""
    try:
        await _rewrite_lookups(db, renamed)
        await db.commit()
    except IntegrityError as e:  # same name written concurrently
        await db.rollback()
        raise SystemNameTaken() from e


async def _rewrite_lookups(db: AsyncSession, renamed: ColumnElement[bool] | None) -> None:
    from src.rules.service import rewrite_lookups  # rules depend on the catalogue

    if renamed is not None:
        with unlimited():  # lookups of hidden projects show the name too (US-903)
            await rewrite_lookups(db, renamed)


async def _lock_lookups(db: AsyncSession, where: ColumnElement[bool]) -> None:
    from src.rules.service import lock_lookups  # rules depend on the catalogue

    with unlimited():
        await lock_lookups(db, where)


async def create_system(db: AsyncSession, data: SystemCreate) -> System:
    if data.project_id:
        await require_editor(db, "project_id", data.project_id)
    elif not current_access.get().is_admin:
        raise ChooseProject()
    if await _name_taken(db, data.name):
        raise SystemNameTaken()
    system = System(id=uuid.uuid4(), **data.model_dump(exclude={"project_id"}))
    db.add(system)
    try:
        await db.flush()
    except IntegrityError as e:  # written concurrently, or a system that the user can't see
        await db.rollback()
        raise SystemNameTaken() from e
    if data.project_id:
        await share(db, data.project_id, [system.id])
    await db.commit()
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
    renamed = Dataset.system_id == system.id if "name" in changes else None
    if renamed is not None:
        await _lock_lookups(db, renamed)
    for key, value in changes.items():
        setattr(system, key, value)
    await _commit(db, renamed=renamed)
    await db.refresh(system)
    return system


async def _flows_with_nodes_on(db: AsyncSession, where: ColumnElement[bool]) -> list[FlowRef]:
    """Flows with at least one node on a dataset matching ``where`` (US-303)."""
    from src.projects.models import Flow, FlowNode, Project  # projects depends on catalogue

    rows = await db.execute(
        select(Flow.id, Flow.name, Project.id, Project.name)
        .join(Project, Project.id == Flow.project_id)
        .where(
            Flow.id.in_(
                select(FlowNode.flow_id)
                .join(Dataset, Dataset.id == FlowNode.dataset_id)
                .where(where)
            )
        )
        .order_by(func.lower(Project.name), func.lower(Flow.name))
        .limit(BLOCKER_LIMIT)
    )
    return [
        FlowRef(id=fid, name=fname, project_id=pid, project_name=pname)
        for fid, fname, pid, pname in rows.all()
    ]


async def flows_using_system(db: AsyncSession, system_id: uuid.UUID) -> list[FlowRef]:
    """Flows with a node on one of this system's datasets (US-303). That covers every flow
    whose mappings touch the system's fields too: a mapping only holds fields of its two
    nodes' datasets (US-401), and relinking a node deletes the mappings first."""
    return await _flows_with_nodes_on(db, Dataset.system_id == system_id)


async def delete_system(db: AsyncSession, system_id: uuid.UUID) -> None:
    system = await get_system(db, system_id)
    flows, hidden = await seen_and_hidden(lambda: flows_using_system(db, system_id))
    if flows or hidden:
        raise SystemInUse(flows, hidden)
    await _raise_if_system_has_datasets(db, system_id)
    await db.delete(system)
    try:
        await db.commit()
    except IntegrityError:  # a dataset was added meanwhile; the FK is RESTRICT
        await db.rollback()
        await _raise_if_system_has_datasets(db, system_id)
        raise


async def _raise_if_system_has_datasets(db: AsyncSession, system_id: uuid.UUID) -> None:
    where = Dataset.system_id == system_id
    count = await db.scalar(select(func.count()).select_from(Dataset).where(where)) or 0
    if count:
        first = await db.scalars(
            select(Dataset).where(where).order_by(func.lower(Dataset.name)).limit(BLOCKER_LIMIT)
        )
        raise SystemHasDatasets(count, list(first))


# --- Datasets (US-202) -------------------------------------------------------------------


async def datasets_to_out(db: AsyncSession, datasets: list[Dataset]) -> list[DatasetOut]:
    audits = await load_audit_info(db, datasets)
    can_edit = await editable(db, Dataset, [d.id for d in datasets])
    return [
        DatasetOut(
            id=d.id,
            system_id=d.system_id,
            name=d.name,
            kind=DatasetKind(d.kind),
            physical_name=d.physical_name,
            description=d.description,
            can_edit=d.id in can_edit,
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


async def _commit_dataset(db: AsyncSession, *, renamed: ColumnElement[bool] | None = None) -> None:
    try:
        await _rewrite_lookups(db, renamed)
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
    new_kind = changes.get("kind", dataset.kind)
    if new_kind in CASE_INSENSITIVE_KINDS and dataset.kind not in CASE_INSENSITIVE_KINDS:
        twins = await _case_twin_pairs(db, dataset.id)
        if twins:
            raise DatasetHasCaseTwins(twins)
    renamed = Dataset.id == dataset.id if "name" in changes else None
    if renamed is not None:
        await _lock_lookups(db, renamed)
    for key, value in changes.items():
        setattr(dataset, key, value)
    await _commit_dataset(db, renamed=renamed)
    await db.refresh(dataset)
    return dataset


async def flows_using_dataset(db: AsyncSession, dataset_id: uuid.UUID) -> list[FlowRef]:
    """Flows with a node on this dataset (US-303). The node's FK is RESTRICT, so deleting
    the dataset must be refused with this list rather than fail at commit."""
    return await _flows_with_nodes_on(db, Dataset.id == dataset_id)


async def delete_dataset(db: AsyncSession, dataset_id: uuid.UUID) -> None:
    dataset = await get_dataset(db, dataset_id)
    await _raise_if_dataset_in_use(db, dataset_id)
    await _raise_if_dataset_has_fields(db, dataset_id)
    await db.delete(dataset)
    try:
        await db.commit()
    except IntegrityError:  # a field or a flow node was added meanwhile; both FKs RESTRICT
        await db.rollback()
        await _raise_if_dataset_has_fields(db, dataset_id)
        await _raise_if_dataset_in_use(db, dataset_id)
        raise


async def _raise_if_dataset_in_use(db: AsyncSession, dataset_id: uuid.UUID) -> None:
    flows, hidden = await seen_and_hidden(lambda: flows_using_dataset(db, dataset_id))
    if flows or hidden:
        raise DatasetInUse(flows, hidden)


async def _raise_if_dataset_has_fields(db: AsyncSession, dataset_id: uuid.UUID) -> None:
    where = Field.dataset_id == dataset_id
    count = await db.scalar(select(func.count()).select_from(Field).where(where)) or 0
    if count:
        first = await db.scalars(
            select(Field).where(where).order_by(Field.path).limit(BLOCKER_LIMIT)
        )
        raise DatasetHasFields(count, list(first))


# --- Fields (US-203, ADR-0002) --------------------------------------------------------------


def path_segment(name: str, is_array: bool) -> str:
    """One path segment: bare when the name allows it, else quoted (ADR-0002 grammar).

    `Customer Name` becomes `"Customer Name"`, so a later path parser (US-204) never
    mistakes a dot or space inside a column name for structure.
    """
    if re.fullmatch(BARE_SEGMENT, name):
        seg = name
    else:
        seg = '"' + name.replace("\\", "\\\\").replace('"', '\\"') + '"'
    return seg + ARRAY_MARKER if is_array else seg


PATH_MAX = Field.__table__.c.path.type.length


def build_path(parent: Field | None, name: str, is_array: bool) -> str:
    seg = path_segment(name, is_array)
    return f"{parent.path}{PATH_SEPARATOR}{seg}" if parent else seg


def _path_bytes(path: str) -> int:
    return len(path.encode("utf-8"))


def _check_path_length(longest: int, whose: str = "The full path") -> None:
    """``longest`` is in UTF-8 bytes, not characters.

    The unique btree index on (dataset_id, path) can't hold a row over ~2.7 kB, and a
    2048-character path in a non-Latin script is up to 8 kB. Capping bytes keeps every
    path indexable; for plain ASCII names bytes and characters are the same.
    """
    if longest > PATH_MAX:
        raise InvalidField(
            f"{whose} is too long: {longest} bytes, limit {PATH_MAX}. "
            "Letters outside basic Latin (accents, Cyrillic, Chinese, emoji) count as 2 to 4 "
            "bytes each, so shorten the names or nest fewer levels."
        )


def _check_sizes(precision: int | None, scale: int | None) -> None:
    if precision is not None and scale is not None and scale > precision:
        raise InvalidField("Scale can't be larger than precision")


async def fields_to_out(db: AsyncSession, fields: list[Field]) -> list[FieldOut]:
    audits = await load_audit_info(db, fields)
    return [FieldOut.model_validate({**_columns(f), "audit": audits[id(f)]}) for f in fields]


def _columns(f: Field) -> dict:
    return {c: getattr(f, c) for c in FieldOut.model_fields if c != "audit"}


async def list_fields(db: AsyncSession, dataset_id: uuid.UUID) -> list[Field]:
    await get_dataset(db, dataset_id)  # 404 for an unknown dataset, not an empty list
    # Creation order first: a table's columns read in the order they were entered or imported.
    stmt = (
        select(Field).where(Field.dataset_id == dataset_id).order_by(Field.created_at, Field.path)
    )
    return list(await db.scalars(stmt))


async def get_field(db: AsyncSession, field_id: uuid.UUID) -> Field:
    field = await db.get(Field, field_id)
    if field is None:
        raise FieldNotFound()
    return field


async def _path_taken(
    db: AsyncSession, dataset_id: uuid.UUID, path: str, exclude: uuid.UUID | None = None
) -> bool:
    stmt = select(Field.id).where(Field.dataset_id == dataset_id, Field.path == path)
    if exclude is not None:
        stmt = stmt.where(Field.id != exclude)
    return (await db.scalar(stmt)) is not None


async def _commit_field(
    db: AsyncSession, path: str, *, renamed: ColumnElement[bool] | None = None
) -> None:
    try:
        await _rewrite_lookups(db, renamed)
        await db.commit()
    except IntegrityError as e:
        await _raise_for_integrity(db, e, path)


async def _raise_for_integrity(db: AsyncSession, e: IntegrityError, path: str) -> None:
    await db.rollback()
    orig = str(e.orig)
    if "field_dataset_path_key" in orig:  # same path written concurrently
        raise FieldPathTaken(path) from e
    if "field_dataset_id_fkey" in orig:  # dataset deleted meanwhile
        raise DatasetNotFound() from e
    if "field_parent_field_id_fkey" in orig:  # parent deleted meanwhile
        raise ParentFieldNotFound() from e
    raise e


async def _case_twin(
    db: AsyncSession, dataset_id: uuid.UUID, path: str, exclude: uuid.UUID | None = None
) -> str | None:
    """An existing path that equals ``path`` ignoring case but not exactly, if any."""
    stmt = select(Field.path).where(
        Field.dataset_id == dataset_id,
        # Lowercase both sides in SQL so Python's and Postgres's case rules can't disagree.
        func.lower(Field.path) == func.lower(literal(path, String)),
        Field.path != path,
    )
    if exclude is not None:
        stmt = stmt.where(Field.id != exclude)
    return await db.scalar(stmt.limit(1))


async def _check_case(
    db: AsyncSession, dataset: Dataset, path: str, exclude: uuid.UUID | None = None
) -> None:
    if dataset.kind in CASE_INSENSITIVE_KINDS:
        twin = await _case_twin(db, dataset.id, path, exclude)
        if twin is not None:
            raise FieldCaseClash(path, twin)


async def _case_twin_pairs(db: AsyncSession, dataset_id: uuid.UUID) -> list[tuple[str, str]]:
    a, b = Field.__table__.alias("a"), Field.__table__.alias("b")
    rows = await db.execute(
        select(a.c.path, b.c.path)
        .where(
            a.c.dataset_id == dataset_id,
            b.c.dataset_id == dataset_id,
            func.lower(a.c.path) == func.lower(b.c.path),
            a.c.path < b.c.path,
        )
        .order_by(a.c.path)
        .limit(BLOCKER_LIMIT)
    )
    return [(x, y) for x, y in rows.all()]


async def _field_at(db: AsyncSession, dataset_id: uuid.UUID, path: str) -> Field | None:
    return await db.scalar(select(Field).where(Field.dataset_id == dataset_id, Field.path == path))


async def _check_array_twin(
    db: AsyncSession,
    dataset_id: uuid.UUID,
    parent: Field | None,
    name: str,
    is_array: bool,
    exclude: uuid.UUID | None = None,
) -> None:
    """`order.items` and `order.items[]` are different paths, but a JSON key is either a list
    or not. Allowing both would split the tree into two branches, so refuse it."""
    path = build_path(parent, name, is_array)
    twin_path = build_path(parent, name, not is_array)
    twin = await _field_at(db, dataset_id, twin_path)
    if twin is not None and twin.id != exclude:
        raise InvalidField(
            f"{twin_path} already exists, so {path} would start a second branch. "
            f"Use {twin_path}, or change that field's array flag."
        )


async def _ensure_ancestors(
    db: AsyncSession, dataset: Dataset, segments: list[Segment]
) -> Field | None:
    """Find or create every ancestor in ``segments`` (US-204 AC1); return the last one.

    New ancestors are plain containers (`object`; `[]` marks an array of them). They are
    flushed, not committed, so the caller's commit saves the whole chain or none of it.
    """
    parent: Field | None = None
    for seg in segments:
        path = build_path(parent, seg.name, seg.is_array)
        found = await _field_at(db, dataset.id, path)
        if found is None:
            await _check_array_twin(db, dataset.id, parent, seg.name, seg.is_array)
            await _check_case(db, dataset, path)
            found = Field(
                dataset_id=dataset.id,
                parent_field_id=parent.id if parent else None,
                name=seg.name,
                path=path,
                is_array=seg.is_array,
                data_type="object",
            )
            db.add(found)
            await db.flush()
        parent = found
    return parent


async def create_field(db: AsyncSession, dataset_id: uuid.UUID, data: FieldCreate) -> Field:
    dataset = await get_dataset(db, dataset_id)
    _check_sizes(data.precision, data.scale)
    values = data.model_dump(exclude={"path", "parent_field_id"})
    if data.path is not None:
        try:
            *ancestors, leaf = parse_path(data.path)
        except PathError as e:
            raise InvalidField(str(e)) from e
        values.update(name=leaf.name, is_array=leaf.is_array)
        # Canonical form: `"sku"` is stored as `sku`, `"a b"` stays quoted.
        path = PATH_SEPARATOR.join(path_segment(s.name, s.is_array) for s in [*ancestors, leaf])
        _check_path_length(_path_bytes(path))  # ancestors' paths are prefixes, so shorter
        if await _path_taken(db, dataset_id, path):
            raise FieldPathTaken(path)
        await _check_case(db, dataset, path)
        try:
            parent = await _ensure_ancestors(db, dataset, ancestors)
            await _check_array_twin(db, dataset_id, parent, leaf.name, leaf.is_array)
        except IntegrityError as e:  # e.g. an ancestor or the dataset changed meanwhile
            await _raise_for_integrity(db, e, path)
            raise
    else:
        parent = None
        if data.parent_field_id is not None:
            parent = await db.get(Field, data.parent_field_id)
            if parent is None or parent.dataset_id != dataset_id:
                raise ParentFieldNotFound()
        path = build_path(parent, data.name or "", data.is_array)
        _check_path_length(_path_bytes(path))
        if await _path_taken(db, dataset_id, path):
            raise FieldPathTaken(path)
        await _check_array_twin(db, dataset_id, parent, data.name or "", data.is_array)
        await _check_case(db, dataset, path)
    field = Field(
        dataset_id=dataset_id,
        parent_field_id=parent.id if parent else None,
        path=path,
        **values,
    )
    db.add(field)
    await _commit_field(db, path)
    await db.refresh(field)
    return field


async def update_field(db: AsyncSession, field_id: uuid.UUID, data: FieldUpdate) -> Field:
    field = await get_field(db, field_id)
    changes = data.model_dump(exclude_unset=True)
    for required in ("name", "is_array", "data_type", "nullable", "is_key", "sensitive"):
        if changes.get(required, ...) is None:  # can't be cleared, only changed
            changes.pop(required)

    _check_sizes(changes.get("precision", field.precision), changes.get("scale", field.scale))
    old_path = field.path
    parent = await db.get(Field, field.parent_field_id) if field.parent_field_id else None
    new_path = build_path(
        parent, changes.get("name", field.name), changes.get("is_array", field.is_array)
    )
    renamed = Dataset.id == field.dataset_id if new_path != old_path else None
    if renamed is not None:
        await _lock_lookups(db, renamed)
        descendants = (
            Field.dataset_id == field.dataset_id,
            Field.path.startswith(old_path + PATH_SEPARATOR, autoescape=True),
        )
        longest = await db.scalar(
            select(func.max(func.octet_length(Field.path))).where(*descendants)
        )
        new_bytes, old_bytes = _path_bytes(new_path), _path_bytes(old_path)
        _check_path_length(new_bytes)
        # Paths stored before the cap counted bytes may already be over it; a rename that
        # doesn't lengthen them stays allowed so they can be shortened step by step.
        if longest and new_bytes > old_bytes:
            _check_path_length(
                longest + new_bytes - old_bytes, "The full path of a nested field under it"
            )
        if await _path_taken(db, field.dataset_id, new_path, exclude=field.id):
            raise FieldPathTaken(new_path)
        await _check_array_twin(
            db,
            field.dataset_id,
            parent,
            changes.get("name", field.name),
            changes.get("is_array", field.is_array),
            exclude=field.id,
        )
        # Descendants move with the field, so the field's own path is the only new prefix.
        await _check_case(db, await get_dataset(db, field.dataset_id), new_path, field.id)
        # ADR-0002: a rename rewrites every descendant's path in the same transaction.
        # A Core update skips the audit flush hook, so stamp the rows here.
        await db.execute(
            update(Field)
            .where(*descendants)
            .values(
                path=literal(new_path, String) + func.substr(Field.path, len(old_path) + 1),
                updated_at=func.now(),
                updated_by_id=current_actor_id.get(),
            )
            .execution_options(synchronize_session=False)
        )
        field.path = new_path
    for key, value in changes.items():
        setattr(field, key, value)
    await _commit_field(db, new_path, renamed=renamed)
    await db.refresh(field)
    return field


async def mappings_using_field(db: AsyncSession, field_id: uuid.UUID) -> list[MappingRef]:
    """Mappings that read or write this field (FR-7 delete guard)."""
    from src.mappings import queries  # mappings depend on the catalogue

    return await queries.mappings_using_field(db, field_id)


async def usages_for_fields(db: AsyncSession, field_ids: list[uuid.UUID]) -> list[FieldUsage]:
    """Every mapping that reads or writes any of these fields (US-205). Both "Used in" views
    go through here."""
    from src.mappings import queries

    return await queries.usages_for_fields(db, field_ids)


def _usage_order(u: FieldUsage) -> tuple[str, ...]:
    return (
        u.flow.project_name.lower(),
        u.flow.name.lower(),
        u.source_node.name.lower(),
        u.target_node.name.lower(),
        u.field_path,
        u.side,
        str(u.flow.id),  # stable ties: same-named flows, both sides of one mapping
        str(u.mapping_id),
    )


async def field_and_descendant_ids(
    db: AsyncSession, dataset_id: uuid.UUID, path: str, field_id: uuid.UUID
) -> list[uuid.UUID]:
    """US-705: return ``field_id`` plus all nested descendant field IDs in the same dataset."""
    desc_ids = list(
        await db.scalars(
            select(Field.id).where(
                Field.dataset_id == dataset_id,
                Field.path.startswith(path + PATH_SEPARATOR, autoescape=True),
            )
        )
    )
    return [field_id, *desc_ids]


async def _usage(db: AsyncSession, field_ids: list[uuid.UUID]) -> Usage:
    seen = await usages_for_fields(db, field_ids)
    with unlimited():
        every = await usages_for_fields(db, field_ids)

    def hidden(id_of: Callable[[FieldUsage], uuid.UUID]) -> int:
        return len({id_of(u) for u in every} - {id_of(u) for u in seen})

    return Usage(
        usages=sorted(seen, key=_usage_order),
        hidden_mappings=hidden(lambda u: u.mapping_id),
        hidden_flows=hidden(lambda u: u.flow.id),
    )


async def field_usage(db: AsyncSession, field_id: uuid.UUID) -> Usage:
    field = await get_field(db, field_id)
    ids = await field_and_descendant_ids(db, field.dataset_id, field.path, field.id)
    return await _usage(db, ids)


async def dataset_usage(db: AsyncSession, dataset_id: uuid.UUID) -> Usage:
    """US-205 AC2: the dataset's "Used in" is the union over all its fields, nested ones too."""
    dataset = await get_dataset(db, dataset_id)
    ids = list(await db.scalars(select(Field.id).where(Field.dataset_id == dataset.id)))
    return await _usage(db, ids)


async def _raise_if_field_has_children(db: AsyncSession, field_id: uuid.UUID) -> None:
    where = Field.parent_field_id == field_id
    count = await db.scalar(select(func.count()).select_from(Field).where(where)) or 0
    if count:
        first = await db.scalars(
            select(Field).where(where).order_by(Field.path).limit(BLOCKER_LIMIT)
        )
        raise FieldHasChildren(count, list(first))


async def _raise_if_field_in_mappings(db: AsyncSession, field_id: uuid.UUID) -> None:
    mappings, hidden = await seen_and_hidden(lambda: mappings_using_field(db, field_id))
    if mappings or hidden:
        raise FieldInUse(mappings, hidden)


async def _raise_if_field_in_lookups(db: AsyncSession, field_id: uuid.UUID) -> None:
    from src.rules.service import lookups_reading  # rules depend on the catalogue

    lookups, hidden = await seen_and_hidden(lambda: lookups_reading(db, field_id))
    if lookups or hidden:
        raise FieldInLookups(lookups, hidden)


async def delete_field(db: AsyncSession, field_id: uuid.UUID) -> None:
    field = await get_field(db, field_id)
    await _raise_if_field_in_mappings(db, field_id)
    await _raise_if_field_in_lookups(db, field_id)
    await _raise_if_field_has_children(db, field_id)
    await db.delete(field)
    try:
        await db.commit()
    except IntegrityError:  # a nested field, mapping or lookup was added meanwhile: RESTRICT
        await db.rollback()
        await _raise_if_field_in_mappings(db, field_id)
        await _raise_if_field_in_lookups(db, field_id)
        await _raise_if_field_has_children(db, field_id)
        raise


# --- US-206 browse and filter ---------------------------------------------------------------

SEARCH_LIMIT_MAX = 500
_ENTITY_ORDER = {"system": 0, "dataset": 1, "field": 2}


def _escape_like(text: str) -> str:
    """Escape LIKE wildcards so the user's ``%`` and ``_`` match themselves."""
    return text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _contains(text: str) -> str:
    return f"%{_escape_like(text)}%"


def _any_contains(pattern: str, *columns):
    return or_(*(c.ilike(pattern, escape="\\") for c in columns))


def _rank(name_col, q: str | None):
    """Exact name first, then names starting with the text, then names containing it, then
    matches on path or description only."""
    if not q:
        return literal(0)
    lq = q.lower()
    starts = _escape_like(lq) + "%"
    lname = func.lower(name_col)
    return case(
        (lname == lq, 0),
        (lname.like(starts, escape="\\"), 1),
        (lname.like(_contains(lq), escape="\\"), 2),
        else_=3,
    )


async def search_catalogue(
    db: AsyncSession,
    *,
    q: str | None,
    entities: set[str],
    system_kinds: set[SystemKind],
    dataset_kinds: set[DatasetKind],
    data_type: str | None,
    limit: int,
    offset: int = 0,
    sensitive_only: bool = False,
    project_id: uuid.UUID | None = None,
) -> SearchResult:
    """US-206: systems, datasets and fields whose name, path or description contain ``q``.

    Kind filters narrow every level below them: a dataset-kind filter drops systems, a data
    type filter (or "sensitive only", US-2201) keeps fields only. Trigram indexes keep
    ``contains`` fast on large catalogues.
    """
    q = (q or "").strip() or None
    data_type = (data_type or "").strip() or None
    pattern = _contains(q) if q else None
    null_uuid = literal(None, type_=Uuid)
    null_text = literal(None, type_=String)
    parts = []

    fields_only = bool(data_type) or sensitive_only
    want_systems = "system" in entities and not dataset_kinds and not fields_only
    want_datasets = "dataset" in entities and not fields_only
    if want_systems:
        s = select(
            literal("system").label("entity"),
            System.id.label("id"),
            System.name.label("name"),
            System.id.label("system_id"),
            System.name.label("system_name"),
            System.kind.label("system_kind"),
            null_uuid.label("dataset_id"),
            null_text.label("dataset_name"),
            null_text.label("dataset_kind"),
            null_text.label("path"),
            null_text.label("data_type"),
            System.description.label("description"),
            null_text.label("business_name"),
            literal(False).label("sensitive"),
            _rank(System.name, q).label("rank"),
        )
        if pattern:
            s = s.where(_any_contains(pattern, System.name, System.description))
        if system_kinds:
            s = s.where(System.kind.in_(system_kinds))
        parts.append(s)

    if want_datasets:
        d = select(
            literal("dataset").label("entity"),
            Dataset.id.label("id"),
            Dataset.name.label("name"),
            System.id.label("system_id"),
            System.name.label("system_name"),
            System.kind.label("system_kind"),
            Dataset.id.label("dataset_id"),
            Dataset.name.label("dataset_name"),
            Dataset.kind.label("dataset_kind"),
            null_text.label("path"),
            null_text.label("data_type"),
            Dataset.description.label("description"),
            null_text.label("business_name"),
            literal(False).label("sensitive"),
            _rank(Dataset.name, q).label("rank"),
        ).join(System, System.id == Dataset.system_id)
        if pattern:
            d = d.where(
                _any_contains(pattern, Dataset.name, Dataset.physical_name, Dataset.description)
            )
        if system_kinds:
            d = d.where(System.kind.in_(system_kinds))
        if dataset_kinds:
            d = d.where(Dataset.kind.in_(dataset_kinds))
        parts.append(d)

    if "field" in entities:
        f = (
            select(
                literal("field").label("entity"),
                Field.id.label("id"),
                Field.name.label("name"),
                System.id.label("system_id"),
                System.name.label("system_name"),
                System.kind.label("system_kind"),
                Dataset.id.label("dataset_id"),
                Dataset.name.label("dataset_name"),
                Dataset.kind.label("dataset_kind"),
                Field.path.label("path"),
                Field.data_type.label("data_type"),
                Field.description.label("description"),
                Field.business_name.label("business_name"),
                Field.sensitive.label("sensitive"),
                _rank(Field.name, q).label("rank"),
            )
            .join(Dataset, Dataset.id == Field.dataset_id)
            .join(System, System.id == Dataset.system_id)
        )
        if pattern:
            # The name too: a quoted segment escapes " and \ in the path, so `a"b` is only
            # found verbatim in the name.
            f = f.where(
                _any_contains(
                    pattern, Field.name, Field.path, Field.description, Field.business_name
                )
            )
        if system_kinds:
            f = f.where(System.kind.in_(system_kinds))
        if dataset_kinds:
            f = f.where(Dataset.kind.in_(dataset_kinds))
        if data_type:
            # Prefix, so "varchar" finds VARCHAR(255) and VARCHAR(40).
            prefix = _escape_like(data_type.lower()) + "%"
            f = f.where(func.lower(Field.data_type).like(prefix, escape="\\"))
        if sensitive_only:
            f = f.where(Field.sensitive)
        parts.append(f)

    if project_id:
        from src.projects.models import Project

        # Through Project, so that a project the user can't see matches nothing.
        shared = (
            select(SystemProject.system_id)
            .join(Project, Project.id == SystemProject.project_id)
            .where(Project.id == project_id)
        )
        parts = [p.where(System.id.in_(shared)) for p in parts]
    if not parts:
        return SearchResult(hits=[], truncated=False)

    u = union_all(*parts).subquery()
    entity_order = case(
        *((u.c.entity == e, n) for e, n in _ENTITY_ORDER.items()), else_=len(_ENTITY_ORDER)
    )
    stmt = (
        select(u)
        .order_by(
            u.c.rank,
            entity_order,
            func.lower(u.c.system_name),
            func.lower(u.c.dataset_name).nulls_first(),
            u.c.path,
            u.c.id,
        )
        .offset(offset)
        .limit(limit + 1)
    )
    rows = (await db.execute(stmt)).mappings().all()
    hits = [
        SearchHit.model_validate({k: v for k, v in r.items() if k != "rank"}) for r in rows[:limit]
    ]
    return SearchResult(hits=hits, truncated=len(rows) > limit)


async def field_data_types(db: AsyncSession) -> list[str]:
    """The data types already in the catalogue, for the filter's suggestion list."""
    types = select(Field.data_type).distinct().subquery()
    rows = await db.scalars(
        select(types.c.data_type)
        .order_by(func.lower(types.c.data_type), types.c.data_type)
        .limit(SEARCH_LIMIT_MAX)
    )
    return list(rows)


def _text_matches(q_lower: str, *values: str | None) -> bool:
    return any(v is not None and q_lower in v.lower() for v in values)


async def get_catalogue_tree(
    db: AsyncSession,
    *,
    q: str | None,
    entities: set[str],
    system_kinds: set[SystemKind],
    dataset_kinds: set[DatasetKind],
    data_type: str | None,
    sensitive_only: bool = False,
) -> CatalogueTreeResult:
    """US-207: return the System -> Dataset -> Field hierarchy, pruned to matching branches."""
    q = (q or "").strip() or None
    data_type = (data_type or "").strip() or None
    all_entities = {"system", "dataset", "field"}
    filtered = bool(
        q
        or system_kinds
        or dataset_kinds
        or data_type
        or sensitive_only
        or (entities and entities != all_entities)
    )

    sys_stmt = select(System).order_by(func.lower(System.name), System.id)
    if system_kinds:
        sys_stmt = sys_stmt.where(System.kind.in_(system_kinds))
    systems = list(await db.scalars(sys_stmt))
    if not systems:
        return CatalogueTreeResult(systems=[], filtered=filtered)

    sys_ids = [s.id for s in systems]
    ds_stmt = (
        select(Dataset)
        .where(Dataset.system_id.in_(sys_ids))
        .order_by(func.lower(Dataset.name), Dataset.id)
    )
    if dataset_kinds:
        ds_stmt = ds_stmt.where(Dataset.kind.in_(dataset_kinds))
    datasets = list(await db.scalars(ds_stmt))

    ds_by_sys: dict[uuid.UUID, list[Dataset]] = {}
    for d in datasets:
        ds_by_sys.setdefault(d.system_id, []).append(d)

    fields_by_ds: dict[uuid.UUID, list[Field]] = {}
    if datasets:
        ds_ids = [d.id for d in datasets]
        fields = list(
            await db.scalars(
                select(Field)
                .where(Field.dataset_id.in_(ds_ids))
                .order_by(Field.created_at, Field.path)
            )
        )
        for f in fields:
            fields_by_ds.setdefault(f.dataset_id, []).append(f)

    fields_only = bool(data_type) or sensitive_only
    want_systems = "system" in entities and not dataset_kinds and not fields_only
    want_datasets = "dataset" in entities and not fields_only
    want_fields = "field" in entities
    q_lower = q.lower() if q else None
    dt_lower = data_type.lower() if data_type else None

    tree_systems: list[TreeSystem] = []
    for sys_row in systems:
        sys_datasets = ds_by_sys.get(sys_row.id, [])
        true_ds_count = len(sys_datasets)
        true_sys_field_count = sum(len(fields_by_ds.get(d.id, [])) for d in sys_datasets)
        sys_matched = (
            filtered
            and want_systems
            and (not q_lower or _text_matches(q_lower, sys_row.name, sys_row.description))
        )
        tree_datasets: list[TreeDataset] = []
        for ds_row in sys_datasets:
            ds_fields = fields_by_ds.get(ds_row.id, [])
            true_ds_field_count = len(ds_fields)
            if not filtered:
                tree_fields = [
                    TreeField(
                        id=f.id,
                        dataset_id=f.dataset_id,
                        parent_field_id=f.parent_field_id,
                        name=f.name,
                        path=f.path,
                        is_array=f.is_array,
                        data_type=f.data_type,
                        length=f.length,
                        precision=f.precision,
                        scale=f.scale,
                        nullable=f.nullable,
                        is_key=f.is_key,
                        sensitive=f.sensitive,
                        business_name=f.business_name,
                        description=f.description,
                        example=f.example,
                        missing_in_source=f.missing_in_source,
                        matched=False,
                    )
                    for f in ds_fields
                ]
                tree_datasets.append(
                    TreeDataset(
                        id=ds_row.id,
                        system_id=ds_row.system_id,
                        name=ds_row.name,
                        kind=ds_row.kind,
                        physical_name=ds_row.physical_name,
                        description=ds_row.description,
                        matched=False,
                        field_count=true_ds_field_count,
                        fields=tree_fields,
                    )
                )
                continue

            ds_matched = want_datasets and (
                not q_lower
                or _text_matches(q_lower, ds_row.name, ds_row.physical_name, ds_row.description)
            )
            matched_field_ids: set[uuid.UUID] = set()
            if want_fields:
                for f in ds_fields:
                    if dt_lower and not f.data_type.lower().startswith(dt_lower):
                        continue
                    if sensitive_only and not f.sensitive:
                        continue
                    if q_lower and not _text_matches(
                        q_lower, f.name, f.path, f.description, f.business_name
                    ):
                        continue
                    matched_field_ids.add(f.id)

            included_field_ids = set(matched_field_ids)
            if matched_field_ids:
                by_id = {f.id: f for f in ds_fields}
                for fid in matched_field_ids:
                    cur = by_id.get(fid)
                    while (
                        cur
                        and cur.parent_field_id
                        and cur.parent_field_id not in included_field_ids
                    ):
                        included_field_ids.add(cur.parent_field_id)
                        cur = by_id.get(cur.parent_field_id)

            if not ds_matched and not included_field_ids:
                continue

            tree_fields = [
                TreeField(
                    id=f.id,
                    dataset_id=f.dataset_id,
                    parent_field_id=f.parent_field_id,
                    name=f.name,
                    path=f.path,
                    is_array=f.is_array,
                    data_type=f.data_type,
                    length=f.length,
                    precision=f.precision,
                    scale=f.scale,
                    nullable=f.nullable,
                    is_key=f.is_key,
                    sensitive=f.sensitive,
                    business_name=f.business_name,
                    description=f.description,
                    example=f.example,
                    missing_in_source=f.missing_in_source,
                    matched=(f.id in matched_field_ids),
                )
                for f in ds_fields
                if f.id in included_field_ids
            ]
            tree_datasets.append(
                TreeDataset(
                    id=ds_row.id,
                    system_id=ds_row.system_id,
                    name=ds_row.name,
                    kind=ds_row.kind,
                    physical_name=ds_row.physical_name,
                    description=ds_row.description,
                    matched=ds_matched,
                    field_count=true_ds_field_count,
                    fields=tree_fields,
                )
            )

        if not filtered or sys_matched or tree_datasets:
            tree_systems.append(
                TreeSystem(
                    id=sys_row.id,
                    name=sys_row.name,
                    kind=sys_row.kind,
                    owner=sys_row.owner,
                    description=sys_row.description,
                    matched=sys_matched,
                    dataset_count=true_ds_count,
                    field_count=true_sys_field_count,
                    datasets=tree_datasets,
                )
            )

    return CatalogueTreeResult(systems=tree_systems, filtered=filtered)
