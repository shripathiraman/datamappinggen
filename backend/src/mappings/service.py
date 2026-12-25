"""US-401: the mapping grid of one hop (node N → node N+1).

Every write locks the flow row first, like node changes (US-303), so a node move can't end
the adjacency between the check here and the commit. Mappings only ever hold fields of their
two nodes' datasets; relinking a node deletes its hops' mappings (US-303), which keeps the
catalogue guards (``flows_using_dataset``/``system``) exact.
"""

import uuid
from itertools import groupby

from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified

from src.audit import AuditActor, current_actor_id, load_audit_info
from src.auth.models import User
from src.catalogue.models import Dataset, Field
from src.mappings.constants import NEEDS_RULE, NEEDS_SOURCE, NO_SOURCE, TransformType
from src.mappings.exceptions import InvalidMapping, NotAdjacent
from src.mappings.fit import FieldType, WarningKind, mapping_warnings, read_type
from src.mappings.models import Mapping, MappingSource
from src.mappings.schemas import (
    HopField,
    HopOut,
    HopSave,
    MappingOut,
    MappingRow,
    MappingSuggestion,
    MappingWarning,
    OpenQuestion,
    ReusableRuleRef,
)
from src.projects.exceptions import FlowNotFound, NodeNotFound
from src.projects.hop_notes import write_note
from src.projects.models import Flow, FlowEdge, FlowNode
from src.projects.nodes import node_outs
from src.projects.schemas import HopNotesUpdate
from src.questions.constants import (
    DEFAULT_QUESTION_TEXT,
    UNRESOLVED_STATUS_VALUES,
    QuestionStatus,
    QuestionTargetType,
)
from src.questions.models import Question
from src.questions.service import compute_days_open, is_overdue, question_counts_for_mappings
from src.rules.models import LOOKUP_FIELDS, MappingRule


async def _hop_nodes(
    db: AsyncSession,
    flow_id: uuid.UUID,
    source_id: uuid.UUID,
    target_id: uuid.UUID,
    *,
    lock: bool = False,
) -> tuple[FlowNode, FlowNode]:
    stmt = select(Flow.id).where(Flow.id == flow_id)
    if await db.scalar(stmt.with_for_update() if lock else stmt) is None:
        raise FlowNotFound()
    found = {
        n.id: n
        for n in await db.scalars(
            select(FlowNode).where(
                FlowNode.flow_id == flow_id, FlowNode.id.in_([source_id, target_id])
            )
        )
    }
    source, target = found.get(source_id), found.get(target_id)
    if source is None or target is None:
        raise NodeNotFound()
    if await db.scalar(select(Flow.branching).where(Flow.id == flow_id)):
        edge_id = await db.scalar(
            select(FlowEdge.id).where(
                FlowEdge.flow_id == flow_id,
                FlowEdge.source_node_id == source_id,
                FlowEdge.target_node_id == target_id,
            )
        )
        if edge_id is None:
            raise NotAdjacent()
    elif target.position != source.position + 1:  # AC3
        raise NotAdjacent()
    return source, target


async def _fields(db: AsyncSession, dataset_id: uuid.UUID | None) -> list[HopField]:
    if dataset_id is None:
        return []
    # Same order as the catalogue: as entered or imported.
    rows = await db.scalars(
        select(Field).where(Field.dataset_id == dataset_id).order_by(Field.created_at, Field.path)
    )
    return [HopField.model_validate(f, from_attributes=True) for f in rows]


def _field_type(f: HopField) -> FieldType:
    return read_type(f.data_type, f.length, f.precision, f.scale)


