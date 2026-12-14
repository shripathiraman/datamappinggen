"""US-203 Manage fields (and the nested-field rules of ADR-0002 this story already relies on)."""

import random
import uuid

import pytest
from httpx import AsyncClient
from sqlalchemy import text

from src.catalogue import service
from src.catalogue.schemas import FlowRef, MappingRef
from src.database import engine
from tests.conftest import LoginAs

AMOUNT = {
    "name": "amount",
    "data_type": "DECIMAL",
    "precision": 18,
    "scale": 2,
    "nullable": False,
    "is_key": False,
    "description": "Order total incl. tax",
    "example": "129.95",
}


async def make_dataset(client: AsyncClient, name: str = "Orders") -> dict:
    r = await client.post("/api/systems", json={"name": f"Shop {name}", "kind": "database"})
    assert r.status_code == 201, r.text
    r = await client.post(
        f"/api/systems/{r.json()['id']}/datasets", json={"name": name, "kind": "table"}
    )
    assert r.status_code == 201, r.text
    return r.json()


async def add(client: AsyncClient, dataset_id: str, **body: object) -> dict:
    r = await client.post(f"/api/datasets/{dataset_id}/fields", json=body)
    assert r.status_code == 201, r.text
    return r.json()


async def test_editor_adds_field_with_all_attributes(admin: AsyncClient, login_as: LoginAs) -> None:
    """AC1: name, data type, length/precision, nullable, is_key, description and example."""
    orders = await make_dataset(admin)
    editor = await login_as("editor")
    created = await add(editor, orders["id"], **AMOUNT)
    code = await add(
        editor, orders["id"], name="order_code", data_type="VARCHAR", length=20, is_key=True
    )

    stored = (await editor.get(f"/api/fields/{created['id']}")).json()
    for key, value in AMOUNT.items():
        assert stored[key] == value, key
    assert (stored["path"], stored["parent_field_id"], stored["is_array"]) == (
        "amount",
        None,
        False,
    )
    assert stored["dataset_id"] == orders["id"]
    assert stored["audit"]["created_by"]["username"] == "editor-0"
    assert (code["length"], code["is_key"], code["nullable"]) == (20, True, True)

    listed = (await editor.get(f"/api/datasets/{orders['id']}/fields")).json()
    assert [f["name"] for f in listed] == ["amount", "order_code"]  # in the order entered


async def test_fields_belong_to_their_dataset(admin: AsyncClient) -> None:
    orders = await make_dataset(admin)
    lines = await make_dataset(admin, "Order lines")
    await add(admin, orders["id"], name="id", data_type="INT")
    await add(admin, lines["id"], name="id", data_type="INT")  # same name elsewhere is fine
    assert len((await admin.get(f"/api/datasets/{orders['id']}/fields")).json()) == 1


async def test_duplicate_path_in_dataset_is_rejected(admin: AsyncClient) -> None:
    orders = await make_dataset(admin)
    await add(admin, orders["id"], name="status", data_type="VARCHAR")
    r = await admin.post(
        f"/api/datasets/{orders['id']}/fields", json={"name": " status ", "data_type": "INT"}
    )
    assert r.status_code == 409
    assert r.json()["detail"] == "This dataset already has a field at status"
    # Case-only twins: refused on tables (decided 2026-12-14), see test_nested_paths.py.
    r = await admin.post(
        f"/api/datasets/{orders['id']}/fields", json={"name": "Status", "data_type": "INT"}
    )
    assert r.status_code == 409


async def test_rename_onto_existing_field_is_rejected(admin: AsyncClient) -> None:
    orders = await make_dataset(admin)
    await add(admin, orders["id"], name="status", data_type="VARCHAR")
    other = await add(admin, orders["id"], name="state", data_type="VARCHAR")
    r = await admin.patch(f"/api/fields/{other['id']}", json={"name": "status"})
    assert r.status_code == 409


