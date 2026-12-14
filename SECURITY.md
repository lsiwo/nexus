# Security Policy

## Scope and current status

NEXUS Core 0.5 is a local single-owner development prototype, not a public SaaS release. The API binds to `127.0.0.1`, has first-run owner setup protected by a one-time 256-bit bootstrap code printed only to the local API terminal, salted scrypt password hashing, server-side session validation, HttpOnly/SameSite=Strict cookies, Origin checks for state-changing requests, and login/setup rate limits.

The current account model supports exactly one local owner. CI installs from the committed npm lockfile with `npm ci`, runs `npm audit`, and emits a CycloneDX SBOM artifact for the production dependency graph. GitHub Dependency Review is not enabled because the repository's Dependency Graph setting is currently off; enable it in repository security settings before relying on PR-level dependency review. Workspace storage schema v2 binds every project, task, and event to that owner's ID; API data access uses owner-scoped reads/writes and fails closed on an owner mismatch. If the auth file is missing while workspace data remains owner-bound, first-run setup is blocked rather than allowing a replacement account to claim the data. On Windows, the default data directory is under the current user's LOCALAPPDATA; custom data directories require an explicit NTFS ACL review. On POSIX, the API enforces 0700 directory and 0600 file modes, including for existing files. The bootstrap code is never returned by an HTTP endpoint and becomes invalid after owner creation or API restart. A first PostgreSQL multi-workspace schema with RLS policies and PostgreSQL 17 CI tests exists, but the API does not use it yet and still stores data in JSON. The prototype therefore does not provide active multi-tenant isolation, PostgreSQL runtime storage, external identity providers, production TLS, production secrets management, or public deployment controls. The API refuses to start with `NODE_ENV=production` until the production release gates are implemented.

**Do not expose port 8787 or the Vite development server to the public internet.** Loopback restrictions and local authentication are defense-in-depth for development, not a substitute for a production security architecture. They do not protect against malware or a compromised process already running as the local user.

## Reporting a vulnerability

Please do not publish exploit details, credentials, personal data, or a working attack payload in a public issue.

Use GitHub's private vulnerability reporting flow from the repository's **Security** tab if it is enabled. If private reporting is unavailable, contact the repository maintainer privately through their GitHub profile and ask for a secure reporting channel before sharing technical details.

Include the affected commit, impact, reproduction conditions, and a proposed mitigation where possible. Do not test systems or accounts that you do not own or have explicit permission to assess.

## Security checks

The repository uses automated tests, dependency auditing, CodeQL analysis, and secret scanning in GitHub Actions. A passing pipeline is evidence that those checks passed; it is not proof that the application is free of vulnerabilities. The API test suite covers first-owner setup, password verification, unauthorized API access, login failure and success, one-time bootstrap setup, session expiry and LRU eviction, logout revocation, CSRF Origin checks, and the existing request validation controls. Authentication audit events are written to a local hash-chained JSONL file and exposed to the authenticated owner through filtered JSON read/export endpoints. Its strict schema accepts only event type, UUID actor/target, request ID, decision, timestamp, previous hash and record hash; it rejects passwords, usernames, cookies, bootstrap codes and arbitrary payloads. Startup fails closed on a corrupt/truncated chain or symlink. The chain is tamper-evident, not tamper-proof against a local account compromise.

## Local account recovery

There is intentionally no unauthenticated password-reset endpoint. Keep the owner password in a password manager. If local recovery is unavoidable, stop the API, back up the complete data directory, and use a reviewed offline recovery procedure. Never expose the auth file or its hash to a browser or AI agent.

## Release policy

A public release must not proceed until multi-tenant identity and authorization, tenant isolation, secrets management, database security, TLS, backup/restore, monitoring, abuse controls, AI tool sandboxing, and an independent security review are implemented and tested.


## Task Architect boundary

The first AI agent is a text-only planner. Provider credentials are read only from the local API process environment (.env is gitignored); they are never returned by status endpoints or sent to the browser. Cloud provider URLs require HTTPS, an API key, a non-local hostname, and redirects are rejected. Local HTTP is accepted only for explicit loopback hosts. Provider response size, timeout, plan schema, field lengths, step count, and per-owner request frequency are bounded.

The planner receives the task brief as untrusted user content and has no registered tools. Its output is treated as a proposal, validated as structured data, and saved to the task. It cannot mark a task complete or execute the proposed steps. The existing /api/agent/tools/authorize endpoint remains default-deny. This is a development milestone, not a production security certification.
