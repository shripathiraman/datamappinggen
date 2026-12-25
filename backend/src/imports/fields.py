"""US-502: import catalogue fields from an Excel or CSV file laid out like templates.FIELDS.

One engine serves both preview and import: it checks every row, writes the valid ones into
the session, and the caller either commits (import) or rolls back (preview). So the preview
shows exactly what the import will do, as long as nobody changes the catalogue in between.

Each row is checked in full before anything for it is written, so a bad row never leaves a
half-created system, dataset or parent field behind.

Rules per row:
- system and dataset are matched ignoring case. A missing one is created only when the
  caller ticks "create missing", and then its kind column is required.
- the path is parsed with the US-204 grammar and stored in canonical form; missing parents
  are created as "object" fields, as when typing a full path by hand.
- a path that already exists in the dataset updates that field. A column the file leaves out
  keeps the stored value; an empty cell in a column that is present clears it (or, for
  nullable/is_key/sensitive, sets the template's default).
- the same field twice in one file is an error on the second row.
"""

import unicodedata
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Literal

from sqlalchemy import String, func, literal, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.access.service import current_access, editable, require_editor, share, unlimited
from src.catalogue.constants import (
    CASE_INSENSITIVE_KINDS,
    PATH_SEPARATOR,
    DatasetKind,
    SystemKind,
)
from src.catalogue.models import Dataset, Field, System
from src.catalogue.paths import PathError, Segment, parse_path
from src.catalogue.service import PATH_MAX, path_segment
from src.imports.exceptions import ImportFileInvalid
from src.imports.reader import OnRow, Row, Table, report_row
from src.imports.templates import ERROR_COLUMN, FIELDS, Template

RowStatus = Literal["new", "update", "unchanged", "error"]

COLUMNS = [c.name for c in FIELDS.columns]
REQUIRED = [c.name for c in FIELDS.columns if c.required]
SIZE_MAX = 1_000_000_000
_TRUE = {"yes", "y", "true", "1"}
_FALSE = {"no", "n", "false", "0"}
# Columns copied onto the field, in the order they are compared for "unchanged".
_FIELD_COLUMNS = (
    "data_type",
    "length",
    "precision",
    "scale",
    "nullable",
    "is_key",
    "sensitive",
    "business_name",
    "description",
    "example",
    "allowed_values",
)
_DEFAULTS = {"nullable": True, "is_key": False, "sensitive": False}
_TEXT_MAX = {
    "system": 128,
    "dataset": 128,
    "data_type": 64,
    "business_name": 256,
    "description": 4000,
    "example": 1000,
    "allowed_values": 4000,
}


@dataclass
class RowResult:
    row: int
    system: str
    dataset: str
    path: str
    status: RowStatus
    messages: list[str] = field(default_factory=list)
    creates_system: bool = False
    creates_dataset: bool = False
    # Parent fields this row creates because the path names them and they don't exist yet.
    creates_parents: list[str] = field(default_factory=list)


@dataclass
class ImportOutcome:
    rows: list[RowResult]
    systems_created: list[str]
    datasets_created: list[str]


class RowError(Exception):
    """One row can't be imported; the message is fit to show the user."""


def check_header(table: Table, template: Template = FIELDS) -> None:
    """The header must use the template's column names, each once, with the required ones.
    An ``error`` column is allowed and ignored: the error report (US-504) adds it, and people
    fix the rows in that file and upload it again. So are the template's export-only columns,
    so an export imports back as it is."""
    columns = [c.name for c in template.columns]
    required = [c.name for c in template.columns if c.required]
    seen: set[str] = set()
    dupes = sorted({h for h in table.header if h and (h in seen or seen.add(h))})
    if dupes:
        raise ImportFileInvalid(f"The header names these columns twice: {', '.join(dupes)}.")
    ignored = {ERROR_COLUMN, *template.export_only}
    unknown = [h for h in table.header if h not in columns and h not in ignored]
    if unknown:
        shown = ", ".join(f'"{h}"' if h else "(empty)" for h in unknown)
        raise ImportFileInvalid(
            f"Unknown columns in the header: {shown}. "
            f"Use the template's column names: {', '.join(columns)}."
        )
    missing = [c for c in required if c not in table.header]
    if missing:
        raise ImportFileInvalid(f"The header is missing required columns: {', '.join(missing)}.")


def flag(value: str, column: str) -> bool:
    v = value.lower()
    if v in _TRUE:
        return True
    if v in _FALSE:
        return False
    raise RowError(f'{column} must be yes or no, not "{value}"')


def _size(value: str, column: str) -> int:
    if not value.isascii() or not value.isdigit():
        raise RowError(f'{column} must be a whole number, not "{value}"')
    n = int(value)
    if n > SIZE_MAX:
        raise RowError(f"{column} is larger than {SIZE_MAX:,}")
    return n


