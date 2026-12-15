"""US-504: imports as background jobs with progress, and the error report of rejected rows."""

import asyncio
import csv
import io
import uuid

from httpx import AsyncClient, Response
from openpyxl import load_workbook

from src.imports import jobs
from src.imports.reader import BACKGROUND_ROWS
from src.imports.templates import TemplateKind
from tests.conftest import LoginAs
from tests.mapping_fixtures import chain
from tests.test_field_import import HEADER, csv_file, make_dataset, row, xlsx_file
from tests.test_mapping_import import csv_file as mapping_csv


async def start(
    client: AsyncClient,
    body: bytes,
    *,
    preview: bool = True,
    create_missing: bool = False,
    url: str = "/api/imports/jobs/fields",
) -> Response:
    return await client.post(
        url,
        params={"preview": str(preview).lower(), "create_missing": str(create_missing).lower()},
        content=body,
        headers={"Content-Type": "application/octet-stream"},
    )


async def finish(client: AsyncClient, job: dict) -> dict:
    """Polls the job until it is done or failed."""
    async with asyncio.timeout(120):
        while job["status"] in ("queued", "running"):
            await asyncio.sleep(0.02)
            r = await client.get(f"/api/imports/jobs/{job['id']}")
            assert r.status_code == 200, r.text
            job = r.json()
    return job


async def run(client: AsyncClient, body: bytes, **kw) -> dict:
    r = await start(client, body, **kw)
    assert r.status_code == 202, r.text
    return await finish(client, r.json())


def read_csv(body: bytes) -> list[list[str]]:
    return list(csv.reader(io.StringIO(body.decode("utf-8-sig"), newline="")))


# --- AC1: download the original rows plus an error column ---------------------------------


async def test_csv_error_report_has_the_rejected_rows_and_an_error_column(
    admin: AsyncClient,
) -> None:
    await make_dataset(admin, "CRM", "customer")
    rows = [
        row("CRM", "customer", "id", length="10"),
        row("CRM", "customer", "name", length="ten", description="Full name"),
        row("CRM", "nowhere", "x", data_type="int"),
    ]
    job = await run(admin, csv_file(rows))
    assert job["status"] == "done", job
    assert job["preview"] is True and job["total"] == 3 and job["processed"] == 3
    assert job["result"]["committed"] is False
    assert job["result"]["counts"] == {"new": 1, "update": 0, "unchanged": 0, "error": 2}
    assert job["error_rows"] == 2
    assert job["error_report_url"] == f"/api/imports/jobs/{job['id']}/errors"

    r = await admin.get(job["error_report_url"])
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("text/csv")
    assert 'filename="dmg-fields-preview-errors.csv"' in r.headers["content-disposition"]
    assert r.content.startswith(b"\xef\xbb\xbf")  # BOM, like the template
    report = read_csv(r.content)
    assert report[0] == [*HEADER, "error"]
    assert report[1][:-1] == rows[1]  # the row exactly as uploaded
    assert report[2][:-1] == rows[2]
    assert "length" in report[1][-1]
    assert "nowhere" in report[2][-1] or "dataset" in report[2][-1]
    assert len(report) == 3  # the valid row is not in the report


async def test_no_errors_means_no_report_link(admin: AsyncClient) -> None:
    await make_dataset(admin, "CRM", "customer")
    job = await run(admin, csv_file([row("CRM", "customer", "id")]), preview=False)
    assert job["status"] == "done" and job["result"]["committed"] is True
    assert job["error_rows"] == 0 and job["error_report_url"] is None


