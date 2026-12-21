"""US-504: imports run as background jobs, so a file of more than 10,000 rows doesn't hold an
HTTP request open while it is checked, and the page can show how far it has got.

The import page starts a job, then polls it. A job reads the file, runs the same importer as
the direct routes (preview rolls back, import commits) and keeps the result and the error
report (the rejected rows with an ``error`` column) for half an hour.

Jobs live in this process's memory. That fits MVP1: the API runs as one uvicorn process
(docker-entrypoint.sh) on one machine, and a job only matters while someone waits for it. A
restart loses running jobs, whose transaction then rolls back so nothing is half saved, and
finished reports. Running more than one API process (MVP2 shared server) needs a shared store.
"""

import asyncio
import logging
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import current_actor_id
from src.database import SessionFactory
from src.imports.exceptions import ImportJobNotFound, TooManyImports
from src.imports.mapper import apply_column_map
from src.imports.reader import OnRow, Table, file_format, read_table
from src.imports.report import ErrorReport, error_report
from src.imports.templates import TEMPLATES, TemplateKind

logger = logging.getLogger(__name__)

JobStatus = Literal["queued", "running", "done", "failed"]
# A finished job (and its error report) is kept this long, and at most this many are kept.
JOB_TTL = timedelta(minutes=30)
MAX_FINISHED = 20
# Imports one person may have started and not finished; each holds a file in memory.
MAX_ACTIVE_PER_USER = 2
# Imports checking rows at once, across everyone. Each holds a pooled database connection and
# a transaction for its whole run, so this stays well under the pool (5 + 10 overflow) and
# ordinary requests always get a connection. Others wait in "queued".
MAX_RUNNING = 3

# Runs one import on a table: returns the result and, by row number of the file, the reasons
# each rejected row was rejected. Commits or rolls back itself.
Work = Callable[[AsyncSession, Table, OnRow], Awaitable[tuple[BaseModel, dict[int, list[str]]]]]


@dataclass(eq=False)
class ImportJob:
    id: uuid.UUID
    user_id: uuid.UUID
    kind: TemplateKind
    preview: bool
    format: Literal["xlsx", "csv"]
    status: JobStatus = "queued"
    processed: int = 0
    total: int | None = None  # rows in the file, once it has been read
    result: BaseModel | None = None
    error: str | None = None
    report: ErrorReport | None = None
    finished_at: datetime | None = None
    task: asyncio.Task[None] | None = field(default=None, repr=False)


_jobs: dict[uuid.UUID, ImportJob] = {}
# One semaphore per event loop (the app has one; tests start a loop per test).
_slots: dict[asyncio.AbstractEventLoop, asyncio.Semaphore] = {}


def _running_slots() -> asyncio.Semaphore:
    loop = asyncio.get_running_loop()
    if loop not in _slots:
        for old in [lp for lp in _slots if lp.is_closed()]:
            del _slots[old]
        _slots[loop] = asyncio.Semaphore(MAX_RUNNING)
    return _slots[loop]


def _prune() -> None:
    finished = sorted(
        (j for j in _jobs.values() if j.finished_at is not None),
        key=lambda j: j.finished_at or datetime.min.replace(tzinfo=UTC),
    )
    cutoff = datetime.now(UTC) - JOB_TTL
    excess = len(finished) - MAX_FINISHED
    for i, job in enumerate(finished):
        if i < excess or (job.finished_at and job.finished_at < cutoff):
            del _jobs[job.id]


def start(
    user_id: uuid.UUID,
    kind: TemplateKind,
    preview: bool,
    body: bytes,
    work: Work,
    *,
    sheet: str | None = None,
    header_row: int | None = None,
    column_map: dict[str, str] | None = None,
) -> ImportJob:
    _prune()
    active = sum(1 for j in _jobs.values() if j.user_id == user_id and j.finished_at is None)
    if active >= MAX_ACTIVE_PER_USER:
        raise TooManyImports()
    job = ImportJob(
        id=uuid.uuid4(), user_id=user_id, kind=kind, preview=preview, format=file_format(body)
    )
    _jobs[job.id] = job
    target_sheet = sheet or TEMPLATES[kind].sheet
    job.task = asyncio.create_task(
        _run(job, body, target_sheet, work, header_row=header_row, column_map=column_map)
    )
    return job


def get(job_id: uuid.UUID, user_id: uuid.UUID) -> ImportJob:
    """Only the person who started an import sees it: its rows may name catalogue items, but
    the file and its rejected rows are theirs."""
    _prune()
    job = _jobs.get(job_id)
    if job is None or job.user_id != user_id:
        raise ImportJobNotFound()
    return job


async def _run(
    job: ImportJob,
    body: bytes,
    sheet: str,
    work: Work,
    *,
    header_row: int | None = None,
    column_map: dict[str, str] | None = None,
) -> None:
    # Stamp what the import writes with the person who started it (US-104).
    token = current_actor_id.set(job.user_id)
    try:
        async with _running_slots():
            job.status = "running"
            # openpyxl parsing is CPU work; keep it off the event loop.
            table = await asyncio.to_thread(read_table, body, sheet, header_row)
            if column_map is not None:
                table = apply_column_map(table, column_map, job.kind)
            job.total = len(table.rows)

            async def on_row(done: int) -> None:
                job.processed = done

            async with SessionFactory() as db:
                result, errors = await work(db, table, on_row)
        job.report = error_report(table, errors)
        job.result = result
        job.status = "done"
    except HTTPException as e:  # the file can't be imported, or the catalogue moved
        job.error = str(e.detail)
        job.status = "failed"
    except asyncio.CancelledError:
        job.error = "The server stopped during the import, so nothing was saved. Try again."
        job.status = "failed"
        raise
    except Exception:
        logger.exception("Import job %s failed", job.id)
        job.error = "The import failed unexpectedly, so nothing was saved. Try again."
        job.status = "failed"
    finally:
        job.finished_at = datetime.now(UTC)
        current_actor_id.reset(token)
