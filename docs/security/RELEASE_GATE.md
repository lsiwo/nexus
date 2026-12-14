# Security Release Gate

Do not mark NEXUS ready for public beta until all required checks below are completed and evidence is attached to the release.

## Implemented for the local single-owner prototype

- [x] First-run creation of one owner account protected by a one-time bootstrap code printed only to the local API terminal; duplicate setup is rejected.
- [x] Passwords stored as salted scrypt hashes; no plaintext password storage.
- [x] Server-side session validation with opaque tokens, HttpOnly/SameSite=Strict cookies, idle and absolute expiry, logout revocation, and a bounded session count.
- [x] All current project/task/event endpoints require an authenticated owner session.
- [x] Projects, tasks, and events are bound to the authenticated owner's ID; owner-scoped reads/writes reject mismatches, and first-run setup cannot claim already-bound workspace data.
- [x] Security audit log uses a strict event schema and hash chain for authentication events and denied AI tool proposals; AI attempts store only an allowlisted category, never raw tool names or arguments. Startup rejects tampering, truncation, and symlinks; authenticated filtering and JSON export are available.
- [x] State-changing requests require an exact allowed Origin; cross-site Fetch Metadata is rejected.
- [x] Login and setup rate limits; unauthenticated API access tests.
- [x] Production API startup blocked while production infrastructure and independent review are incomplete.
- [x] Initial PostgreSQL multi-workspace schema with RLS policies, real PostgreSQL 17 cross-tenant SQL tests, and a checksum/advisory-lock migration runner exercised twice in CI; current API still uses JSON and is not yet protected by this database layer.

## Still required before hosted beta

- [ ] Multi-user identity, safe account recovery, roles, and workspace membership management.
- [ ] Multi-tenant object-level authorization and tenant isolation tests, including cross-tenant IDOR tests.
- [ ] PostgreSQL runtime integration, separate least-privilege login role, encrypted backups, and restore drills.
- [ ] Production identity/session management, secure cookies, CSRF tokens where appropriate, and TLS/HSTS at the edge.
- [ ] Secret manager, short-lived credentials, rotation, and redaction.
- [ ] API schema validation, distributed abuse quotas, bot detection, and alerting.
- [x] Non-executable server-side default-deny boundary: agent status endpoint reports disabled execution and an empty registry; authorization endpoint rejects all tool proposals and records redacted denial events. This is not an executable broker.
- [ ] AI tool broker with typed tool schemas, multi-user permission checks, sandboxing, egress controls, per-run quotas, tamper-evident tool-decision audit records, and explicit approval gates.
- [ ] Prompt-injection adversarial test suite across files, web pages, emails, and tool outputs.
- [x] Dependency lockfile committed; CI uses `npm ci`, runs `npm audit`, and generates a CycloneDX SBOM artifact.
- [x] CI actions pinned to reviewed commit SHAs; Dependabot monitors action updates.
- [ ] Protected branches, required checks, and code-owner review enabled in GitHub repository settings.
- [ ] Enable GitHub Dependency Graph in repository settings and activate PR Dependency Review for high/critical dependency findings.
- [ ] CodeQL, secret scanning, dependency review, and artifact integrity checks passing on the release commit.
- [ ] Independent security review / penetration test and remediation of critical/high findings.
- [ ] Incident response, data export/deletion, retention, and recovery procedures documented.

A checklist item is complete only when implemented, tested, and reviewed. Documentation alone does not satisfy a control.