async def _mapping_outs(
    db: AsyncSession,
    mappings: list[Mapping],
    source_fields: list[HopField],
    target_fields: list[HopField],
) -> list[MappingOut]:
    sources: dict[uuid.UUID, list[uuid.UUID]] = {}
    if mappings:
        rows = await db.execute(
            select(MappingSource.mapping_id, MappingSource.field_id)
            .where(MappingSource.mapping_id.in_([m.id for m in mappings]))
            .order_by(MappingSource.mapping_id, MappingSource.position)
        )
        for mid, group in groupby(rows.all(), key=lambda r: r[0]):
            sources[mid] = [r[1] for r in group]
    audits = await load_audit_info(db, mappings)
    q_counts = await question_counts_for_mappings(db, [m.id for m in mappings])
    rules = await db.scalars(
        select(MappingRule).where(MappingRule.id.in_({m.rule_id for m in mappings if m.rule_id}))
    )
    rule_refs = {r.id: ReusableRuleRef.model_validate(r) for r in rules}
    looked_up = await db.execute(  # US-1702: the fields that the rows' lookups read
        select(MappingRule.id, Field.path, Field.sensitive, Field.missing_in_source)
        .join(Field, Field.id.in_(LOOKUP_FIELDS))
        .where(MappingRule.id.in_(rule_refs))
        .order_by(Field.path)
    )
    missing_lookup_fields: list[tuple[uuid.UUID, str]] = []
    for rule_id, path, sensitive, missing in looked_up.all():
        rule_refs[rule_id].sensitive |= sensitive
        if missing:
            missing_lookup_fields.append((rule_id, path))
    source_by_id = {f.id: f for f in source_fields}
    target_by_id = {f.id: f for f in target_fields}
    source_types = {f.id: _field_type(f) for f in source_fields}
    target_types = {f.id: _field_type(f) for f in target_fields}

    def warnings(m: Mapping) -> list[MappingWarning]:
        out: list[MappingWarning] = []
        target_f = target_by_id.get(m.target_field_id)
        if target_f is not None and target_f.missing_in_source:
            out.append(
                MappingWarning(
                    kind=WarningKind.MISSING_IN_SOURCE,
                    message=f"Target field '{target_f.path}' is missing in source",
                    source_field_id=None,
                )
            )
        for sid in sources.get(m.id, []):
            src_f = source_by_id.get(sid)
            if src_f is not None and src_f.missing_in_source:
                out.append(
                    MappingWarning(
                        kind=WarningKind.MISSING_IN_SOURCE,
                        message=f"Source field '{src_f.path}' is missing in source",
                        source_field_id=sid,
                    )
                )
        out.extend(
            MappingWarning(
                kind=WarningKind.MISSING_IN_SOURCE,
                message=f"Lookup field '{path}' is missing in source",
                source_field_id=None,
            )
            for rule_id, path in missing_lookup_fields
            if rule_id == m.rule_id
        )
        target = target_types.get(m.target_field_id)
        if target is not None:
            picked = [(f, source_types[f]) for f in sources.get(m.id, []) if f in source_types]
            out.extend(
                MappingWarning(kind=w.kind, message=w.message, source_field_id=w.source_field_id)
                for w in mapping_warnings(TransformType(m.transform_type), target, picked)
            )
        return out

    return [
        MappingOut(
            id=m.id,
            target_field_id=m.target_field_id,
            source_field_ids=sources.get(m.id, []),
            transform_type=m.transform_type,  # type: ignore[arg-type]
            rule=m.rule,
            reusable_rule=rule_refs.get(m.rule_id) if m.rule_id else None,
            note=m.note,
            open_question=q_counts.get(m.id, (0, 0))[0] > 0,
            open_question_count=q_counts.get(m.id, (0, 0))[0],
            question_count=q_counts.get(m.id, (0, 0))[1],
            mapped=is_mapped(m.transform_type, len(sources.get(m.id, []))),
            warnings=warnings(m),
            audit=audits[id(m)],
        )
        for m in mappings
    ]


async def _hop_mappings(db: AsyncSession, source: FlowNode, target: FlowNode) -> list[Mapping]:
    return list(
        await db.scalars(
            select(Mapping).where(
                Mapping.source_node_id == source.id, Mapping.target_node_id == target.id
            )
        )
    )


