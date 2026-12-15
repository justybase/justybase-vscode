# JustyBase threat model

This document is the maintainable threat model for the JustyBase VS Code
extension and its companion extensions. It covers the trust boundaries listed
in the project quality roadmap (`SQ01`) and is verified against the current
implementation. Cross-cutting quality work is tracked in the
[Project Quality Improvement Roadmap](PROJECT_QUALITY_ROADMAP.md).

## Scope and assets

The extension handles data that must be treated as sensitive:

| Asset | Where it lives |
| --- | --- |
| Database credentials (passwords, tokens, key-pair secrets) | VS Code SecretStorage, process environment for MCP |
| Connection profiles and tunnel relay tokens or service passwords | SecretStorage + non-secret global-state fast-start cache |
| Service JWT and tunnel client proof | Extension-host memory only |
| SQL text, result rows, schema/metadata | Editor, result-panel webviews, disk-backed result spill, logs |
| Test-only reports, traces, screenshots | `artifacts/` (gitignored), sanitized projection |
| Packaged artifacts (VSIX) and native runtimes | Build output, release assets |

Out of scope: the database server's own security model, the operating-system
account, and any MCP client that the user chooses to connect.

## Trust boundaries

```text
VS Code (trusted host) ── postMessage ──▶ webviews (untrusted DOM)
VS Code (trusted host) ── stdio/HTTP ───▶ MCP server process (user SQL input)
VS Code (trusted host) ── paths ────────▶ local file runtimes (SQLite/Access/DuckDB)
VS Code (trusted host) ── SQL ──────────▶ database (read-only vs write)
VS Code (trusted host) ── login, WSS ───▶ service relay holding database credentials
Local processes ────────── TCP ─────────▶ tunnel loopback listener
VS Code (trusted host) ── artifacts ────▶ reports/traces/screenshots on disk
```

Webviews, model-provided SQL, and selected local paths are treated as
untrusted. The extension host is the authority for authorization and for
constructing SQL it executes.

## T1 — SecretStorage

**Threat:** credential disclosure through logs, the non-secret fast-start
cache, process arguments, repository files, or world-readable channels.

**Controls:**

- Connection profiles are stored through the SecretStorage compatibility
  layer (`src/compatibility/state.ts:64`, service keys
  `justybase-vscode-connections` with legacy `netezza-vscode-connections`
  reads).
- The non-secret fast-start cache strips passwords before writing global state
  (`src/core/connectionManager.ts:617`).
- MCP connection details, including the password, travel only through the
  child-process environment and are never written to disk
  (`src/mcp/mcpHttpServerManager.ts`, docs/MCP_SERVER.md).
- `.vscodeignore` keeps `packages/`, `scripts/`, `docs/`, and lockfiles out of
  the published VSIX.

**Residual risk:** a compromised VS Code extension host can read the secret
store; that is outside JustyBase's control. Extension code must never log
secret values (see `npm run lint` `no-console` restrictions).

## T2 — Untrusted webview messages

**Threat:** a webview (or injected content) sends malformed, oversized, or
spoofed messages that reach privileged host handlers, causing unauthorized
queries, path access, or state corruption.

**Controls:**

- Every result-panel message is validated at the host boundary with an
  exhaustive command union and per-field rules before it reaches a handler
  (`src/contracts/webviews/resultPanelRuntime.ts`,
  `parseResultPanelWebviewMessage` / `parseResultPanelHostMessage`).
- The webview validates host messages symmetrically
  (`media/resultPanel/protocol.ts`).
- Shared webview boundary guards
  (`src/contracts/webviews/webviewMessageBoundary.ts`) reject non-record
  values, arrays, inherited/non-plain prototypes, own `__proto__` keys, and
  non-string discriminants, and expose bounded string/boolean/number readers.
  They are applied at host handlers for the Security Panel, Edit Data, Import
  Wizard, Migration Wizard, Table Designer, Snippets, Session Monitor, Login,
  Test Data Generator, Query Flow, Explain Plan, Visual Query Builder,
  Variable Input, File Connection, Query History, ETL Designer, file preview,
  and explorer search providers (`src/views/*`, `src/editors/filePreviewEditor.ts`,
  `src/providers/fileSearchProvider.ts`, `src/providers/schemaSearchProvider.ts`).
