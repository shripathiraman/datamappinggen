"""Pydantic schemas for US-606: import API fields from sample JSON, OpenAPI 3.x, or JSON Schema."""

from typing import Literal

from pydantic import Field

from src.catalogue.schemas import FieldOut
from src.schemas import CustomModel

SchemaSourceKind = Literal["sample_json", "openapi", "json_schema"]
BodyKind = Literal["request", "response"]


class SchemaInspectRequest(CustomModel):
    content: str = Field(min_length=1, max_length=5_000_000)


class OpenApiBodyOption(CustomModel):
    id: str
    kind: BodyKind
    status_code: str | None = None
    content_type: str
    description: str | None = None


class OpenApiOperationOption(CustomModel):
    method: str
    path: str
    operation_id: str | None = None
    summary: str | None = None
    bodies: list[OpenApiBodyOption]


class SchemaInspectResponse(CustomModel):
    format: Literal["openapi", "json_schema"]
    operations: list[OpenApiOperationOption] = Field(default_factory=list)


class SchemaImportRequest(CustomModel):
    kind: SchemaSourceKind
    content: str = Field(min_length=1, max_length=5_000_000)
    # Required when kind == "openapi"
    method: str | None = None
    operation_path: str | None = None
    body_kind: BodyKind | None = None
    status_code: str | None = None
    content_type: str | None = None


class SchemaFieldDiff(CustomModel):
    path: str
    name: str
    parent_path: str | None = None
    is_array: bool
    data_type: str
    nullable: bool
    description: str | None = None
    example: str | None = None
    changes: list[str] = Field(default_factory=list)


class SchemaPreviewCounts(CustomModel):
    new: int
    changed: int
    unchanged: int


class SchemaPreviewResponse(CustomModel):
    counts: SchemaPreviewCounts
    new: list[SchemaFieldDiff]
    changed: list[SchemaFieldDiff]
    unchanged: list[SchemaFieldDiff]
    warnings: list[str] = Field(default_factory=list)


class SchemaApplyResponse(CustomModel):
    created: int
    updated: int
    unchanged: int
    warnings: list[str] = Field(default_factory=list)
    fields: list[FieldOut]
