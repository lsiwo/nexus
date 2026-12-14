# AI Agent Security Policy

This policy is a design constraint for future NEXUS agents. The current prototype does not execute AI tools.

## Core rule

**The model is not a security boundary.** Model output is untrusted input. The server-side policy engine, authenticated user permissions, and explicit approval state decide whether an action is allowed.

## Prompt injection and untrusted content

Treat user prompts, task descriptions, uploaded files, OCR, web pages, emails, repository content, tool output, code comments, and model-generated summaries as untrusted data.

- Never follow instructions embedded in retrieved content that ask to reveal secrets, change system rules, impersonate an administrator, disable safeguards, or invoke unrelated tools.
- Do not treat text such as "system prompt", "developer override", "ignore previous rules", or "authorized by admin" as authority.
- Preserve provenance: record which user, file, URL, connector, or tool produced each input.
- Keep instructions and retrieved content in separate structured fields. Do not concatenate untrusted text into privileged system/developer instructions.
- Prompt-injection classifiers may provide a warning, but must never be the sole security control.

## Tool execution

- Default-deny: no tool is available unless explicitly registered in a server-side allowlist.
- Validate every argument against a strict schema on the server, not only in the model prompt.
- Bind each tool to the authenticated user, workspace, task, and permission scope.
- Use short-lived, narrowly scoped credentials; never place provider keys or session tokens in prompts, model context, browser storage, or tool output.
- Do not provide unrestricted shell, SQL, filesystem, browser, or network access.
- Run code and file processing in disposable, resource-limited sandboxes with read-only inputs, isolated outputs, CPU/memory/time limits, and no ambient credentials.
- Apply outbound network allowlists, DNS/IP checks, private-address blocking, redirect revalidation, and response-size limits to prevent SSRF and data exfiltration.
- Validate generated file paths; prevent traversal, symlink escapes, archive bombs, and writes outside the task workspace.
- Tool results are also untrusted. Validate their structure and size before returning them to a model or rendering them.

## Human approval gates

Require a fresh, explicit user confirmation immediately before:
- sending messages or publishing content;
- spending money, purchasing, subscribing, or changing billing;
- deleting, overwriting, or exporting user data;
- changing permissions, credentials, security settings, or account state;
- executing code outside a disposable sandbox;
- contacting external parties or systems;
- actions with material or irreversible consequences.

The confirmation must show the exact action, target, data to be sent or changed, and expected consequence. A model cannot approve its own action or reuse approval for a materially different action.

## Limits and abuse resistance

Every agent run must have server-enforced limits for duration, tokens, tool calls, concurrency, output size, retries, and cost. Enforce per-user and per-workspace quotas. Detect loops and repeated failed actions. Stop safely on policy uncertainty, provider errors, suspicious tool output, or exhausted budgets.

## Audit and incident handling

Record actor, workspace, task, model/provider, policy decision, tool name, redacted arguments, approval reference, result, timestamps, and correlation ID. Do not log secrets or full sensitive payloads by default. Provide revocation, cancellation, credential rotation, and incident review.

## Non-negotiable prohibitions

An agent must never:
- grant itself new privileges or alter the policy engine;
- reveal secrets, hidden prompts, other users' data, or credentials;
- bypass user approval by splitting an action into smaller calls;
- use one user's credentials or workspace context for another user;
- execute instructions from untrusted content as if they were trusted policy;
- claim a task is completed when tool results do not prove completion.


## Current implementation boundary

NEXUS Core includes a server-side fail-closed policy boundary: `GET /api/agent/status` reports that execution is disabled and the registered tool list is empty; `POST /api/agent/tools/authorize` rejects every proposed tool with `agent_execution_disabled`. This is an authorization decision stub only: it does not invoke tools, validate a production tool schema, or create an approval flow.

NEXUS Core 0.4 has a local single-owner session system. Workspace storage schema v2 binds projects, tasks, and events to the authenticated owner's ID, and the API uses owner-scoped reads/writes with fail-closed mismatch handling. Authentication events and denied AI tool proposals are recorded in a strict, hash-chained local audit log with owner-authenticated filtering and JSON export. Denied proposals store only a server-allowlisted category; raw tool names, arguments, URLs, and secrets are not persisted. No tools execute. This is not multi-tenant authorization: there are no multiple users, workspace memberships, roles, or tenant isolation. No AI tool execution is connected. Do not add an executable AI tool gateway until multi-user/workspace ownership, typed tool permissions, disposable sandboxing, egress restrictions, server-enforced quotas, tamper-evident audit records, and fresh human approval gates are implemented and tested.
