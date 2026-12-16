"""US-606: import API fields from sample JSON, OpenAPI 3.x (JSON/YAML), or JSON Schema."""

import json

from httpx import AsyncClient


async def _create_api_dataset(client: AsyncClient, name: str = "CreateOrder") -> str:
    sys_r = await client.post("/api/systems", json={"name": f"ShopAPI-{name}", "kind": "api"})
    assert sys_r.status_code == 201, sys_r.text
    sys_id = sys_r.json()["id"]
    ds_r = await client.post(
        f"/api/systems/{sys_id}/datasets",
        json={"name": name, "kind": "api_endpoint"},
    )
    assert ds_r.status_code == 201, ds_r.text
    return ds_r.json()["id"]


async def test_ac1_sample_json_nested_paths_parent_links_and_types(admin: AsyncClient) -> None:
    ds_id = await _create_api_dataset(admin, "SampleJSON")
    sample = json.dumps(
        {
            "order": {
                "id": "ord-123",
                "total": 99.95,
                "paid": True,
                "items": [{"sku": "SKU-1", "qty": 2}],
                "tags": ["vip", "express"],
                "empty_list": [],
                "meta": {},
            }
        }
    )

    prev = await admin.post(
        f"/api/datasets/{ds_id}/schema/preview",
        json={"kind": "sample_json", "content": sample},
    )
    assert prev.status_code == 200, prev.text
    p = prev.json()
    assert p["counts"] == {"new": 10, "changed": 0, "unchanged": 0}
    assert p["warnings"] == []

    applied = await admin.post(
        f"/api/datasets/{ds_id}/schema/apply",
        json={"kind": "sample_json", "content": sample},
    )
    assert applied.status_code == 200, applied.text
    res = applied.json()
    assert res["created"] == 10
    assert res["updated"] == 0
    assert res["unchanged"] == 0

    by_path = {f["path"]: f for f in res["fields"]}
    assert by_path["order"]["data_type"] == "object"
    assert by_path["order"]["parent_field_id"] is None

    assert by_path["order.id"]["data_type"] == "string"
    assert by_path["order.id"]["parent_field_id"] == by_path["order"]["id"]

    assert by_path["order.total"]["data_type"] == "number"
    assert by_path["order.paid"]["data_type"] == "boolean"

    assert by_path["order.items[]"]["data_type"] == "object"
    assert by_path["order.items[]"]["is_array"] is True
    assert by_path["order.items[]"]["parent_field_id"] == by_path["order"]["id"]

    assert by_path["order.items[].sku"]["data_type"] == "string"
    assert by_path["order.items[].sku"]["parent_field_id"] == by_path["order.items[]"]["id"]

    assert by_path["order.items[].qty"]["data_type"] == "integer"
    assert by_path["order.items[].qty"]["parent_field_id"] == by_path["order.items[]"]["id"]

    assert by_path["order.tags[]"]["data_type"] == "string"
    assert by_path["order.tags[]"]["is_array"] is True

    assert by_path["order.empty_list[]"]["data_type"] == "array"
    assert by_path["order.empty_list[]"]["is_array"] is True

    assert by_path["order.meta"]["data_type"] == "object"