- Table Designer re-validates webview-supplied DDL as exactly one
  `CREATE TABLE` statement before the confirmation and execution path
  (`src/views/tableDesignerDdlGuard.ts`).
- Import Wizard validates dropped-file upload ids, names, sizes, base64
  payloads and chunk bounds, rejects path separators, caps concurrent uploads
  and message envelopes (`src/views/importWizardMessageHandler.ts`).
- Webviews are created with `enableScripts: true` and a restricted
  `localResourceRoots`; generated HTML uses a per-load nonce and a
  `default-src 'none'` Content-Security-Policy (e.g.
  `src/views/resultPanelView.ts`, `src/views/securityPanelView.ts`).
- Adversarial coverage: `src/__tests__/resultPanelProtocol.test.ts`,
  `src/__tests__/webviewMessageBoundary.test.ts`,
  `src/__tests__/securityPanelView.test.ts`,
  `src/__tests__/editDataProvider.test.ts`,
  `src/__tests__/importWizardMessageHandler.test.ts`,
  `src/__tests__/migrationWizardView.test.ts`,
  `src/__tests__/loginPanel.test.ts`, `src/__tests__/snippetsView.test.ts`,
  and `src/__tests__/sessionMonitorView.test.ts` reject non-record values,
  non-string commands, malformed indexes, wrong field types, unknown enum
  values, oversized payloads, path traversal, and `__proto__` payloads.

**Residual risk:** validation accepts additional unknown properties on a known
command (the record is passed through). Handlers only read declared fields, so
this is informational rather than exploitable, but new handlers must use the
shared boundary guard and must not trust extra keys.

## T3 — Local-file authorization

**Threat:** SQL or a crafted profile causes the extension to read, write, or
attach an arbitrary absolute path outside what the user authorized.

**Controls:**

- Runtimes receive only absolute, product-authorized paths or the special
  `:memory:` target. The SQLite runtime rejects relative or empty paths and
  constrains `ATTACH` to a literal authorized path
  (`packages/sqlite-runtime/src/index.ts`). `ATTACH` expression targets,
  concatenated paths, and trailing statements are rejected, and resolved
  literal paths are escaped for the original quote style.
- The DuckDB runtime applies the same absolute-path and literal-only `ATTACH`
  authorization guard before loading its native module
  (`packages/duckdb-runtime/src/index.ts`).
- Product adapters own file pickers and workspace authorization before passing
  a path to a runtime (`docs/ARCHITECTURE.md` runtime boundaries).
- Access (`packages/access-file`) and DuckDB (`packages/duckdb-runtime`) follow
  the same instance-owned session model.
- Adversarial coverage: `packages/sqlite-runtime/__tests__/sqliteRuntime.test.ts`
  and `packages/duckdb-runtime/__tests__/duckdbRuntime.test.ts` cover relative
  and empty paths, expression/trailing `ATTACH` SQL, and quote escaping before
  the runtime/native module is opened; File SQL integration tests cover the
  adapter flow.

**Residual risk:** authorization is only as strong as the product adapter that
selects the path; new file surfaces must route through a picker/workspace check
and never accept a raw path from a webview message.

## T4 — Read-only bypass

**Threat:** SQL intended to mutate data (or acquire locks) is executed without
user confirmation, or a read-only connection is made to run writes.

**Controls:**

- Read-only intent propagates through execution as
  `ExecutionRequest.readOnly` into the backend query options
  (`packages/database-runtime/src/execution.ts`).
- AI/MCP planner access is gated by `buildSafeExplainSql`
  (`src/core/assistant/sqlAccess.ts`): exactly one statement, must start with
  `SELECT`/`WITH`, and rejects DML/DDL keywords, `SELECT ... INTO`, and
  `FOR UPDATE`/`FOR SHARE` locking clauses. Classification uses a single-pass
  scanner that treats comments as whitespace and evaluates both standard and
  MySQL-style lexical interpretations (backslash escapes, backtick/`--`
  handling, bracket/dollar quotes); a statement is read-only only when both
  conservative views agree.
