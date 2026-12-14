"""US-204 Nested JSON fields: full paths, auto-created ancestors, grammar errors, renames.

Also the 2026-12-14 decision: tables and views refuse fields that differ only in case;
other dataset kinds keep case-sensitive names (JSON keys are).
"""

import pytest
from httpx import AsyncClient

from src.catalogue.paths import PathError, Segment, parse_path


async def make_dataset(
    client: AsyncClient, kind: str = "api_endpoint", name: str = "Orders"
) -> dict:
    r = await client.post("/api/systems", json={"name": f"Shop {name} {kind}", "kind": "api"})
    assert r.status_code == 201, r.text
    r = await client.post(
        f"/api/systems/{r.json()['id']}/datasets", json={"name": name, "kind": kind}
    )
    assert r.status_code == 201, r.text
    return r.json()


async def post(client: AsyncClient, dataset_id: str, **body: object):
    return await client.post(f"/api/datasets/{dataset_id}/fields", json=body)


async def fields_by_path(client: AsyncClient, dataset_id: str) -> dict[str, dict]:
    listed = (await client.get(f"/api/datasets/{dataset_id}/fields")).json()
    return {f["path"]: f for f in listed}


async def test_full_path_creates_missing_parents_linked_by_parent_id(admin: AsyncClient) -> None:
    """AC1: `order.items[].sku` creates `order` and `order.items[]` and links them."""
    ds = await make_dataset(admin)
    r = await post(admin, ds["id"], path="order.items[].sku", data_type="string", description="SKU")
    assert r.status_code == 201, r.text
    sku = r.json()
    assert (sku["name"], sku["path"], sku["is_array"], sku["description"]) == (
        "sku",
        "order.items[].sku",
        False,
        "SKU",
    )

    by_path = await fields_by_path(admin, ds["id"])
    assert set(by_path) == {"order", "order.items[]", "order.items[].sku"}
    order, items = by_path["order"], by_path["order.items[]"]
    assert order["parent_field_id"] is None
    assert items["parent_field_id"] == order["id"]
    assert sku["parent_field_id"] == items["id"]
    assert (items["name"], items["is_array"], items["data_type"]) == ("items", True, "object")
    assert (order["is_array"], order["data_type"]) == (False, "object")
    assert order["audit"]["created_by"]["username"] == "admin"


async def test_existing_parents_are_reused_not_duplicated(admin: AsyncClient) -> None:
    ds = await make_dataset(admin)
    first = (await post(admin, ds["id"], path="order.items[].sku", data_type="string")).json()
    r = await post(admin, ds["id"], path="order.items[].qty", data_type="integer")
    assert r.status_code == 201, r.text
    assert r.json()["parent_field_id"] == first["parent_field_id"]
    assert len(await fields_by_path(admin, ds["id"])) == 4


async def test_path_ending_in_brackets_makes_an_array_field(admin: AsyncClient) -> None:
    ds = await make_dataset(admin)
    r = await post(admin, ds["id"], path="order.tags[]", data_type="string")
    assert r.status_code == 201, r.text
    assert (r.json()["name"], r.json()["is_array"]) == ("tags", True)


async def test_quoted_segments_are_stored_in_canonical_form(admin: AsyncClient) -> None:
    ds = await make_dataset(admin)
    r = await post(admin, ds["id"], path='"customer"."Full Name"', data_type="string")
    assert r.status_code == 201, r.text
    assert (r.json()["name"], r.json()["path"]) == ("Full Name", 'customer."Full Name"')
    # A plain field with the same name lands on the same canonical path.
    r = await post(admin, ds["id"], name="customer", data_type="object")
    assert r.status_code == 409


async def test_existing_leaf_path_is_a_conflict_and_creates_nothing(admin: AsyncClient) -> None:
    ds = await make_dataset(admin)
    await post(admin, ds["id"], path="order.id", data_type="string")
    r = await post(admin, ds["id"], path="order.id", data_type="string")
    assert r.status_code == 409
    assert r.json()["detail"] == "This dataset already has a field at order.id"