def _kind[K: (SystemKind, DatasetKind)](value: str, enum: type[K], column: str) -> K | None:
    if not value:
        return None
    try:
        return enum(value.lower())
    except ValueError:
        allowed = ", ".join(k.value for k in enum)
        raise RowError(f'{column} "{value}" isn\'t one of: {allowed}') from None


def no_control_chars(value: str, column: str) -> None:
    # Same test as the catalogue forms: control chars and Unicode line/paragraph separators.
    if any(unicodedata.category(c) in ("Cc", "Zl", "Zp") for c in value):
        raise RowError(f"{column} has a line break, tab or control character")


@dataclass
class _Parsed:
    system: str
    dataset: str
    segments: list[Segment]
    path: str
    # Raw cells: a kind is only read (and checked) when the row creates a system or dataset.
    system_kind: str
    dataset_kind: str
    values: dict[str, object]  # only the field columns the file has


def _parse_row(header: list[str], line: Row) -> tuple[dict[str, str], _Parsed | list[str]]:
    """Check one row's cells on their own (no database). Returns the raw cells and either
    the parsed row or every problem found, so people can fix them all in one go."""
    cells = line.cells
    extra = cells[len(header) :]
    raw = {h: (cells[i].strip() if i < len(cells) else "") for i, h in enumerate(header)}
    errors: list[str] = []
    if any(c.strip() for c in extra):
        errors.append("The row has more cells than the header; check for a stray comma")

    def attempt(fn, *args):
        try:
            return fn(*args)
        except RowError as e:
            errors.append(str(e))
            return None

    for column in REQUIRED:
        if not raw.get(column):
            errors.append(f"{column} is required")
    for column, limit in _TEXT_MAX.items():
        if len(raw.get(column, "")) > limit:
            errors.append(f"{column} is longer than {limit} characters")
    for column in ("system", "dataset", "data_type"):
        if raw.get(column):
            attempt(no_control_chars, raw[column], column)

    path_is_number = "path" in header and header.index("path") in line.decimal_cells
    if path_is_number:
        errors.append(
            f"path {raw['path']} is stored as a number in Excel, which may have dropped digits "
            "(2.10 becomes 2.1). Format the column as text and type the path again"
        )
    segments: list[Segment] = []
    path = ""
    if raw.get("path") and not path_is_number:
        try:
            segments = parse_path(raw["path"])
        except PathError as e:
            errors.append(f"path: {e}")
        else:
            path = PATH_SEPARATOR.join(path_segment(s.name, s.is_array) for s in segments)
            if len(path.encode("utf-8")) > PATH_MAX:
                errors.append(f"path is longer than {PATH_MAX} bytes")

    values: dict[str, object] = {}
    if "data_type" in raw:
        values["data_type"] = raw["data_type"]
    for column in ("length", "precision", "scale"):
        if column in raw:
            values[column] = attempt(_size, raw[column], column) if raw[column] else None
    for column in ("nullable", "is_key", "sensitive"):
        if column in raw:
            values[column] = (
                attempt(flag, raw[column], column) if raw[column] else _DEFAULTS[column]
            )
    for column in ("business_name", "description", "example", "allowed_values"):
        if column in raw:
            values[column] = raw[column] or None
    if errors:
        return raw, errors
    return raw, _Parsed(
        system=raw["system"],
        dataset=raw["dataset"],
        segments=segments,
        path=path,
        system_kind=raw.get("system_kind", ""),
        dataset_kind=raw.get("dataset_kind", ""),
        values=values,
    )


