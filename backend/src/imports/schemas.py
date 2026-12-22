import uuid
from typing import Any, Literal

from pydantic import Field

from src.imports.templates import TemplateKind
from src.schemas import CustomModel


class TemplateColumnOut(CustomModel):
    name: str
    required: bool
    description: str
    example: str
    choices: list[str]


class TemplateOut(CustomModel):
    kind: TemplateKind
    title: str
    summary: str
    xlsx_url: str
    csv_url: str
    columns: list[TemplateColumnOut]


class FieldImportRow(CustomModel):
    """US-502: what the import does (or did) with one row of the file."""

    row: int
    system: str
    dataset: str
    path: str
    status: Literal["new", "update", "unchanged", "error"]
    messages: list[str]
    creates_system: bool
    creates_dataset: bool
    creates_parents: list[str]


class FieldImportCounts(CustomModel):
    new: int
    update: int
    unchanged: int
    error: int


class FieldImportResult(CustomModel):
    """``committed`` is false for a preview: nothing was saved."""

    committed: bool
    counts: FieldImportCounts
    systems_created: list[str]
    datasets_created: list[str]
    rows: list[FieldImportRow]


class MappingImportRow(CustomModel):
    """US-503: what the mapping import does (or did) with one row of the file."""

    row: int
    target_path: str
    source_paths: list[str]
    transform_type: str | None
    status: Literal["new", "update", "unchanged", "skip", "error"]
    messages: list[str]
    creates_target: bool
    creates_fields: list[str]


class MappingImportCounts(CustomModel):
    new: int
    update: int
    unchanged: int
    skip: int
    error: int


class MappingImportResult(CustomModel):
    """``committed`` is false for a preview: nothing was saved."""

    committed: bool
    counts: MappingImportCounts
    fields_created: int
    rows: list[MappingImportRow]


class ImportJobOut(CustomModel):
    """US-504: an import running in the background. ``total`` is null until the file has been
    read; ``processed`` counts the rows checked so far. When ``status`` is done, ``result`` is
    what the preview or import route would have returned, and ``error_report_url`` (when some
    rows were rejected) downloads those rows with an ``error`` column. When it is failed,
    ``error`` says why and nothing was saved."""

    id: uuid.UUID
    kind: TemplateKind
    preview: bool
    status: Literal["queued", "running", "done", "failed"]
    processed: int
    total: int | None
    error: str | None
    result: FieldImportResult | MappingImportResult | None
    error_rows: int
    error_report_url: str | None


class InspectColumnOut(CustomModel):
    """US-1801: one incoming spreadsheet column with sample values and auto-match result."""

    index: int
    header: str
    normalized: str
    samples: list[str]
    suggested_target: str | None
    match_kind: Literal["exact", "normalized", "synonym", "profile"] | None


class InspectTargetColumnOut(CustomModel):
    name: str
    required: bool


class ImportInspectOut(CustomModel):
    """US-1801/US-1802: inspection metadata returned before previewing a spreadsheet."""

    kind: TemplateKind
    format: Literal["xlsx", "csv"]
    sheets: list[str]
    sheet: str
    header_row: int
    columns: list[InspectColumnOut]
    target_columns: list[InspectTargetColumnOut]
    missing_required: list[str]
    unmatched_headers: list[str] = Field(default_factory=list)
    profile_id: uuid.UUID | None = None


class ImportProfileCreate(CustomModel):
    """US-1802: create a project-scoped reusable import profile."""

    name: str = Field(min_length=1, max_length=128)
    import_kind: TemplateKind
    project_id: uuid.UUID
    sheet_selector: str | None = Field(default=None, max_length=128)
    header_row: int = Field(default=1, ge=1)
    column_map: dict[str, str] = Field(default_factory=dict)
    defaults: dict[str, Any] = Field(default_factory=dict)
    options: dict[str, Any] = Field(default_factory=dict)


class ImportProfileUpdate(CustomModel):
    """US-1802: update an existing import profile."""

    name: str | None = Field(default=None, min_length=1, max_length=128)
    sheet_selector: str | None = Field(default=None, max_length=128)
    header_row: int | None = Field(default=None, ge=1)
    column_map: dict[str, str] | None = None
    defaults: dict[str, Any] | None = None
    options: dict[str, Any] | None = None


class ImportProfileOut(CustomModel):
    """US-1802: saved project-scoped or global import profile."""

    id: uuid.UUID
    name: str
    import_kind: TemplateKind
    scope: Literal["project", "global"]
    project_id: uuid.UUID | None
    sheet_selector: str | None
    header_row: int
    column_map: dict[str, str]
    defaults: dict[str, Any]
    options: dict[str, Any]