async def test_update_changes_attributes_and_stamps_editor(
    admin: AsyncClient, login_as: LoginAs
) -> None:
    orders = await make_dataset(admin)
    field = await add(admin, orders["id"], **AMOUNT)
    editor = await login_as("editor")
    r = await editor.patch(
        f"/api/fields/{field['id']}",
        json={
            "name": "total",
            "precision": 12,
            "nullable": True,
            "example": "",
            "data_type": None,
        },
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert (body["name"], body["path"], body["precision"], body["scale"]) == (
        "total",
        "total",
        12,
        2,
    )
    assert (body["nullable"], body["example"], body["data_type"]) == (True, None, "DECIMAL")
    assert body["audit"]["updated_by"]["username"] == "editor-0"


@pytest.mark.parametrize(
    ("name", "is_array", "path"),
    [
        ("order_id", False, "order_id"),
        ("$ref", False, "$ref"),
        ("items", True, "items[]"),
        ("Customer Name", False, '"Customer Name"'),
        ("a.b", False, '"a.b"'),
        ('say "hi"', False, '"say \\"hi\\""'),
    ],
)
async def test_path_quotes_names_that_are_not_plain_segments(
    admin: AsyncClient, name: str, is_array: bool, path: str
) -> None:
    """ADR-0002 grammar: a column called `Customer Name` must not read as structure."""
    orders = await make_dataset(admin)
    field = await add(admin, orders["id"], name=name, is_array=is_array, data_type="VARCHAR")
    assert field["path"] == path


async def test_nested_field_gets_parent_path_and_rename_rewrites_descendants(
    admin: AsyncClient,
) -> None:
    payload = await make_dataset(admin, "Create order")
    order = await add(admin, payload["id"], name="order", data_type="object")
    items = await add(
        admin,
        payload["id"],
        name="items",
        is_array=True,
        data_type="array",
        parent_field_id=order["id"],
    )
    sku = await add(
        admin, payload["id"], name="sku", data_type="string", parent_field_id=items["id"]
    )
    assert (items["path"], sku["path"]) == ("order.items[]", "order.items[].sku")
    assert sku["parent_field_id"] == items["id"]
    # A sibling whose path only starts with the same text must not be rewritten.
    lookalike = await add(admin, payload["id"], name="order_x", data_type="string")

    r = await admin.patch(f"/api/fields/{order['id']}", json={"name": "purchase"})
    assert r.status_code == 200, r.text
    paths = {
        f["id"]: f["path"]
        for f in (await admin.get(f"/api/datasets/{payload['id']}/fields")).json()
    }
    assert paths == {
        order["id"]: "purchase",
        items["id"]: "purchase.items[]",
        sku["id"]: "purchase.items[].sku",
        lookalike["id"]: "order_x",
    }


async def test_parent_must_be_in_the_same_dataset(admin: AsyncClient) -> None:
    orders = await make_dataset(admin)
    other = await make_dataset(admin, "Other")
    parent = await add(admin, other["id"], name="order", data_type="object")
    r = await admin.post(
        f"/api/datasets/{orders['id']}/fields",
        json={"name": "id", "data_type": "INT", "parent_field_id": parent["id"]},
    )
    assert r.status_code == 404
    assert r.json()["detail"] == "Parent field not found in this dataset"


@pytest.mark.parametrize(
    "body",
    [
        {"name": "", "data_type": "INT"},
        {"name": "   ", "data_type": "INT"},
        {"name": "a\nb", "data_type": "INT"},
        {"name": "a\u2028b", "data_type": "INT"},
        {"name": "a\x7fb", "data_type": "INT"},
        {"name": "x", "data_type": "DECIMAL", "precision": 2, "scale": 18},
        {"name": "x" * 257, "data_type": "INT"},
        {"name": "x"},
        {"name": "x", "data_type": ""},
        {"name": "x", "data_type": "t" * 65},
        {"name": "x", "data_type": "INT", "length": -1},
        {"name": "x", "data_type": "INT", "scale": "two"},
        {"name": "x", "data_type": "INT", "example": "e" * 1001},
    ],
)
async def test_invalid_field_is_rejected(admin: AsyncClient, body: dict) -> None:
    orders = await make_dataset(admin)
    r = await admin.post(f"/api/datasets/{orders['id']}/fields", json=body)
    assert r.status_code == 422


async def test_viewer_can_read_but_not_write(admin: AsyncClient, login_as: LoginAs) -> None:
    orders = await make_dataset(admin)
    field = await add(admin, orders["id"], **AMOUNT)
    viewer = await login_as("viewer")
    assert (await viewer.get(f"/api/datasets/{orders['id']}/fields")).status_code == 200
    assert (await viewer.get(f"/api/fields/{field['id']}")).status_code == 200
    r = await viewer.post(f"/api/datasets/{orders['id']}/fields", json={**AMOUNT, "name": "y"})
    assert r.status_code == 403
    assert (await viewer.patch(f"/api/fields/{field['id']}", json={"name": "z"})).status_code == 403
    assert (await viewer.delete(f"/api/fields/{field['id']}")).status_code == 403


async def test_unknown_dataset_or_field_is_404(admin: AsyncClient) -> None:
    missing = uuid.uuid4()
    assert (await admin.get(f"/api/datasets/{missing}/fields")).status_code == 404
    r = await admin.post(f"/api/datasets/{missing}/fields", json=AMOUNT)
    assert r.status_code == 404
    assert (await admin.get(f"/api/fields/{missing}")).status_code == 404
    assert (await admin.patch(f"/api/fields/{missing}", json={"name": "x"})).status_code == 404
    assert (await admin.delete(f"/api/fields/{missing}")).status_code == 404


async def test_unused_field_can_be_deleted(admin: AsyncClient) -> None:
    orders = await make_dataset(admin)
    field = await add(admin, orders["id"], **AMOUNT)
    assert (await admin.delete(f"/api/fields/{field['id']}")).status_code == 204
    assert (await admin.get(f"/api/fields/{field['id']}")).status_code == 404


async def test_delete_is_blocked_while_mappings_use_the_field(
    admin: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC3. Mappings arrive in E4; until then the lookup is stubbed, like the dataset guard."""
    orders = await make_dataset(admin)
    field = await add(admin, orders["id"], **AMOUNT)
    flow = FlowRef(id=uuid.uuid4(), name="Orders to DWH", project_id=uuid.uuid4(), project_name="R")
    mapping = MappingRef(id=uuid.uuid4(), flow=flow, target_path="fact_sales.amount")

    async def used(_db: object, field_id: uuid.UUID) -> list[MappingRef]:
        return [mapping] if str(field_id) == field["id"] else []

    monkeypatch.setattr(service, "mappings_using_field", used)
    r = await admin.delete(f"/api/fields/{field['id']}")
    assert r.status_code == 409
    detail = r.json()["detail"]
    assert detail["message"] == "This field is used by 1 mapping. Remove those mappings first."
    assert detail["mappings"][0]["flow"]["name"] == "Orders to DWH"
    assert detail["mappings"][0]["target_path"] == "fact_sales.amount"
    assert (await admin.get(f"/api/fields/{field['id']}")).status_code == 200


async def test_field_with_nested_children_cannot_be_deleted(admin: AsyncClient) -> None:
    payload = await make_dataset(admin, "Create order")
    order = await add(admin, payload["id"], name="order", data_type="object")
    child = await add(
        admin, payload["id"], name="id", data_type="string", parent_field_id=order["id"]
    )
    r = await admin.delete(f"/api/fields/{order['id']}")
    assert r.status_code == 409
    assert r.json()["detail"] == {
        "message": "This field has 1 nested field. Delete them first.",
        "fields": [{"id": child["id"], "name": "order.id"}],
    }
    assert (await admin.delete(f"/api/fields/{child['id']}")).status_code == 204
    assert (await admin.delete(f"/api/fields/{order['id']}")).status_code == 204


async def test_dataset_with_fields_cannot_be_deleted(admin: AsyncClient) -> None:
    """Decided 2026-12-14: deletes are blocked while children exist, never cascaded."""
    orders = await make_dataset(admin)
    a = await add(admin, orders["id"], **AMOUNT)
    b = await add(admin, orders["id"], name="order_code", data_type="VARCHAR")
    r = await admin.delete(f"/api/datasets/{orders['id']}")
    assert r.status_code == 409
    assert r.json()["detail"] == {
        "message": "This dataset has 2 fields. Delete them first.",
        "fields": [{"id": a["id"], "name": "amount"}, {"id": b["id"], "name": "order_code"}],
    }
    for f in (a, b):
        assert (await admin.delete(f"/api/fields/{f['id']}")).status_code == 204
    assert (await admin.delete(f"/api/datasets/{orders['id']}")).status_code == 204


async def test_database_restricts_deletes_that_skip_the_service(admin: AsyncClient) -> None:
    """The RESTRICT foreign keys back up the service checks."""
    orders = await make_dataset(admin)
    order = await add(admin, orders["id"], name="order", data_type="object")
    await add(admin, orders["id"], name="id", data_type="string", parent_field_id=order["id"])
    statements = (
        ("DELETE FROM dataset WHERE id = :id", orders["id"]),
        ("DELETE FROM field WHERE id = :id", order["id"]),
    )
    for sql, row_id in statements:
        with pytest.raises(Exception, match="violates foreign key constraint"):
            async with engine.begin() as conn:
                await conn.execute(text(sql), {"id": row_id})


async def test_scale_larger_than_precision_is_rejected_on_update(admin: AsyncClient) -> None:
    orders = await make_dataset(admin)
    field = await add(admin, orders["id"], **AMOUNT)  # DECIMAL(18,2)
    r = await admin.patch(f"/api/fields/{field['id']}", json={"precision": 1})
    assert r.status_code == 422
    assert r.json()["detail"] == "Scale can't be larger than precision"


async def test_path_longer_than_the_column_is_a_clear_error(admin: AsyncClient) -> None:
    """Paths are capped at 2048 bytes; overflow is a 422, not a database error."""
    orders = await make_dataset(admin)
    ids: list[str] = []
    for i in range(7):  # 7 levels of 256-char names: path is 7 * 256 + 6 dots = 1798 chars
        body = {"name": f"{i}" + "n" * 255, "data_type": "object"}
        ids.append(
            (await add(admin, orders["id"], **body, parent_field_id=ids[-1] if ids else None))["id"]
        )
    leaf = await add(
        admin, orders["id"], name="x" * 249, data_type="string", parent_field_id=ids[-1]
    )
    assert len(leaf["path"]) == 2048  # exactly at the limit is fine

    r = await admin.post(
        f"/api/datasets/{orders['id']}/fields",
        json={"name": "y" * 250, "data_type": "string", "parent_field_id": ids[-1]},
    )
    assert r.status_code == 422
    assert r.json()["detail"].startswith("The full path is too long: 2049 bytes, limit 2048.")

    # A rename that needs quotes adds 2 chars to every descendant: the leaf would overflow.
    r = await admin.patch(f"/api/fields/{ids[0]}", json={"name": "a b" + "n" * 253})
    assert r.status_code == 422
    assert (await admin.get(f"/api/fields/{leaf['id']}")).json()["path"] == leaf["path"]


def cjk(n: int, seed: int) -> str:
    """n random CJK ideographs (3 UTF-8 bytes each). Random so Postgres can't compress them
    below the btree row limit, which is what turned long non-Latin paths into a 500."""
    rng = random.Random(seed)  # noqa: S311 - test data, not secrets
    return "".join(chr(rng.randrange(0x4E00, 0x9FFF)) for _ in range(n))


async def test_long_non_latin_path_is_a_clear_error_not_a_500(admin: AsyncClient) -> None:
    """Review of PR #69: 1007 characters is under the old 2048-character cap, but ~3 kB in
    UTF-8 overflowed the (dataset_id, path) index and the API answered 500."""
    orders = await make_dataset(admin)
    path = ".".join(f'"{cjk(250, seed)}"' for seed in range(4))
    assert len(path) < 2048 < len(path.encode())
    r = await admin.post(
        f"/api/datasets/{orders['id']}/fields", json={"path": path, "data_type": "string"}
    )
    assert r.status_code == 422, r.text
    assert "bytes, limit 2048" in r.json()["detail"]
    assert (await admin.get(f"/api/datasets/{orders['id']}/fields")).json() == []


async def test_non_latin_path_up_to_the_byte_limit_is_stored(admin: AsyncClient) -> None:
    orders = await make_dataset(admin)
    ids: list[str] = []
    for seed in range(3):  # 3 quoted 200-ideograph names: 3 * 602 bytes + 2 dots = 1808
        body = {"name": cjk(200, seed), "data_type": "object"}
        ids.append(
            (await add(admin, orders["id"], **body, parent_field_id=ids[-1] if ids else None))["id"]
        )
    leaf = await add(
        admin, orders["id"], name=cjk(79, 9), data_type="string", parent_field_id=ids[-1]
    )
    assert len(leaf["path"].encode()) == 2048  # exactly at the limit is indexable

    r = await admin.post(
        f"/api/datasets/{orders['id']}/fields",
        json={"name": cjk(80, 10), "data_type": "string", "parent_field_id": ids[-1]},
    )
    assert r.status_code == 422
    assert r.json()["detail"].startswith("The full path is too long: 2051 bytes, limit 2048.")

    # A rename to fewer characters can still add bytes: 151 four-byte emoji (604 bytes)
    # replace 200 ideographs (600 bytes), so the leaf would grow to 2052 bytes.
    r = await admin.patch(f"/api/fields/{ids[0]}", json={"name": "\U0001f600" * 151})
    assert r.status_code == 422
    assert r.json()["detail"].startswith(
        "The full path of a nested field under it is too long: 2052 bytes, limit 2048."
    )
    assert (await admin.get(f"/api/fields/{leaf['id']}")).json()["path"] == leaf["path"]


async def test_rename_may_shorten_a_path_saved_before_the_byte_cap(admin: AsyncClient) -> None:
    """Paths of 2049+ bytes could be saved while the cap counted characters. Renames that
    don't lengthen them must still work, or such fields could never be fixed."""
    orders = await make_dataset(admin)
    top = await add(admin, orders["id"], name=cjk(200, 0), data_type="object")
    mid = await add(
        admin, orders["id"], name=cjk(200, 1), data_type="object", parent_field_id=top["id"]
    )
    leaf = await add(
        admin, orders["id"], name=cjk(200, 2), data_type="string", parent_field_id=mid["id"]
    )
    async with engine.begin() as conn:  # an over-cap path written under the old rule
        await conn.execute(
            text("UPDATE field SET path = path || :tail WHERE id = :id"),
            {"tail": "x" * 400, "id": leaf["id"]},
        )
    r = await admin.patch(f"/api/fields/{top['id']}", json={"name": "short"})
    assert r.status_code == 200, r.text
    assert (await admin.get(f"/api/fields/{leaf['id']}")).json()["path"].startswith("short.")


async def test_rename_stamps_descendants(admin: AsyncClient, login_as: LoginAs) -> None:
    payload = await make_dataset(admin)
    order = await add(admin, payload["id"], name="order", data_type="object")
    child = await add(
        admin, payload["id"], name="id", data_type="string", parent_field_id=order["id"]
    )
    editor = await login_as("editor")
    assert (await editor.patch(f"/api/fields/{order['id']}", json={"name": "o"})).status_code == 200
    stored = (await editor.get(f"/api/fields/{child['id']}")).json()
    assert stored["path"] == "o.id"
    assert stored["audit"]["updated_by"]["username"] == "editor-0"
