# Project Quality Improvement Roadmap

Last audited: 2026-09-26

Baseline commit: `05f1ad8`

Roadmap mode: quality-first, exit-criteria driven

This is the canonical engineering-quality backlog for the repository. Product
capability detail remains in the capability matrices and parity audit; this
document owns cross-cutting quality priorities, measurable exit criteria, and
the order in which the work should be undertaken.

The roadmap is a living document. A completed item must link to its tests or CI
evidence, update affected contracts and user documentation, and record the date
on which its acceptance criteria were verified.

## SQL editing and results follow-up (2026-12-30)

- TQ09 covers 300 qualified-column editing states across Netezza, PostgreSQL, Oracle, Db2, MySQL and MSSQL, plus 24 nested scope cases. The fixture checks the first ranked name for each positive prefix, an empty result for a missing prefix, deduplication and inserted text. These checks measure the language server's sort keys. VS Code applies additional client-side filtering.
- UX04 adds per-dialect typing and deletion samples to `benchmark:lsp` with synthetic cached columns. The proposed p95 limits are 75 ms after a dot and 100 ms while editing. Collect timings locally and keep generated reports out of Git.
- UX01 and UX03 cover the result grid's accessible name, focus, arrow navigation and open-filter behavior in Playwright. Continue the broader accessibility audit separately.
- TQ03 and FQ02 cover explicit grid focus, return to the editor and unique-source query selection. Ambiguous text and a closed source editor must leave selections unchanged.

## Status and priority model

| Field | Values |
| --- | --- |
| Status | `planned`, `in-progress`, `blocked`, `done`, `retired` |
| Priority | `P0` release/safety risk, `P1` material quality or product value, `P2` longer-term improvement |
| Effort | `S` hours, `M` 1–3 days, `L` 1–2 weeks, `XL` multi-week |
| Owner | Maintainer role responsible for evidence and status, not necessarily the sole implementer |

Work is ordered by exit criteria rather than dates. New functionality may be
developed in parallel only when its affected subsystem already meets the P0
quality gates below.

## Audited baseline

The following measurements were collected from the baseline commit on
2026-08-31, before the Web Editor was retired on 2026-09-26. API/web entries
are historical measurements, not current products or gates. The extended-lint
row reflects the current frozen ratchet after that retirement; the remaining
static/test rows are the pre-retirement snapshot and are refreshed when the
baseline changes.

| Area | Baseline | Evidence |
| --- | --- | --- |
| Static and build | Architecture check, root/media type checks, root and extended lint, documentation check, desktop build, and API/web builds pass | `npm run check:architecture`, `npm run check-types`, `npm run lint`, `npm run lint:extended`, `npm run docs:check` |
| Root tests | 524 suites, 9,247 tests, and one snapshot pass | `npm run test:validate` |
| Root teardown | Jest force-exits one worker after the successful run | `npm run test:validate` output |
| Root coverage | 72.28% statements, 58.59% branches, 77.08% functions, 72.76% lines | `npm run test:coverage` |
| API tests | 12 suites and 55 tests pass | `npm run test:api` |
| React web tests | 1 suite and 3 tests pass | `npm run test:web` |
| Browser tests | 30 Playwright tests pass | `npm run test:playwright` |
| Extension Host | Deterministic SQLite Result Panel scenario passes | `xvfb-run -a npm run test:extension-host` |
| Extended lint | 27 warnings, all in `media` (current frozen ratchet after the webview cleanup) | `npm run lint:extended:check` |
| Dependency audit | No known production or development vulnerabilities reported | `npm audit --audit-level=high` |
| Documentation | 68 generated pages and current catalog/link checks pass | `npm run docs:check` |

The global coverage average hides uneven risk. Parser and dialect code is near
87–89% line coverage, while migration is about 27%, activation 41%, views 49%,
commands 59%, imports 58%, and exports 64%. The largest non-generated modules
also concentrate orchestration and UI state: Result Panel bootstrap and host
view code exceed 3,000 lines, while schema, metadata prefetch, filters, and grid
construction exceed 2,000 lines.

At the baseline, the dependency check protected seven configured layers. The
current desktop-only graph retains five layers: contracts, shared packages,
desktop extension, webviews, and companions. It resolves workspace and alias
imports, rejects forbidden platform dependencies, and fingerprints strongly
connected components. A new forbidden edge or cycle fails the gate.

## Definition of done by risk

Every change keeps type checks, lint, affected builds, and targeted tests green.
Additional requirements are based on risk:

| Risk | Examples | Required evidence |
| --- | --- | --- |
| Low | Pure utility, copy, non-behavioral documentation | Unit tests where behavior changes; documentation check for public changes |
| Medium | Provider, parser, metadata mapping, isolated UI behavior | Direct branch tests, integration test at the nearest real boundary, coverage review, compatibility note |
| High | Execution, streaming, cancellation, persisted state, authentication, write operations, migrations, shared contracts | Unit/state-machine tests, real runtime or browser/Extension Host test, failure and cleanup cases, security review, documentation and rollout evidence |

High-risk work is not complete when only a mocked happy path passes. It must
prove identity, state transitions, invalidation, failure recovery, cleanup, and
backward compatibility at the closest production boundary.

## QG — Quality governance and metrics

| ID | Pri | Effort | Owner | Status | Work and acceptance criteria |
| --- | --- | --- | --- | --- | --- |
| QG01 | P0 | M | Build/CI maintainer | done | Added the ignored, schema-versioned quality report (`quality/quality-report.v1.schema.json`) and reproducible artifact command (`npm run quality:report`). Evidence: `scripts/quality-report.mjs`, `scripts/quality-tools.test.mjs`. Verified 2026-08-31. |
| QG02 | P0 | S | Repository maintainer | done | Applied the risk-based definition of done, state/failure matrix, and cleanup evidence to the PR template and contributor guide. Evidence: `.github/pull_request_template.md`, `CONTRIBUTING.md`. Verified 2026-08-31. |
| QG03 | P0 | M | Test maintainer | done | Enforced global floors of 71% statements, 58% branches, 76% functions, and 72% lines (raised to 72/59/77/73 on 2026-10-02), plus 80% changed-line/70% changed-branch coverage for high-risk `src/` roots. Evidence: `jest.config.js`, `scripts/quality-gate.mjs`, CI unit job. Verified 2026-08-31. |
| QG04 | P0 | M | Frontend maintainer | done | Reduced the extended-lint baseline from 162 to 70 warnings and then to the current 27 warnings after the webview cleanup (27 `media`, 0 `packages`, 0 `extensions`) while keeping the ratchet blocking. The Phase 1B target of 100 warnings is met. Evidence: `quality/quality-baseline.json`, `npm run lint:extended:check`. Verified 2026-11-08. |
| QG05 | P1 | S recurring | Repository maintainer | planned | Review this scorecard monthly. A `done` item must include evidence links, verification date, and any follow-up risk; stale or contradicted status returns to `planned`. |

Long-term exit criteria are at least 80% global line coverage, 70% branch
coverage, zero lint warnings, zero forced test-worker exits, and no undocumented
high-risk change merged without multi-layer evidence.

## CQ — Architecture and code quality

