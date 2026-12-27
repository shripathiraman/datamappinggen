"""US-302 Create a flow from a scenario template."""

import uuid

import pytest
from httpx import AsyncClient

from tests.conftest import LoginAs


async def project(client: AsyncClient, name: str = "Retail") -> dict:
    r = await client.post("/api/projects", json={"name": name})
    assert r.status_code == 201, r.text
    return r.json()


async def create_flow(client: AsyncClient, project_id: str, **body: object) -> dict:
    r = await client.post(f"/api/projects/{project_id}/flows", json={"name": "Orders", **body})
    assert r.status_code == 201, r.text
    return r.json()


def chain(flow: dict) -> list[tuple[int, str]]:
    return [(n["position"], n["node_type"]) for n in flow["nodes"]]


async def test_template_1_creates_ui_api_db(admin: AsyncClient) -> None:
    """AC1 (API side; Playwright covers the screen)."""
    p = await project(admin)
    flow = await create_flow(admin, p["id"], scenario=1)
    assert chain(flow) == [(1, "UI"), (2, "API"), (3, "DB")]
    assert all(n["dataset_id"] is None and n["label"] is None for n in flow["nodes"])
    assert flow["scenario"] == 1 and flow["status"] == "draft" and flow["node_count"] == 3
    assert flow["project_name"] == "Retail"
    # Read back the same chain.
    again = (await admin.get(f"/api/flows/{flow['id']}")).json()
    assert chain(again) == chain(flow)


@pytest.mark.parametrize(
    ("scenario", "expected"),
    [
        (2, ["API", "API"]),
        (3, ["DB", "DB", "DB"]),
        (4, ["DB", "DB"]),
        (5, ["API", "API"]),
    ],
)
async def test_templates_2_to_5_create_the_right_nodes(
    admin: AsyncClient, scenario: int, expected: list[str]
) -> None:
    """AC2: templates 2, 4, 5 give two nodes of the right types; template 3 gives DB → DB → DB."""
    p = await project(admin)
    flow = await create_flow(admin, p["id"], scenario=scenario)
    assert chain(flow) == list(enumerate(expected, start=1))
    assert flow["scenario"] == scenario


@pytest.mark.parametrize("body", [{}, {"scenario": None}])
async def test_blank_flow_has_no_nodes(admin: AsyncClient, body: dict) -> None:
    """AC3."""
    p = await project(admin)
    flow = await create_flow(admin, p["id"], **body)
    assert flow["nodes"] == [] and flow["node_count"] == 0 and flow["scenario"] is None


async def test_templates_endpoint_matches_what_create_builds(admin: AsyncClient) -> None:
    templates = (await admin.get("/api/flows/templates")).json()
    assert [t["scenario"] for t in templates] == [1, 2, 3, 4, 5]
    p = await project(admin)
    for t in templates:
        flow = await create_flow(
            admin, p["id"], name=f"Flow {t['scenario']}", scenario=t["scenario"]
        )
        assert [n["node_type"] for n in flow["nodes"]] == t["node_types"]


@pytest.mark.parametrize("scenario", [0, 6, "blank", 1.5])
async def test_unknown_template_is_rejected(admin: AsyncClient, scenario: object) -> None:
    p = await project(admin)
    r = await admin.post(f"/api/projects/{p['id']}/flows", json={"name": "X", "scenario": scenario})
    assert r.status_code == 422


async def test_flow_names_are_unique_per_project_ignoring_case(admin: AsyncClient) -> None:
    retail = await project(admin)
    finance = await project(admin, "Finance")
    await create_flow(admin, retail["id"], name="Orders to DWH")
    r = await admin.post(f"/api/projects/{retail['id']}/flows", json={"name": "orders TO dwh"})
    assert r.status_code == 409
    await create_flow(admin, finance["id"], name="Orders to DWH")  # other project is fine


async def test_list_flows_and_project_count(admin: AsyncClient) -> None:
    p = await project(admin)
    await create_flow(admin, p["id"], name="b flow", scenario=3)
    await create_flow(admin, p["id"], name="A flow")
    listed = (await admin.get(f"/api/projects/{p['id']}/flows")).json()
    assert [(f["name"], f["node_count"]) for f in listed] == [("A flow", 0), ("b flow", 3)]
    assert (await admin.get(f"/api/projects/{p['id']}")).json()["flow_count"] == 2