async def test_xlsx_upload_gives_xlsx_report_that_imports_once_fixed(admin: AsyncClient) -> None:
    ds = await make_dataset(admin, "CRM", "customer")
    good = row("CRM", "customer", "id")
    bad = row("CRM", "customer", "code", length="x", description="placeholder", example="007")
    wb = load_workbook(io.BytesIO(xlsx_file([good, bad])))
    cell = wb["Fields"].cell(row=3, column=HEADER.index("description") + 1)
    cell.value = "=SUM(A1:A2)"
    cell.data_type = "s"  # typed as text, as the template's text-formatted columns keep it
    upload = io.BytesIO()
    wb.save(upload)
    job = await run(admin, upload.getvalue(), preview=False)
    assert job["result"]["counts"]["new"] == 1 and job["error_rows"] == 1

    r = await admin.get(job["error_report_url"])
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("application/vnd.openxmlformats")
    assert 'filename="dmg-fields-errors.xlsx"' in r.headers["content-disposition"]
    wb = load_workbook(io.BytesIO(r.content))
    assert wb.sheetnames == ["Fields"]  # read like the template on re-upload
    ws = wb["Fields"]
    values = [[c.value for c in line] for line in ws.iter_rows()]
    assert values[0] == [*HEADER, "error"]
    cells = ws[2]
    by_name = dict(zip(values[0], cells, strict=True))
    # Text that looks like a formula or a number stays the text that was uploaded.
    assert by_name["description"].value == "=SUM(A1:A2)"
    assert by_name["description"].data_type == "s"
    assert by_name["example"].value == "007"
    assert "length" in by_name["error"].value

    # Fix the row in the report and upload it as it is: the error column is ignored.
    by_name["length"].value = "12"
    out = io.BytesIO()
    wb.save(out)
    job = await run(admin, out.getvalue(), preview=False)
    assert job["status"] == "done", job
    assert job["result"]["counts"]["new"] == 1 and job["error_rows"] == 0
    r = await admin.get(f"/api/datasets/{ds}/fields")
    assert {f["path"]: f["length"] for f in r.json()} == {"id": None, "code": 12}


async def test_report_uploaded_again_unfixed_keeps_one_error_column(admin: AsyncClient) -> None:
    await make_dataset(admin, "CRM", "customer")
    job = await run(admin, csv_file([row("CRM", "customer", "id", length="ten")]))
    first = (await admin.get(job["error_report_url"])).content
    job = await run(admin, first)
    report = read_csv((await admin.get(job["error_report_url"])).content)
    assert report[0] == [*HEADER, "error"]
    assert len(report[1]) == len(HEADER) + 1


async def test_sync_routes_also_ignore_the_error_column(admin: AsyncClient) -> None:
    await make_dataset(admin, "CRM", "customer")
    body = csv_file([[*row("CRM", "customer", "id"), "length: not a number"]], [*HEADER, "error"])
    r = await admin.post(
        "/api/imports/fields/preview",
        content=body,
        headers={"Content-Type": "application/octet-stream"},
    )
    assert r.status_code == 200, r.text
    assert r.json()["rows"][0]["status"] == "new"


async def test_mapping_job_and_its_error_report(admin: AsyncClient) -> None:
    c = await chain(admin)
    base = f"/api/imports/jobs/flows/{c.flow['id']}/hops/{c.nodes[1]}/{c.nodes[2]}/mappings"
    rows = [
        {"source_paths": "order.email", "target_path": "email"},
        {"source_paths": "order.nope", "target_path": "amount", "note": "check"},
    ]
    job = await run(admin, mapping_csv(rows), preview=False, url=base)
    assert job["status"] == "done", job
    assert job["kind"] == "mappings"
    assert job["result"]["counts"]["new"] == 1 and job["result"]["counts"]["error"] == 1
    r = await admin.get(job["error_report_url"])
    assert 'filename="dmg-mappings-errors.csv"' in r.headers["content-disposition"]
    report = read_csv(r.content)
    assert report[0][-1] == "error" and len(report) == 2
    assert report[1][report[0].index("source_paths")] == "order.nope"
    assert "order.nope" in report[1][-1]
    hop = (await admin.get(c.hop(1))).json()
    assert len(hop["mappings"]) == 1