| ID | Pri | Effort | Owner | Status | Work and acceptance criteria |
| --- | --- | --- | --- | --- | --- |
| CQ01 | P0 | XL | Result Panel owner | done | Decomposed Result Panel state/identity, host coordination, messaging, persistence, row-count/grouping dependencies, filtering, aggregation, and rendering boundaries while preserving facades and behavior. Added platform-neutral `@justybase/result-core` and a desktop synchronization adapter; shared operations preserve NULL, decimal, large-number, filtering, grouping, streaming, cancellation, and legacy-identity behavior. Removed the migrated Result Panel cycle. Evidence: `packages/result-core/`, `src/state/resultCoreStateAdapter.ts`, `src/state/resultStateManager.ts`, `media/resultPanel/rowCount.ts`, `media/resultPanel/diskGroupingState.ts`, `media/resultPanel/grid/persistence.ts`, `src/__tests__/resultPanelStateContract.test.ts`, `src/__tests__/resultPanelView.scroll.test.ts`, `src/__tests__/resultPanelGrid.test.ts`, `scripts/extensionHost/extensionHost.js`, `test-harness/tests/table-rendering.spec.ts`, `quality/architecture-rules.json`. Verified 2026-09-09 with `npm run test:extension-host`, `npm run test:extension-host:designer`, and Playwright rendering coverage. |
| CQ02 | P1 | XL | Desktop owners | done | Split the largest desktop host view, schema, metadata-prefetch, and React presentation coordinators by responsibility. The Result Panel facades remain intentionally thin, and shared presentation stays in `packages/ui-react` while VS Code owns webview integration. Evidence: `src/providers/schemaProviderSupport.ts`, `src/metadata/prefetchMapping.ts`, `media/resultPanel/sharedView.tsx`, and the package-owned shared UI tests. Verified 2026-09-10. |
| CQ03 | P0 | L | Architecture owner | done | Extended `check:architecture` into a fail-closed TypeScript Compiler API graph check with seven configured layers, workspace/alias/`.js` resolution, exact path exceptions, unresolved-import diagnostics, and fingerprinted SCC detection. Evidence: `quality/architecture-rules.json`, `scripts/architecture-check.mjs`, `scripts/architecture-check.test.mjs`, and `docs/ARCHITECTURE.md`. Verified 2026-09-06: `npm run test:quality-tools`, `npm run check:architecture`, `npm run check-types`, `npm run verify:pr`, and `npm run docs:check` pass. |
| CQ04 | P0 | L | Webview protocol owner | done | Replaced Result Panel catch-all messages with exhaustive host/webview unions and runtime validation at both untrusted boundaries. Compile-time command sync and negative rejection paths are covered. Evidence: `media/resultPanel/hostContracts.ts`, `media/resultPanel/protocol.ts`, `src/contracts/webviews/resultPanelRuntime.ts`, `src/__tests__/resultPanelProtocol.test.ts`, `src/__tests__/resultPanelView.scroll.test.ts`. Verified 2026-08-31. |
| CQ05 | P0 | M | Result state owner | done | Wrapped persisted grid state in a versioned envelope keyed by stable `resultSetId`, with documented timestamp fallback, legacy migration, and safe reset for corrupt or future state. Evidence: `media/resultPanel/grid/persistence.ts`, `src/__tests__/resultPanelMessagesScroll.test.ts`. Verified 2026-08-31. |
| CQ06 | P1 | L | Subsystem owners | done | Preserved caught error causes, removed the remaining architecture-cycle seams, and made lifecycle ownership explicit for the SQL linter timer/cache/disposables, metadata providers, database connections, and Netezza maintenance callbacks. The linter dispose path is idempotent and clears its timer, cache, and subscriptions. Evidence: `src/providers/sqlLinterProvider.ts`, `src/__tests__/sqlLinterProvider.functionCoverage.test.ts`, focused linter/metadata/connection tests, `npm run test:fast`, and `npm run check-types`. Verified 2026-09-10. |
| CQ07 | P1 | S | Access package owner | done | Marked Access index-code data as generated, pinned the `JustyBase.UCanAccessCs` source and six canonical checksums, added deterministic `--check`/`--write` generation, and excluded the generated file from hand-written size and coverage metrics. Evidence: `tools/access-ddl-compare/access-index-codes.manifest.json`, `scripts/generate-index-codes.cjs`, `quality/generated-files.json`, `scripts/quality-report.mjs`, `jest.config.js`, and `scripts/verify-access-release-snapshot.js`. Verified 2026-09-10 with `node scripts/generate-index-codes.cjs --check`, `npm run check:access-index-codes`, and the 45/45 `npm run test:quality-tools` suite. |
| CQ08 | P1 | M | Shared UI owner | retired | The typed HTTP/CSRF/WebSocket workspace transport package served only the Web Editor and was removed with that product on 2026-09-26. Shared contracts and UI components remain where VS Code consumes them. |

The follow-up [shared-code preparation](SHARED_CODE_MIGRATION.md) defines target
ownership, audits duplicate contracts and public companion entry points, and
orders migration slices with desktop-first parity gates. Its infrastructure
adds pure-package import checks, exact exceptions with removal conditions and
the read-only `architecture:report` inventory. The first SQL validation slice
now has package-owned Netezza parser and semantic validation, a reversible
compatibility boundary and a parity harness. Legacy validation remains for
non-Netezza dialects. CQ01, CQ02, and CQ06 are complete for the current
refactoring closure slice; subsequent runtime, coverage, accessibility,
security, and product migrations remain separate work, ordered in the
[refactoring plan](REFACTORING_PLAN.md) and the backlog below.

R2 runtime extraction is accepted as a separate vertical slice: SQLite, DuckDB
and Netezza have instance-scoped Node runtime packages, API adapters use the
registry, desktop SQLite/DuckDB facades share the runtime sessions, and the
Netezza driver is imported only by `@justybase/netezza-runtime`. Evidence is in
the three package manifests/sources, API/runtime tests, DuckDB/File SQL
integration suites, packaging checks and the architecture package-boundary
gate. The live Netezza integration gate now passes on Linux (13 suites, 153
tests); Windows Extension Host and Remote-WSL checks remain environment-
specific release evidence.

The R4 metadata-rule slice is implemented as a concrete
`@justybase/metadata-core` package. Desktop cache, prefetch, index, identifier,
completeness, disk-restart, and both schema-provider paths use the shared rules;
the API metadata service is server-instance/owner/connection scoped and
generation guarded. Its Linux verification is recorded in
[`REFACTORING_PLAN.md`](REFACTORING_PLAN.md); Windows and live-database gates
remain environment-specific follow-up evidence. CQ02 is complete for the
broader schema/API/React coordinator decomposition described above.

Architecture completion means zero new cycles, no `vscode` dependency in shared
packages, no untyped high-traffic webview command, and no state migration that
silently applies data belonging to another result identity.

## TQ — Deep, live, and stateful testing