async def get_hop(
    db: AsyncSession, flow_id: uuid.UUID, source_id: uuid.UUID, target_id: uuid.UUID
) -> HopOut:
    source, target = await _hop_nodes(db, flow_id, source_id, target_id)
    nodes = {n.id: n for n in await node_outs(db, flow_id)}
    source_fields = await _fields(db, source.dataset_id)
    target_fields = await _fields(db, target.dataset_id)
    mappings = await _hop_mappings(db, source, target)
    return HopOut(
        flow_id=flow_id,
        source_node=nodes[source.id],
        target_node=nodes[target.id],
        source_fields=source_fields,
        target_fields=target_fields,
        mappings=await _mapping_outs(db, mappings, source_fields, target_fields),
    )


async def save_hop_notes(
    db: AsyncSession,
    flow_id: uuid.UUID,
    source_id: uuid.UUID,
    target_id: uuid.UUID,
    data: HopNotesUpdate,
) -> None:
    """US-2203: set a hop's filter and join note. Its nodes need no dataset for that."""
    await _hop_nodes(db, flow_id, source_id, target_id, lock=True)
    changes = {f"{key}_text": value for key, value in data.model_dump(exclude_unset=True).items()}
    await write_note(db, flow_id, (source_id, target_id), changes)
    await db.commit()


def _name_key(name: str) -> str:
    """US-406: ignore case and separators so customer_id matches CustomerId."""
    return "".join(char for char in name.casefold() if char.isalnum())


async def mapping_suggestions(
    db: AsyncSession, flow_id: uuid.UUID, source_id: uuid.UUID, target_id: uuid.UUID
) -> list[MappingSuggestion]:
    """Return unique normalized-name matches for unmapped leaf fields in an adjacent hop."""
    hop = await get_hop(db, flow_id, source_id, target_id)
    mapped_targets = {m.target_field_id for m in hop.mappings if m.mapped}
    return _name_matches(hop.source_fields, hop.target_fields, mapped_targets)


async def dataset_suggestions(
    db: AsyncSession, source_dataset_id: uuid.UUID, target_dataset_id: uuid.UUID
) -> list[MappingSuggestion]:
    """US-2208: the same matches for two datasets that no flow has to connect yet."""
    return _name_matches(
        await _fields(db, source_dataset_id), await _fields(db, target_dataset_id), set()
    )


def _name_matches(
    source_fields: list[HopField], target_fields: list[HopField], mapped_targets: set[uuid.UUID]
) -> list[MappingSuggestion]:
    source_parents = {f.parent_field_id for f in source_fields if f.parent_field_id}
    target_parents = {f.parent_field_id for f in target_fields if f.parent_field_id}
    source_by_key: dict[str, list[HopField]] = {}
    for field in source_fields:
        if field.id in source_parents:
            continue
        key = _name_key(field.name)
        if key:
            source_by_key.setdefault(key, []).append(field)

    target_key_counts: dict[str, int] = {}
    for field in target_fields:
        if field.id in target_parents:
            continue
        key = _name_key(field.name)
        if key:
            target_key_counts[key] = target_key_counts.get(key, 0) + 1

    suggestions: list[MappingSuggestion] = []
    for target in target_fields:
        if target.id in target_parents or target.id in mapped_targets:
            continue
        key = _name_key(target.name)
        matches = source_by_key.get(key, [])
        # Duplicate source names that normalize the same way are ambiguous. Leave them for a
        # person to choose in the existing source picker instead of suggesting arbitrarily.
        if key and target_key_counts[key] == 1 and len(matches) == 1:
            source = matches[0]
            suggestions.append(
                MappingSuggestion(
                    target_field_id=target.id,
                    target_path=target.path,
                    source_field_id=source.id,
                    source_path=source.path,
                )
            )
    return suggestions


async def _sources_of(
    db: AsyncSession, mapping_ids: list[uuid.UUID]
) -> dict[uuid.UUID, list[uuid.UUID]]:
    if not mapping_ids:
        return {}
    rows = await db.execute(
        select(MappingSource.mapping_id, MappingSource.field_id)
        .where(MappingSource.mapping_id.in_(mapping_ids))
        .order_by(MappingSource.mapping_id, MappingSource.position)
    )
    return {mid: [r[1] for r in group] for mid, group in groupby(rows.all(), key=lambda r: r[0])}


