from httpx import AsyncClient
from sqlalchemy import text

from src.database import engine


async def test_health_reports_db_ok(anon: AsyncClient) -> None:
    r = await anon.get("/api/health")
    assert r.status_code == 200
    assert r.json()["status"] == "ok"
    assert r.json()["db"] == "ok"


async def test_health_reports_db_down(anon: AsyncClient, monkeypatch) -> None:
    async def _down() -> bool:
        return False

    monkeypatch.setattr("src.database.ping", _down)
    r = await anon.get("/api/health")
    assert r.status_code == 503
    assert r.json()["db"] == "unavailable"


async def test_migrations_enable_pgvector() -> None:
    async with engine.connect() as conn:
        found = await conn.scalar(text("SELECT 1 FROM pg_extension WHERE extname = 'vector'"))
    assert found == 1
