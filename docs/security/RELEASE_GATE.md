# Security Release Gate

Do not mark NEXUS ready for public beta until all required checks below are completed and evidence is attached to the release.

- [ ] Authentication with secure session/token lifecycle.
- [ ] Server-side authorization on every object and action.
- [ ] Tenant isolation tests, including cross-tenant IDOR tests.
- [ ] CSRF protection for cookie-authenticated state changes.
- [ ] PostgreSQL with least-privilege roles, migrations, backups, and restore drills.
- [ ] Secret manager, short-lived credentials, rotation, and redaction.
- [ ] HTTPS, secure cookies, HSTS at the production edge, CSP, and security headers.
- [ ] API schema validation, abuse quotas, bot detection, and alerting.
- [ ] AI tool broker with default-deny policy, sandboxing, egress controls, and explicit approval gates.
- [ ] Prompt-injection adversarial test suite across files, web pages, emails, and tool outputs.
- [ ] Dependency lockfile committed; dependency audit and SBOM generated.
- [x] CI actions pinned to reviewed commit SHAs; Dependabot monitors action updates.
- [ ] Protected branches, required checks, and code-owner review enabled in GitHub repository settings.
- [ ] CodeQL, secret scanning, dependency review, and artifact integrity checks passing.
- [ ] Independent security review / penetration test and remediation of critical/high findings.
- [ ] Incident response, data export/deletion, retention, and recovery procedures documented.

A checklist item is complete only when implemented, tested, and reviewed. Documentation alone does not satisfy a control.
