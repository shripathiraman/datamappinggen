from typing import Annotated

from fastapi import APIRouter, Query

from src.auth.dependencies import CurrentUser, DbSession
from src.search import service
from src.search.schemas import GlobalSearchResult

router = APIRouter(prefix="/search", tags=["search"])


@router.get("", response_model=GlobalSearchResult)
async def global_search(
    _: CurrentUser,
    db: DbSession,
    q: Annotated[
        str,
        Query(
            min_length=1,
            max_length=200,
            description="Text in a name, path, description, rule or note",
        ),
    ],
    limit: Annotated[int, Query(ge=1, le=service.GLOBAL_SEARCH_LIMIT_MAX)] = 10,
) -> GlobalSearchResult:
    """US-701: one search across systems, datasets, fields, flows and
    mapping texts (US-2205), grouped by type."""
    return await service.global_search(db, q=q, limit=limit)