| ID | Pri | Effort | Owner | Status | Work and acceptance criteria |
| --- | --- | --- | --- | --- | --- |
| TQ01 | P0 | M | Test infrastructure owner | done | Fixed the unit network guard so blocked sockets emit an asynchronous error and database-driver timeout cleanup runs. The complete suite now terminates naturally without forced exit. Evidence: `src/__tests__/unitNetworkGuard.setup.ts`, `src/__tests__/metadataDiskCompress.test.ts`, `npm run test:validate`. Verified 2026-08-31. |
| TQ02 | P0 | L | Test maintainer | in-progress | Raise coverage first in migration, activation, views, commands, editors, imports, and exports. Reach the changed-code gate before increasing global thresholds toward 80% lines/70% branches. Progress: lifecycle/state tests added for Edit Data, Import Wizard, and Migration Wizard; pure migration type-translation covered (107 tests) raising `src/migration` from 27% to 48% lines; the duplicated desktop formatter was removed and all dialects now delegate to `@justybase/sql-core` (parity tests per dialect); global floors raised to 72/59/77/73 (current 75.8/64.63/82.3/76.36). Evidence: `src/__tests__/editDataProvider.test.ts`, `src/__tests__/importWizardMessageHandler.test.ts`, `src/__tests__/migrationWizardView.test.ts`, `src/__tests__/translateType.test.ts`, `src/__tests__/sqlFormatter.test.ts`. Remaining: target writer/export/commands/views/activation waves. |
| TQ03 | P0 | XL | UI owners | in-progress | Result Panel now has an executable desktop host/state contract and deep scroll/browser/Extension Host evidence covering stable identity, pinned/index transitions, source removal, streaming cancellation, late-chunk rejection, active-source recovery, filtering, sorting, grouping, aggregate analysis, hidden-view recovery, and stream ordering. Windows/Remote-WSL and remaining stateful panels remain open. Evidence: `src/__tests__/resultPanelStateContract.test.ts`, `src/__tests__/resultPanelView.scroll.test.ts`, `docs/RESULT_PANEL_REGRESSION.md`, `scripts/extensionHost/extensionHost.js`, `test-harness/tests/table-rendering.spec.ts`, and `test-harness/tests/data-grid-performance.spec.ts`. Verified 2026-09-12. Extend the same contract to remaining desktop panels. |
| TQ04 | P0 | L | Web owner | retired | React workspace coverage work was retired with the Web Editor on 2026-09-26. Continue covering shared `ui-core`/`ui-react` packages and desktop webview behavior through their existing package and Extension Host gates. |
| TQ05 | P0 | L | Browser/host test owner | in-progress | High-traffic authoring and Result Grid paths now run through real browser and Extension Host gates with observable readiness, sanitized reports, and live viewport metrics. Extend the same boundary coverage to the remaining desktop panels and CI environments. Evidence: `test-harness/tests/table-rendering.spec.ts`, `test-harness/tests/data-grid-performance.spec.ts`, and `scripts/extensionHost/extensionHostAuthoringSmoke.js`. Verified 2026-09-12. |
| TQ06 | P0 | XL | Execution owner | done | Shared instance-owned orchestration governs desktop single/batch/stream execution with monotonic events, exactly one terminal summary, bounded safe reconnect, cancellation checks around reconnect, partial-progress retention, and idempotent LIFO cleanup. Desktop activation owns coordinator/streaming maps and timers. Result transport preserves stable identity, row offsets, and monotonic sequence; duplicate/delayed chunks and repeated terminal completion are ignored, while gaps recover through authoritative hydrate. Evidence: `packages/contracts/src/queryExecution.ts`, `packages/database-runtime/src/execution.ts`, `packages/database-runtime/src/retrySafety.ts`, `src/core/execution/desktopExecutionBackend.ts`, `src/core/batchQueryExecutor.ts`, `src/core/singleQueryExecutor.ts`, package/runtime tests, `src/__tests__/desktopExecutionBackend.test.ts`, `media/resultPanel/streamingSequence.ts`, and `scripts/extensionHost/extensionHost.js`. Verified 2026-09-09. |
| TQ07 | P1 | L | Metadata owner | done | Restart, corrupt metadata/columns, stale TTL, committed DDL invalidation, same-process prefetch deduplication, two-writer fence ordering, lock expiry, v2-column-to-v3 rewrite, future/legacy isolation, fingerprint changes, external refresh, and host↔LSP invalidation are covered. Evidence: `src/__tests__/metadataCache.diskPersistence.test.ts`, `src/__tests__/metadataDiskStorage.test.ts`, `src/__tests__/metadataDiskLock.test.ts`, `src/__tests__/tableDdlSynchronizer.test.ts`, `src/__tests__/metadataHostLspCoherence.test.ts`, `src/__tests__/integration/metadataCacheRestart.integration.test.ts`. Verified 2026-09-01. |
| TQ08 | P1 | XL | Data movement owner | in-progress | Import/export coverage exercises round trips and failures for nulls, Unicode, large integers, decimals, timestamps/time zones, duplicate headers, empty/header-only files, compressed CSV, cancellation, partial failure, bounded rows, and temporary-resource cleanup. Migration round trips and the remaining spreadsheet edge matrix are still open. Evidence: `src/__tests__/tabularImportRuntime.test.ts`, desktop importer/exporter tests, and the live migration suite. Verified 2026-09-12. |
| TQ09 | P1 | XL | Dialect owners | in-progress | Selected authoring profiles drive completion, snippets, diagnostics, signatures, formatting, semantic tokens, and guarded capability states. Complete reusable metadata/DDL/import contracts and add controlled runtime gates before promoting more dialect capabilities. Evidence: `packages/contracts/src/database/index.ts`, dialect authoring profiles, and companion extension gates. Verified 2026-09-12. |
| TQ10 | P2 | L | Core test owner | planned | Add property-based tests for identifiers, quoting, state keys, pagination, and format round trips. Run targeted mutation testing periodically on pure safety-critical modules rather than on every PR. |
| TQ11 | P1 | M | CI owner | done | The weekly Linux Result Panel workflow runs `JUSTYBASE_EXTENSION_HOST_REPEAT=20`, retains per-iteration sanitized reports/traces and an aggregate summary, records duration/pending requests/artifact availability, and fails after collecting all iteration outcomes. Evidence: `.github/workflows/result-panel-regression.yml`, `scripts/extensionHost/extensionHost.js`, `docs/RESULT_PANEL_EXTENSION_HOST_RUNBOOK.md`. Verified 2026-09-01. |
| TQ12 | P0 | M | Test infrastructure owner | done | Live database evidence is produced locally with a fail-loud contract: a selected dialect with missing environment exits before Jest, an all-skipped suite is reported as `not-executed`, fixture/capability opt-ins are explicit, and the manifest stays in sync with the files on disk. The shared conformance corpus runs end-to-end against the production TypeScript engine with a pinned pass-count baseline, and the built language server is driven over JSON-RPC across every advertised capability. Evidence: `scripts/live/run.mjs`, `scripts/conformance/run.mjs`, `scripts/lspProtocolE2E.mjs`, `quality/sqlConformanceBaseline.json`, `docs/LIVE_TESTING.md`. Verified 2026-12-07. |

### Reference Result Panel state matrix

The existing scroll tests are the depth standard, not a one-off exception. Keep
their current source/result switching coverage and add any missing cells below.

State to preserve:

- vertical offset, horizontal offset, and virtualizer anchor;
- sorting, global and column filters, grouping, and expanded groups;
- column order, width, visibility, and pinning;
- result formatting, alternate view, and disk-group expansion state.

Identity and invalidation:

- key state by source URI, result index, and stable `resultSetId`;
- accept execution timestamps only as the documented legacy fallback;
- never restore state from another result identity;
- invalidate incompatible state on a new execution while retaining explicitly
  pinned historical results.

Transitions:

- Logs → result → Logs → the same result;
- result set → another result set and back;
- source/editor tab → another source and back;
- panel hide/reveal and initially zero-sized layout;
- webview reload/revival and VS Code window reload where persistence applies;
- pin, unpin, close, index shift, refresh, and new execution;
- active streaming, cancellation with partial rows, disk-backed data, and empty
  results.

Assertions and layers:

- prefer exact stable identity and virtualizer-anchor assertions;
- assert both axes; use pixel tolerance only when no anchor exists;
- wait for hydrate, layout, and persistence acknowledgement rather than sleep;
- cover pure persistence logic, bundled DOM behavior, the real Extension Host,
  and scheduled repeated race runs.

### Other mandatory state/failure matrices

- Editor/LSP: rapid edits, stale diagnostics, metadata refresh, connection
  switching, disconnect/reconnect, document close, and server restart.
- Query execution: stream sequencing, retry, cancellation, row limits, partial
  results, multi-statement errors, and late callbacks.
- Metadata: warm/cold cache, incomplete layers, concurrent refresh, disk
  restart, corruption, and schema-changing DDL.
- Data movement: format/type boundaries, target rollback or partial-write
  reporting, source/target capability mismatch, and cleanup.

## UX — Accessibility, consistency, and performance

| ID | Pri | Effort | Owner | Status | Work and acceptance criteria |
| --- | --- | --- | --- | --- | --- |
| UX01 | P0 | L | Frontend owners | planned | Add automated accessibility checks and keyboard-only flows for high-traffic VS Code webviews and extension workflows. Fail on serious or critical violations. |
| UX02 | P0 | XL | Panel owners | in-progress | Complete loading, refresh, empty, error, cancellation, retry, focus restoration, and disabled-action behavior for every panel in the UX audit. Progress: Edit Data, Import Wizard, and Migration Wizard now surface errors, expose a distinct analyzing/busy state, and render failed imports as errors (`docs/PANEL_STATE_MATRIX.md`). |
| UX03 | P1 | L | Accessibility owner | planned | Test accessible names, focus traps, Escape/Enter behavior, grid navigation, selection/copy, high-contrast themes, 200% zoom, and reduced motion. |
| UX04 | P1 | L | Performance owner | in-progress | Run LSP, typing, quality, hydration, and grid benchmarks on stable scheduled runners. Keep existing parser construction below 2,000 ms and investigate a sustained three-run median regression above 15%. Progress: the Data Grid Performance workflow now also runs the parser benchmark (enforced on PRs), the LSP pipeline and typing benchmarks (enforced on weekly/manual runs), and the baseline-enforced Node data-grid suite on Ubuntu/Node 24, with a three-run baseline builder (`benchmark:data-grid:baseline`) and a manual `capture_baseline` artifact flow. Remaining: commit the first reviewed baseline capture and add quality/hydration suites to the scheduled workflow. |
| UX05 | P1 | L | Runtime owners | in-progress | Measure memory and resource stability across repeated query execution, panel recreation, metadata refresh, large results, and worker use. No unbounded growth or retained disposed session is acceptable. Progress: `benchmark:memory` (plain Node, `--expose-gc`) cycles repeated spilled executions, a 500k-row spill sampled post-spill, ResultPanelView recreation, and MetadataCache refresh, asserting structural cleanup always and heap/RSS growth under `MEMORY_STABILITY_ENFORCE=1`; the former orphan import-memory and sqlite-insert Jest benchmarks were promoted to plain-Node scripts, and the Data Grid Performance workflow runs a 60k-row smoke on PRs plus full enforced runs weekly/manually. Remaining: metadata disk-persistence/watcher cycles and worker-use stability in an Extension Host harness. |

## DQ — Documentation quality

| ID | Pri | Effort | Owner | Status | Work and acceptance criteria |
| --- | --- | --- | --- | --- | --- |
| DQ01 | P0 | M | Documentation owner | done | Reconciled the Web Editor parity audit with implementation paths and executable evidence. The audit is now archived because the product was retired on 2026-09-26; it remains historical evidence for the shared-package migration. |
| DQ02 | P0 | M | Test/documentation owners | done | Testing strategy now owns risk tiers, stateful-test contracts, live-suite selection, coverage ratchets, flake policy, and quality-tooling gates. Evidence: `docs/TESTING_STRATEGY.md`, CI quality/unit jobs. Verified 2026-08-31. |
| DQ03 | P1 | L | Documentation tooling owner | planned | Validate roadmap IDs, statuses, review dates, evidence links, and machine-verifiable feature claims in `docs:check`. |
| DQ04 | P1 | XL | Product/architecture owners | planned | Move capability status toward a generated registry consumed by tests and documentation so implementation and parity claims cannot drift independently. |
| DQ05 | P1 | M | Documentation owner | planned | Clearly label canonical guides, implementation contracts, runbooks, historical notes, and active backlogs; archive or redirect duplicate sources. |

