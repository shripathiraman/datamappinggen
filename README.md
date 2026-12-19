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

## Back up and restore (US-1504)

Back up before upgrading the app, and regularly once real project data is in it.
Also keep a copy of your `.env` with the backups: saved database-connection passwords are encrypted with `DMG_SECRET_KEY` and can't be read without the same key.

The commands work the same in PowerShell and bash. The dump is written inside the container and copied out, so it stays byte-exact (PowerShell's `>` would corrupt it).

**Back up** (the app can keep running):

```bash
mkdir backups        # first time only
docker compose exec db pg_dump -U dmg -d dmg -Fc -f /tmp/dmg.dump
docker compose cp db:/tmp/dmg.dump ./backups/dmg-2026-12-19.dump
docker compose exec db rm /tmp/dmg.dump
```

Use today's date in the file name.

**Restore** (replaces everything in the app with the backup):

```bash
docker compose stop api
docker compose cp ./backups/dmg-2026-12-19.dump db:/tmp/dmg.dump
docker compose exec db dropdb -U dmg --force dmg
docker compose exec db createdb -U dmg dmg
docker compose exec db pg_restore -U dmg -d dmg --no-owner --exit-on-error /tmp/dmg.dump
docker compose exec db rm /tmp/dmg.dump
docker compose start api
```

The database is dropped and created again, so tables added by a newer app version don't linger. Restore with the same app version that made the backup, or a newer one: the API upgrades the schema when it starts.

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
