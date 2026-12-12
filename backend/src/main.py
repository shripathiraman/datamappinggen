import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI

from src.auth.router import router as auth_router
from src.auth.service import bootstrap_admin
from src.config import settings
from src.database import SessionFactory
from src.health.router import router as health_router
from src.users.router import router as users_router

logging.basicConfig(level=logging.INFO)


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    async with SessionFactory() as db:
        await bootstrap_admin(db)
    yield


app_configs: dict = {
    "title": "DataMappingGen API",
    "version": settings.APP_VERSION,
    "docs_url": "/api/docs",
    "redoc_url": None,
    "openapi_url": "/api/openapi.json",
}
if not settings.ENVIRONMENT.show_docs:
    app_configs["openapi_url"] = None

app = FastAPI(**app_configs, lifespan=lifespan)

# Everything lives under /api so nginx can route it; public routes are login and health only.
for r in (health_router, auth_router, users_router):
    app.include_router(r, prefix="/api")