async def _field_paths(db: AsyncSession, dataset_id: uuid.UUID) -> dict[uuid.UUID, str]:
    rows = await db.execute(select(Field.id, Field.path).where(Field.dataset_id == dataset_id))
    return {fid: path for fid, path in rows.all()}


def _plural(n: int, word: str) -> str:
    return f"{n} {word}{'s' if n != 1 else ''}"


def rule_problem(transform_type: TransformType, rule: str | None, source_count: int) -> str | None:
    """US-402: why a mapping of this type, rule and number of sources can't be saved, or None.
    ``direct`` with no sources isn't a problem: it means "not mapped" and removes the row."""
    if transform_type == TransformType.DIRECT and source_count > 1:
        return (
            f"a direct mapping takes one source field, not {source_count}: use concat or expression"
        )
    if transform_type == TransformType.NOT_NEEDED:  # US-403
        if source_count:
            return "a field marked not needed takes no source fields"
        return None if rule else "a field marked not needed needs a reason"
    if transform_type in NO_SOURCE and source_count:
        return f"a {transform_type} mapping takes no source fields"
    article = "an" if transform_type == TransformType.EXPRESSION else "a"
    if transform_type in NEEDS_SOURCE and not source_count:
        return f"a {transform_type} mapping needs at least one source field"
    if transform_type in NEEDS_RULE and not rule:
        return f"{article} {transform_type} mapping needs a rule"
    return None


def is_mapped(transform_type: str, source_count: int) -> bool:
    """A direct row with no sources maps nothing: it only holds a note or an open question
    (US-405). Every other row maps its target, or marks it not needed."""
    return transform_type != TransformType.DIRECT or source_count > 0


def _clean(text: str | None) -> str | None:
    return (text.strip() or None) if text else None


def _annotations(row: MappingRow, mapping: Mapping | None) -> tuple[str | None, bool]:
    """US-405/US-2108: the note a row ends up with (left out = kept), and whether the row asks
    for a new Open question. The flag is not stored on mapping: question records are."""
    note = row.note if "note" in row.model_fields_set else (mapping.note if mapping else None)
    return _clean(note), bool(row.open_question)


def _resolve(
    row: MappingRow, mapping: Mapping | None, source_ids: list[uuid.UUID]
) -> tuple[TransformType, str | None]:
    """The type and rule a row ends up with: what it sends, else what the mapping had.
    ``source_ids`` are the sources it ends up with (sent, or kept when left out)."""
    rule = row.rule if "rule" in row.model_fields_set else (mapping.rule if mapping else None)
    if row.transform_type is not None:
        transform_type = row.transform_type
    elif mapping is not None:
        transform_type = TransformType(mapping.transform_type)
        # Same as the grid: with no type sent, emptying a concat/lookup's sources unmaps it.
        # Sources sent for a "not needed" row map it after all; multiple sources mean concat.
        if not source_ids and transform_type in (
            TransformType.CONCAT,
            TransformType.LOOKUP,
        ):
            transform_type, rule = TransformType.DIRECT, None
        elif source_ids and transform_type == TransformType.NOT_NEEDED:
            transform_type = TransformType.CONCAT if len(source_ids) > 1 else TransformType.DIRECT
            if "rule" not in row.model_fields_set:
                rule = None
    else:
        transform_type = TransformType.DIRECT
    return transform_type, _clean(rule)


def link_problem(
    row: MappingRow, mapping: Mapping | None, transform_type: TransformType, rule: str | None
) -> str | None:
    """US-1701: a row that uses a reusable rule can't change its type or text without being
    detached. Clearing the row is fine: that ends the link with it."""
    if mapping is None or mapping.rule_id is None or "rule_id" in row.model_fields_set:
        return None
    if transform_type == TransformType.DIRECT and row.source_field_ids == []:
        return None
    if (transform_type, rule) == (mapping.transform_type, mapping.rule):
        return None
    return "it uses a reusable rule: detach it before changing its type or rule"