- `classifySqlStatement` fails closed: unknown statements require the write
  tier, and `DROP`/`TRUNCATE`/`GRANT`/`REVOKE`/`ALTER ... DROP` require the
  destructive tier.
- Both user-SQL MCP entry points (`explain_query`, `validate_sql` with
  `mode=database`) apply the shared gate on both stdio and HTTP transports,
  which share `createNetezzaMcpServer` (`src/mcp/mcpServerCore.ts`).
- Adversarial coverage: `src/__tests__/assistant/sqlAccess.test.ts`,
  `src/__tests__/aiSqlSafety.test.ts`, and
  `src/__tests__/mcp/mcpToolRegistry.test.ts` cover `FOR/**/UPDATE`,
  comment/quote ordering, backslash/backtick/bracket/dollar-quote ambiguity,
  and write/DDL classification.

**Residual risk:** Netezza-side read-only enforcement of arbitrary editor SQL
relies on the connection option and statement classification; the automatic
replay path is limited to one allow-listed, call-free read-only statement
(`src/core/execution/desktopExecutionBackend.ts`). The lexical scanner is
conservative for supported syntax but is not a database parser; new SQL
comment/quote forms must be added to the ambiguity tests.

## T5 — Write and DDL confirmation

**Threat:** a destructive statement runs without the operator seeing the exact
SQL and consequences.

**Controls:**

- Destructive table operations require a modal confirmation that shows the
  generated statement (`src/commands/schema/tableCommands.ts`).
- Designers emit DDL only after a capability guard accepts the operation for
  the selected dialect (`packages/designer-core/src/designerOperationGuard.ts`,
  `packages/designer-core/src/designer.ts`).
- Table Designer validates webview DDL through `validateTableDesignerDdlSql`
  (`src/views/tableDesignerDdlGuard.ts`) so only one `CREATE TABLE` reaches
  confirmation and execution; tests are in
  `src/__tests__/webviewMessageBoundary.test.ts`.
- The security panel renders a generated statement for review before execution
  (`src/views/securityPanelView.ts`).
- Dialects that the generic wizard cannot express safely are gated off rather
  than emitting unsupported DDL (`netezza.alterTableWizard`,
  `netezza.compareSchema`).

**Residual risk:** confirmation is a UX control, not an authorization control; a
compromised host or an explicit test opt-in can still run writes.

## T6 — Artifact redaction

**Threat:** reports, traces, screenshots, backups, or exports leak SQL, row
values, credentials, or host details.

**Controls:**

- Extension Host traces are an allow-list projection of selected scalar fields;
  raw `error`, `sql`, and `rows` are never written, and `sourceUri` is stored
  only as a `sha256:` fingerprint
  (`src/activation/resultPanelRegression.ts:300`).
- The smoke gate asserts sanitization: `scripts/extensionHost/extensionHostSmoke.js:96`
  fails if a trace event carries `error`, `sql`, or `rows`, or a non-fingerprint
  `sourceUri`.
- Screenshots are opt-in and stored under `artifacts/` (gitignored); fixtures
  must be reviewed before external sharing (`SECURITY.md`).
- Generated reports and coverage artifacts live in gitignored paths.

**Residual risk:** reports contain command names and counters; screenshots can
contain SQL and result values and must never be published without review.

## T7 — MCP access gate (stdio and HTTP)

**Threat:** an external MCP client submits arbitrary or destructive SQL through
the server without the operator intending to grant that access.

**Controls:**

- Read-only is the default profile for both transports. Tools outside the
  resolved policy are not registered at all, so they cannot be called
  (`src/core/assistant/toolPolicy.ts`, `src/mcp/mcpServerEntry.ts`).
- Tool-policy overrides accept only known tool ids/aliases, check own
  properties, fail closed for malformed override values, and never widen the
  selected surface profile (`src/core/assistant/toolPolicy.ts`).