## SQ — Security, supply chain, and release quality

| ID | Pri | Effort | Owner | Status | Work and acceptance criteria |
| --- | --- | --- | --- | --- | --- |
| SQ01 | P0 | L | Desktop security owner | done | Maintain a threat model for SecretStorage, untrusted webview messages, local-file authorization, read-only bypass, DDL confirmation, and artifact redaction. Evidence: `docs/THREAT_MODEL.md`, `SECURITY.md`. Verified 2026-10-02. |
| SQ02 | P0 | XL | Security/test owners | done | Added adversarial tests and guards for every trust boundary: single-pass SQL read-only scanner covering `FOR/**/UPDATE`, comment/quote ordering and dialect quote ambiguity; shared webview message boundary guards across panels with Table Designer single-`CREATE TABLE` revalidation and bounded Import Wizard uploads; local-file path/`ATTACH` literal guards in SQLite/DuckDB runtimes; constant-time MCP HTTP bearer auth, duplicate/malformed header rejection, 8 MiB body cap, 32-session cap, and fail-closed tool-policy overrides. Evidence: `src/__tests__/assistant/sqlAccess.test.ts`, `src/__tests__/aiSqlSafety.test.ts`, `src/__tests__/webviewMessageBoundary.test.ts`, panel adversarial tests, `src/__tests__/assistant/toolPolicy.test.ts`, `src/__tests__/mcp/*`, `packages/sqlite-runtime/__tests__/sqliteRuntime.test.ts`, `packages/duckdb-runtime/__tests__/duckdbRuntime.test.ts`. Verified 2026-12-15. |
| SQ03 | P1 | M | Dependency owner | done | Added weekly Dependabot updates for GitHub Actions and root/companion npm lockfiles, CodeQL JavaScript/TypeScript analysis, production/development `npm audit` gates, production license allowlist check (`npm run check:licenses`), validated CycloneDX SBOM generation (`npm run sbom`) attached to releases, and the scheduled `.github/workflows/supply-chain.yml` workflow. Evidence: `.github/dependabot.yml`, `.github/workflows/codeql.yml`, `.github/workflows/supply-chain.yml`, `scripts/check-licenses.js`, `scripts/generate-sbom.js`, `scripts/supply-chain.test.cjs`, `.github/workflows/ci.yml`, `publish-marketplace.yml`. Verified 2026-12-15. |
| SQ04 | P0 | L | Release owner | done | Added packaged VSIX smoke gate that packages and audits the core VSIX, installs it through the VS Code CLI into an isolated profile, and verifies production activation, registered commands, absence of test-only commands, registered dialects, and a real SQLite query through the packaged API. Runs on Ubuntu and Windows in CI and gates release attachment/publication in `publish-marketplace.yml`. Evidence: `scripts/vsixSmoke/vsixSmoke.js`, `scripts/vsixSmoke/smokeTest.js`, `scripts/vsixSmoke/vsixSmoke.test.cjs`, `package.json` `test:vsix:smoke`, CI `vsix-smoke` job, publish `smoke-vsix` job. Verified 2026-12-15. |
| SQ05 | P0 | S | CI/security owner | done | Traces remain allow-listed and sanitized (`src/activation/resultPanelRegression.ts`; `scripts/extensionHost/extensionHostSmoke.js` asserts no raw `error`, `sql`, `rows`, or non-fingerprint `sourceUri`), and screenshots remain opt-in under gitignored `artifacts/` with fixture/data review required before sharing. Evidence: `docs/THREAT_MODEL.md` T6, `docs/TESTING_STRATEGY.md`, `SECURITY.md`, Extension Host result-panel tests. Verified 2026-12-15. |

## FQ — Functional completeness

Functional work follows quality readiness; it does not bypass it.

| ID | Pri | Effort | Owner | Status | Work and acceptance criteria |
| --- | --- | --- | --- | --- | --- |
| FQ01 | P0 | M | Product/documentation owner | done | Audited the desktop, shared-package, MCP, and companion-extension inventory; restored Snowflake and Vertica to the public matrix as Preview and attached executable gates to supported claims. Evidence: `docs/guide/reference/database-support.md`, `scripts/docs-check.mjs`, and `.github/workflows/optional-extension-build.yml`. Verified 2026-08-31. |
| FQ02 | P0 | XL | Subsystem owners | in-progress | Close state loss, cancellation, reload, metadata invalidation, error recovery, and cleanup gaps before increasing feature breadth in that subsystem. Progress: Edit Data (request-generation race guard, dispose cancellation, save reentrancy + rollback, DDL identifier/type validation, preserve-grid-on-error, in-panel close confirmation), Import Wizard (cancellation delivery, malformed-message error surface, failure rendering, cooperative import abort for shared batch + Netezza, target-catalog metadata invalidation), Migration Wizard (`analyzing` state, reentrancy guards, malformed-message error surface, temp log cleanup, abort-on-close, source-catalog metadata invalidation, no reset of in-progress migrations). Reload serialization and surfacing messages during import transitions remain open. Evidence: `docs/PANEL_STATE_MATRIX.md`. |
| FQ04 | P1 | XL | Dialect owners | in-progress | Require the common dialect contract before promoting a database from preview to supported. Document unsupported versions and capability differences explicitly. Progress 2026-12-14 (Waves 0–2): machine-readable promotion registry with per-dialect tiers, version scopes and conformance targets plus a pure gate evaluator in `packages/contracts/src/database/promotion.ts`; PostgreSQL (109/162, live 16.15/17.11/18.6) and Oracle (51/158, live 21.0/23.0) both promoted to `supported` with recorded evidence in `docs/guide/reference/database-support.md`. Remaining: extend the registry gate into the live/conformance runners, then run Waves 3+ for Db2/MSSQL/MySQL and ClickHouse/Snowflake/Vertica. |
| FQ05 | P2 | XL | Product/architecture owners | planned | Defer broad AI, notebook, ETL, ERD, visual-builder, and remote-dialect expansion until their architecture, accessibility, security, and end-to-end gates are defined. |

## Delivery sequence

### Phase 0 — Establish truth (delivered 2026-08-31)

- Publish this roadmap and audited baseline.
- Correct stale web parity and UX claims.
- Define metrics, evidence, status, and ownership rules.

Exit: the active backlog has one canonical location, current claims match code,
and every P0 item has an owner role and measurable acceptance criteria.

### Phase 1 — P0 foundations

- Fix test teardown and freeze coverage/warning baselines.
- Add changed-code, architecture, React, accessibility, and state-contract gates.
- Version persisted state and type high-traffic protocols.

Exit: full tests terminate naturally, quality cannot regress silently, and
high-risk UI/transport changes have enforceable contracts.

### Phase 1A — Quality ratchet (delivered 2026-08-31)

- Add a versioned quality baseline/report and machine-readable lint/coverage
  gates.
- Enforce the initial root coverage floors and changed high-risk coverage in CI.
- Replace the obsolete branch-only PR checklist with risk, state/failure, and
  cleanup evidence requirements.
- Reduce the first Result Panel lint-warning target to 162 warnings and make
  increases blocking.
- Remove the known unit-test timeout leak; the complete Jest suite exits
  naturally.

Exit evidence: `npm run test:quality-tools`, `npm run lint:extended:check`,
`npm run test:validate`, `npm run docs:check`, and `npm run check-types:media`.
The 100-warning milestone was surpassed; the current frozen baseline is 70 and
the next cleanup target is zero warnings. Phase 1 continues with React,
accessibility, architecture, and state-contract gates.

### Phase 2 — Reliability and decomposition

- Expand race, persistence, metadata, execution, and security tests.
- Decompose critical modules without behavior changes.
- Reduce warning and low-coverage hotspots.

Exit: critical subsystems meet their coverage targets, have no unresolved P0
state/failure cells, and have explicit resource ownership.

### Phase 3 — Quality-gated functionality

- Deliver verified web and dialect gaps in FQ priority order.
- Include contracts, integration tests, accessibility, security, and docs in
  the same change.

Exit: promoted functionality has executable parity evidence and no unsupported
capability is advertised as complete.

### Phase 4 — Continuous control

