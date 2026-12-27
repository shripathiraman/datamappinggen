# ADR-0004: Authentication — simple login in MVP1, SSO in MVP2

- Status: Accepted
- Date: 2026-12-12
- Deciders: Shripathi

## Context
MVP1 runs on one laptop for a small group; MVP2 runs on a shared server where company SSO is expected. We do not want to rewrite authorisation when moving to SSO.

## Decision
- **MVP1:** local users with username and **argon2id**-hashed passwords. Login issues a **server-side session** stored in Postgres, referenced by an `HttpOnly`, `SameSite=Lax`, `Secure` (when HTTPS) cookie. CSRF protection via double-submit token on state-changing requests. Roles: `admin`, `editor`, `viewer` (read-only: browse, search, lineage, export; confirmed 2026-12-12).
- First admin is bootstrapped from `ADMIN_USERNAME` / `ADMIN_PASSWORD` env vars when the user table is empty.
- Session tokens are random 256-bit values; only their SHA-256 is stored, so a DB dump does not yield live sessions. Sessions expire after 12 idle hours and at most 7 days. Deactivating a user or resetting their password deletes their sessions.
- A password set by an admin for someone else is temporary (US-905): `must_change_password` makes `current_user` refuse every route until its owner replaces it. Only `me`, `change-password` and `logout` accept such a session.
- All endpoints depend on a single FastAPI dependency `current_user` that returns a `Principal(id, username, roles)`. Authorisation checks use the principal only, never the login method.
- **MVP2:** add **OIDC** (authorization code + PKCE) via Authlib. On first SSO login a user row is created and linked by `subject` + `issuer`. When SSO is enabled, local login is disabled except a break-glass admin.
- **Project access (US-903, 2026-12-25):** each project has members with the role viewer, editor or owner. A system belongs to projects, and is seen by who sees one of them. Admins, and users marked `all_projects`, see everything; the app role `viewer` stays read-only everywhere, so it can only be a viewer of a project (BUG-232). An account that becomes a `viewer` loses its higher project roles, and does not get them back by itself.
  - Reads: `src/access` adds the limit to every ORM query of the request, so a new query is limited without extra code. Raw SQL and Core queries on tables are not, so don't use them for project or catalogue data.
  - Paths: `current_user` checks every id in the path (404 when hidden, 403 when the user may only read). A test fails when a route has an id that is not in `PATH_IDS`.
  - Bodies: a route that takes the id of another project, system or dataset in its body checks it itself with `require_editor` or `use_in_project`.

## Consequences
- + SSO is an additional way to obtain the same `Principal`; no endpoint changes.
- + Server-side sessions can be revoked instantly (deactivate user, sign out).
- − Sessions need a DB lookup per request (fine at this scale).
- − MVP1 users have another password to manage until MVP2.

## Alternatives considered
- **JWT in localStorage:** stateless, but revocation is hard and tokens are exposed to XSS.
- **SSO from day one:** blocks laptop use and needs IdP registration before anything can be tried.