async def test_array_twin_ancestor_is_refused(admin: AsyncClient) -> None:
    """`order.items` exists as an object; `order.items[].sku` would split the tree."""
    ds = await make_dataset(admin)
    await post(admin, ds["id"], path="order.items.sku", data_type="string")
    r = await post(admin, ds["id"], path="order.items[].qty", data_type="integer")
    assert r.status_code == 422
    assert "order.items already exists" in r.json()["detail"]
    assert set(await fields_by_path(admin, ds["id"])) == {"order", "order.items", "order.items.sku"}

    # The same goes for the new field itself, by path, by name, or by a rename.
    r = await post(admin, ds["id"], path="order.items[]", data_type="string")
    assert r.status_code == 422
    order = (await fields_by_path(admin, ds["id"]))["order"]
    r = await post(
        admin, ds["id"], name="items", is_array=True, parent_field_id=order["id"], data_type="x"
    )
    assert r.status_code == 422
    other = (await post(admin, ds["id"], path="order.lines[]", data_type="object")).json()
    r = await admin.patch(f"/api/fields/{other['id']}", json={"name": "items"})
    assert r.status_code == 422


@pytest.mark.parametrize(
    ("path", "message"),
    [
        ("a..b", "Empty name at position 3: two dots in a row"),
        ("a[", "'[' at position 2 isn't closed; arrays are written as name[]"),
        (".a", "Empty name at position 1: path starts with a dot"),
        ("a.", "Path ends with a dot; add the last name after it"),
        ("a[0].b", "Position 2: write arrays as name[] with nothing inside the brackets"),
        ("a b", "A space at position 2 isn't allowed in a plain name"),
        ('a."b', "Quote opened at position 3 is never closed"),
        ('a.""', "Quoted name at position 3 is empty"),
        ("a]", "']' at position 2 has no matching '['"),
        ("[].a", "'[' at position 1 needs a name before it"),
        ("a.b[]x", "'x' at position 6 isn't allowed in a plain name"),
        ("   ", "Path is empty"),
        ("  a..b", "Empty name at position 5"),  # counted from what was typed
        ('a." sku"', "Quoted name at position 3 starts or ends with a space"),
    ],
)
async def test_invalid_path_names_the_problem(admin: AsyncClient, path: str, message: str) -> None:
    """AC3: grammar errors are a 422 whose message says what's wrong and where."""
    ds = await make_dataset(admin)
    r = await post(admin, ds["id"], path=path, data_type="string")
    assert r.status_code == 422, r.text
    assert r.json()["detail"].startswith(message), r.json()["detail"]
    assert await fields_by_path(admin, ds["id"]) == {}


@pytest.mark.parametrize(
    "body",
    [
        {"data_type": "string"},
        {"name": "a", "path": "a", "data_type": "string"},
        {"path": "a.b", "is_array": True, "data_type": "string"},
        {
            "path": "a.b",
            "parent_field_id": "7b0e4a4e-58a5-4d43-9a8c-7e7a7a7a7a7a",
            "data_type": "x",
        },
    ],
)
async def test_name_and_path_are_exclusive(admin: AsyncClient, body: dict) -> None:
    ds = await make_dataset(admin)
    r = await post(admin, ds["id"], **body)
    assert r.status_code == 422, r.text
    if "name" not in body and "path" not in body:
        assert r.json()["detail"][0]["msg"] == "Value error, Give a name or a full path"