async def test_ac2_openapi_yaml_and_json_with_refs_required_and_descriptions(
    admin: AsyncClient,
) -> None:
    ds_id = await _create_api_dataset(admin, "OpenAPI")
    spec_yaml = """
openapi: "3.0.3"
info:
  title: Orders API
  version: "1.0"
paths:
  /orders:
    post:
      operationId: createOrder
      summary: Create an order
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: "#/components/schemas/OrderRequest"
      responses:
        "201":
          description: Created
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/OrderResponse"
components:
  schemas:
    OrderRequest:
      type: object
      required:
        - customerId
        - items
      properties:
        customerId:
          type: string
          description: Unique customer identifier
        note:
          type: string
          description: Optional delivery note
        items:
          type: array
          description: Line items
          items:
            $ref: "#/components/schemas/OrderItem"
    OrderItem:
      type: object
      required:
        - sku
      properties:
        sku:
          type: string
          description: Stock keeping unit
        qty:
          type: integer
    OrderResponse:
      type: object
      required: [orderId]
      properties:
        orderId:
          type: string
          description: Assigned order ID
"""

    inspect_r = await admin.post(
        f"/api/datasets/{ds_id}/schema/inspect",
        json={"content": spec_yaml},
    )
    assert inspect_r.status_code == 200, inspect_r.text
    inspected = inspect_r.json()
    assert inspected["format"] == "openapi"
    assert len(inspected["operations"]) == 1
    op = inspected["operations"][0]
    assert op["method"] == "POST"
    assert op["path"] == "/orders"
    assert len(op["bodies"]) == 2

    # Import request body
    req_payload = {
        "kind": "openapi",
        "content": spec_yaml,
        "method": "POST",
        "operation_path": "/orders",
        "body_kind": "request",
        "content_type": "application/json",
    }
    apply_r = await admin.post(f"/api/datasets/{ds_id}/schema/apply", json=req_payload)
    assert apply_r.status_code == 200, apply_r.text
    by_path = {f["path"]: f for f in apply_r.json()["fields"]}

    assert by_path["customerId"]["nullable"] is False
    assert by_path["customerId"]["description"] == "Unique customer identifier"
    assert by_path["note"]["nullable"] is True
    assert by_path["note"]["description"] == "Optional delivery note"
    assert by_path["items[]"]["is_array"] is True
    assert by_path["items[]"]["nullable"] is False
    assert by_path["items[]"]["description"] == "Line items"
    assert by_path["items[].sku"]["nullable"] is False
    assert by_path["items[].sku"]["description"] == "Stock keeping unit"
    assert by_path["items[].qty"]["nullable"] is True
    assert by_path["items[].qty"]["data_type"] == "integer"

    # Also test OpenAPI as JSON string selecting response 201 on a fresh dataset
    ds_resp_id = await _create_api_dataset(admin, "OpenAPIResponse")
    import yaml

    spec_json = json.dumps(yaml.safe_load(spec_yaml))
    resp_apply = await admin.post(
        f"/api/datasets/{ds_resp_id}/schema/apply",
        json={
            "kind": "openapi",
            "content": spec_json,
            "method": "POST",
            "operation_path": "/orders",
            "body_kind": "response",
            "status_code": "201",
            "content_type": "application/json",
        },
    )
    assert resp_apply.status_code == 200, resp_apply.text
    resp_fields = {f["path"]: f for f in resp_apply.json()["fields"]}
    assert list(resp_fields.keys()) == ["orderId"]
    assert resp_fields["orderId"]["nullable"] is False
    assert resp_fields["orderId"]["description"] == "Assigned order ID"


async def test_ac3_json_schema_with_defs_required_and_descriptions(admin: AsyncClient) -> None:
    ds_id = await _create_api_dataset(admin, "JsonSchema")
    schema = json.dumps(
        {
            "$schema": "https://json-schema.org/draft/2020-12/schema",
            "type": "object",
            "required": ["id", "shipping"],
            "properties": {
                "id": {"type": "string", "description": "Order ID"},
                "shipping": {"$ref": "#/$defs/Address"},
            },
            "$defs": {
                "Address": {
                    "type": "object",
                    "required": ["city"],
                    "properties": {
                        "city": {"type": "string", "description": "City name"},
                        "zip": {"type": "string"},
                    },
                }
            },
        }
    )

    inspect_r = await admin.post(f"/api/datasets/{ds_id}/schema/inspect", json={"content": schema})
    assert inspect_r.status_code == 200
    assert inspect_r.json()["format"] == "json_schema"

    apply_r = await admin.post(
        f"/api/datasets/{ds_id}/schema/apply",
        json={"kind": "json_schema", "content": schema},
    )
    assert apply_r.status_code == 200, apply_r.text
    by_path = {f["path"]: f for f in apply_r.json()["fields"]}

    assert by_path["id"]["nullable"] is False
    assert by_path["id"]["description"] == "Order ID"
    assert by_path["shipping"]["data_type"] == "object"
    assert by_path["shipping"]["nullable"] is False
    assert by_path["shipping.city"]["nullable"] is False
    assert by_path["shipping.city"]["description"] == "City name"
    assert by_path["shipping.city"]["parent_field_id"] == by_path["shipping"]["id"]
    assert by_path["shipping.zip"]["nullable"] is True


