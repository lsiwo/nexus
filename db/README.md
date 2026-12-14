# PostgreSQL workspace schema prototype

The first database migration is `migrations/001_workspace_core.sql`. It defines the initial multi-workspace data model for users, workspaces, memberships, projects, tasks, immutable brief versions, workspace events, and security audit events.

## What the migration enforces

- Composite keys and foreign keys keep projects, tasks, brief versions, events, and audit records inside one workspace.
- Membership roles are constrained to `owner`, `admin`, `member`, and `viewer`.
- PostgreSQL row-level security is enabled and forced on every tenant-bearing table.
- The active user and workspace context are transaction-local settings: `nexus.user_id` and `nexus.workspace_id`.
- Read/write policies distinguish viewers from editors and workspace administrators.
- Brief versions, workspace events, and security audit events are append-only for the application role.
- The `nexus_app` role is created as `NOLOGIN`, `NOSUPERUSER`, and `NOBYPASSRLS`. A separate login role should inherit these limited grants; the application must never connect as the migration owner or a superuser.

## Critical integration boundary

This schema is a tested database foundation, **not yet the application's active storage**. NEXUS currently still uses the local JSON store. The production-startup guard remains enabled.

Before connecting the API:
1. Add a PostgreSQL adapter. A migration runner is now available as `npm run db:migrate`; it uses a PostgreSQL advisory lock, SHA-256 checksums, and one transaction per migration. It refuses checksum drift and skips already-applied migrations.
2. Create a separate runtime login role and keep credentials in a secret manager.
3. Resolve the authenticated session and workspace membership on the server before opening a transaction.
4. Set `nexus.user_id` and `nexus.workspace_id` with parameterized, transaction-local `set_config(..., true)` calls, then execute all request queries in that same transaction.
5. Never accept user/workspace identity or role claims from request bodies, query parameters, browser storage, or model output.
6. Implement trusted workspace creation and membership/invitation management. The runtime role intentionally has no direct write permission on users, workspaces, or memberships yet.
7. Add application-level cross-tenant IDOR tests, backup/restore drills, and an independent security review.

**RLS limitation:** custom PostgreSQL settings are context values, not secrets. These policies are defense-in-depth against missing tenant filters and accidental cross-workspace queries. They do not, by themselves, stop arbitrary SQL injection from changing those settings. Use parameterized queries, avoid dynamic SQL, restrict the runtime role, and test the complete API/database boundary before treating tenant isolation as production-ready.

## Applying migrations

Set `DATABASE_URL` to a PostgreSQL connection URL and run `npm run db:migrate` (the PostgreSQL client `psql` must be installed and available on PATH). The runner takes a session advisory lock, records a SHA-256 checksum for each migration, applies each new migration and its tracking row in one transaction, and refuses to run if an already-applied migration's checksum has changed. Re-running an unchanged migration is a no-op.

## CI verification

GitHub Actions starts a disposable PostgreSQL 17 service, applies migrations twice to verify idempotency, and runs `tests/001_workspace_rls.sql`. The SQL test checks owner/admin/member/viewer permissions, cross-workspace read/write denial, viewer write denial, member edit-without-delete behavior, admin audit visibility/project deletion, and append-only audit behavior. Passing this test proves the migration behaves as tested against the CI database; it does not prove the not-yet-connected application is tenant-safe.
