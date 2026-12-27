import uuid
from typing import Annotated

from fastapi import APIRouter, Query, Response

from src.auth.dependencies import CurrentUser, DbSession, Writer
from src.catalogue import service
from src.catalogue.constants import DatasetKind, SystemKind
from src.catalogue.schemas import (
    CatalogueTreeResult,
    DatasetCreate,
    DatasetOut,
    DatasetUpdate,
    FieldCreate,
    FieldOut,
    FieldUpdate,
    FieldUsage,
    SearchEntity,
    SearchResult,
    SystemCreate,
    SystemOut,
    SystemUpdate,
)

router = APIRouter(prefix="/systems", tags=["catalogue"])


@router.get("", response_model=list[SystemOut])
async def list_systems(_: CurrentUser, db: DbSession) -> list[SystemOut]:
    return await service.to_out(db, await service.list_systems(db))


@router.post("", response_model=SystemOut, status_code=201)
async def create_system(body: SystemCreate, _: Writer, db: DbSession) -> SystemOut:
    return (await service.to_out(db, [await service.create_system(db, body)]))[0]


@router.get("/{system_id}", response_model=SystemOut)
async def get_system(system_id: uuid.UUID, _: CurrentUser, db: DbSession) -> SystemOut:
    return (await service.to_out(db, [await service.get_system(db, system_id)]))[0]


@router.patch("/{system_id}", response_model=SystemOut)
async def update_system(
    system_id: uuid.UUID, body: SystemUpdate, _: Writer, db: DbSession
) -> SystemOut:
    return (await service.to_out(db, [await service.update_system(db, system_id, body)]))[0]


@router.delete(
    "/{system_id}",
    status_code=204,
    responses={409: {"description": "Used by flows or still has datasets; detail lists them"}},
)
async def delete_system(system_id: uuid.UUID, _: Writer, db: DbSession) -> Response:
    await service.delete_system(db, system_id)
    return Response(status_code=204)


datasets_router = APIRouter(tags=["catalogue"])


@datasets_router.get("/systems/{system_id}/datasets", response_model=list[DatasetOut])
async def list_datasets(system_id: uuid.UUID, _: CurrentUser, db: DbSession) -> list[DatasetOut]:
    return await service.datasets_to_out(db, await service.list_datasets(db, system_id))


@datasets_router.post("/systems/{system_id}/datasets", response_model=DatasetOut, status_code=201)
async def create_dataset(
    system_id: uuid.UUID, body: DatasetCreate, _: Writer, db: DbSession
) -> DatasetOut:
    dataset = await service.create_dataset(db, system_id, body)
    return (await service.datasets_to_out(db, [dataset]))[0]


@datasets_router.get("/datasets/{dataset_id}", response_model=DatasetOut)
async def get_dataset(dataset_id: uuid.UUID, _: CurrentUser, db: DbSession) -> DatasetOut:
    return (await service.datasets_to_out(db, [await service.get_dataset(db, dataset_id)]))[0]


@datasets_router.get("/datasets/{dataset_id}/usage", response_model=list[FieldUsage])
async def dataset_usage(dataset_id: uuid.UUID, _: CurrentUser, db: DbSession) -> list[FieldUsage]:
    """US-205: every mapping that uses any field of this dataset."""
    return await service.dataset_usage(db, dataset_id)


@datasets_router.patch("/datasets/{dataset_id}", response_model=DatasetOut)
async def update_dataset(
    dataset_id: uuid.UUID, body: DatasetUpdate, _: Writer, db: DbSession
) -> DatasetOut:
    dataset = await service.update_dataset(db, dataset_id, body)
    return (await service.datasets_to_out(db, [dataset]))[0]


@datasets_router.delete(
    "/datasets/{dataset_id}",
    status_code=204,
    responses={409: {"description": "Used by flows or still has fields; detail lists them"}},
)
async def delete_dataset(dataset_id: uuid.UUID, _: Writer, db: DbSession) -> Response:
    await service.delete_dataset(db, dataset_id)
    return Response(status_code=204)


fields_router = APIRouter(tags=["catalogue"])


@fields_router.get("/datasets/{dataset_id}/fields", response_model=list[FieldOut])
async def list_fields(dataset_id: uuid.UUID, _: CurrentUser, db: DbSession) -> list[FieldOut]:
    return await service.fields_to_out(db, await service.list_fields(db, dataset_id))