async def _use_rules(db: AsyncSession, flow_id: uuid.UUID, rows: list[MappingRow]) -> None:
    """US-1701: gives the rows that pick a reusable rule its type and text. The rules stay
    locked until the commit, so an edit of a rule can't miss a row that is being linked."""
    wanted = {r.rule_id for r in rows if r.rule_id}
    if not wanted:
        return
    found = await db.scalars(
        select(MappingRule)
        .join(Flow, Flow.project_id == MappingRule.project_id)
        .where(Flow.id == flow_id, MappingRule.id.in_(wanted))
        .with_for_update(read=True, of=MappingRule)
    )
    rules = {r.id: r for r in found}
    if wanted - rules.keys():
        raise InvalidMapping("That reusable rule isn't in this project. Reload and pick again.")
    for row in rows:
        if row.rule_id:
            row.transform_type = TransformType(rules[row.rule_id].transform_type)
            row.rule = rules[row.rule_id].rule


async def save_hop(
    db: AsyncSession,
    flow_id: uuid.UUID,
    source_id: uuid.UUID,
    target_id: uuid.UUID,
    data: HopSave,
) -> None:
    """Sets the sources, type and rule of the given target rows in one transaction (a grid
    edit or a pasted column). A ``direct`` row with no sources is "not mapped": its mapping
    goes, unless it holds a note or an open question (US-405). Every other row must pass
    ``rule_problem`` (US-402), or nothing is saved."""
    try:
        await write_hop(db, flow_id, source_id, target_id, data)
        await db.commit()
    except IntegrityError as e:  # a field was deleted since the checks
        await db.rollback()
        raise InvalidMapping(
            "A field changed while saving. Reload the mappings and try again."
        ) from e


