# datamappinggen
To Capture the data mapping for various application and using it for Impact analysis

## Run it (US-101)

You need Docker (Docker Desktop on Windows/macOS).

```bash
cp .env.example .env        # then set ADMIN_PASSWORD (12+ characters)
docker compose up --build
```

Open http://localhost:8080 and sign in as `admin` with the password from `.env`.
The first admin is only created when there are no users yet; after that, manage users in the app.
To browse and try the API in Swagger, set `ENVIRONMENT=local` in `.env`, run `docker compose up -d`, sign in to the web app, then open http://localhost:8080/api/docs. Leave it at `production` on shared servers.
Data lives in the `dmg-data` Docker volume and survives restarts. `docker compose down -v` deletes it.

## Develop

| Part | Folder | Commands |
|------|--------|----------|
| API (FastAPI, Python 3.12) | `backend/` | `uv sync`, `uv run alembic upgrade head`, `uv run uvicorn src.main:app --reload`, `uv run pytest`, `uv run ruff check .` |
| Web (React, Vite, TypeScript) | `frontend/` | `npm ci`, `npm run dev` (proxies `/api` to `:8000`), `npm run lint`, `npm run typecheck` |
| E2E (Playwright) | `frontend/e2e/` | with the stack running: `npx playwright test` |

The API tests need a Postgres with pgvector, for example
`docker run -d -p 55432:5432 -e POSTGRES_USER=dmg -e POSTGRES_PASSWORD=dmg -e POSTGRES_DB=dmg pgvector/pgvector:pg16`
(the default `DATABASE_URL` in `backend/tests/conftest.py` points at it).

### Rules for new API routes
- Every route depends on `CurrentUser` (or `Writer` / `Admin`) from `src/auth/dependencies.py`. Only login and health are public.
- Every create, update, delete, import or discovery route uses `Writer`, so viewers get 403. `tests/test_users.py` checks every write route as a viewer automatically.
- Business tables mix in `AuditMixin` (`src/audit.py`); created/updated by and at are stamped on flush. Show them with the `AuditStamp` component.

## Documents
- [Product Requirements Document](docs/PRD.md)
- [User stories by epic](docs/user-stories.md)
- [Architecture decision records](docs/adr/)
- [GitHub issue plan](docs/github-issue-plan.md)
- [UI design system](docs/design-system.md)