- Run scheduled live, stress, performance, mutation, and security checks.
- Review metrics monthly and ratchet warning/coverage thresholds.
- Smoke-test release artifacts on the supported platform matrix.

Exit: regression trends are visible before release and every release carries a
reproducible quality record.

## Interfaces and compatibility policy

Roadmap implementation must keep shared contracts additive. Future interface
work is expected in three internal boundaries:

1. exhaustive host/webview message unions with runtime validation;
2. a versioned persisted-grid-state envelope with legacy migration;
3. a versioned quality-report schema consumed by CI.

Removing or retyping an existing public field requires deprecation, consumer
migration, and compatibility tests. New platform-neutral behavior must remain
free of `vscode` imports.

## Maintenance rules

- Update this document when a baseline, priority, dependency, or acceptance
  criterion changes.
- Do not mark an item `done` solely because code was merged; attach passing
  verification and update affected documentation.
- Do not lower a threshold to make a regression pass. Record a time-bounded
  exception with owner, reason, and recovery item instead.
- Keep live credentials, customer SQL/data, screenshots, and generated reports
  out of source control.
- Re-audit the complete roadmap after a major architecture or product-scope
  change and at least once per release cycle.

## PostgreSQL authoring hardening — 2026-10-14

Status: in-progress; parser, lexical/execution protection, neutral corpus, session
context and built LSP gates implemented. Local server evidence: PostgreSQL 16.13.
The [validation contract](POSTGRESQL_AUTHORING_VALIDATION.md) records the test layers
and commands. The CI workflow now defines PostgreSQL 16/17/18 jobs. Acceptance
requires their successful runs and changed-code coverage evidence; a local 16
run does not close the 17/18 oracle work. The host metadata cache migration for
quoted catalog objects differing only by case closed on 2026-12-14 (Wave 1
progress below).

## Oracle authoring hardening — follow-up — 2026-12-10

Status: core hardening implemented and live-verified against an ephemeral
Oracle 23ai Free container (`scripts/live/oracleContainer.mjs`, WSL2 + Docker,
loopback only). Completed in the preceding change: EXPLAIN PLAN provider
wired (`supportsExplainPlan/Graph`), PL/SQL declaration/cursor/label grammar
(record/collection types, `%TYPE/%ROWTYPE`, explicit cursors, nested
subprograms, package-spec members, MERGE and FORALL in blocks), NULL-comparison
rule ORA005, deferred (non-IMMEDIATE) session kill, labelled-block execution
fix in `OracleConnection`, and a live-verified matrix corpus
(`oracleMatrixCases.ts` → parser tests, `oraclePlsqlMatrix.live.integration.test.ts`,
conformance corpus 105 oracle cases / 2633 total, baseline regenerated).
Evidence: `test:oracle:integration` 35/35, PL/SQL matrix 46/46, session-monitor
cancel/kill pass with `SELECT_CATALOG_ROLE` + `ALTER SYSTEM` grants,
`conformance:full` PASS, `verify:oracle`/`check-types`/`lint` green.

Remaining follow-up, in priority order:

1. **Land the work.** Both repositories carry uncommitted changes
   (`justybase-vscode` and the sibling `JustyBase.SqlConformance`). Commit per
   repo conventions (Conventional Commits), run `npm run verify:pr` plus
   `npm run live:oracle:up` + the oracle live suites once from a clean tree,
   then remove the container. Acceptance: green PR checks on both repos.
2. **Shrink token-fallback false accepts — structured path done 2026-12-10.**
   CREATE-unit bodies now parse structured alternatives for EXIT/CONTINUE
   (with label/WHEN), RAISE, CASE statements, implicit and parameterless
   calls (including named notation `p => expr`), SAVEPOINT / ROLLBACK TO,
   LOCK TABLE, MERGE and BULK COLLECT, and the per-token fallback statement
   was removed from `oracleBlockStatement`: garbage statements, broken
   SELECTs, condition-less IFs, `EXIT WHEN;`, unterminated calls and
   label-less GOTO are now rejected there (matrix negatives). Parser
   construction measured 831–992 ms standalone after the change (budget
   < 2000 ms). Remaining: standalone anonymous blocks (`BEGIN ... END;` run
   interactively) stay a token soup by design — making that rule structural
   blows up Chevrotain self-analysis — so invalid forms there still parse
   until executed against the database. Revisit only behind the perf test.
3. **Declaration grammar gaps — done 2026-12-10.** Parametric cursor
   declarations in bodies and package specs (`CURSOR c(p_id NUMBER) IS ...`,
   `OPEN c(1)`, `%TYPE` parameters) parse, and `TABLE OF` element types accept
   multi-word forms (`TIMESTAMP WITH TIME ZONE`, `DOUBLE PRECISION`,
   `NATIONAL CHARACTER VARYING(n)`) with or without `INDEX BY` via a bounded
   token sequence that stops before `INDEX BY` (the shared `typeName` rule is
   greedy over words and cannot disambiguate). Corpus cases for both forms
   are in the parser matrix and the live suite (64/64 on the container).
4. **PL/SQL scope semantics — done 2026-12-10.** Explicit cursors are now
   registered in procedure scope (unused cursors report SQL039; OPEN/FETCH/
   CLOSE and FOR-loop header uses are tracked by the token scan, and FOR loop
   variables are registered there too, fixing a validator crash on FOR loops
   in CREATE units). Local RECORD/collection/REF CURSOR/SUBTYPE types are
   registered with field maps; field accesses are validated through SUBTYPE
   chains (**SQL042** unknown record field, **SQL043** field/subscript access
   on a non-record/non-collection variable), local type names no longer
   report SQL013, `%TYPE`/`%ROWTYPE` bases are not treated as data types, and
   PL/SQL integer pseudo-types (PLS_INTEGER, NATURAL, POSITIVE, SIGNTYPE, …)
   joined the Oracle type profile. Builtin-typed variables are only checked
   for subscripts, not field access; nested-record fields resolve through
   declared field types.
5. **EXPLAIN depth — done 2026-12-10.** Concurrent explains are serialized
   at provider level: a second `buildQuery` while one is in flight fails
   loudly instead of cross-reading `PLAN_TABLE` rows (lock released by the
   retrieval, by `formatError`, or by a 30 s stale takeover). EXPLAIN ANALYZE
   executes the statement for real through `DBMS_SQL` with
   `GATHER_PLAN_STATISTICS` and a unique `JBEXPLAIN:<id>` marker comment,
   then reads back `V$SQL_PLAN` joined with `V$SQL_PLAN_STATISTICS` actuals
   (last output rows, elapsed microseconds); the marker lookup excludes the
   retrieval statement itself, which contains the marker in its LIKE
   pattern. Verified live on the container (actual rows for the fixture
   table). Single-statement inputs only; PL/SQL blocks execute via DBMS_SQL
   but generally produce no inner statistics rows.
6. **Session monitor depth — done 2026-12-10.** Cancel and kill are now
   verified live against a CPU-bound statement (a ~20 s POWER/LOG aggregation
   over CONNECT BY), not only `DBMS_SESSION.SLEEP`: cancel aborts it with
   ORA-01013 and leaves the session usable; deferred kill terminates it
   mid-workload while the monitor connection stays healthy. The test repeats
   cancel/kill until the workload promise settles, because the thin driver
   reports ACTIVE already during DESCRIBE and an idle gap follows before
   fetch execution begins, so a single early cancel can land in the gap.
7. **Version matrix.** All live evidence is 23ai Free (23.26.3.0.0). `BOOLEAN`
   columns and `INTERSECT`/`EXCEPT` set operations are 23ai-era behaviour;
   re-run the harness corpora on a 21c XE container and record version-gated
   divergences (including `SELECT INTO STRICT`, rejected by this build in
   both placements). Acceptance: per-version matrix results recorded here.
8. **Full live profile — done 2026-12-10.** All nine Oracle-relevant suites
   pass in one runner invocation: 137/137 tests, 0 failed, 0
   `not-executed` (catalog-dependencies 5, ddl-conformance 5,
   materialized-view-refresh 4, migration 12, optional-dialects 32,
   schema-reports 5, schema-tree-table-folders 5, session-monitor-cancel 5,
   oracle/plpgsql-matrix 64). The run used `--suite` to select exactly those
   suites with `--profile all --allow-destructive` and
   `JUSTYBASE_LIVE_ALLOW_WRITES=1`; with `--dialect oracle` alone the runner's
   all-dialects preflight excludes every multidialect suite, so the original
   command needed the explicit suite list. Environment: ephemeral WSL Ubuntu
   containers for Oracle 23ai Free, Db2 11.5.8, PostgreSQL 16, MySQL 8.4,
   MSSQL 2022 and Vertica 9.2 (the official Vertica CE image is no longer
   published; `jbfavre/vertica` provides the `docker` database expected by
   the harness); Netezza 11.2.2.1 ran on `192.168.0.94:5480`
   (`NZ_DEV2_HOST`) because no ephemeral Netezza image exists. The Netezza
   run used a dedicated database created for the test
   (`JBL_LIVE_PROFILE_<timestamp>`); only that self-created database was
   dropped afterwards, and `JUST_DATA`/`JUST_DATA_2` were left untouched.
   The Extension Host companions gate passed separately (database-free). The profile exposed a latent harness
   assumption: PostgreSQL's streaming reader publishes column metadata with
   the first row description, so the multidialect harness now reads once
   before inspecting `fieldCount` and building column maps (the production
   `StreamingManager` already did this); that fixed three false failures in
   `optional-dialects`.
