import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request

from src.access.router import router as access_router
from src.access.service import NOBODY, current_access
from src.api_schema.router import router as api_schema_router
from src.audit import current_actor_id
from src.auth.router import router as auth_router
from src.auth.service import bootstrap_admin
from src.catalogue.router import datasets_router, fields_router, search_router
from src.catalogue.router import router as catalogue_router
from src.config import settings
from src.connections.crypto import validate_secret_key
from src.connections.router import router as connections_router
from src.database import SessionFactory
from src.discovery.router import router as discovery_router
from src.exports.router import router as exports_router
from src.health.router import router as health_router
from src.impact.router import router as impact_router
from src.imports.router import router as imports_router
from src.lineage.router import router as lineage_router
from src.mappings.router import router as mappings_router
from src.projects.router import flows_router
from src.projects.router import router as projects_router
from src.questions.router import router as questions_router
from src.rules.router import router as rules_router
from src.search.router import router as global_search_router
from src.users.router import router as users_router

logging.basicConfig(level=logging.INFO)


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    validate_secret_key()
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


@app.middleware("http")
async def _reset_user(request: Request, call_next):  # type: ignore[no-untyped-def]
    # Each request starts with no actor, who sees no project; only the auth dependency sets one.
    # Guards against a previous request's user leaking into a public request (e.g. sign-in) on
    # the same task.
    token = current_actor_id.set(None)
    access_token = current_access.set(NOBODY)
    try:
        return await call_next(request)
    finally:
        current_actor_id.reset(token)
        current_access.reset(access_token)


# Everything lives under /api so nginx can route it; public routes are login and health only.
for r in (
    health_router,
    auth_router,
    users_router,
    catalogue_router,
    datasets_router,
    fields_router,
    search_router,
    global_search_router,
    projects_router,
    access_router,
    flows_router,
    mappings_router,
    rules_router,
    questions_router,
    lineage_router,
    impact_router,
    imports_router,
    exports_router,
    api_schema_router,
    connections_router,
    discovery_router,
):
    app.include_router(r, prefix="/api")
