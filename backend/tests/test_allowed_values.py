"""US-2202: the values or codes a field may hold, as free text."""

import io

from httpx import AsyncClient
from openpyxl import load_workbook

from tests.mapping_fixtures import chain
from tests.test_field_import import HEADER, csv_file, fields_of, make_dataset, row, upload

VALUES = "=A Active; I=Inactive\nD=Deleted"


async def test_set_clear_length_and_global_search(admin: AsyncClient) -> None:
    """AC1/AC4."""
    ds = await make_dataset(admin, "CRM", "customer")
    url = f"/api/datasets/{ds}/fields"
    body = {"name": "st_cd", "data_type": "string"}
    r = await admin.post(url, json={**body, "allowed_values": "x" * 4001})
    assert r.status_code == 422
    r = await admin.post(url, json={**body, "allowed_values": VALUES})
    assert r.status_code == 201, r.text
    assert r.json()["allowed_values"] == VALUES

    hits = (await admin.get("/api/search", params={"q": "i=inact"})).json()["fields"]["items"]
    assert [h["path"] for h in hits] == ["st_cd"]

    field = f"/api/fields/{r.json()['id']}"
    r = await admin.patch(field, json={"description": "Status"})
    assert r.json()["allowed_values"] == VALUES
    r = await admin.patch(field, json={"allowed_values": None})
    assert r.json()["allowed_values"] is None


async def test_import_and_export(admin: AsyncClient) -> None:
    """AC2: column absent = keep, empty cell = clear; the export keeps the text as text."""
    ds = await make_dataset(admin, "CRM", "customer")
    header = [*HEADER, "allowed_values"]
    line = row("CRM", "customer", "st_cd")

    async def imported(body: bytes) -> str | None:
        r = await upload(admin, body, commit=True)
        assert r.status_code == 200, r.text
        return (await fields_of(admin, ds))["st_cd"]["allowed_values"]

    assert await imported(csv_file([[*line, VALUES]], header)) == VALUES
    assert await imported(csv_file([line])) == VALUES

    r = await admin.get(f"/api/datasets/{ds}/export.xlsx")
    assert r.status_code == 200, r.text
    ws = load_workbook(io.BytesIO(r.content)).worksheets[0]
    head, cells = list(ws.iter_rows())
    cell = cells[[c.value for c in head].index("allowed_values")]
    assert (cell.value, cell.data_type) == (VALUES, "s")

    assert await imported(csv_file([[*line, ""]], header)) is None
    r = await upload(admin, csv_file([[*line, "x" * 4001]], header))
    assert r.json()["rows"][0]["status"] == "error"


async def test_hop_carries_allowed_values(admin: AsyncClient) -> None:
    """AC3: on both sides of the hop."""
    c = await chain(admin)
    for field_id in (c.fields[1]["order.amount"], c.fields[2]["amount"]):
        r = await admin.patch(f"/api/fields/{field_id}", json={"allowed_values": VALUES})
        assert r.status_code == 200, r.text
    hop = (await admin.get(c.hop(1))).json()
    sides = {
        side: {f["path"]: f["allowed_values"] for f in hop[side]}
        for side in ("source_fields", "target_fields")
    }
    assert sides["source_fields"]["order.amount"] == VALUES
    assert sides["source_fields"]["order.email"] is None
    assert sides["target_fields"]["amount"] == VALUES
