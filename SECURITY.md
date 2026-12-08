# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in Inwitness, please report it privately by email rather than opening a public issue:

- **Email:** [security@inwitness.app](mailto:security@inwitness.app)

Include a clear description of the issue, the affected routes or files, and steps to reproduce it. Reports are reviewed and coordinated before public disclosure.

## Scope

Security reports are especially helpful for:

- Cross-organization (multi-tenant) data or file access
- Authentication, authorization, or CSRF/origin-check bypasses
- Signing link, download grant, or abuse-report bearer token leaks or forgery
- PDF parsing, freezing, stamping, or sealing issues
- Word-to-PDF converter isolation or SSRF vectors
- Exposure of server-only secrets in client bundles, logs, or responses

See [permissions](docs/permissions.md) for the security model and [audit summaries](docs/audits/README.md) for resolved findings.
