"""US-503: import the mappings of one hop from an Excel or CSV file laid out like
templates.MAPPINGS (one row per target field; the hop is picked on import).

Same shape as the field import (US-502): one engine for preview and import, every row checked
in full before anything for it is written, and the caller commits (import) or rolls back
(preview). The writes go through ``mappings.service.write_hop``, so an imported row obeys
exactly the rules of a grid edit (US-401..405).

Rules per row:
- target_path and every source path are matched against the hop's target and source datasets
  in canonical form (ignoring case for tables and views, as the catalogue does). An unknown
  path is an error, unless "create missing fields" is ticked: then the field is created with
  data type "unknown" (and its missing parents as "object"), so the BA can fill in the type
  later.
- a column the file leaves out keeps the saved value; an empty cell in a column that is there
  clears it. An empty transform_type means direct, an empty open_question means no.
- a row that would leave the target unmapped with no note and no open question (only a
  target_path, say, as an export writes for unmapped fields) is skipped. It never removes a
  saved mapping: that stays a deliberate edit in the grid.
- the same target twice in one file is an error on the second row.
"""

import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Literal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import current_actor_id
from src.catalogue.constants import CASE_INSENSITIVE_KINDS, PATH_SEPARATOR
from src.catalogue.models import Dataset, Field
from src.catalogue.paths import PathError, Segment, parse_path
from src.catalogue.service import PATH_MAX, path_segment
from src.imports.fields import RowError, _DatasetFields, check_header, flag
from src.imports.reader import OnRow, Row, Table, report_row
from src.imports.templates import MAPPINGS, SENSITIVE_COLUMN
from src.mappings.constants import (
    MAX_NOTE_LENGTH,
    MAX_ROWS_PER_SAVE,
    MAX_RULE_LENGTH,
    TransformType,
)
from src.mappings.exceptions import InvalidMapping
from src.mappings.models import Mapping
from src.mappings.schemas import HopOut, HopSave, MappingRow
from src.mappings.service import (
    _annotations,
    _hop_mappings,
    _hop_nodes,
    _resolve,
    _sources_of,
    is_mapped,
    rule_problem,
    write_hop,
)
from src.projects.models import FlowNode
from src.questions.constants import QuestionStatus, QuestionTargetType
from src.questions.models import Question

_IMPORTED_QUESTION_FALLBACK = "Open question (imported)"

RowStatus = Literal["new", "update", "unchanged", "skip", "error"]

SOURCE_SEPARATOR = ";"
# Data type of a field the import creates: the file names the field but not its type.
UNKNOWN_TYPE = "unknown"
MAX_SOURCES = 100  # as MappingRow allows


@dataclass
class MappingRowResult:
    row: int
    target_path: str
    source_paths: list[str]
    transform_type: str | None
    status: RowStatus
    messages: list[str] = field(default_factory=list)
    creates_target: bool = False
    # Source fields (and parents of new fields) this row creates, by path.
    creates_fields: list[str] = field(default_factory=list)


@dataclass
class MappingImportOutcome:
    rows: list[MappingRowResult]
    fields_created: int


def split_sources(text: str) -> list[str]:
    """Splits source_paths on ``;`` outside double quotes (a quoted name may hold one).
    Empty pieces, as from a trailing ``;``, are dropped."""
    parts: list[str] = []
    buf: list[str] = []
    quoted = False
    i = 0
    while i < len(text):
        c = text[i]
        if quoted and c == "\\" and i + 1 < len(text):
            buf.append(text[i : i + 2])
            i += 2
            continue
        if c == '"':
            quoted = not quoted
        if c == SOURCE_SEPARATOR and not quoted:
            parts.append("".join(buf))
            buf = []
        else:
            buf.append(c)
        i += 1
    parts.append("".join(buf))
    return [p.strip() for p in parts if p.strip()]


def _canonical(segments: list[Segment]) -> str:
    return PATH_SEPARATOR.join(path_segment(s.name, s.is_array) for s in segments)