class _DatasetFields:
    """The fields of one dataset, held in memory for the length of the import."""

    def __init__(self, kind: str, fields: list[Field]) -> None:
        self.case_insensitive = kind in CASE_INSENSITIVE_KINDS
        self.by_path: dict[str, Field] = {f.path: f for f in fields}
        self.by_lower: dict[str, str] = {f.path.lower(): f.path for f in fields}

    def check_new_path(self, segments: list[Segment]) -> None:
        """Raises RowError if creating this path (and its missing parents) would break the
        catalogue's rules. Writes nothing."""
        built = ""
        for seg in segments:
            seg_path = path_segment(seg.name, seg.is_array)
            twin_seg = path_segment(seg.name, not seg.is_array)
            path = f"{built}{PATH_SEPARATOR}{seg_path}" if built else seg_path
            twin = f"{built}{PATH_SEPARATOR}{twin_seg}" if built else twin_seg
            if path not in self.by_path:
                self.check_new(path, twin)
            built = path

    def create(
        self,
        db: AsyncSession,
        dataset_id: uuid.UUID,
        segments: list[Segment],
        leaf_values: dict[str, object],
        tick: Callable[[], datetime],
        created: set[uuid.UUID],
        created_parents: list[str],
    ) -> Field:
        """Adds the path's missing parents (as "object" fields) and the leaf. Call
        ``check_new_path`` first. Parent ids go into ``created``, their paths into
        ``created_parents``."""
        parent_id = None
        built = ""
        for seg in segments[:-1]:
            seg_path = path_segment(seg.name, seg.is_array)
            path = f"{built}{PATH_SEPARATOR}{seg_path}" if built else seg_path
            parent = self.by_path.get(path)
            if parent is None:
                parent = Field(
                    id=uuid.uuid4(),
                    dataset_id=dataset_id,
                    parent_field_id=parent_id,
                    name=seg.name,
                    path=path,
                    is_array=seg.is_array,
                    data_type="object",
                    created_at=tick(),
                )
                db.add(parent)
                self.add(parent)
                created.add(parent.id)
                created_parents.append(path)
            parent_id = parent.id
            built = path
        leaf = segments[-1]
        made = Field(
            id=uuid.uuid4(),
            dataset_id=dataset_id,
            parent_field_id=parent_id,
            name=leaf.name,
            path=built + PATH_SEPARATOR + path_segment(leaf.name, leaf.is_array)
            if built
            else path_segment(leaf.name, leaf.is_array),
            is_array=leaf.is_array,
            created_at=tick(),
            **leaf_values,
        )
        db.add(made)
        self.add(made)
        return made

    def add(self, f: Field) -> None:
        self.by_path[f.path] = f
        self.by_lower.setdefault(f.path.lower(), f.path)

    def check_new(self, path: str, twin_path: str) -> None:
        """Same rules as typing the path by hand (US-203/204)."""
        if twin_path in self.by_path:
            raise RowError(
                f"{twin_path} already exists, so {path} would start a second branch. "
                f"Use {twin_path}, or change that field's array flag."
            )
        if self.case_insensitive:
            twin = self.by_lower.get(path.lower())
            if twin is not None and twin != path:
                raise RowError(
                    f"{twin} already exists. Tables and views treat names that differ only "
                    "in case as the same column."
                )