async def test_renaming_a_parent_updates_child_paths(admin: AsyncClient) -> None:
    """AC4: renaming `order` rewrites the paths of fields created through a full path."""
    ds = await make_dataset(admin)
    sku = (await post(admin, ds["id"], path="order.items[].sku", data_type="string")).json()
    order = (await fields_by_path(admin, ds["id"]))["order"]
    r = await admin.patch(f"/api/fields/{order['id']}", json={"name": "purchase"})
    assert r.status_code == 200, r.text
    assert set(await fields_by_path(admin, ds["id"])) == {
        "purchase",
        "purchase.items[]",
        "purchase.items[].sku",
    }
    assert (await admin.get(f"/api/fields/{sku['id']}")).json()["path"] == "purchase.items[].sku"
    # And a new path under the renamed parent reuses it.
    r = await post(admin, ds["id"], path="purchase.items[].qty", data_type="integer")
    assert r.json()["parent_field_id"] == sku["parent_field_id"]


def test_parser_handles_escapes_and_arrays() -> None:
    assert parse_path(r'a[]."say \"hi\""."x\\y"[]') == [
        Segment("a", True),
        Segment('say "hi"', False),
        Segment("x\\y", True),
    ]
    with pytest.raises(PathError, match="Backslash at position 3"):
        parse_path(r'"a\b"')


# --- Case-only twins (decided 2026-12-14) ---------------------------------------------------


@pytest.mark.parametrize("kind", ["table", "view"])
async def test_tables_and_views_refuse_case_only_twins(admin: AsyncClient, kind: str) -> None:
    ds = await make_dataset(admin, kind)
    assert (await post(admin, ds["id"], name="Status", data_type="VARCHAR")).status_code == 201
    r = await post(admin, ds["id"], name="status", data_type="VARCHAR")
    assert r.status_code == 409
    assert r.json()["detail"] == (
        "status differs only in case from Status, which already exists. "
        "Table and view columns can't differ only in case."
    )


async def test_case_twins_are_checked_on_rename_and_nested_paths(admin: AsyncClient) -> None:
    ds = await make_dataset(admin, "table")
    await post(admin, ds["id"], path="payload.Status", data_type="VARCHAR")
    other = (await post(admin, ds["id"], name="state", data_type="VARCHAR")).json()

    # A new path through a case-twin ancestor is refused, and nothing is created.
    r = await post(admin, ds["id"], path="PAYLOAD.code", data_type="VARCHAR")
    assert r.status_code == 409
    assert "PAYLOAD differs only in case from payload" in r.json()["detail"]
    r = await post(admin, ds["id"], path="payload.status", data_type="VARCHAR")
    assert r.status_code == 409

    r = await admin.patch(f"/api/fields/{other['id']}", json={"name": "PAYLOAD"})
    assert r.status_code == 409
    assert set(await fields_by_path(admin, ds["id"])) == {"payload", "payload.Status", "state"}

    # Changing only the case of a field's own name is fine.
    payload = (await fields_by_path(admin, ds["id"]))["payload"]
    r = await admin.patch(f"/api/fields/{payload['id']}", json={"name": "Payload"})
    assert r.status_code == 200, r.text


@pytest.mark.parametrize("kind", ["api_endpoint", "message", "file", "ui_screen"])
async def test_other_kinds_stay_case_sensitive(admin: AsyncClient, kind: str) -> None:
    ds = await make_dataset(admin, kind)
    assert (await post(admin, ds["id"], path="order.Status", data_type="string")).status_code == 201
    assert (await post(admin, ds["id"], path="order.status", data_type="string")).status_code == 201


async def test_dataset_cannot_become_a_table_while_it_has_case_twins(admin: AsyncClient) -> None:
    ds = await make_dataset(admin, "file")
    await post(admin, ds["id"], name="Status", data_type="string")
    await post(admin, ds["id"], name="status", data_type="string")
    r = await admin.patch(f"/api/datasets/{ds['id']}", json={"kind": "table"})
    assert r.status_code == 409
    assert [sorted(p) for p in r.json()["detail"]["pairs"]] == [["Status", "status"]]
    assert "Rename one of each pair first:" in r.json()["detail"]["message"]
    assert (
        await admin.patch(f"/api/datasets/{ds['id']}", json={"kind": "message"})
    ).status_code == 200