9. **Promotion criteria.** Oracle remains Preview in the capability matrix.
   Define measurable promotion gates (conformance counts per priority, live
   matrix green from a clean container, no silent skips) and record them here
   before changing the advertised status.
10. **Perf headroom.** Parser construction passes the < 2000 ms budget after
    the grammar additions; record the measured cold-construction time when
    next touched (`JUSTYBASE_PARSER_PERF=1`) so future grammar work has a
    numeric baseline instead of the budget alone. Recorded under Wave 0
    below (2026-12-14).

## Dialect promotion — Wave 0 baseline — 2026-12-14

Status: in-progress (FQ04). Priority dialects PostgreSQL and Oracle; goal is
promotion from `Preview` to `Supported` under measurable gates, in quarterly
waves. Wave 0 establishes the contract and the numeric baseline; no dialect
tier changes in this wave.

Delivered:

- **Promotion registry** (`packages/contracts/src/database/promotion.ts`):
  per-dialect `DialectPromotionProfile` (tier, version scope, verified
  versions, conformance targets) for every advertised kind, plus the pure
  `assessDialectPromotion` evaluator (blocker codes for conformance
  target/failures/needs-verification, live failures/not-executed, parser
  budget, unverified versions, undeclared scope). Re-exported through
  `@justybase/contracts`; covered by
  `packages/contracts/__tests__/databasePromotion.test.ts` (registry
  completeness vs `SUPPORTED_DATABASE_KINDS`, tier discipline, PG/Oracle
  scopes and targets, evaluator pass/all-blockers/fail-closed cases).
- **Version scopes declared**: PostgreSQL 16/17/18 (live-verified: 16;
  17/18 pending the CI jobs in the PG hardening section above), Oracle
  21c/23ai (live-verified: 23ai Free 23.26.3.0.0; 21c XE rerun is Oracle
  follow-up 7 above). Published in `database-support.md`.
- **Conformance baseline** (`quality/sqlConformanceBaseline.json`,
  2026-12-10 corpus): Netezza 701 P0 / 1278 P1 / 299 P2; PostgreSQL
  109/15/2; Oracle 5/81/6; SQLite 37/8/2; MSSQL 10/8/3; Db2 3/9/2;
  MySQL 0/8/0; DuckDB 0/27/0 (+1 needs-verification). Promotion targets:
  PostgreSQL P0 ≥ 100 (met) and P1 ≥ 150 (gap 135); Oracle P0 ≥ 50
  (gap 45) and P1 ≥ 150 (gap 69).
- **Parser construction measured** (Jest in-process, Windows, 2026-12-14,
  three constructions per dialect): PostgreSQL 736/615/660 ms; Oracle
  1683/1642/1538 ms against the 2000 ms budget. Oracle headroom under Jest
  is only ~15% (standalone measurement in follow-up 2 above was
  831–992 ms), so any Oracle grammar growth — notably the anonymous-block
  decision (follow-up 2) — is perf-gated before it lands.

Next (Wave 1, PostgreSQL): close PG.1 (17/18 CI evidence, quoted-case host
metadata cache), grow the P1 corpus by 135 cases, and add the authoring
profile parity tests from TQ09. Wave 2 (Oracle) follows with the 21c XE
matrix rerun and the anonymous-block decision.

## Dialect promotion — Wave 1 (PostgreSQL) progress — 2026-12-14

- **PG.1 quoted-case host metadata cache: done.** PostgreSQL connections now
  preserve catalog spelling in `MetadataLayerAccess` (database identity,
  layer keys via `normalizeCasePreservingDbSchemaLookupKey`, lookup indexes,
  all-schemas aggregation, procedure dedup), in table-like merge identity
  (`preserveCase` threaded through `mergeAndSetTables` call sites), and in
  `MetadataCache.databaseIdentity`; `isCaseSensitiveCatalogConnection` is
  exposed on the cache port for the schema-tree data source. Quoted objects
  differing only by case (`"Foo"`/`"foo"`, `"Public"`/`"public"`) no longer
  collide; other dialects keep legacy upper-case normalization. Evidence:
  `src/__tests__/metadataCache.postgresqlCase.test.ts` (4 tests) plus green
  metadata suites (531 tests), `check-types`, lint, architecture gate.
  Documented in `POSTGRESQL_AUTHORING_VALIDATION.md`.
- **PG.1b 17/18 evidence: closed locally 2026-12-14.** The full Wave 1+2
  corpus ran live on PostgreSQL 16.15, 17.11, and 18.6 containers
  (reports in `JustyBase.SqlConformance/reports/live-matrix/`). One
  documented 16 divergence: `postgresql.parser.wave1.json-table-simple`
  uses the PG17+ `JSON_TABLE` path form and is a syntax error on 16. The CI
  16/17/18 jobs still owe their first green runs after push (release gate).
- **PG.2 P1 corpus: closed at 162 (target 150).** Wave 1 landed 76 cases
  (P1 15 → 91); Wave 2 added 71 more (`wave2-live.jsonl`, live-recorded on
  18.6) after closing the five parser gaps found in Wave 1 — regexp match
  operators (`~`/`!~`/`~*`/`!~*` via optional shared-grammar tokens),
  named notation (`name => value`), `BETWEEN SYMMETRIC`, `OFFSET … FETCH
  FIRST|NEXT … ONLY|WITH TIES`, postfix `COLLATE`, plus wave-2 finds
  (`OVER name` already worked via alias `next` as identifier, `CAST AS
  int[]`, parenthesized set operands with trailing ORDER BY, `@@`, `&&`,
  bitwise `&`, `U&'…'` strings). Baseline: PostgreSQL 109 P0 / 162 P1 /
  2 P2, 0 fail, 0 needs-verification (2898 corpus cases, full gate green).
- **PG.3 authoring parity: foundations landed, TextMate grammar added.**
  PostgreSQL authoring now ships quality rules `PGQ001`–`PGQ004` (SELECT *,
  DELETE/UPDATE without WHERE, comparison with NULL) via shared factories in
  `packages/dialect-utils/src/authoring/postgresql/qualityRules.ts`; the
  shared statement-end scanner gained a `dollarQuoted` option so `$$…$$` /
  `$tag$…$tag$` bodies do not split statements. The profile also gained
  `parsing` (lexer/parser module paths), `staticAssets` (snippets plus the
  new `dialects/postgresql/syntaxes/postgresql.tmLanguage.json` injection
  grammar registered in the root manifest), ~90 additional PG built-in
  functions (JSONB, string, array, range, date/time, math) and signatures
  for `JSONB_AGG`, `JSONB_SET`, `JSONB_INSERT`, `REGEXP_REPLACE`, `FORMAT`,
  `CONCAT`, `UNNEST`, `GEN_RANDOM_UUID`, `TO_JSONB`. Evidence:
  `src/__tests__/postgresqlAuthoring.test.ts`,
  `src/__tests__/metadataCache.postgresqlCase.test.ts`,
  `test:postgresql:authoring` 435/435, sql-core 297/297,
  `src/__tests__/sqlParser` 2743+/2752 tests, `verify:postgresql` green.
  Still open under TQ09: completion-qualifier and semantic-token parity
  suites for PG at Netezza depth.
- **Promotion: PostgreSQL `supported` (2026-12-14).** Registry tier flipped
  after `assessDialectPromotion` passed with recorded evidence (109/162,
  parser ~660 ms, versions 16/17/18 verified). Remaining release-gate item:
  first green CI runs of the PG 16/17/18 workflow after push.

## Dialect promotion — Wave 2 (Oracle) closure — 2026-12-14

Status: done locally (promotion gates met; CI/release gates remain below).

