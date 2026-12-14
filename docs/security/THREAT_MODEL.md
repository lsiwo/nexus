# NEXUS Core — Threat Model

**Status:** local prototype, security hardening in progress  
**Scope:** current frontend, local Node.js API, JSON prototype store, CI workflows, and planned AI-agent execution.

## Assets to protect

- User prompts, project/task descriptions, files, and generated artifacts.
- Credentials and provider API keys (not connected in this prototype).
- Task ownership, project boundaries, approval decisions, and audit history.
- Integrity of the source repository, build pipeline, and release artifacts.
- Availability and integrity of the local API and workspace data.

## Threat actors

- Internet attackers and opportunistic scanners.
- Malicious websites attempting browser-based requests to localhost.
- Automated scripts and bots flooding endpoints or exploiting weak validation.
- Malicious or compromised dependencies and build actions.
- Malicious task content, uploaded documents, websites, or tool output containing prompt injection.
- A compromised local account or process. Loopback-only binding does not protect against malware already running as the user.

## Main attack paths and controls

| Attack path | Current prototype controls | Remaining work |
| --- | --- | --- |
| Remote network access to API | API binds to 127.0.0.1; loopback peer and Host checks | Production network boundary, reverse proxy, TLS, authentication |
| DNS rebinding / hostile Host | Exact loopback Host and port allowlist | Browser testing on supported platforms |
| Cross-site browser requests | Strict Origin allowlist, Fetch Metadata checks, no permissive CORS | Authenticated CSRF tokens when cookie sessions are introduced |
| Request flooding | Per-client read/write rate limits, request/header timeouts, bounded clients | Distributed rate limiting and abuse detection for hosted deployment |
| Oversized/malformed payloads | 32 KiB body cap, JSON-only writes, strict input allowlist | Schema validation for all future endpoints |
| Header-based attacks / MIME confusion | Header-size limit and defensive response headers | Reverse-proxy and browser security-header review |
| Identifier/path manipulation | UUID validation and project ID validation | Centralized routing/schema validation |
| Dependency compromise | npm audit, Dependabot, CodeQL, pinned workflow actions, secret scanning | Committed lockfile, SBOM and artifact provenance |
| Prompt injection / malicious agent instructions | Agent execution is not connected; policy documented before implementation | Tool broker, sandbox, egress allowlist, approval gates, adversarial evaluations |
| Credential leakage | No provider credentials are currently stored or used | Secret manager, short-lived credentials, rotation, redaction |
| Data loss/tampering | Atomic JSON file replacement | PostgreSQL, encrypted backups, restore drills, audit integrity |

## Trust boundaries

1. Browser to local API: treat all requests as untrusted; do not infer identity from a browser header.
2. User content to application logic: task descriptions are data, never executable instructions.
3. External documents/websites to an AI model: all retrieved content is untrusted, including content that claims to be a system or developer instruction.
4. AI model to tools: model output is an untrusted proposal. A separate policy engine must authorize every tool call.
5. CI/dependencies to release: builds and third-party actions are supply-chain inputs and must be reviewed and monitored.

## Security invariants

- No public deployment while authentication and authorization are absent.
- No wildcard CORS, no arbitrary Host acceptance, and no trust in X-Forwarded-For unless a known proxy is explicitly configured.
- No model can grant itself permissions, change security policy, or bypass approval gates.
- No shell, arbitrary network, filesystem-wide access, or secrets by default for AI agents.
- Destructive, external, financial, permission-changing, or data-export actions require explicit human approval.
- Every future tool call must be validated server-side against a typed allowlist and the authenticated user's permissions.
- Never claim that a scan or test proves the absence of all vulnerabilities.

## Release gates

Before a hosted beta: implement identity, session security, authorization and tenant isolation; move to PostgreSQL with least-privilege database roles; introduce secret management; add audit trails, backups and restore tests; enforce HTTPS and security headers at the edge; add monitoring and incident response; run threat-model review and independent penetration testing.
