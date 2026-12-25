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
- **MVP2:** add **OIDC** (authorization code + PKCE) via Authlib. On first SSO login a user row is created and linked by `subject` + `issuer`. When SSO is enabled, local login is disabled except a break-glass admin. Project-level roles are added then.

## Consequences
- + SSO is an additional way to obtain the same `Principal`; no endpoint changes.
- + Server-side sessions can be revoked instantly (deactivate user, sign out).
- − Sessions need a DB lookup per request (fine at this scale).
- − MVP1 users have another password to manage until MVP2.

## Alternatives considered
- **JWT in localStorage:** stateless, but revocation is hard and tokens are exposed to XSS.
- **SSO from day one:** blocks laptop use and needs IdP registration before anything can be tried.
