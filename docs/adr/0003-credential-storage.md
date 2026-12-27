# ADR-0003: Credential storage for schema auto-discovery

- Status: Accepted
- Date: 2026-12-12
- Deciders: Shripathi

## Context
Users save connection details for Postgres, SQL Server, Oracle and MySQL to discover schemas, and re-run discovery later to detect drift. Saving passwords is convenient but makes the app's database a store of secrets for production systems.

## Decision
- Store host, port, database, username in plain columns; store the **password encrypted** with **Fernet (AES-128-CBC + HMAC-SHA256)** from the `cryptography` library.
- The key comes from the `DMG_SECRET_KEY` environment variable (generated on first install by a documented command, kept in `.env`, never committed). The API refuses to start without it.
- Support `MultiFernet` so keys can be rotated: new key first, old keys still decrypt, a command re-encrypts.
- The API never returns the secret; responses show `has_password: true`. Secrets are redacted from logs and error messages.
- A saved password is only for the server it was saved for: changing the engine, host or port (for Oracle also the database name, which can name a proxy) needs the password again.
- Users may choose **"don't save password"**; they are then prompted at each discovery run.
- Discovery uses metadata queries only. The UI recommends read-only accounts and warns when write privileges are detected (where the engine allows checking).

## Consequences
- + A stolen DB dump without the key does not reveal passwords.
- + Simple to run on a laptop; no external vault needed.
- − Anyone with both the DB and the `.env` can decrypt. Acceptable for MVP1 on a personal laptop; revisit for MVP2 (OS keychain or a vault such as HashiCorp Vault / Azure Key Vault).
- − Losing the key makes saved passwords unrecoverable; users re-enter them. Catalogue data is unaffected.

## Alternatives considered
- **Never store passwords:** safest, but makes drift detection tedious; kept as an opt-in.
- **Postgres pgcrypto:** key would have to be passed to the DB in queries, which leaks it into logs.
- **External vault in MVP1:** too heavy for a laptop install.
