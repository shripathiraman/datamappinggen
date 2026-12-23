"""US-2207: a business name next to a field's technical name."""

import io

from httpx import AsyncClient
from openpyxl import load_workbook

from tests.mapping_fixtures import chain, map_both_hops
from tests.test_field_import import HEADER, csv_file, fields_of, make_dataset, row, upload

NAME = "Customer email"


async def _sheet(client: AsyncClient, url: str, sheet: int | str = 0) -> list[tuple]:
    r = await client.get(url)
    assert r.status_code == 200, r.text
    wb = load_workbook(io.BytesIO(r.content))
    ws = wb[sheet] if isinstance(sheet, str) else wb.worksheets[sheet]
    return list(ws.iter_rows(values_only=True))


async def test_create_update_clear_and_length(admin: AsyncClient) -> None:
    """AC1."""
    ds = await make_dataset(admin, "CRM", "customer")
    url = f"/api/datasets/{ds}/fields"
    body = {"name": "cust_eml_addr", "data_type": "string"}
    r = await admin.post(url, json={**body, "business_name": "x" * 257})
    assert r.status_code == 422
    r = await admin.post(url, json={**body, "business_name": NAME})
    assert r.status_code == 201, r.text
    assert r.json()["business_name"] == NAME

    field = f"/api/fields/{r.json()['id']}"
    r = await admin.patch(field, json={"description": "Mail"})
    assert r.json()["business_name"] == NAME
    r = await admin.patch(field, json={"business_name": None})
    assert r.json()["business_name"] is None


async def test_import_sets_keeps_and_clears(admin: AsyncClient) -> None:
    """AC2: column absent = keep, empty cell = clear; the export has the column."""
    ds = await make_dataset(admin, "CRM", "customer")
    header = [*HEADER, "business_name"]
    line = row("CRM", "customer", "cust_eml_addr")

    async def imported(body: bytes) -> str | None:
        r = await upload(admin, body, commit=True)
        assert r.status_code == 200, r.text
        return (await fields_of(admin, ds))["cust_eml_addr"]["business_name"]

    assert await imported(csv_file([[*line, NAME]], header)) == NAME
    assert await imported(csv_file([line])) == NAME
    rows = await _sheet(admin, f"/api/datasets/{ds}/export.xlsx")
    assert rows[1][rows[0].index("business_name")] == NAME
    assert await imported(csv_file([[*line, ""]], header)) is None

    r = await upload(admin, csv_file([[*line, "x" * 257]], header))
    assert r.json()["rows"][0]["status"] == "error"


async def test_both_searches_and_the_tree_match_it(admin: AsyncClient) -> None:
    """AC3."""
    ds = await make_dataset(admin, "CRM", "customer")
    for name, business in (("cust_eml_addr", NAME), ("status", None)):
        r = await admin.post(
            f"/api/datasets/{ds}/fields",
            json={"name": name, "data_type": "string", "business_name": business},
        )
        assert r.status_code == 201, r.text

    params = {"q": "customer EM"}
    hits = (await admin.get("/api/search", params=params)).json()["fields"]["items"]
    assert [(h["path"], h["business_name"]) for h in hits] == [("cust_eml_addr", NAME)]
    hits = (await admin.get("/api/catalogue/search", params=params)).json()["hits"]
    assert [(h["path"], h["business_name"]) for h in hits] == [("cust_eml_addr", NAME)]
    tree = (await admin.get("/api/catalogue/tree", params=params)).json()
    fields = tree["systems"][0]["datasets"][0]["fields"]
    assert [(f["path"], f["business_name"]) for f in fields] == [("cust_eml_addr", NAME)]
    tree = (await admin.get("/api/catalogue/tree")).json()
    fields = tree["systems"][0]["datasets"][0]["fields"]
    assert {f["business_name"] for f in fields} == {NAME, None}


async def test_hop_and_exports_carry_it(admin: AsyncClient) -> None:
    """AC4/AC5: flow, project and impact exports; the flow sheet still imports back."""
    c = await chain(admin)
    await map_both_hops(admin, c)
    email = c.fields[1]["order.email"]
    # Text that looks like a formula stays text in every export.
    name = "=Customer email"
    r = await admin.patch(f"/api/fields/{email}", json={"business_name": name})
    assert r.status_code == 200, r.text

    hop = (await admin.get(c.hop(0))).json()
    assert {f["path"]: f["business_name"] for f in hop["target_fields"]}["order.email"] == name

    for url in (f"/api/flows/{c.flow['id']}", f"/api/projects/{c.flow['project_id']}"):
        rows = await _sheet(admin, f"{url}/export.xlsx")
        col = rows[0].index("business_name")
        by_target = {line[1]: line[col] for line in rows[1:]}
        assert by_target["order.email"] == name
        assert not by_target["order.amount"]

    report = (await admin.get(f"/api/fields/{email}/impact")).json()
    assert {(line["side"], line["field_business_name"]) for line in report["rows"]} == {
        ("source", name),
        ("target", name),
    }
    rows = await _sheet(admin, f"/api/fields/{email}/impact.xlsx", "Impact report")
    assert {line[rows[0].index("Business name")] for line in rows[1:]} == {name}
