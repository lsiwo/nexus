# NEXUS Core — Threat Model

**Status:** local single-owner prototype, security hardening in progress  
**Scope:** frontend, local Node.js API, JSON data/auth stores, CI workflows, and planned AI-agent execution.

## Assets to protect

- User prompts, project/task descriptions, files, and generated artifacts.
- Owner credentials and future provider API keys.
- Task ownership, project boundaries, approval decisions, and audit history.
- Integrity of the source repository, build pipeline, and release artifacts.
- Availability and integrity of the local API and workspace data.

## Threat actors

- Internet attackers and opportunistic scanners.
- Malicious websites attempting browser-based requests to localhost.
- Automated scripts and bots attempting password guessing or endpoint flooding.
- Malicious or compromised dependencies and build actions.
- Malicious task content, uploaded documents, websites, or tool output containing prompt injection.
- A compromised local account or process. Loopback-only binding does not protect against malware already running as the user.

## Main attack paths and controls

| Attack path | Current prototype controls | Remaining work |
| --- | --- | --- |
| Remote network access to API | API binds to 127.0.0.1; loopback peer and Host checks | Production network boundary, reverse proxy, TLS |
| DNS rebinding / hostile Host | Exact loopback Host and port allowlist | Browser testing on supported platforms |
| Unauthorized API access | Single owner setup, local-terminal one-time bootstrap code, password verification, session required on all data endpoints; schema v2 binds projects/tasks/events to ownerId and owner-scoped API operations fail closed on mismatch | Multi-user identity, roles, workspace membership, tenant isolation and cross-tenant IDOR tests |
| Password guessing | scrypt password hashes, generic login errors, 5 attempts per IP per 15 minutes; first-owner setup also requires a one-time local bootstrap code | Distributed abuse controls, monitoring, optional MFA/passkeys |
| Session theft / CSRF | Random 256-bit token, SHA-256 hash stored in memory, HttpOnly, SameSite=Strict, Origin required, idle/absolute expiry | Production TLS, secure cookie deployment, revocation across instances |
| Cross-site browser requests | Strict Origin allowlist, Fetch Metadata checks, no permissive CORS | Browser testing and deployment-specific CSRF review |
| Request flooding | Per-client read/write rate limits (180 reads / 20 writes per minute in the local API), auth-specific limits, request/header timeouts, bounded clients, 128-connection cap | Distributed rate limiting and abuse detection for hosted deployment |
| Oversized/malformed payloads | 32 KiB body cap, JSON-only writes, strict input allowlist | Schema validation for all future endpoints |
| Header-based attacks / MIME confusion | Header-size limit and defensive response headers | Reverse-proxy and browser security-header review |
| Identifier/path manipulation | UUID validation and project ID validation | Centralized routing/schema validation |
| Dependency compromise | npm audit, Dependabot, CodeQL, pinned workflow actions, secret scanning | Committed lockfile, SBOM and artifact provenance |
| Prompt injection / malicious agent instructions | Agent execution is not connected; server-side authorization stub denies every tool proposal, exposes an empty registry, and writes a hash-chained denial record with a server-allowlisted category only (no raw arguments) | Executable tool broker only after multi-user authorization, sandbox, egress allowlist, quotas, approval gates, adversarial evaluations and independent review |
| Credential leakage | Password hash isolated in auth file; no provider credentials currently stored; strict auth audit schema rejects secrets and arbitrary payloads | Secret manager, short-lived credentials, rotation, redaction |
| Data loss/tampering | Atomic JSON file replacement; restricted POSIX file modes; per-user LOCALAPPDATA default on Windows; owner-bound schema v2; recovery setup blocked if auth file is missing but data remains bound; authentication/denied-agent audit hash chain verified at startup; initial PostgreSQL tenant schema and RLS SQL tests run on PostgreSQL 17 in CI (not yet used by API) | PostgreSQL runtime integration, encrypted backups, restore drills, externally anchored audit integrity |

## Trust boundaries

1. Browser to local API: treat all requests as untrusted; the browser never supplies identity claims.
2. Session cookie to server: validate the opaque token against server-side session state; never trust user IDs from request bodies.
3. User content to application logic: task descriptions are data, never executable instructions.
4. External documents/websites to an AI model: all retrieved content is untrusted, including content that claims to be a system or developer instruction.
5. AI model to tools: model output is an untrusted proposal. A separate policy engine must authorize every tool call.
6. CI/dependencies to release: builds and third-party actions are supply-chain inputs and must be reviewed and monitored.

## Security invariants

- No public deployment while multi-tenant identity, authorization, production infrastructure, and independent review are incomplete.
- No wildcard CORS, no arbitrary Host acceptance, and no trust in X-Forwarded-For unless a known proxy is explicitly configured.
- No model can grant itself privileges, change security policy, or bypass approval gates.
- No shell, arbitrary network, filesystem-wide access, or secrets by default for AI agents.
- Destructive, external, financial, permission-changing, or data-export actions require fresh explicit human approval.
- Every future tool call must be validated server-side against a typed allowlist and the authenticated user's permissions.
- PostgreSQL RLS context settings are defense-in-depth only; they are not secrets and do not prevent arbitrary SQL injection from changing them. Use parameterized SQL and establish identity/workspace context only from a validated server-side session inside the same transaction.
- Never claim that a scan or test proves the absence of all vulnerabilities.

## Release gates

Before a hosted beta: implement multi-user identity, object-level authorization and tenant isolation; move to PostgreSQL with least-privilege database roles; introduce secret management; add audit trails, backups and restore tests; enforce HTTPS and security headers at the edge; add monitoring and incident response; run threat-model review and independent penetration testing.
