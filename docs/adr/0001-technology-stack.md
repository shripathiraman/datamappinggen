# ADR-0001: Technology stack

- Status: Accepted
- Date: 2026-12-12
- Deciders: Shripathi

## Context
DataMappingGen must run on a single laptop in MVP1 and on a shared server in MVP2 with the same artefacts. Later releases add MCP access and RAG over the catalogue. The team wants a mainstream stack that coding agents and engineers both know well.

## Decision
- **Frontend:** React + TypeScript built with Vite, served as static files by **nginx** in a `web` container. nginx also reverse-proxies `/api` to the API.
- **Backend:** **FastAPI** (Python 3.12) in an `api` container, following [zhanymkanov/fastapi-best-practices](https://github.com/zhanymkanov/fastapi-best-practices): domain packages (`src/auth`, `src/catalogue`, `src/flows`, `src/mappings`, `src/imports`, `src/discovery`, `src/search`), Pydantic v2 schemas, SQLAlchemy 2 (async) + Alembic, ruff.
- **Database:** **Postgres 16 with pgvector** in a `db` container with a named volume. pgvector is enabled in MVP1 but unused until the AI epic.
- **Packaging:** `docker-compose.yml` with the three containers; images are the unit of deployment for MVP2.
- **Testing:** pytest + httpx (unit and API), Playwright (UI and end-to-end), run in GitHub Actions.

## Consequences
- + One `docker compose up` on any OS with Docker; MVP2 reuses the same images.
- + Postgres covers relational data, full-text/trigram search and future vector search, so no extra search engine.
- − SQL Server and Oracle drivers must be installed in the `api` image, which grows it (see PRD risks).
- − Two languages (TypeScript, Python) to maintain.

## Alternatives considered
- **Single container (API serves the SPA):** simpler, but mixes concerns and complicates TLS/scaling in MVP2.
- **SQLite for the laptop:** easier install, but diverges from the MVP2 database and has no pgvector.
- **Next.js full-stack:** fewer languages, but weaker fit for DB driver work and Python data tooling (openpyxl, drivers).
