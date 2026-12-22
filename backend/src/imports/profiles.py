"""US-1802: Service helpers for project-scoped and global Import Profiles."""

from __future__ import annotations

import uuid

from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.exceptions import Conflict, NotFound
from src.imports.mapper import auto_match_headers, missing_required_columns, normalize_header
from src.imports.models import ImportProfile
from src.imports.schemas import ImportProfileCreate, ImportProfileUpdate
from src.imports.templates import TEMPLATES, TemplateKind
from src.projects.models import Project


def match_profile_to_headers(
    headers: list[str],
    column_map: dict[str, str],
    kind: TemplateKind,
) -> tuple[list[tuple[str | None, str | None]], list[str], list[str]]:
    """Apply a saved profile's normalized ``column_map`` onto ``headers``.

    Returns ``(matches, missing_required, unmatched_headers)`` where ``matches`` holds
    ``(target_column, match_kind)`` per header with ``match_kind`` of ``"profile"`` or ``None``.
    """
    template = TEMPLATES[kind]
    allowed = {c.name for c in template.columns} | set(template.export_only)
    norm_map = {
        normalize_header(k): v.strip().lower() for k, v in column_map.items() if isinstance(v, str)
    }

    used: set[str] = set()
    matches: list[tuple[str | None, str | None]] = []
    unmatched: list[str] = []

    for h in headers:
        norm = normalize_header(h)
        if norm in norm_map:
            target = norm_map[norm]
            if not target or target == "ignore":
                matches.append((None, "profile"))
                continue
            if target in allowed and target not in used:
                used.add(target)
                matches.append((target, "profile"))
                continue
        matches.append((None, None))
        unmatched.append(h)

    missing = missing_required_columns(kind, used)
    return matches, missing, unmatched


def inspect_headers_with_optional_profile(
    headers: list[str],
    kind: TemplateKind,
    profile_column_map: dict[str, str] | None,
) -> tuple[list[tuple[str | None, str | None]], list[str], list[str]]:
    """Use saved profile mapping when present, otherwise fall back to auto-matching."""
    if profile_column_map is not None:
        return match_profile_to_headers(headers, profile_column_map, kind)
    matches = auto_match_headers(headers, kind)
    mapped = {target for target, _ in matches if target is not None}
    unmatched = [h for h, (t, _) in zip(headers, matches, strict=True) if t is None]
    return matches, missing_required_columns(kind, mapped), unmatched


async def list_profiles(
    db: AsyncSession,
    kind: TemplateKind | None = None,
    project_id: uuid.UUID | None = None,
) -> list[ImportProfile]:
    """Return global profiles plus private profiles belonging only to ``project_id``."""
    stmt = select(ImportProfile)
    if kind is not None:
        stmt = stmt.where(ImportProfile.import_kind == kind.value)
    if project_id is not None:
        stmt = stmt.where(
            or_(
                ImportProfile.scope == "global",
                (ImportProfile.scope == "project") & (ImportProfile.project_id == project_id),
            )
        )
    else:
        stmt = stmt.where(ImportProfile.scope == "global")
    stmt = stmt.order_by(ImportProfile.scope.asc(), func.lower(ImportProfile.name).asc())
    return list((await db.scalars(stmt)).all())


async def get_profile(db: AsyncSession, profile_id: uuid.UUID) -> ImportProfile:
    profile = await db.get(ImportProfile, profile_id)
    if profile is None:
        raise NotFound("Import profile not found.")
    return profile


async def create_profile(db: AsyncSession, data: ImportProfileCreate) -> ImportProfile:
    project = await db.get(Project, data.project_id)
    if project is None:
        raise NotFound("Project not found.")
    normalized_map = {normalize_header(k): v.strip() for k, v in data.column_map.items()}
    profile = ImportProfile(
        name=data.name.strip(),
        import_kind=data.import_kind.value,
        scope="project",
        project_id=data.project_id,
        sheet_selector=data.sheet_selector.strip() if data.sheet_selector else None,
        header_row=data.header_row,
        column_map=normalized_map,
        defaults=data.defaults,
        options=data.options,
    )
    db.add(profile)
    try:
        await db.commit()
    except IntegrityError as e:
        await db.rollback()
        raise Conflict(
            f'An import profile named "{profile.name}" already exists for '
            f"{data.import_kind.value} in this project."
        ) from e
    await db.refresh(profile)
    return profile


async def update_profile(
    db: AsyncSession, profile_id: uuid.UUID, data: ImportProfileUpdate
) -> ImportProfile:
    profile = await get_profile(db, profile_id)
    if data.name is not None:
        profile.name = data.name.strip()
    if data.sheet_selector is not None:
        profile.sheet_selector = data.sheet_selector.strip() or None
    if data.header_row is not None:
        profile.header_row = data.header_row
    if data.column_map is not None:
        profile.column_map = {normalize_header(k): v.strip() for k, v in data.column_map.items()}
    if data.defaults is not None:
        profile.defaults = data.defaults
    if data.options is not None:
        profile.options = data.options
    try:
        await db.commit()
    except IntegrityError as e:
        await db.rollback()
        raise Conflict(f'An import profile named "{profile.name}" already exists.') from e
    await db.refresh(profile)
    return profile


async def delete_profile(db: AsyncSession, profile_id: uuid.UUID) -> None:
    profile = await get_profile(db, profile_id)
    await db.delete(profile)
    await db.commit()


async def promote_profile(db: AsyncSession, profile_id: uuid.UUID) -> ImportProfile:
    profile = await get_profile(db, profile_id)
    if profile.scope == "global":
        return profile
    existing = await db.scalar(
        select(ImportProfile).where(
            ImportProfile.scope == "global",
            ImportProfile.import_kind == profile.import_kind,
            func.lower(ImportProfile.name) == profile.name.lower(),
        )
    )
    if existing is not None:
        raise Conflict(
            f'A global {profile.import_kind} import profile named "{profile.name}" already exists.'
        )
    profile.scope = "global"
    profile.project_id = None
    try:
        await db.commit()
    except IntegrityError as e:
        await db.rollback()
        raise Conflict(
            f'A global {profile.import_kind} import profile named "{profile.name}" already exists.'
        ) from e
    await db.refresh(profile)
    return profile