async def write_hop(
    db: AsyncSession,
    flow_id: uuid.UUID,
    source_id: uuid.UUID,
    target_id: uuid.UUID,
    data: HopSave,
    *,
    question_fallback: str | None = DEFAULT_QUESTION_TEXT,
) -> None:
    """``save_hop`` without the commit, so the mapping import (US-503) can preview a file by
    rolling the same writes back. May raise IntegrityError on flush.

    A row sent with ``open_question=true`` is kept even when unmapped and, unless it already
    has an unresolved question, gets an Open question whose text is its note, else
    ``question_fallback`` (US-2106). With ``question_fallback=None`` the row is only kept: the
    caller adds the question itself."""
    source, target = await _hop_nodes(db, flow_id, source_id, target_id, lock=True)
    source_ds, target_ds = source.dataset_id, target.dataset_id
    if source_ds is None or target_ds is None:
        unlinked = source if source_ds is None else target
        raise InvalidMapping(f"Link a dataset to node {unlinked.position} before mapping.")

    targets = [r.target_field_id for r in data.rows]
    if len(set(targets)) != len(targets):
        raise InvalidMapping("Each target field can appear only once in one save.")
    target_paths = await _field_paths(db, target_ds)
    if stray := set(targets) - target_paths.keys():
        raise InvalidMapping(
            f"{_plural(len(stray), 'target field')} not in node {target.position}'s dataset."
        )
    existing = {m.target_field_id: m for m in await _hop_mappings(db, source, target)}
    # US-405: a row that leaves its sources out (a note or flag edit) keeps the saved ones, so
    # it can't undo someone else's mapping with a stale copy.
    kept_sources = await _sources_of(
        db,
        [
            existing[r.target_field_id].id
            for r in data.rows
            if r.source_field_ids is None and r.target_field_id in existing
        ],
    )
    rows = {
        r.target_field_id: list(dict.fromkeys(r.source_field_ids))
        if r.source_field_ids is not None
        else kept_sources.get(m.id, [])
        if (m := existing.get(r.target_field_id))
        else []
        for r in data.rows
    }
    data_rows = {r.target_field_id: r for r in data.rows}
    picked = {f for ids in rows.values() for f in ids}
    if stray := picked - (await _field_paths(db, source_ds)).keys():
        raise InvalidMapping(
            f"{_plural(len(stray), 'source field')} not in node {source.position}'s dataset."
        )

    await _use_rules(db, flow_id, data.rows)
    resolved = {t: _resolve(data_rows[t], existing.get(t), rows[t]) for t in rows}
    problems = [
        f"{target_paths[t]}: {problem}"
        for t, (kind, rule) in resolved.items()
        if (
            problem := rule_problem(kind, rule, len(rows[t]))
            or link_problem(data_rows[t], existing.get(t), kind, rule)
        )
    ]
    if problems:
        more = f" (and {_plural(len(problems) - 1, 'more row')})" if len(problems) > 1 else ""
        raise InvalidMapping(f"{problems[0]}{more}.")

    touched = [existing[t].id for t in rows if t in existing]
    q_counts = await question_counts_for_mappings(db, touched)
    if touched:
        await db.execute(delete(MappingSource).where(MappingSource.mapping_id.in_(touched)))
    kept: list[tuple[Mapping, list[uuid.UUID]]] = []
    asks: list[tuple[Mapping, str]] = []
    for target_field_id, source_ids in rows.items():
        mapping = existing.get(target_field_id)
        transform_type, rule = resolved[target_field_id]
        note, wants_question = _annotations(data_rows[target_field_id], mapping)
        open_q_count, total_q_count = (
            q_counts.get(mapping.id, (0, 0)) if mapping is not None else (0, 0)
        )
        # "Not mapped" with nothing to say about it: the row goes. With a note, any question
        # history (US-2101/US-2108) or a question asked now, it stays unmapped.
        if (
            not is_mapped(transform_type, len(source_ids))
            and not note
            and total_q_count == 0
            and not wants_question
        ):
            if mapping is not None:
                await db.delete(mapping)
            continue
        if mapping is None:
            mapping = Mapping(
                id=uuid.uuid4(),
                flow_id=flow_id,
                source_node_id=source.id,
                target_node_id=target.id,
                target_field_id=target_field_id,
            )
            db.add(mapping)
        else:
            flag_modified(mapping, "transform_type")  # new sources = an edit: restamp it
        mapping.transform_type = transform_type.value
        mapping.rule = rule
        if "rule_id" in data_rows[target_field_id].model_fields_set:
            mapping.rule_id = data_rows[target_field_id].rule_id
        elif transform_type == TransformType.DIRECT:  # the row was cleared
            mapping.rule_id = None
        mapping.note = note
        kept.append((mapping, source_ids))
        if wants_question and open_q_count == 0 and question_fallback is not None:
            asks.append((mapping, note or question_fallback))
    await db.flush()  # mappings first: sources reference them
    actor_id = current_actor_id.get()
    db.add_all(
        Question(
            id=uuid.uuid4(),
            target_type=QuestionTargetType.MAPPING.value,
            mapping_id=m.id,
            text=text,
            asked_by_id=actor_id,
        )
        for m, text in asks
    )
    db.add_all(
        MappingSource(mapping_id=m.id, position=i, field_id=f)
        for m, source_ids in kept
        for i, f in enumerate(source_ids, start=1)
    )
    await db.flush()