def _prefixes(segments: list[Segment]) -> list[tuple[str, str]]:
    """(path, array-twin path) of every prefix of the path, shortest first."""
    out: list[tuple[str, str]] = []
    built = ""
    for seg in segments:
        own = path_segment(seg.name, seg.is_array)
        twin = path_segment(seg.name, not seg.is_array)
        out.append(
            (
                f"{built}{PATH_SEPARATOR}{own}" if built else own,
                f"{built}{PATH_SEPARATOR}{twin}" if built else twin,
            )
        )
        built = out[-1][0]
    return out


class _Side:
    """One of the hop's two datasets and its fields, held in memory for the import."""

    def __init__(self, dataset: Dataset, fields: list[Field]) -> None:
        self.dataset = dataset
        self.fields = _DatasetFields(dataset.kind, fields)
        self.case_insensitive = dataset.kind in CASE_INSENSITIVE_KINDS

    def find(self, path: str) -> Field | None:
        hit = self.fields.by_path.get(path)
        if hit is None and self.case_insensitive:
            exact = self.fields.by_lower.get(path.lower())
            hit = self.fields.by_path.get(exact) if exact else None
        return hit


@dataclass
class _Ref:
    """A path a row names: an existing field, or one the row will create."""

    side: _Side
    path: str
    segments: list[Segment]
    field: Field | None
    is_target: bool


async def linked_hop(
    db: AsyncSession,
    flow_id: uuid.UUID,
    source_node_id: uuid.UUID,
    target_node_id: uuid.UUID,
    *,
    lock: bool = False,
) -> tuple[FlowNode, FlowNode]:
    """The hop's two nodes; 404 or 422 when the hop can't take an import."""
    source, target = await _hop_nodes(db, flow_id, source_node_id, target_node_id, lock=lock)
    if source.dataset_id is None or target.dataset_id is None:
        unlinked = source if source.dataset_id is None else target
        raise InvalidMapping(f"Link a dataset to node {unlinked.position} before importing.")
    return source, target


