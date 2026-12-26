import asyncio

from sqlalchemy.ext.asyncio import create_async_engine

import src.access.models
import src.auth.models
import src.catalogue.models
import src.connections.models
import src.imports.models
import src.mappings.models
import src.projects.models
import src.questions.models
import src.rules.models  # noqa: F401
from alembic import context
from src.config import settings
from src.database import Base

target_metadata = Base.metadata


def run_migrations_offline() -> None:
    context.configure(url=settings.database_url(), target_metadata=target_metadata)
    with context.begin_transaction():
        context.run_migrations()


def _do_run(connection) -> None:  # type: ignore[no-untyped-def]
    context.configure(connection=connection, target_metadata=target_metadata)
    with context.begin_transaction():
        context.run_migrations()


async def run_migrations_online() -> None:
    engine = create_async_engine(settings.database_url())
    async with engine.connect() as connection:
        await connection.run_sync(_do_run)
    await engine.dispose()


if context.is_offline_mode():
    run_migrations_offline()
else:
    asyncio.run(run_migrations_online())