async def test_mapping_job_refuses_a_missing_hop_before_reading_the_file(
    admin: AsyncClient,
) -> None:
    c = await chain(admin)
    bad = f"/api/imports/jobs/flows/{uuid.uuid4()}/hops/{c.nodes[1]}/{c.nodes[2]}/mappings"
    assert (await start(admin, b"anything", url=bad)).status_code == 404
    not_adjacent = f"/api/imports/jobs/flows/{c.flow['id']}/hops/{c.nodes[0]}/{c.nodes[2]}/mappings"
    assert (await start(admin, b"anything", url=not_adjacent)).status_code == 422


async def test_mapping_import_of_more_rows_than_one_grid_save(admin: AsyncClient) -> None:
    """A grid save takes at most 5,000 rows; a file may hold more."""
    c = await chain(admin)
    base = f"/api/imports/jobs/flows/{c.flow['id']}/hops/{c.nodes[1]}/{c.nodes[2]}/mappings"
    rows = [{"source_paths": f"s{i}", "target_path": f"t{i}"} for i in range(5001)]
    job = await run(admin, mapping_csv(rows), preview=False, create_missing=True, url=base)
    assert job["status"] == "done", job
    assert job["result"]["counts"]["new"] == 5001
    hop = (await admin.get(c.hop(1))).json()
    assert len(hop["mappings"]) == 5001


# --- AC2: files over 10,000 rows run in the background with progress ----------------------


async def test_file_over_10000_rows_runs_in_the_background(admin: AsyncClient) -> None:
    await make_dataset(admin, "CRM", "customer")
    n = BACKGROUND_ROWS + 1
    body = csv_file([row("CRM", "customer", f"f{i}") for i in range(n)])
    r = await start(admin, body, preview=False)
    assert r.status_code == 202, r.text  # answered before the rows are checked
    job = r.json()
    assert job["status"] in ("queued", "running") and job["result"] is None
    seen: list[int] = []
    while job["status"] in ("queued", "running"):
        await asyncio.sleep(0.05)
        job = (await admin.get(f"/api/imports/jobs/{job['id']}")).json()
        seen.append(job["processed"])
    assert job["status"] == "done", job
    assert job["total"] == n and job["processed"] == n
    assert seen == sorted(seen)
    assert job["result"]["counts"]["new"] == n
    r = await admin.get("/api/catalogue/search", params={"q": "f10000", "entity": "field"})
    assert r.status_code == 200 and r.json()["hits"], r.text


async def test_progress_is_reported_while_the_job_runs(admin: AsyncClient) -> None:
    me = (await admin.get("/api/auth/me")).json()
    release = asyncio.Event()

    async def work(db, table, on_row):
        await on_row(2)
        await release.wait()
        await on_row(len(table.rows))
        return None, {}

    body = csv_file([row("CRM", "customer", f"f{i}") for i in range(5)])
    job = jobs.start(uuid.UUID(me["id"]), TemplateKind.FIELDS, True, body, work)
    for _ in range(100):
        await asyncio.sleep(0.01)
        out = (await admin.get(f"/api/imports/jobs/{job.id}")).json()
        if out["processed"] == 2:
            break
    assert out["status"] == "running" and out["total"] == 5 and out["processed"] == 2
    assert out["result"] is None and out["error_report_url"] is None
    r = await admin.get(f"/api/imports/jobs/{job.id}/errors")
    assert r.status_code == 409  # not finished
    release.set()
    out = await finish(admin, out)
    assert out["status"] == "done" and out["processed"] == 5


# --- Failures, access and limits --------------------------------------------------------------


async def test_file_level_problem_fails_the_job_and_saves_nothing(admin: AsyncClient) -> None:
    ds = await make_dataset(admin, "CRM", "customer")
    body = csv_file([["CRM", "customer", "id"]], header=["system", "dataset", "colour"])
    job = await run(admin, body, preview=False)
    assert job["status"] == "failed"
    assert "colour" in job["error"]
    assert job["result"] is None and job["error_report_url"] is None
    assert (await admin.get(f"/api/datasets/{ds}/fields")).json() == []