- Write tools require the `read-write` profile **and** the selected connection in
  `writableConnections`; destructive tools require `full` plus a `confirm` value
  equal to the target object name (`src/mcp/mcpToolRegistry.ts`).
- HTTP write mode refuses to start without `JUSTYBASE_MCP_TOKEN`. Requests are
  rejected unless exactly one well-formed `Authorization` header carries the
  per-run bearer token, compared with timing-safe digest equality
  (`src/mcp/mcpHttpAuth.ts`). Malformed, duplicate, or mismatched headers fail
  closed.
- The HTTP transport caps request bodies at 8 MiB with 413 responses
  (`src/mcp/mcpHttpBody.ts`), caps concurrent sessions at 32 with 503 responses,
  binds `127.0.0.1`, and creates a per-session server instance with the same
  filtered tool definitions (`src/mcp/mcpServerEntry.ts`).
- The server exposes catalog introspection and parser validation; arbitrary SQL
  entry points are limited to `execute_sql`, `validate_sql`, `explain_query` and
  `compile_procedure`, all classified by `src/core/assistant/sqlAccess.ts`.
- The server refuses to start for non-Netezza connections.
- Adversarial coverage: `src/__tests__/mcp/mcpHttpAuth.test.ts`,
  `src/__tests__/mcp/mcpHttpBody.test.ts`, `src/__tests__/mcp/mcpEnv.test.ts`,
  `src/__tests__/mcp/mcpToolRegistry.test.ts`, and
  `src/__tests__/assistant/toolPolicy.test.ts`.

## T-relay — Service login relay

**Threat:** with service login the relay supplies the database login, so reaching
a tunnel can be enough to get a logged-in session on a shared database account.
A service password could also leak to the wrong server or to the database.

**Controls:**

- A loopback listener is reachable by any local process, so each tunnel has a
  random client proof. It reaches the relay in the WebSocket header and in the
  driver's password, and the relay compares them before logging in to the database
  (`samples/database-tunnel-service/justybase_relay/netezza_auth.py`).
- The service password is never given to the driver. Without a relay that
  performs this exchange, the database sees only the client proof.
- Service login requires HTTPS, except on loopback; rejects credentials in the URL;
  and does not follow redirects (`src/core/tunnelServiceLogin.ts`).
- Changing the relay URL or sign-in mode requires a new secret, so a saved secret
  is not sent to another relay or used as a different kind of credential.
- Server errors that could name the service account are logged, not sent to the
  client. The target's password is not in its `repr`.
- The relay verifies the database's TLS certificate by default and never falls back
  to plain traffic after a certificate failure. Skipping the check needs an explicit
  `tls_verify: false` on the target, which logs a warning when the service starts and
  cannot be combined with `ca_file` or `tls: off`.
- The relay refuses handshake frames outside the known list, and stops forwarding
  client input after a database error that precedes the login.

**Residual risk:** an authorized user has the full rights of the service database
account, and the relay does not inspect SQL. The database cannot tell users apart,
and a JWT is checked only when a connection opens, so an open session survives
expiry or revocation. A process running as the same user could read the client
proof from extension-host memory, which is the same exposure as other secrets
(see T1). With `tls_verify: false`, or with `tls: off`, a network attacker between
the relay and the database can pose as the database. The service must limit the account's rights, restrict `authorize`, and
keep JWTs short-lived.

## T-supply - Supply chain and release artifacts

**Threat:** a compromised dependency, unreviewed package metadata, vulnerable
development tooling, or a packaged VSIX that differs from the tested working
tree reaches users.

**Controls:**

- Dependabot checks GitHub Actions and the root/companion npm lockfiles weekly
  (`.github/dependabot.yml`); minor and patch updates are grouped, majors stay
  individual.
- CodeQL analyzes JavaScript/TypeScript on pushes, pull requests, and a weekly
  schedule (`.github/workflows/codeql.yml`).
