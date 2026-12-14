"""Real flows with real mappings, for the mapping tests and the catalogue/node guards that
used to stub mapping lookups before E4."""

import uuid
from dataclasses import dataclass, field

from httpx import AsyncClient


async def system(client: AsyncClient, name: str, kind: str = "database") -> dict:
    r = await client.post(
        "/api/systems", json={"name": f"{name} {uuid.uuid4().hex[:4]}", "kind": kind}
    )
    assert r.status_code == 201, r.text
    return r.json()


async def dataset(client: AsyncClient, system_id: str, name: str, kind: str = "table") -> dict:
    r = await client.post(f"/api/systems/{system_id}/datasets", json={"name": name, "kind": kind})
    assert r.status_code == 201, r.text
    return r.json()


async def fields(client: AsyncClient, dataset_id: str, *paths: str) -> dict[str, str]:
    """Adds fields by path (ancestors auto-created) and returns {path: id} for all of them."""
    for p in paths:
        r = await client.post(
            f"/api/datasets/{dataset_id}/fields", json={"path": p, "data_type": "string"}
        )
        assert r.status_code == 201, r.text
    r = await client.get(f"/api/datasets/{dataset_id}/fields")
    return {f["path"]: f["id"] for f in r.json()}


@dataclass
class Chain:
    """A scenario-1 flow (UI → API → DB) whose nodes are linked to datasets with fields."""

    flow: dict
    nodes: list[str]  # node ids in position order
    systems: list[dict]
    datasets: list[dict]
    fields: list[dict[str, str]] = field(default_factory=list)  # per node: {path: id}

    def hop(self, i: int, j: int | None = None) -> str:
        """URL of the hop from node i to node j (default i+1), 0-based."""
        j = i + 1 if j is None else j
        return f"/api/flows/{self.flow['id']}/hops/{self.nodes[i]}/{self.nodes[j]}"


async def chain(client: AsyncClient, name: str = "Checkout") -> Chain:
    p = await client.post("/api/projects", json={"name": f"Retail {uuid.uuid4().hex[:4]}"})
    assert p.status_code == 201, p.text
    r = await client.post(
        f"/api/projects/{p.json()['id']}/flows", json={"name": name, "scenario": 1}
    )
    assert r.status_code == 201, r.text
    flow = r.json()
    specs = [
        (
            "Web",
            "application",
            "Checkout form",
            "ui_screen",
            ("customer.email", "customer.name", "total"),
        ),
        (
            "Shop API",
            "api",
            "POST /orders",
            "api_endpoint",
            ("order.email", "order.name", "order.amount"),
        ),
        ("Orders DB", "database", "orders", "table", ("email", "full_name", "amount", "status")),
    ]
    c = Chain(flow=flow, nodes=[n["id"] for n in flow["nodes"]], systems=[], datasets=[])
    for node_id, (sys_name, kind, ds_name, ds_kind, paths) in zip(c.nodes, specs, strict=True):
        s = await system(client, sys_name, kind)
        d = await dataset(client, s["id"], ds_name, ds_kind)
        c.systems.append(s)
        c.datasets.append(d)
        c.fields.append(await fields(client, d["id"], *paths))
        r = await client.patch(f"/api/nodes/{node_id}", json={"dataset_id": d["id"]})
        assert r.status_code == 200, r.text
    return c


async def save(client: AsyncClient, url: str, rows: dict[str, list[str] | dict]) -> dict:
    """PUTs {target_field_id: [source_field_id, ...]} to a hop and returns the hop. A dict
    value is the rest of the row: {"source_field_ids": [...], "transform_type": ..., ...}."""
    body = {
        "rows": [
            {"target_field_id": t, **(s if isinstance(s, dict) else {"source_field_ids": s})}
            for t, s in rows.items()
        ]
    }
    r = await client.put(f"{url}/mappings", json=body)
    assert r.status_code == 200, r.text
    return r.json()


def concat(*source_ids: str, rule: str = "Join with a space") -> dict:
    """A concat row for ``save``: several sources need a type other than direct (US-402)."""
    return {"source_field_ids": list(source_ids), "transform_type": "concat", "rule": rule}


async def map_both_hops(client: AsyncClient, c: Chain) -> None:
    """UI→API: 2 mappings; API→DB: 3 mappings (one with two sources)."""
    ui, api, db = c.fields
    await save(
        client,
        c.hop(0),
        {
            api["order.email"]: [ui["customer.email"]],
            api["order.amount"]: [ui["total"]],
        },
    )
    await save(
        client,
        c.hop(1),
        {
            db["email"]: [api["order.email"]],
            db["full_name"]: concat(api["order.name"], api["order.email"]),
            db["amount"]: [api["order.amount"]],
        },
    )