class MappingImporter:
    def __init__(
        self,
        db: AsyncSession,
        flow_id: uuid.UUID,
        source_node_id: uuid.UUID,
        target_node_id: uuid.UUID,
        create_missing: bool,
    ) -> None:
        self.db = db
        self.flow_id = flow_id
        self.source_node_id = source_node_id
        self.target_node_id = target_node_id
        self.create_missing = create_missing
        self.seen: dict[uuid.UUID | str, int] = {}
        self.created: set[uuid.UUID] = set()
        self.fields_created = 0
        self.clock = datetime.now(UTC)
        # US-2106: (target_field_id, question_text) rows that asked to add an Open question.
        self.pending_questions: list[tuple[uuid.UUID, str]] = []

    def _tick(self) -> datetime:
        self.clock += timedelta(microseconds=1)
        return self.clock

    async def run(self, table: Table, on_row: OnRow | None = None) -> MappingImportOutcome:
        check_header(table, MAPPINGS)
        # No flow lock while the rows are checked: a long file would block grid saves on this
        # flow for the whole run. write_hop below takes the lock (as a grid save does) and
        # checks the hop and its fields again, so a node moved meanwhile fails the import
        # rather than writing to the wrong hop.
        source, target = await linked_hop(
            self.db, self.flow_id, self.source_node_id, self.target_node_id
        )
        self.source = await self._side(source)
        # A hop may link one dataset to both nodes; then both sides share its fields.
        self.target = (
            self.source if target.dataset_id == source.dataset_id else await self._side(target)
        )
        existing = {m.target_field_id: m for m in await _hop_mappings(self.db, source, target)}
        saved_sources = await _sources_of(self.db, [m.id for m in existing.values()])
        open_mapping_ids: set[uuid.UUID] = set()
        if existing:
            open_rows = await self.db.scalars(
                select(Question.mapping_id).where(
                    Question.mapping_id.in_([m.id for m in existing.values()]),
                    Question.status == QuestionStatus.OPEN.value,
                )
            )
            open_mapping_ids = {mid for mid in open_rows.all() if mid is not None}

        results: list[MappingRowResult] = []
        writes: list[MappingRow] = []
        for done, line in enumerate(table.rows, start=1):
            result, write = await self._row(
                table.header, line, existing, saved_sources, open_mapping_ids
            )
            results.append(result)
            if write is not None:
                writes.append(write)
            await report_row(on_row, done)
        await self.db.flush()
        # One grid save takes at most MAX_ROWS_PER_SAVE rows, and a file may hold more. Each
        # target appears once in the file, so the batches don't overlap.
        for start in range(0, len(writes), MAX_ROWS_PER_SAVE):
            await write_hop(
                self.db,
                self.flow_id,
                self.source_node_id,
                self.target_node_id,
                HopSave(rows=writes[start : start + MAX_ROWS_PER_SAVE]),
            )
        if self.pending_questions:
            await self._create_pending_questions(source, target)
        return MappingImportOutcome(results, self.fields_created)

    async def _create_pending_questions(self, source: FlowNode, target: FlowNode) -> None:
        """US-2106: create Open question records for imported rows with open_question=true,
        skipping exact duplicates that are already open on the same mapping row."""
        current = {m.target_field_id: m for m in await _hop_mappings(self.db, source, target)}
        mapping_ids = [current[tid].id for tid, _ in self.pending_questions if tid in current]
        existing_open: set[tuple[uuid.UUID, str]] = set()
        if mapping_ids:
            rows = await self.db.execute(
                select(Question.mapping_id, Question.text).where(
                    Question.mapping_id.in_(mapping_ids),
                    Question.status == QuestionStatus.OPEN.value,
                )
            )
            existing_open = {(mid, text) for mid, text in rows.all() if mid is not None}

        actor_id = current_actor_id.get()
        now = datetime.now(UTC)
        for target_field_id, q_text in self.pending_questions:
            mapping = current.get(target_field_id)
            if mapping is None:
                continue
            if (mapping.id, q_text) in existing_open:
                continue
            self.db.add(
                Question(
                    id=uuid.uuid4(),
                    target_type=QuestionTargetType.MAPPING.value,
                    mapping_id=mapping.id,
                    text=q_text,
                    status=QuestionStatus.OPEN.value,
                    answer=None,
                    asked_by_id=actor_id,
                    asked_at=now,
                )
            )
            existing_open.add((mapping.id, q_text))
        await self.db.flush()

    async def _side(self, node: FlowNode) -> _Side:
        dataset = await self.db.get(Dataset, node.dataset_id)
        assert dataset is not None  # noqa: S101 - FK RESTRICT keeps it
        fields = list(await self.db.scalars(select(Field).where(Field.dataset_id == dataset.id)))
        return _Side(dataset, fields)

    def _ref(self, column: str, text: str, errors: list[str]) -> _Ref | None:
        is_target = column == "target_path"
        side, label = (self.target, "target") if is_target else (self.source, "source")
        try:
            segments = parse_path(text)
        except PathError as e:
            errors.append(f'{column} "{text}": {e}')
            return None
        path = _canonical(segments)
        if len(path.encode("utf-8")) > PATH_MAX:
            errors.append(f"{column} {path[:60]}… is longer than {PATH_MAX} bytes")
            return None
        found = side.find(path)
        if found is None and not self.create_missing:
            errors.append(
                f'{path} isn\'t a field of the {label} dataset "{side.dataset.name}". '
                'Add it in the catalogue, or tick "Create missing fields".'
            )
            return None
        return _Ref(side, found.path if found else path, segments, found, is_target)

    def _check_new(self, refs: list[_Ref]) -> None:
        """Every field the row would create must be allowed, also next to the others it
        creates (``x`` and ``x[]`` can't both be new). Writes nothing."""
        # Per dataset: paths this row will create, and their lowercase forms.
        planned: dict[uuid.UUID, tuple[set[str], dict[str, str]]] = {}
        for ref in refs:
            if ref.field is not None:
                continue
            ref.side.fields.check_new_path(ref.segments)
            paths, lowered = planned.setdefault(ref.side.dataset.id, (set(), {}))
            for path, twin in _prefixes(ref.segments):
                if path in paths or ref.side.find(path) is not None:
                    continue  # already planned by this row, or exists
                if twin in paths:
                    raise RowError(f"{path} and {twin} can't both be created: pick one array flag")
                other = lowered.get(path.lower())
                if ref.side.case_insensitive and other is not None:
                    raise RowError(
                        f"{path} and {other} can't both be created. Tables and views treat "
                        "names that differ only in case as the same column."
                    )
                paths.add(path)
                lowered[path.lower()] = path

    def _create(self, ref: _Ref, result: MappingRowResult) -> Field:
        if ref.field is not None:
            return ref.field
        existing = ref.side.find(ref.path)  # an earlier ref of this row made it
        if existing is not None:
            return existing
        parents: list[str] = []
        made = ref.side.fields.create(
            self.db,
            ref.side.dataset.id,
            ref.segments,
            {"data_type": UNKNOWN_TYPE},
            self._tick,
            self.created,
            parents,
        )
        self.created.add(made.id)
        self.fields_created += 1 + len(parents)
        result.creates_fields.extend(parents)
        if ref.is_target:
            result.creates_target = True
        else:
            result.creates_fields.append(made.path)
        return made

    async def _row(
        self,
        header: list[str],
        line: Row,
        existing: dict[uuid.UUID, Mapping],
        saved_sources: dict[uuid.UUID, list[uuid.UUID]],
        open_mapping_ids: set[uuid.UUID],
    ) -> tuple[MappingRowResult, MappingRow | None]:
        cells = line.cells
        raw = {h: (cells[i].strip() if i < len(cells) else "") for i, h in enumerate(header)}
        has = set(header)
        result = MappingRowResult(
            row=line.number,
            target_path=raw.get("target_path", ""),
            source_paths=split_sources(raw.get("source_paths", "")),
            transform_type=raw.get("transform_type") or None,
            status="error",
        )
        errors: list[str] = []
        if any(c.strip() for c in cells[len(header) :]):
            errors.append("The row has more cells than the header; check for a stray comma")
        numeric = set()
        for column in ("target_path", "source_paths"):
            if column in has and header.index(column) in line.decimal_cells:
                numeric.add(column)
                errors.append(
                    f"{column} {raw[column]} is stored as a number in Excel, which may have "
                    "dropped digits (2.10 becomes 2.1). Format the column as text and type it "
                    "again"
                )

        target: _Ref | None = None
        if not raw.get("target_path"):
            errors.append("target_path is required")
        elif "target_path" not in numeric:
            target = self._ref("target_path", raw["target_path"], errors)
        sources: list[_Ref] | None = None
        if "source_paths" in has and "source_paths" not in numeric:
            sources = []
            if len(result.source_paths) > MAX_SOURCES:
                errors.append(f"A row can have at most {MAX_SOURCES} source paths")
            for text in result.source_paths[:MAX_SOURCES]:
                ref = self._ref("source_paths", text, errors)
                # The same source twice counts once, as in the grid.
                if ref is not None and all(r.path != ref.path for r in sources):
                    sources.append(ref)

        transform_type: TransformType | None = None
        if "transform_type" in has:
            try:
                transform_type = TransformType((raw["transform_type"] or "direct").lower())
            except ValueError:
                allowed = ", ".join(t.value for t in TransformType)
                errors.append(f'transform_type "{raw["transform_type"]}" isn\'t one of: {allowed}')
        for column, limit in (("rule", MAX_RULE_LENGTH), ("note", MAX_NOTE_LENGTH)):
            if len(raw.get(column, "")) > limit:
                errors.append(f"{column} is longer than {limit:,} characters")
        open_question: bool | None = None
        if "open_question" in has:
            try:
                open_question = (
                    flag(raw["open_question"], "open_question") if raw["open_question"] else False
                )
            except RowError as e:
                errors.append(str(e))
        if errors or target is None:
            result.messages = errors
            return result, None
        result.target_path = target.path
        if sources is not None:
            result.source_paths = [r.path for r in sources]

        try:
            write = self._resolve_row(
                target,
                sources,
                transform_type,
                raw,
                has,
                open_question,
                existing,
                saved_sources,
                open_mapping_ids,
                result,
            )
        except RowError as e:
            result.status = "error"
            result.messages = [str(e)]
            return result, None
        return result, write

    def _resolve_row(
        self,
        target: _Ref,
        sources: list[_Ref] | None,
        transform_type: TransformType | None,
        raw: dict[str, str],
        has: set[str],
        open_question: bool | None,
        existing: dict[uuid.UUID, Mapping],
        saved_sources: dict[uuid.UUID, list[uuid.UUID]],
        open_mapping_ids: set[uuid.UUID],
        result: MappingRowResult,
    ) -> MappingRow | None:
        key: uuid.UUID | str = target.field.id if target.field else f"new:{target.path}"
        first = self.seen.get(key)
        if first is not None:
            raise RowError(f"Row {first} already maps {target.path}; keep one of the two rows")

        mapping = existing.get(target.field.id) if target.field else None
        # Placeholder ids for fields not created yet: only the count and order matter here.
        ids = {id(r): (r.field.id if r.field else uuid.uuid4()) for r in (sources or [])}
        given: dict[str, object] = {
            "target_field_id": target.field.id if target.field else uuid.uuid4()
        }
        if sources is not None:
            given["source_field_ids"] = [ids[id(r)] for r in sources]
        if transform_type is not None:
            given["transform_type"] = transform_type
        for column in ("rule", "note"):
            if column in has:
                given[column] = raw[column] or None
        if open_question is not None:
            given["open_question"] = open_question
        row = MappingRow(**given)
        source_ids = (
            row.source_field_ids
            if row.source_field_ids is not None
            else saved_sources.get(mapping.id, [])
            if mapping
            else []
        )
        kind, rule = _resolve(row, mapping, source_ids)
        if problem := rule_problem(kind, rule, len(source_ids)):
            raise RowError(problem[0].upper() + problem[1:])
        note, _ = _annotations(row, mapping)
        has_open = mapping is not None and mapping.id in open_mapping_ids
        question = bool(open_question) or has_open
        result.transform_type = kind.value
        if not is_mapped(kind, len(source_ids)) and not note and not question:
            result.status = "skip"
            result.messages = [
                "Nothing to map, so the saved row is kept. Clear it in the grid if it should go."
                if mapping
                else "Nothing to map: no source, transformation, note or open question"
            ]
            # Not recorded in ``seen``: a later row for this target that maps it still counts.
            return None

        if mapping is not None and (
            (kind.value, rule, list(source_ids), note, question)
            == (
                mapping.transform_type,
                mapping.rule,
                saved_sources.get(mapping.id, []),
                mapping.note,
                has_open,
            )
        ):
            result.status = "unchanged"
            self.seen[key] = result.row
            return None

        # The row is valid: create the fields it names, then hand it to the grid's save.
        self._check_new([target, *(sources or [])])
        target_field = self._create(target, result)
        if sources is not None:
            row.source_field_ids = [self._create(r, result).id for r in sources]
        row.target_field_id = target_field.id
        if open_question is True:
            q_text = (note or "").strip() or _IMPORTED_QUESTION_FALLBACK
            self.pending_questions.append((target_field.id, q_text))
        self.seen[target_field.id] = result.row
        self.seen[key] = result.row
        result.status = "new" if mapping is None else "update"
        return row


def export_rows(hop: HopOut) -> list[dict[str, str]]:
    """One MAPPINGS row per target field of the hop, in grid order, as US-801's export will
    write them: importing them back into the hop changes nothing (US-503 AC3)."""
    source_paths = {f.id: f.path for f in hop.source_fields}
    sensitive_sources = {f.id for f in hop.source_fields if f.sensitive}
    by_target = {m.target_field_id: m for m in hop.mappings}

    def quote_sources(paths: list[str]) -> str:
        return f"{SOURCE_SEPARATOR} ".join(paths)

    rows: list[dict[str, str]] = []
    for f in hop.target_fields:
        m = by_target.get(f.id)
        rows.append(
            {
                "source_paths": quote_sources([source_paths[s] for s in m.source_field_ids])
                if m
                else "",
                "target_path": f.path,
                "transform_type": m.transform_type.value if m else "",
                "rule": (m.rule or "") if m else "",
                "note": (m.note or "") if m else "",
                "open_question": ("yes" if m.open_question else "no") if m else "",
                SENSITIVE_COLUMN: "yes"
                if f.sensitive or (m and sensitive_sources.intersection(m.source_field_ids))
                else "no",
            }
        )
    return rows
