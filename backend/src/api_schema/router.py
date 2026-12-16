"""API routes for US-606: inspect, preview, and apply API schemas to a dataset."""

import uuid

from fastapi import APIRouter

from src.api_schema import parser, service
from src.api_schema.schemas import (
    SchemaApplyResponse,
    SchemaImportRequest,
    SchemaInspectRequest,
    SchemaInspectResponse,
    SchemaPreviewResponse,
)
from src.auth.dependencies import DbSession, Writer
from src.catalogue.service import get_dataset

router = APIRouter(prefix="/datasets/{dataset_id}/schema", tags=["api-schema"])


@router.post("/inspect", response_model=SchemaInspectResponse)
async def inspect_schema(
    dataset_id: uuid.UUID, body: SchemaInspectRequest, _: Writer, db: DbSession
) -> SchemaInspectResponse:
    """Inspect an OpenAPI 3.x or JSON Schema document to list operations and bodies."""
    await get_dataset(db, dataset_id)
    return parser.inspect_schema_document(body.content)


@router.post("/preview", response_model=SchemaPreviewResponse)
async def preview_schema(
    dataset_id: uuid.UUID, body: SchemaImportRequest, _: Writer, db: DbSession
) -> SchemaPreviewResponse:
    """Preview new, changed, and unchanged fields before applying a schema import."""
    return await service.preview_schema_import(db, dataset_id, body)


@router.post("/apply", response_model=SchemaApplyResponse)
async def apply_schema(
    dataset_id: uuid.UUID, body: SchemaImportRequest, _: Writer, db: DbSession
) -> SchemaApplyResponse:
    """Create new fields (with parent links) and update changed fields in one transaction."""
    return await service.apply_schema_import(db, dataset_id, body)