- **Corpus: Oracle 51 P0 / 158 P1 / 6 P2, 0 fail, 0 needs-verification**
  (targets P0 ≥ 50, P1 ≥ 150). Wave 1 added 46 P0 + 44 P1 retained cases
  (`dialects/oracle/parser/wave1-live.jsonl`), Wave 2 added 28 P1
  (`wave2-live.jsonl`); five candidates were dropped as parser gaps
  (LISTAGG ON OVERFLOW, SQL/JSON `JSON_OBJECT` VALUE form, Oracle
  `JSON_TABLE` table-source form, MODEL clause, incomplete-MERGE negative
  that the shared MERGE tail accepts). All retained cases are live-recorded
  on Oracle 23ai Free 23.0 (`reports/live-matrix/oracle-wave*-23ai-*.json`
  in `JustyBase.SqlConformance`); the full conformance gate is green at
  2898 corpus cases.
- **Parser gaps closed:** `CREATE [UNIQUE] INDEX` (new `OracleIndex` lexer
  token + `oracleCreateIndexStatement`; known limitation: `CREATE UNIQUE
  INDEX` statement dispatch still loses to the shared create-table
  lookahead), structured `CREATE SEQUENCE` options
  (START WITH / INCREMENT BY / limits / CYCLE / CACHE / ORDER),
  `CONNECT_BY_ROOT`/`CONNECT_BY_UNIQUE` column prefix, `OVER window_name`
  plus the `WINDOW` clause, `AT TIME ZONE` postfix, `FOR UPDATE [OF …]
  [NOWAIT|SKIP LOCKED]`, q-quote string token (`OracleQQuoteString`,
  bracket delimiters; generic-delimiter form is best-effort), and the
  `INDEX BY` regression guard (`OracleIndex` is an Identifier category
  member). Regression tests in `src/__tests__/sqlParser/oracleParser.test.ts`
  (wave-1 construct list) plus the full `sqlParser` suite green.
- **Version matrix (follow-up 7): done locally.** Wave corpus ran live on
  Oracle 21.0 XE (`gvenzl/oracle-xe:21.3.0-slim`, report
  `oracle-wave-21.0c-2026-12-14.json`): 113/118 pass. Five documented
  23ai-only divergences: BOOLEAN literals, `SELECT` without FROM,
  `DROP TABLE IF EXISTS`, `REGEXP_LIKE` as a value function, and the
  `JSON_EXISTS` string-path form (ORA-40458 on 21c). Fixture setups were
  rewritten from multi-row `VALUES` inserts to `INSERT … SELECT … UNION
  ALL` so they run on both versions.
- **Anonymous blocks (follow-up 2): decision recorded.** Standalone
  anonymous blocks (`BEGIN … END;` run interactively) remain a token soup
  by design; making that rule structural previously blew up Chevrotain
  self-analysis. CREATE-unit bodies stay structured. Invalid forms inside
  anonymous blocks are therefore rejected at execution, not at parse time —
  documented in `docs/oracle.md`. Revisit only behind the perf test.
- **Perf (follow-up 10): recorded.** Oracle parser construction measured
  under Jest (2026-12-14) at ~1.5–1.7 s against the 2000 ms budget
  (standalone 831–992 ms earlier) — headroom is thin; grammar growth stays
  perf-gated by `oracleParserPerf.test.ts`.
- **Promotion (follow-up 9): Oracle `supported`.** Registry tier flipped
  after `assessDialectPromotion` passed with recorded evidence (51/158,
  parser < 2000 ms, versions 21c/23ai verified). Remaining release-gate
  items: first green CI/live runs after push (packaged VSIX smoke is now
  covered by SQ04).

## Dialect promotion — Wave 3 (Db2) closure — 2026-12-14

Status: done locally (promotion gates met).

- **Corpus: Db2 55 P0 / 111 P1 / 2 P2, 0 fail, 0 needs-verification**
  (default targets P0 ≥ 50, P1 ≥ 100). Three wave files in
  `JustyBase.SqlConformance/dialects/db2/parser/` (wave1/wave2/wave3),
  every retained case live-recorded on Db2 11.5.8 (TESTDB) with
  LF-normalized reports under `reports/live-matrix/db2-wave*-11.5.8-*.json`.
  Dropped after live/parser evidence: RECURSIVE CTE form (11.5.8 rejects
  `WITH RECURSIVE name …` in this container), WINDOW clause, GROUPS frame,
  EXCLUDE, DISTINCT ON, LISTAGG ON OVERFLOW, NATURAL JOIN, integer FOR
  loops, DGTT (no usable temporary tablespace in TESTDB), POSITION/OVERLAY
  special forms, XML constructors, and multi-row VALUES fixture setups
  rewritten to `INSERT … SELECT … UNION ALL` where needed.
- **Parser gaps closed:** VALUES as subquery/table primary, derived
  column lists after subquery aliases, standalone OFFSET + FETCH
  FIRST|NEXT (incl. WITH TIES), CTAS `WITH NO DATA` / `WITH DATA`,
  `IS [NOT] DISTINCT FROM`, generated-expression columns
  (`GENERATED ALWAYS AS (expr)`), `FOR UPDATE OF columns`, and
  `EXCEPT ALL`/`INTERSECT ALL` via a Db2 `setOperation` override.
  Regression tests in `src/__tests__/sqlParser/db2Parser.test.ts`.
- **Perf:** Db2 parser construction ~549 ms cold (Jest in-process,
  2026-12-14) — recorded in `quality/dialectParserPerf.json`.
- **Promotion: Db2 `supported`.** Registry tier flipped after the gate
  evaluator passed with recorded evidence (55/111, parser 549 ms,
  version 11.5 verified). The `preview` flag in
  `extensions/db2/package.json` flips at release time with the others.

## Dialect promotion — Wave 3 (MySQL) closure — 2026-12-14

Status: done locally (promotion gates met).

- **Corpus: MySQL 54 P0 / 101 P1, 0 fail, 0 needs-verification**
  (default targets P0 ≥ 50, P1 ≥ 100). Two wave files in
  `JustyBase.SqlConformance/dialects/mysql/parser/`, every retained case
  live-recorded on MySQL 8.4 (`reports/live-matrix/mysql-wave*-8.4-*.json`,
  LF-normalized for `eol=lf` evidence hashes). Dropped after evidence:
  `DATE_TRUNC` (not a MySQL function), `GROUPS` window frames (unsupported
  in 8.4), `ZEROFILL()` as a function, `->>` on a bare string literal
  (1064), multi-statement procedure CALL blocks, and RLIKE infix.
- **Parser gaps closed:** infix `DIV`/`MOD` (MANY-gated so identifiers
  after operands are not swallowed), VALUES ROW() table primaries with
  derived column lists, `GROUP BY … WITH ROLLUP`, aggregate ORDER BY /
  SEPARATOR in function arguments, `DATE_ADD`-family INTERVAL calls and
  INTERVAL primaries, `CONVERT(expr, type)` comma form, `DATABASE()`/
  `USER()`/`SCHEMA()`/`LEFT`/`RIGHT`/`TRUNCATE` function names, bitwise
  `&`/`|` operators, `CREATE [UNIQUE] INDEX` dispatch ahead of the shared
  create-table lookahead, `REPLACE INTO`, `RENAME TABLE`, `CREATE TABLE …
  LIKE`, `ALTER TABLE … ADD INDEX`, DELETE/UPDATE with ORDER BY/LIMIT and
  UPDATE JOIN, bounded CREATE PROCEDURE bodies, `OVER window_name` + the
  `WINDOW` clause, `FOR UPDATE/SHARE…` locking clauses, LATERAL derived
  tables, and COLLATE postfix. Regression tests in
  `src/__tests__/sqlParser/mysqlParser.test.ts`.
- **Authoring parity:** quality rules MYQ001–MYQ004 (backtick-aware),
  `parsing` module paths, snippets + TextMate injection grammar
  (`dialects/mysql/…`, registered in the root manifest).
- **Promotion: MySQL `supported`.** Parser construction ~242 ms cold;
  version scope `8.0+` verified live on 8.4. The `preview` flag in
  `extensions/mysql/package.json` is removed with this wave.

## Dialect promotion — Wave 3 (MSSQL) closure — 2026-12-14

Status: done locally (promotion gates met).

- **Corpus: MSSQL 57 P0 / 112 P1 / 3 P2, 0 fail, 0 needs-verification**
  (default targets P0 ≥ 50, P1 ≥ 100). Two wave files in
  `JustyBase.SqlConformance/dialects/mssql/parser/`, every retained case
  live-recorded on SQL Server 2022 (16.0.4325.4,
  `reports/live-matrix/mssql-wave*-2022-*.json`, LF-normalized). Dropped
  after evidence: `STRING_SPLIT … WITH ORDINALITY` (rejected by this
  build), `APPROX_PERCENTILE` (not a SQL Server function), FETCH WITH
  TIES after OFFSET (TIES is TOP-only), `@@VERSION`-style system-variable
  comparisons through the prepared-statement path, the MERGE upsert case
  (10713 via the production connection although identical SQL succeeds in
  sqlcmd — production-path investigation filed as follow-up), XML method
  chaining, table variables and computed columns.