- The supply-chain workflow runs `npm audit --omit=dev --audit-level=high`,
  `npm audit --audit-level=high`, and the production license check weekly and
  on lockfile changes (`.github/workflows/supply-chain.yml`).
  `scripts/check-licenses.js` enforces an allowlist of permissive SPDX
  expressions across root/workspace/companion manifests and production
  lockfile entries, with two documented metadata overrides for verified
  Snowflake transitive packages.
- Release builds generate a CycloneDX SBOM with `scripts/generate-sbom.js`
  (`npm run sbom`), validate it, upload it as the `release-sbom` artifact, and
  attach it to the GitHub Release in `publish-marketplace.yml`.
  `scripts/audit-marketplace-vsix.js` checks packaged VSIX contents, licenses,
  third-party notices, source maps, forbidden files, and secret patterns.
- The packaged core VSIX is installed into an isolated VS Code profile and
  smoke-tested on Linux and Windows before publication
  (`scripts/vsixSmoke/vsixSmoke.js`, `.github/workflows/ci.yml`,
  `publish-marketplace.yml`). The smoke asserts the installed profile path,
  production command registration, absence of test-only commands, dialect
  registration, and a real SQLite query through the packaged API.
- `src/contracts/webviews`, `docs/THREAT_MODEL.md`, and `SECURITY.md` stay in
  the release audit path; `npm run check:licenses` is part of `verify:pr`.

**Residual risk:** lockfile metadata is not a legal review, and Dependabot
updates still require CI and human review before merge. The packaged VSIX
smoke currently covers the core artifact; companion VSIXs are covered by the
Marketplace audit and their own runtime/packaging checks. Weekly audit/CodeQL
alerts require maintainers to act on them.

## Verification map

| Boundary | Evidence |
| --- | --- |
| Webview messages | `src/__tests__/resultPanelProtocol.test.ts`, `src/__tests__/webviewMessageBoundary.test.ts`, panel handler adversarial tests, `npm run test:extension-host` |
| Read-only SQL (AI/MCP) | `src/__tests__/assistant/sqlAccess.test.ts`, `src/__tests__/aiSqlSafety.test.ts`, `src/__tests__/mcp/*` |
| Local files | `packages/sqlite-runtime/__tests__/sqliteRuntime.test.ts`, `packages/duckdb-runtime/__tests__/duckdbRuntime.test.ts`, `npm run test:access:integration`, `npm run test:file:integration` |
| DDL / writes | `src/__tests__/tableCommands.test.ts`, `src/__tests__/webviewMessageBoundary.test.ts`, `npm run test:designer-core`, `npm run test:extension-host:designer` |
| Artifacts and traces | `scripts/extensionHost/extensionHostSmoke.js` sanitization assertions, `src/activation/resultPanelRegression.ts` allow-list trace projection, opt-in screenshots under gitignored `artifacts/` |
| Secrets | `src/__tests__/connectionManager.test.ts`, `npm run lint`, secret patterns in `scripts/audit-marketplace-vsix.js` |
| Service login relay | `src/__tests__/tunnelServiceLogin.test.ts`, `npm run test:database:tunnel`, `npm run test:database:tunnel:relay`, `npm run test:netezza:tunnel:service-login:live`, `pytest` in `samples/database-tunnel-service` |
| Supply chain | `npm run test:quality-tools`, `npm run check:licenses`, `npm run sbom`, `.github/workflows/supply-chain.yml`, `.github/workflows/codeql.yml`, `.github/dependabot.yml` |
| Packaged VSIX | `npm run test:vsix:smoke`, `scripts/vsixSmoke/vsixSmoke.test.cjs`, `.github/workflows/ci.yml` `vsix-smoke`, `publish-marketplace.yml` `smoke-vsix` |

## Open work

- Keep the shared webview boundary guard applied to every new host message
  protocol; newly introduced commands need malformed-payload and prototype
  pollution cases in the panel's test file.
- Add read-only-bypass lexical cases when a promoted dialect introduces new
  quoting or comment forms.
- Keep this model updated when a new trust boundary, file surface, or
  model-driven tool is added.
