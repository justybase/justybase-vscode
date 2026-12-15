# Security policy

The VS Code extension and companion extensions can access database credentials
and query results. Treat connection profiles, SQL text, result data, logs,
backups, and Extension Host artifacts as sensitive. The maintained trust
boundaries and controls are documented in
[docs/THREAT_MODEL.md](docs/THREAT_MODEL.md).

## Reporting a vulnerability

Please use a private GitHub Security Advisory for this repository:

<https://github.com/justybase/justybase-vscode/security/advisories/new>

If that channel is unavailable, open a public issue with only a neutral title
asking for a private contact; do not include exploit details, credentials,
hostnames, SQL, or customer data. Include the affected version/commit, impact,
reproduction steps that use synthetic data, and any proposed mitigation.

## Security expectations

- Keep database passwords, local secrets, and backup files out of source
  control and CI logs.
- Keep connection profiles read-only unless a write operation is explicitly
  previewed and confirmed. Show the exact generated SQL in a modal
  confirmation before executing a write or DDL statement.
- Do not bypass user confirmation for writes or weaken read-only gates to make
  a test pass. Use a synthetic fixture or an explicit opt-in integration test.
- Review Extension Host screenshots, traces, exports, and backups before
  publishing them; controlled runs may still contain SQL and result values.
- Report dependency vulnerabilities with `npm audit`; update the lockfile and
  run the full validation gates before merging. Production and development
  audits, the production license allowlist (`npm run check:licenses`), and
  weekly supply-chain checks run in CI.
- Release artifacts are audited (`scripts/audit-marketplace-vsix.js`), the
  packaged core VSIX is installed and smoke-tested on Linux and Windows before
  publication (`npm run test:vsix:smoke`), and each release publishes a
  CycloneDX SBOM alongside the VSIX assets.