@fields_router.post("/datasets/{dataset_id}/fields", response_model=FieldOut, status_code=201)
async def create_field(
    dataset_id: uuid.UUID, body: FieldCreate, _: Writer, db: DbSession
) -> FieldOut:
    field = await service.create_field(db, dataset_id, body)
    return (await service.fields_to_out(db, [field]))[0]


@fields_router.get("/fields/{field_id}", response_model=FieldOut)
async def get_field(field_id: uuid.UUID, _: CurrentUser, db: DbSession) -> FieldOut:
    return (await service.fields_to_out(db, [await service.get_field(db, field_id)]))[0]


@fields_router.get("/fields/{field_id}/usage", response_model=list[FieldUsage])
async def field_usage(field_id: uuid.UUID, _: CurrentUser, db: DbSession) -> list[FieldUsage]:
    """US-205: every flow, node pair and mapping that uses this field."""
    return await service.field_usage(db, field_id)


@fields_router.patch("/fields/{field_id}", response_model=FieldOut)
async def update_field(
    field_id: uuid.UUID, body: FieldUpdate, _: Writer, db: DbSession
) -> FieldOut:
    field = await service.update_field(db, field_id, body)
    return (await service.fields_to_out(db, [field]))[0]


@fields_router.delete(
    "/fields/{field_id}",
    status_code=204,
    responses={409: {"description": "Used by mappings or has nested fields; detail lists them"}},
)
async def delete_field(field_id: uuid.UUID, _: Writer, db: DbSession) -> Response:
    await service.delete_field(db, field_id)
    return Response(status_code=204)


search_router = APIRouter(prefix="/catalogue", tags=["catalogue"])


@search_router.get("/search", response_model=SearchResult)
async def search_catalogue(
    _: CurrentUser,
    db: DbSession,
    q: Annotated[
        str | None, Query(max_length=200, description="Text in name, path or description")
    ] = None,
    entity: Annotated[
        list[SearchEntity] | None, Query(description="Which levels to return")
    ] = None,
    system_kind: Annotated[list[SystemKind] | None, Query()] = None,
    dataset_kind: Annotated[list[DatasetKind] | None, Query()] = None,
    data_type: Annotated[
        str | None, Query(max_length=64, description="Starts with, any case")
    ] = None,
    sensitive: Annotated[
        bool, Query(description="US-2201: only fields flagged as sensitive (PII)")
    ] = False,
    project_id: Annotated[
        uuid.UUID | None, Query(description="US-903: only systems shared with this project")
    ] = None,
    limit: Annotated[int, Query(ge=1, le=service.SEARCH_LIMIT_MAX)] = 100,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> SearchResult:
    """US-206: filter systems, datasets and fields; each hit carries its full path."""
    return await service.search_catalogue(
        db,
        q=q,
        entities=set(entity or ("system", "dataset", "field")),
        system_kinds=set(system_kind or ()),
        dataset_kinds=set(dataset_kind or ()),
        data_type=data_type,
        limit=limit,
        offset=offset,
        sensitive_only=sensitive,
        project_id=project_id,
    )


@search_router.get("/data-types", response_model=list[str])
async def data_types(_: CurrentUser, db: DbSession) -> list[str]:
    """Data types already used by fields, for the filter's suggestions."""
    return await service.field_data_types(db)


@search_router.get("/tree", response_model=CatalogueTreeResult)
async def catalogue_tree(
    _: CurrentUser,
    db: DbSession,
    q: Annotated[
        str | None, Query(max_length=200, description="Text in name, path or description")
    ] = None,
    entity: Annotated[list[SearchEntity] | None, Query(description="Which levels to match")] = None,
    system_kind: Annotated[list[SystemKind] | None, Query()] = None,
    dataset_kind: Annotated[list[DatasetKind] | None, Query()] = None,
    data_type: Annotated[
        str | None, Query(max_length=64, description="Starts with, any case")
    ] = None,
    sensitive: Annotated[
        bool, Query(description="US-2201: only fields flagged as sensitive (PII)")
    ] = False,
) -> CatalogueTreeResult:
    """US-207: full or filtered System -> Dataset -> Field hierarchy with match flags."""
    return await service.get_catalogue_tree(
        db,
        q=q,
        entities=set(entity or ("system", "dataset", "field")),
        system_kinds=set(system_kind or ()),
        dataset_kinds=set(dataset_kind or ()),
        data_type=data_type,
        sensitive_only=sensitive,
    )
