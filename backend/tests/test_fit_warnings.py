"""US-404 Type and length mismatch warnings (API side and the reading of free-text types)."""

import uuid

import pytest
from httpx import AsyncClient

from src.mappings.constants import TransformType
from src.mappings.fit import Family, mapping_warnings, read_type
from tests.mapping_fixtures import Chain, chain, concat, save


async def _retype(client: AsyncClient, field_id: str, data_type: str, **sizes: int) -> None:
    r = await client.patch(f"/api/fields/{field_id}", json={"data_type": data_type, **sizes})
    assert r.status_code == 200, r.text


def _mapping(hop: dict, target_id: str) -> dict:
    return next(m for m in hop["mappings"] if m["target_field_id"] == target_id)


async def _api_to_db(client: AsyncClient) -> tuple[Chain, dict[str, str], dict[str, str]]:
    c = await chain(client)
    return c, c.fields[1], c.fields[2]


async def test_direct_string_to_integer_gets_a_type_warning(admin: AsyncClient) -> None:
    """AC2: source string, target integer, type direct → a type warning on the mapping."""
    c, api, db = await _api_to_db(admin)
    await _retype(admin, db["amount"], "integer")
    hop = await save(admin, c.hop(1), {db["amount"]: [api["order.amount"]]})  # string source
    warnings = _mapping(hop, db["amount"])["warnings"]
    assert [(w["kind"], w["source_field_id"]) for w in warnings] == [("type", api["order.amount"])]
    assert "string → integer" in warnings[0]["message"]
    # The GET of the hop shows the same warning.
    got = (await admin.get(c.hop(1))).json()
    assert _mapping(got, db["amount"])["warnings"] == warnings


async def test_saving_is_never_blocked_by_warnings(admin: AsyncClient) -> None:
    """AC3: rows with type and length warnings save (200) like any other, in one call."""
    c, api, db = await _api_to_db(admin)
    await _retype(admin, api["order.email"], "varchar", length=50)
    await _retype(admin, db["email"], "varchar", length=20)
    await _retype(admin, db["amount"], "date")
    r = await admin.put(
        f"{c.hop(1)}/mappings",
        json={
            "rows": [
                {"target_field_id": db["email"], "source_field_ids": [api["order.email"]]},
                {"target_field_id": db["amount"], "source_field_ids": [api["order.amount"]]},
            ]
        },
    )
    assert r.status_code == 200, r.text
    hop = r.json()
    assert [w["kind"] for w in _mapping(hop, db["email"])["warnings"]] == ["length"]
    assert [w["kind"] for w in _mapping(hop, db["amount"])["warnings"]] == ["type"]


async def test_length_warning_and_its_fix(admin: AsyncClient) -> None:
    """AC1 (API side): varchar(50) → varchar(20) warns; widening the target clears it."""
    c, api, db = await _api_to_db(admin)
    await _retype(admin, api["order.email"], "varchar(50)")  # size written into the type
    await _retype(admin, db["email"], "varchar", length=20)
    hop = await save(admin, c.hop(1), {db["email"]: [api["order.email"]]})
    (w,) = _mapping(hop, db["email"])["warnings"]
    assert w["kind"] == "length"
    assert w["message"] == "varchar(50) → varchar(20): values longer than 20 are cut"
    await _retype(admin, db["email"], "varchar", length=255)
    assert _mapping((await admin.get(c.hop(1))).json(), db["email"])["warnings"] == []


async def test_only_direct_and_concat_are_checked(admin: AsyncClient) -> None:
    """A lookup or expression says in its rule how the value is made: no type warning. A concat
    is checked against the target's length, not its type."""
    c, api, db = await _api_to_db(admin)
    await _retype(admin, db["amount"], "integer")
    await _retype(admin, api["order.name"], "varchar", length=30)
    await _retype(admin, api["order.email"], "varchar", length=30)
    await _retype(admin, db["full_name"], "varchar", length=40)
    hop = await save(
        admin,
        c.hop(1),
        {
            db["amount"]: {
                "source_field_ids": [api["order.amount"]],
                "transform_type": "expression",
                "rule": "CAST(amount AS INT)",
            },
            db["full_name"]: concat(api["order.name"], api["order.email"]),
        },
    )
    assert _mapping(hop, db["amount"])["warnings"] == []
    (w,) = _mapping(hop, db["full_name"])["warnings"]
    assert (w["kind"], w["source_field_id"]) == ("length", None)
    assert "60 characters" in w["message"]