async def test_ac4_preview_and_apply_diff_without_duplicating_existing_fields(
    admin: AsyncClient,
) -> None:
    ds_id = await _create_api_dataset(admin, "DiffTest")
    # Seed initial fields via sample JSON
    initial = json.dumps({"order": {"id": "1", "amount": 10}})
    r1 = await admin.post(
        f"/api/datasets/{ds_id}/schema/apply",
        json={"kind": "sample_json", "content": initial},
    )
    assert r1.status_code == 200

    # Now import updated JSON Schema: `order` unchanged, `order.id` changed (nullable=False + desc),
    # `order.amount` unchanged (integer), `order.currency` new.
    updated_schema = json.dumps(
        {
            "type": "object",
            "properties": {
                "order": {
                    "type": "object",
                    "required": ["id"],
                    "properties": {
                        "id": {"type": "string", "description": "Order ID"},
                        "amount": {"type": "integer"},
                        "currency": {"type": "string"},
                    },
                }
            },
        }
    )

    prev = await admin.post(
        f"/api/datasets/{ds_id}/schema/preview",
        json={"kind": "json_schema", "content": updated_schema},
    )
    assert prev.status_code == 200, prev.text
    p = prev.json()
    assert p["counts"] == {"new": 1, "changed": 1, "unchanged": 2}
    assert [d["path"] for d in p["new"]] == ["order.currency"]
    assert [d["path"] for d in p["changed"]] == ["order.id"]
    assert sorted(d["path"] for d in p["unchanged"]) == ["order", "order.amount"]

    # Apply and verify no duplicates
    app_r = await admin.post(
        f"/api/datasets/{ds_id}/schema/apply",
        json={"kind": "json_schema", "content": updated_schema},
    )
    assert app_r.status_code == 200, app_r.text
    res = app_r.json()
    assert res["created"] == 1
    assert res["updated"] == 1
    assert res["unchanged"] == 2
    assert len(res["fields"]) == 4

    by_path = {f["path"]: f for f in res["fields"]}
    assert by_path["order.id"]["nullable"] is False
    assert by_path["order.id"]["description"] == "Order ID"
    assert by_path["order.currency"]["parent_field_id"] == by_path["order"]["id"]


async def test_ac5_invalid_inputs_return_422_and_save_nothing(admin: AsyncClient) -> None:
    ds_id = await _create_api_dataset(admin, "InvalidInputs")

    bad_cases = [
        {"kind": "sample_json", "content": "{not valid json"},
        {"kind": "sample_json", "content": '"just a string"'},
        {"kind": "sample_json", "content": "{}"},
        {"kind": "openapi", "content": "swagger: '2.0'\npaths: {}"},
        {"kind": "json_schema", "content": "foo: [unclosed"},
        {"kind": "json_schema", "content": '{"hello": "world"}'},
    ]
    for payload in bad_cases:
        r_prev = await admin.post(f"/api/datasets/{ds_id}/schema/preview", json=payload)
        assert r_prev.status_code == 422, f"Expected 422 for {payload}, got {r_prev.status_code}"
        r_app = await admin.post(f"/api/datasets/{ds_id}/schema/apply", json=payload)
        assert r_app.status_code == 422

    fields_r = await admin.get(f"/api/datasets/{ds_id}/fields")
    assert fields_r.status_code == 200
    assert fields_r.json() == []


async def test_ac6_circular_ref_stops_and_flags_without_hanging(admin: AsyncClient) -> None:
    ds_id = await _create_api_dataset(admin, "CircularRef")
    circular_schema = json.dumps(
        {
            "$schema": "https://json-schema.org/draft/2020-12/schema",
            "$ref": "#/$defs/Category",
            "$defs": {
                "Category": {
                    "type": "object",
                    "required": ["name"],
                    "properties": {
                        "name": {"type": "string"},
                        "parent": {"$ref": "#/$defs/Category"},
                        "children": {
                            "type": "array",
                            "items": {"$ref": "#/$defs/Category"},
                        },
                    },
                }
            },
        }
    )

    prev = await admin.post(
        f"/api/datasets/{ds_id}/schema/preview",
        json={"kind": "json_schema", "content": circular_schema},
    )
    assert prev.status_code == 200, prev.text
    p = prev.json()
    assert len(p["warnings"]) >= 1
    assert any("Circular $ref" in w for w in p["warnings"])
    paths = [d["path"] for d in p["new"]]
    assert "name" in paths
    assert "parent" in paths
    assert "children[]" in paths
    # Expansion stopped at repeated schema (no parent.parent or children[].children[])
    assert "parent.parent" not in paths
    assert "children[].children[]" not in paths


async def test_rbac_enforced_on_schema_endpoints(
    anon: AsyncClient, login_as, admin: AsyncClient
) -> None:
    ds_id = await _create_api_dataset(admin, "RBAC")
    viewer = await login_as("viewer")
    editor = await login_as("editor")

    payload = {"kind": "sample_json", "content": '{"a": 1}'}
    for path, body in (
        ("inspect", {"content": '{"type": "object", "properties": {"a": {"type": "string"}}}'}),
        ("preview", payload),
        ("apply", payload),
    ):
        assert (
            await anon.post(f"/api/datasets/{ds_id}/schema/{path}", json=body)
        ).status_code == 401
        assert (
            await viewer.post(f"/api/datasets/{ds_id}/schema/{path}", json=body)
        ).status_code == 403

    assert (
        await editor.post(f"/api/datasets/{ds_id}/schema/preview", json=payload)
    ).status_code == 200