class FieldImporter:
    def __init__(
        self, db: AsyncSession, create_missing: bool, project_id: uuid.UUID | None = None
    ) -> None:
        self.db = db
        self.create_missing = create_missing
        self.project_id = project_id  # US-903: the project that new systems belong to
        self.editable: dict[uuid.UUID, bool] = {}
        self.systems: dict[str, System] = {}
        self.datasets: dict[tuple[uuid.UUID, str], Dataset] = {}
        self.fields: dict[uuid.UUID, _DatasetFields] = {}
        self.seen: dict[tuple[uuid.UUID, str], int] = {}
        # Parent fields this run created; a later row naming one is still "new" to the user.
        self.created: set[uuid.UUID] = set()
        self.systems_created: list[str] = []
        self.datasets_created: list[str] = []
        # New fields keep the file's order in the catalogue, which lists by created_at.
        self.clock = datetime.now(UTC)

    def _tick(self) -> datetime:
        self.clock += timedelta(microseconds=1)
        return self.clock

    async def run(self, table: Table, on_row: OnRow | None = None) -> ImportOutcome:
        check_header(table)
        if self.project_id:
            await require_editor(self.db, "project_id", self.project_id)
        results = []
        for done, line in enumerate(table.rows, start=1):
            results.append(await self._row(table.header, line))
            await report_row(on_row, done)
        await self.db.flush()
        return ImportOutcome(results, self.systems_created, self.datasets_created)

    async def _system(self, name: str) -> System | None:
        key = name.lower()
        if key not in self.systems:
            found = await self._find_system(name)
            if found is None:
                return None
            self.systems[key] = found
        return self.systems[key]

    async def _check_new_system(self, name: str) -> None:
        """US-903: a new system needs a project, and its name may be taken by a hidden one."""
        if self.project_id is None and not current_access.get().is_admin:
            raise RowError(f'Choose the project that the new system "{name}" belongs to')
        with unlimited():
            if await self._find_system(name) is not None:
                raise RowError(
                    f'System "{name}" already exists in a project you can\'t see. '
                    "Ask an admin to share it."
                )

    async def _check_editable(self, system: System) -> None:
        if system.id not in self.editable:
            self.editable[system.id] = bool(await editable(self.db, System, [system.id]))
        if not self.editable[system.id]:
            raise RowError(f'You can only read system "{system.name}"')

    async def _find_system(self, name: str) -> System | None:
        # Lowercase both sides in SQL: Python and Postgres disagree on a few letters.
        return await self.db.scalar(
            select(System).where(func.lower(System.name) == func.lower(literal(name, String)))
        )

    async def _dataset(self, system: System, name: str) -> Dataset | None:
        key = (system.id, name.lower())
        if key not in self.datasets:
            found = await self.db.scalar(
                select(Dataset).where(
                    Dataset.system_id == system.id,
                    func.lower(Dataset.name) == func.lower(literal(name, String)),
                )
            )
            if found is None:
                return None
            self.datasets[key] = found
        return self.datasets[key]

    async def _fields(self, dataset: Dataset, is_new: bool) -> _DatasetFields:
        if dataset.id not in self.fields:
            existing = (
                []
                if is_new
                else list(
                    await self.db.scalars(select(Field).where(Field.dataset_id == dataset.id))
                )
            )
            self.fields[dataset.id] = _DatasetFields(dataset.kind, existing)
        return self.fields[dataset.id]

    async def _row(self, header: list[str], line: Row) -> RowResult:
        number = line.number
        raw, parsed = _parse_row(header, line)
        result = RowResult(
            row=number,
            system=raw.get("system", ""),
            dataset=raw.get("dataset", ""),
            path=raw.get("path", ""),
            status="error",
        )
        if isinstance(parsed, list):
            result.messages = parsed
            return result
        result.path = parsed.path
        try:
            await self._apply(parsed, number, result)
        except RowError as e:
            result.status = "error"
            result.messages = [str(e)]
        return result

    async def _apply(self, p: _Parsed, number: int, result: RowResult) -> None:
        # 1. Work out what exists and what this row would create, writing nothing yet.
        system = await self._system(p.system)
        new_system = system is None
        if new_system:
            kind = self._require_create(
                "System", p.system, p.system_kind, SystemKind, "system_kind"
            )
            await self._check_new_system(p.system)
            system = System(id=uuid.uuid4(), name=p.system, kind=kind)
        else:
            await self._check_editable(system)
        dataset = None if new_system else await self._dataset(system, p.dataset)
        new_dataset = dataset is None
        if new_dataset:
            dataset_kind = self._require_create(
                "Dataset",
                f"{system.name} / {p.dataset}",
                p.dataset_kind,
                DatasetKind,
                "dataset_kind",
            )
            dataset = Dataset(
                id=uuid.uuid4(), system_id=system.id, name=p.dataset, kind=dataset_kind
            )
        fields = await self._fields(dataset, new_dataset)

        first = self.seen.get((dataset.id, p.path))
        if first is not None:
            raise RowError(f"Row {first} already has this field; keep one of the two rows")

        existing = fields.by_path.get(p.path)
        if existing is None:
            if "data_type" not in p.values:  # header check makes this unreachable today
                raise RowError("data_type is required for a new field")
            fields.check_new_path(p.segments)
            sizes = {**_DEFAULTS, **p.values}
        else:
            sizes = {c: p.values.get(c, getattr(existing, c)) for c in _FIELD_COLUMNS}
        precision, scale = sizes.get("precision"), sizes.get("scale")
        if precision is not None and scale is not None and scale > precision:
            raise RowError("scale can't be larger than precision")

        # 2. The row is valid: write it.
        self.seen[(dataset.id, p.path)] = number
        if new_system:
            self.db.add(system)
            self.systems[system.name.lower()] = system
            self.systems_created.append(system.name)
            result.creates_system = True
            await self.db.flush()  # no ORM relationships, so insert parents before children
            self.editable[system.id] = True
            if self.project_id:
                await share(self.db, self.project_id, [system.id])
        if new_dataset:
            self.db.add(dataset)
            self.datasets[(system.id, dataset.name.lower())] = dataset
            self.datasets_created.append(f"{system.name} / {dataset.name}")
            result.creates_dataset = True
            await self.db.flush()
        result.system, result.dataset = system.name, dataset.name

        if existing is not None:
            changed = any(getattr(existing, c) != sizes[c] for c in _FIELD_COLUMNS)
            if changed:
                for c in _FIELD_COLUMNS:
                    setattr(existing, c, sizes[c])
            if existing.id in self.created:
                result.status = "new"
            else:
                result.status = "update" if changed else "unchanged"
            return

        fields.create(
            self.db, dataset.id, p.segments, sizes, self._tick, self.created, result.creates_parents
        )
        result.status = "new"

    def _require_create[K: (SystemKind, DatasetKind)](
        self, what: str, name: str, kind: str, enum: type[K], kind_column: str
    ) -> K:
        if not self.create_missing:
            raise RowError(
                f'{what} "{name}" doesn\'t exist. Add it in the catalogue first, '
                'or tick "Create missing systems and datasets".'
            )
        if not kind:
            raise RowError(f'{kind_column} is needed to create {what.lower()} "{name}"')
        parsed = _kind(kind, enum, kind_column)
        assert parsed is not None  # noqa: S101 - kind is not empty here
        return parsed
