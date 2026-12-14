# Security Policy

## Scope and current status

NEXUS Core 0.3 is a local development prototype, not a public SaaS release. The API binds to `127.0.0.1` and has no user authentication, tenant isolation, production secrets management, or public deployment controls.

**Do not expose port 8787 or the Vite development server to the public internet.** The current loopback restrictions are defense-in-depth for local development, not a substitute for authentication and authorization.

## Reporting a vulnerability

Please do not publish exploit details, credentials, personal data, or a working attack payload in a public issue.

Use GitHub's private vulnerability reporting flow from the repository's **Security** tab if it is enabled. If private reporting is unavailable, contact the repository maintainer privately through their GitHub profile and ask for a secure reporting channel before sharing technical details.

Include the affected commit, impact, reproduction conditions, and a proposed mitigation where possible. Do not test systems or accounts that you do not own or have explicit permission to assess.

## Security checks

The repository uses automated tests, dependency auditing, CodeQL analysis, and secret scanning in GitHub Actions. A passing pipeline is evidence that those checks passed; it is not proof that the application is free of vulnerabilities.

## Release policy

A public release must not proceed until authentication, authorization, tenant isolation, secrets management, database security, backup/restore, monitoring, abuse controls, and an independent security review are implemented and tested.