async def test_untyped_fields_give_no_warning(admin: AsyncClient) -> None:
    """The fixture's fields are all plain `string`: no noise on a clean hop."""
    c, api, db = await _api_to_db(admin)
    hop = await save(admin, c.hop(1), {db["email"]: [api["order.email"]]})
    assert _mapping(hop, db["email"])["warnings"] == []
    await _retype(admin, db["status"], "my_custom_enum")
    hop = await save(admin, c.hop(1), {db["status"]: [api["order.name"]]})
    assert _mapping(hop, db["status"])["warnings"] == []  # unknown type: we can't tell


async def test_decimal_with_scale_zero_to_integer_has_no_fraction_warning(
    admin: AsyncClient,
) -> None:
    c, api, db = await _api_to_db(admin)
    await _retype(admin, api["order.amount"], "numeric(10,0)")
    await _retype(admin, db["amount"], "integer")
    hop = await save(admin, c.hop(1), {db["amount"]: [api["order.amount"]]})
    assert _mapping(hop, db["amount"])["warnings"] == []


async def test_float_to_bounded_decimal_gets_a_size_warning(admin: AsyncClient) -> None:
    c, api, db = await _api_to_db(admin)
    await _retype(admin, api["order.amount"], "double")
    await _retype(admin, db["amount"], "decimal(5,2)")
    hop = await save(admin, c.hop(1), {db["amount"]: [api["order.amount"]]})
    (warning,) = _mapping(hop, db["amount"])["warnings"]
    assert warning["kind"] == "length"
    assert warning["message"] == "double → decimal(5,2): values may overflow or be rounded"


@pytest.mark.parametrize(
    ("data_type", "length", "family", "label", "size"),
    [
        ("VARCHAR(50)", None, Family.STRING, "VARCHAR(50)", 50),
        ("varchar", 20, Family.STRING, "varchar(20)", 20),
        ("character varying (80)", None, Family.STRING, "character varying (80)", 80),
        ("String", None, Family.STRING, "String", None),
        ("bigint", None, Family.INTEGER, "bigint", None),
        ("timestamp with time zone", None, Family.DATETIME, "timestamp with time zone", None),
        ("number", None, Family.DECIMAL, "number", None),
        ("whatever", None, None, "whatever", None),
    ],
)
def test_read_type(
    data_type: str, length: int | None, family: Family | None, label: str, size: int | None
) -> None:
    t = read_type(data_type, length)
    assert (t.family, t.label, t.length) == (family, label, size)


def _warn(source: str, target: str, kind: TransformType = TransformType.DIRECT) -> list[str]:
    sid = uuid.uuid4()
    return [
        f"{w.kind}: {w.message}"
        for w in mapping_warnings(kind, read_type(target, None), [(sid, read_type(source, None))])
    ]


@pytest.mark.parametrize(
    ("source", "target", "expected"),
    [
        ("integer", "varchar(10)", []),  # anything can be written as text
        ("int", "bigint", []),
        ("bigint", "int", ["length: bigint → int: large values overflow"]),
        ("int", "decimal(12,2)", []),
        ("int", "decimal(10,2)", ["length: int → decimal(10,2): large values overflow"]),
        ("bigint", "decimal(10,2)", ["length: bigint → decimal(10,2): large values overflow"]),
        ("decimal(10,2)", "int", ["type: decimal(10,2) → int: the fraction is lost"]),
        ("decimal(10,0)", "int", []),
        ("number(10)", "integer", []),
        ("decimal(12,0)", "int", ["length: decimal(12,0) → int: large values overflow"]),
        ("decimal(20,0)", "bigint", ["length: decimal(20,0) → bigint: large values overflow"]),
        (
            "double",
            "decimal(5,2)",
            ["length: double → decimal(5,2): values may overflow or be rounded"],
        ),
        ("double", "decimal", []),
        ("decimal(12,2)", "decimal(10,2)", ["length: decimal(12,2) → decimal(10,2): " "large values overflow"]),  # noqa: E501
        ("decimal(10,4)", "decimal(12,2)", ["length: decimal(10,4) → decimal(12,2): " "decimals are rounded to 2 places"]),  # noqa: E501
        ("date", "timestamp", []),
        ("datetime", "date", ["type: datetime → date: the time of day is lost"]),
        ("boolean", "date", ["type: boolean → date: the types differ, so a direct copy may fail"]),
        ("text", "varchar(20)", []),  # unbounded source: no length to compare
    ],
)  # fmt: skip
def test_fit_rules(source: str, target: str, expected: list[str]) -> None:
    assert _warn(source, target) == expected