- **Parser gaps closed:** VALUES primaries with derived column lists,
  table-valued functions in FROM (STRING_SPLIT/OPENJSON/GENERATE_SERIES)
  including OPENJSON WITH column definitions, TRY_CAST/TRY_CONVERT forms,
  CONVERT(type, expr[, style]), hex literals (0x…), OVER window_name plus
  the WINDOW clause (with the tableReference MANY gate so WINDOW is not
  swallowed as an alias or join start), AT TIME ZONE postfix, CREATE
  [UNIQUE] INDEX dispatch ahead of the shared create-table lookahead,
  DECLARE statements, BEGIN TRANSACTION…COMMIT blocks, BEGIN TRY/CATCH
  chaining, DELETE/UPDATE TOP, INSERT DEFAULT VALUES, and PIVOT/UNPIVOT.
- **Perf:** MSSQL parser construction ~83 ms cold (Jest in-process,
  2026-12-14) — recorded in `quality/dialectParserPerf.json`.
- **Promotion: MSSQL `supported`.** Registry tier flipped after the gate
  evaluator passed with recorded evidence (57/112, parser 83 ms,
  version 2022 verified). The `preview` flag in
  `extensions/mssql/package.json` is removed with this wave.
- **Known limitation:** the WINDOW clause after an unaliased table is
  still consumed as a table alias by the merged-gast alias option in this
  dialect layering (named-window cases use an aliased source); tracked as
  parser follow-up below.

## Post-promotion follow-ups closure — 2026-12-14

- **MSSQL MERGE terminator (closes the Wave 3 follow-up above):**
  `MsSqlCommand.executeReader` stripped trailing semicolons, but T-SQL
  requires MERGE to be terminated by `;` (server error 10713 otherwise).
  MERGE statements (including `WITH … MERGE`) now keep the terminator;
  regression tests in `mssqlConnection.streaming.test.ts`, and the
  `p0-merge-upsert` corpus case is restored and live-recorded through the
  production connection (MSSQL corpus 57 P0 / 112 P1 retained).
- **TQ09 authoring parity suites completed:** alias-qualifier completion
  (trailing dot and partial prefix) and semantic-role coverage for
  Db2/MySQL/MSSQL mirroring PostgreSQL/Oracle, strict-diagnostics parity
  (SQL025/SQL026 type-aware warnings; SQL011 unknown-function with the
  documented PostgreSQL exclusion — the visitor now unwraps
  `mysqlFunctionCallGeneric`), and an authoring-parity test asserting
  declared parser paths and static assets exist for every dialect. TQ09
  stays `in-progress` for the remaining runtime-gate items.
- **Oracle MODEL clause semantics:** the token-soup skeleton is replaced
  by a structured grammar — cell predicates (`dim = expr`, `IN (…)`,
  `BETWEEN a AND b`, `IS ANY`, positional), `REFERENCE` models, rules
  with optional `ORDER BY`, and `ITERATE n UNTIL (condition)` with cell
  references. Live-verified corrections: assignment is plain `=` only
  (`+=` fails ORA-00927 on 23ai), and `UNTIL` requires cell predicates
  (`val` alone is ORA-00984). New diagnostics **SQL054** (undeclared
  MODEL measure) and **SQL055** (undeclared MODEL dimension) in
  `modelVisitor.ts`, with quick-fix policy entries; MODEL dimensions,
  measures and predicate names get column semantic roles. Seven new
  corpus cases (`p1-model-*`) are live-recorded on Oracle 23ai Free
  (Oracle corpus now 51 P0 / 165 P1; full conformance green at 3363
  cases). Follow-up same day: scalar functions over cells
  (`ABS(val[id = 2])`, `ROUND(val[id = 2] + 0.6)`), `PRESENTV(cell, …)`,
  `CV(dim)` (dimension argument checked, SQL055), symbolic referencing
  (`measure[pred IS ANY] ORDER BY dim = expr`), and qualified
  `REFERENCE` model diagnostics (measure/dimension checked against the
  reference model's own columns; unknown qualifier is SQL054). Live
  evidence (23ai probes): group functions over cells are rejected by the
  server in every probed form (ORA-00934), so no aggregate grammar is
  needed; `PREVIOUS(...)` misuse is ORA-32618 at execution. Oracle corpus
  now 51 P0 / 170 P1; MSSQL WINDOW limitation above is closed below.
- **MSSQL WINDOW after unaliased/aliased tables (closes the Wave 3 known
  limitation):** `tableReference`'s ungated `aliasOptional` swallowed the
  WINDOW keyword as a bare alias; it is now gated like `tableSource`'s
  alias. Regression cases in `mssqlParser.test.ts`; the previously
  dropped corpus case is restored live (`p1-window-named`, recorded form
  uses `WINDOW w AS (ORDER BY id)` — SQL Server rejects a named window
  without ORDER BY for ROW_NUMBER, Msg 5366). MSSQL corpus now
  57 P0 / 113 P1.
- **Oracle parser perf re-baselined:** cold construction 1297 ms
  (Jest in-process, first of 3 consecutive samples, 2026-12-14) after the
  MODEL grammar extensions; recorded in `quality/dialectParserPerf.json`.
  The dedicated `< 2000 ms` budget test passes solo. The margin was
  recovered by factoring the MODEL RHS operand decisions into one
  `oracleModelOperand` rule (measured ~150 ms of self-analysis for the
  inlined version) and using `unaryExpression` for column-list entries.
- **Pages workflow split:** build and deploy are separate jobs in
  `pages.yml`; a failed deploy retry no longer re-uploads the
  `github-pages` artifact (which previously failed every retry with
  "Multiple artifacts named github-pages").
- **Designer/docs consistency test (TQ09):** `authoringParity.test.ts`
  now asserts the documentation matrix lists every supported dialect and
  that dialects with `supported` table-designer manifests claim a
  DDL/designer surface in their matrix row.

## Supported dialect hardening - 2026-12-15

Focused hardening wave for the promoted dialects (PostgreSQL, Oracle, Db2,
MySQL, MSSQL); Snowflake/Vertica/ClickHouse were intentionally not touched.

- **Negative parser/live corpus wave:** 240 new live-verified negative cases
  (`wave3-negatives-live.jsonl` per dialect: PostgreSQL 50, MySQL 50, MSSQL
  48, Oracle 50, Db2 42), covering query and fixture-backed DML/DDL syntax
  errors through the production parser and live connection. Every retained
  case has `expect.valid=false`, a live `syntax-error` outcome with the
  dialect error codes, and LF-normalized evidence reports
  (`reports/live-matrix/*-wave3-*-2026-12-15.json`). Candidates were dropped
  when the server accepted the SQL or returned non-syntax/semantic errors
  (`mysql` arbitrary table-option tail, `mssql` CASE misuse and duplicate
  fixture table, `db2` incomplete trailing clauses/incomplete WHERE
  predicates/`DELETE ... WHERE`, PostgreSQL `WHERE EXISTS` semantic error).
  Full conformance: **3609 cases PASS** (P0 1080, P1 2210, P2 314; one
  pre-existing P1 needs-verification and four not-applicable), baseline
  refreshed in `quality/sqlConformanceBaseline.json`.
- **Parser gaps closed:** Oracle `LATERAL` derived tables and `CROSS APPLY` /
  `OUTER APPLY` (`oracleApplyClause` + `tableReference` override); Db2
  `LATERAL` / `CROSS JOIN LATERAL` derived tables. Live-verified on Oracle
  23ai and Db2 11.5.8, with parser regression cases in
  `src/__tests__/sqlParser/oracleParser.test.ts` and `db2Parser.test.ts`.
- **TQ09 authoring matrix completion:** `completionEngine.test.ts` now covers
  per-dialect `schema.partial` completion, CTE qualified dot/partial columns,
  subquery alias non-leak, quoted qualifiers (`"o"`, `` `o` ``, `[o]`), and
  LATERAL/APPLY derived-table columns; `dialectSchemaDiagnosticsParity.test.ts`
  asserts identical SQL003/SQL004 diagnostics through both
  `MetadataCacheSchemaProvider` and `LspSchemaProvider` for all five
  dialects; `supportedDialectAuthoringMatrix.test.ts` audits signature
  metadata and formatter idempotence/parse preservation; signature-help
  resolution per dialect is covered in `signatureHelpProvider.test.ts`.
- **Quality rules and authoring profiles:** added `mssqlAuthoring.test.ts`
  covering MSS001-MSS008 and strict `SqlQualityEngine` wiring, extended
  Db2 rule edge coverage in `db2QualityRules.test.ts`, and set the missing
  `databaseKind: 'mssql'` on the MSSQL validation profile.