async def test_only_the_starter_sees_a_job_and_its_report(
    admin: AsyncClient, login_as: LoginAs
) -> None:
    await make_dataset(admin, "CRM", "customer")
    job = await run(admin, csv_file([row("CRM", "customer", "id", length="x")]))
    for client in (await login_as("editor"), await login_as("viewer")):
        assert (await client.get(f"/api/imports/jobs/{job['id']}")).status_code == 404
        assert (await client.get(job["error_report_url"])).status_code == 404
    assert (await admin.get(f"/api/imports/jobs/{uuid.uuid4()}")).status_code == 404


async def test_viewer_cannot_start_a_job(login_as: LoginAs) -> None:
    viewer = await login_as("viewer")
    assert (await start(viewer, csv_file([row("CRM", "c", "id")]))).status_code == 403


async def test_too_many_running_imports_are_refused(admin: AsyncClient) -> None:
    me = uuid.UUID((await admin.get("/api/auth/me")).json()["id"])
    release = asyncio.Event()

    async def work(db, table, on_row):
        await release.wait()
        return None, {}

    body = csv_file([row("CRM", "c", "id")])
    started = [
        jobs.start(me, TemplateKind.FIELDS, True, body, work)
        for _ in range(jobs.MAX_ACTIVE_PER_USER)
    ]
    try:
        assert (await start(admin, body)).status_code == 429
    finally:
        release.set()
        await asyncio.gather(*(j.task for j in started if j.task))


async def test_job_writes_are_stamped_with_the_starter(
    login_as: LoginAs, admin: AsyncClient
) -> None:
    ds = await make_dataset(admin, "CRM", "customer")
    editor = await login_as("editor")
    job = await run(editor, csv_file([row("CRM", "customer", "id")]), preview=False)
    assert job["status"] == "done", job
    field = (await admin.get(f"/api/datasets/{ds}/fields")).json()[0]
    assert field["audit"]["created_by"]["username"] == "editor-0"


async def test_report_of_a_failed_job_says_it_failed(admin: AsyncClient) -> None:
    body = csv_file([["a", "b", "c"]], header=["system", "dataset", "colour"])
    job = await run(admin, body)
    assert job["status"] == "failed"
    r = await admin.get(f"/api/imports/jobs/{job['id']}/errors")
    assert r.status_code == 409 and "failed" in r.json()["detail"]


async def test_report_keeps_cells_past_the_last_column_in_the_reason(admin: AsyncClient) -> None:
    await make_dataset(admin, "CRM", "customer")
    stray = [*row("CRM", "customer", "id", description="Tall"), "and wide"]
    job = await run(admin, csv_file([stray]))
    report = read_csv((await admin.get(job["error_report_url"])).content)
    assert report[1][:-1] == stray[:-1]
    assert report[1][-1].endswith("cells past the last column: and wide")


async def test_jobs_beyond_the_running_limit_wait_queued(admin: AsyncClient) -> None:
    release = asyncio.Event()

    async def work(db, table, on_row):
        await release.wait()
        return None, {}

    body = csv_file([row("CRM", "c", "id")])
    started = [
        jobs.start(uuid.uuid4(), TemplateKind.FIELDS, True, body, work)
        for _ in range(jobs.MAX_RUNNING + 1)
    ]
    try:
        for _ in range(100):
            await asyncio.sleep(0.01)
            if sum(j.status == "running" for j in started) == jobs.MAX_RUNNING:
                break
        assert [j.status for j in started].count("running") == jobs.MAX_RUNNING
        assert started[-1].status == "queued"
    finally:
        release.set()
        await asyncio.gather(*(j.task for j in started if j.task))
    assert all(j.status == "done" for j in started)