async def open_questions(db: AsyncSession, flow_id: uuid.UUID) -> list[OpenQuestion]:
    """US-405/US-2101/US-2102: all open questions visible in a flow — mapping rows, hops,
    the flow itself, plus shared catalogue datasets and fields used by nodes in the flow.

    Option A compatibility: rows still using the legacy ``mapping.open_question`` flag with no
    ``question`` records yet are also included until US-2108 removes the flag.
    """
    flow = await db.get(Flow, flow_id)
    if flow is None:
        raise FlowNotFound()
    source_count = (
        select(func.count())
        .where(MappingSource.mapping_id == Mapping.id)
        .correlate(Mapping)
        .scalar_subquery()
    )
    items: list[OpenQuestion] = []
    owner_map: dict[uuid.UUID, AuditActor] = {}
    owner_user_ids = {
        uid
        for uid in (
            await db.scalars(
                select(Question.owner_user_id).where(
                    Question.owner_user_id.is_not(None),
                    Question.status.in_(UNRESOLVED_STATUS_VALUES),
                )
            )
        ).all()
        if uid is not None
    }
    if owner_user_ids:
        owner_map = {
            row.id: AuditActor(id=row.id, username=row.username)
            for row in (
                await db.execute(select(User.id, User.username).where(User.id.in_(owner_user_ids)))
            ).all()
        }

    def _owner_fields(q: Question) -> dict:
        return {
            "owner_user": owner_map.get(q.owner_user_id) if q.owner_user_id else None,
            "owner_text": q.owner_text,
            "due_date": q.due_date,
            "days_open": compute_days_open(q.asked_at, q.status, q.answered_at),
            "overdue": is_overdue(q.status, q.due_date),
        }

    # 1. Mapping-row questions in this flow
    mapping_rows = await db.execute(
        select(
            Question,
            Mapping,
            FlowNode.position,
            Field.path,
            source_count,
            User.id,
            User.username,
        )
        .join(Mapping, Mapping.id == Question.mapping_id)
        .join(FlowNode, FlowNode.id == Mapping.target_node_id)
        .join(Field, Field.id == Mapping.target_field_id)
        .outerjoin(User, User.id == Question.asked_by_id)
        .where(
            Question.target_type == QuestionTargetType.MAPPING.value,
            Mapping.flow_id == flow_id,
            Question.status.in_(UNRESOLVED_STATUS_VALUES),
        )
        .order_by(FlowNode.position, Field.path, Question.asked_at, Question.id)
    )
    items.extend(
        OpenQuestion(
            target_type=QuestionTargetType.MAPPING,
            mapping_id=m.id,
            source_node_id=m.source_node_id,
            target_node_id=m.target_node_id,
            target_position=position,
            target_field_id=m.target_field_id,
            target_path=path,
            target_label=path,
            note=q.text,
            mapped=is_mapped(m.transform_type, count),
            updated_at=q.updated_at,
            question_id=q.id,
            text=q.text,
            status=QuestionStatus(q.status),
            answer=q.answer,
            asked_by=AuditActor(id=uid, username=uname) if uid and uname else None,
            asked_at=q.asked_at,
            **_owner_fields(q),
        )
        for q, m, position, path, count, uid, uname in mapping_rows.all()
    )

    # 2. Flow-level questions
    flow_rows = await db.execute(
        select(Question, User.id, User.username)
        .outerjoin(User, User.id == Question.asked_by_id)
        .where(
            Question.target_type == QuestionTargetType.FLOW.value,
            Question.flow_id == flow_id,
            Question.status.in_(UNRESOLVED_STATUS_VALUES),
        )
        .order_by(Question.asked_at, Question.id)
    )
    items.extend(
        OpenQuestion(
            target_type=QuestionTargetType.FLOW,
            target_position=0,
            target_path="",
            target_label=flow.name,
            note=q.text,
            mapped=False,
            updated_at=q.updated_at,
            question_id=q.id,
            text=q.text,
            status=QuestionStatus(q.status),
            answer=q.answer,
            asked_by=AuditActor(id=uid, username=uname) if uid and uname else None,
            asked_at=q.asked_at,
            **_owner_fields(q),
        )
        for q, uid, uname in flow_rows.all()
    )

    # 4. Hop-level questions
    hop_rows = await db.execute(
        select(Question, User.id, User.username)
        .outerjoin(User, User.id == Question.asked_by_id)
        .where(
            Question.target_type == QuestionTargetType.HOP.value,
            Question.flow_id == flow_id,
            Question.status.in_(UNRESOLVED_STATUS_VALUES),
        )
        .order_by(Question.asked_at, Question.id)
    )
    hop_data = hop_rows.all()
    if hop_data:
        node_pos = {
            nid: pos
            for nid, pos in (
                await db.execute(
                    select(FlowNode.id, FlowNode.position).where(FlowNode.flow_id == flow_id)
                )
            ).all()
        }
        items.extend(
            OpenQuestion(
                target_type=QuestionTargetType.HOP,
                source_node_id=q.source_node_id,
                target_node_id=q.target_node_id,
                target_position=node_pos.get(q.target_node_id, 0) if q.target_node_id else 0,
                target_path="",
                target_label=(
                    f"Hop {node_pos.get(q.source_node_id, '?')}"
                    f" → {node_pos.get(q.target_node_id, '?')}"
                ),
                note=q.text,
                mapped=False,
                updated_at=q.updated_at,
                question_id=q.id,
                text=q.text,
                status=QuestionStatus(q.status),
                answer=q.answer,
                asked_by=AuditActor(id=uid, username=uname) if uid and uname else None,
                asked_at=q.asked_at,
                **_owner_fields(q),
            )
            for q, uid, uname in hop_data
        )

    # 5. Shared catalogue datasets & fields linked to any node in this flow
    flow_dataset_ids = select(FlowNode.dataset_id).where(
        FlowNode.flow_id == flow_id, FlowNode.dataset_id.is_not(None)
    )
    ds_rows = await db.execute(
        select(Question, Dataset.name, User.id, User.username)
        .join(Dataset, Dataset.id == Question.dataset_id)
        .outerjoin(User, User.id == Question.asked_by_id)
        .where(
            Question.target_type == QuestionTargetType.DATASET.value,
            Question.dataset_id.in_(flow_dataset_ids),
            Question.status.in_(UNRESOLVED_STATUS_VALUES),
        )
        .order_by(Dataset.name, Question.asked_at, Question.id)
    )
    items.extend(
        OpenQuestion(
            target_type=QuestionTargetType.DATASET,
            dataset_id=q.dataset_id,
            target_position=0,
            target_path="",
            target_label=ds_name,
            note=q.text,
            mapped=False,
            updated_at=q.updated_at,
            question_id=q.id,
            text=q.text,
            status=QuestionStatus(q.status),
            answer=q.answer,
            asked_by=AuditActor(id=uid, username=uname) if uid and uname else None,
            asked_at=q.asked_at,
            **_owner_fields(q),
        )
        for q, ds_name, uid, uname in ds_rows.all()
    )

    field_rows = await db.execute(
        select(Question, Field.path, Dataset.name, Dataset.id, User.id, User.username)
        .join(Field, Field.id == Question.field_id)
        .join(Dataset, Dataset.id == Field.dataset_id)
        .outerjoin(User, User.id == Question.asked_by_id)
        .where(
            Question.target_type == QuestionTargetType.FIELD.value,
            Field.dataset_id.in_(flow_dataset_ids),
            Question.status.in_(UNRESOLVED_STATUS_VALUES),
        )
        .order_by(Dataset.name, Field.path, Question.asked_at, Question.id)
    )
    items.extend(
        OpenQuestion(
            target_type=QuestionTargetType.FIELD,
            field_id=q.field_id,
            dataset_id=ds_id,
            target_position=0,
            target_path=f_path,
            target_label=f"{ds_name}.{f_path}",
            note=q.text,
            mapped=False,
            updated_at=q.updated_at,
            question_id=q.id,
            text=q.text,
            status=QuestionStatus(q.status),
            answer=q.answer,
            asked_by=AuditActor(id=uid, username=uname) if uid and uname else None,
            asked_at=q.asked_at,
            **_owner_fields(q),
        )
        for q, f_path, ds_name, ds_id, uid, uname in field_rows.all()
    )

    order = {
        QuestionTargetType.MAPPING: 0,
        QuestionTargetType.HOP: 1,
        QuestionTargetType.FLOW: 2,
        QuestionTargetType.FIELD: 3,
        QuestionTargetType.DATASET: 4,
    }
    items.sort(
        key=lambda oq: (
            order.get(oq.target_type, 9),
            oq.target_position,
            oq.target_path,
            str(oq.question_id or oq.mapping_id),
        )
    )
    return items