async def test_missing_project_or_flow_is_404(admin: AsyncClient) -> None:
    missing = "00000000-0000-0000-0000-000000000000"
    assert (await admin.get(f"/api/projects/{missing}/flows")).status_code == 404
    r = await admin.post(f"/api/projects/{missing}/flows", json={"name": "X", "scenario": 1})
    assert r.status_code == 404
    assert (await admin.get(f"/api/flows/{missing}")).status_code == 404
    assert (await admin.patch(f"/api/flows/{missing}", json={"name": "Y"})).status_code == 404
    assert (await admin.delete(f"/api/flows/{missing}")).status_code == 404


async def test_update_flow_name_description_status(admin: AsyncClient) -> None:
    p = await project(admin)
    flow = await create_flow(admin, p["id"], scenario=4, description="old")
    await create_flow(admin, p["id"], name="Taken")
    url = f"/api/flows/{flow['id']}"
    r = await admin.patch(url, json={"name": "Customers", "description": None, "status": "done"})
    assert r.status_code == 200, r.text
    out = r.json()
    assert (out["name"], out["description"], out["status"]) == ("Customers", None, "done")
    assert chain(out) == [(1, "DB"), (2, "DB")]  # nodes untouched
    assert (await admin.patch(url, json={"name": "taken"})).status_code == 409
    assert (await admin.patch(url, json={"status": "approved"})).status_code == 422


async def test_delete_flow_removes_its_nodes(admin: AsyncClient) -> None:
    p = await project(admin)
    flow = await create_flow(admin, p["id"], scenario=1)
    assert (await admin.delete(f"/api/flows/{flow['id']}")).status_code == 204
    assert (await admin.get(f"/api/flows/{flow['id']}")).status_code == 404
    assert (await admin.get(f"/api/projects/{p['id']}")).json()["flow_count"] == 0


async def test_project_delete_cascades_to_template_nodes(admin: AsyncClient) -> None:
    p = await project(admin)
    flow = await create_flow(admin, p["id"], scenario=3)
    r = await admin.delete(f"/api/projects/{p['id']}", params={"confirm": 1})
    assert r.status_code == 204
    assert (await admin.get(f"/api/flows/{flow['id']}")).status_code == 404


async def test_viewer_can_read_but_not_create(login_as: LoginAs, admin: AsyncClient) -> None:
    p = await project(admin)
    flow = await create_flow(admin, p["id"], scenario=2)
    viewer = await login_as("viewer")
    assert (await viewer.get(f"/api/flows/{flow['id']}")).status_code == 200
    assert (await viewer.get("/api/flows/templates")).status_code == 200
    r = await viewer.post(f"/api/projects/{p['id']}/flows", json={"name": "X", "scenario": 1})
    assert r.status_code == 403


async def test_a_template_flow_starts_with_its_datasets(admin: AsyncClient) -> None:
    """Each step's node gets the dataset chosen for it, or none."""
    p = await project(admin)
    system = (await admin.post("/api/systems", json={"name": "Shop", "kind": "database"})).json()
    screen, table = [
        (
            await admin.post(
                f"/api/systems/{system['id']}/datasets", json={"name": name, "kind": "table"}
            )
        ).json()["id"]
        for name in ("Screen", "Table")
    ]
    flow = await create_flow(admin, p["id"], scenario=1, dataset_ids=[screen, None, table])
    assert chain(flow) == [(1, "UI"), (2, "API"), (3, "DB")]
    assert [n["dataset_id"] for n in flow["nodes"]] == [screen, None, table]

    url = f"/api/projects/{p['id']}/flows"
    for body, status in (
        ({"scenario": 1, "dataset_ids": [screen, table]}, 422),
        ({"dataset_ids": [screen]}, 422),
        ({"scenario": 4, "dataset_ids": [screen, str(uuid.uuid4())]}, 404),
    ):
        r = await admin.post(url, json={"name": "Other", **body})
        assert r.status_code == status, r.text
    assert len((await admin.get(url)).json()) == 1
