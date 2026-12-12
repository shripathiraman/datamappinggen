from fastapi import APIRouter
from fastapi.responses import JSONResponse

from src import database
from src.config import settings

router = APIRouter(tags=["health"])


@router.get("/health")
async def health() -> JSONResponse:
    db_ok = await database.ping()
    return JSONResponse(
        status_code=200 if db_ok else 503,
        content={
            "status": "ok" if db_ok else "degraded",
            "db": "ok" if db_ok else "unavailable",
            "version": settings.APP_VERSION,
        },
    )
