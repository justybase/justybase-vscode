# AGENTS.md

This file provides guidance to agents when working with code in this repository.

## Project Overview

Monorepo for the JustyBase SQL Editor: a VS Code extension for IBM Netezza / PureData System for Analytics and optional database companion extensions. Database support includes Netezza, SQLite, Db2, Oracle, PostgreSQL, Snowflake, MSSQL, MySQL, ClickHouse, DuckDB/File SQL, Microsoft Access, and Vertica.

**External dependencies:**

- `@justybase/netezza-driver` (published npm package)
- `@justybase/db2` (published npm package, bundled by the Db2 companion extension)
- `@justybase/spreadsheet-tasks` (published npm package)

## Repository Layout

- `src/` — core VS Code extension, Netezza SQL/LSP implementation, metadata cache, MCP server, providers, and services.
- `media/` — VS Code webviews and React-based panels. These are bundled by the root esbuild configuration.
- `dialects/` — TextMate grammars and snippets for the supported SQL dialects.
- `extensions/*/` — optional VS Code companion extensions. Each extension depends on the core extension and is built/package separately.
- `packages/contracts/` — shared public TypeScript contracts used by the desktop extension and companion extensions.
- `packages/sql-core/` — VS Code-free SQL/LSP surface used by desktop and platform-neutral consumers. Do not introduce a `vscode` import here.
- `packages/database-runtime/` — shared database execution/runtime helpers used by desktop and applicable companion adapters.
- `packages/sqlite-runtime/` — instance-owned SQLite execution, metadata, cancellation, and cleanup; product adapters authorize paths.
- `packages/duckdb-runtime/` — structural DuckDB session/runtime used by DuckDB/File SQL adapters.
- `packages/netezza-runtime/` — Netezza driver boundary and instance-scoped runtime used by desktop and MCP.
- `packages/access-file/` — standalone MDB/ACCDB reader and Access file-session package.
- `Benchmark/` — local performance suites; generated result files are ignored.
- `test-harness/` — Playwright and browser harnesses for VS Code webviews.

The root `package.json` uses npm workspaces for `packages/*`. The desktop build graph builds the shared packages needed by the VS Code extension; `@justybase/access-file` has its own build script. Use the root scripts rather than committing generated `dist/` output. The repository has no standalone Web Editor or web API; references to webviews below mean UI panels hosted inside VS Code.

### Quality and Documentation Sources of Truth

- `docs/TESTING_STRATEGY.md` is the canonical policy for test-layer selection, risk tiers, stateful UI contracts, live-test hygiene, coverage, teardown, and flake handling.
- `docs/PROJECT_QUALITY_ROADMAP.md` is the canonical cross-project quality backlog and contains the latest audited baselines and acceptance criteria. Do not copy volatile counts or roadmap status into this file.
- `docs/guide/reference/database-support.md` is the user-facing database capability matrix; update it when support status or limitations change.
- `docs/ARCHITECTURE.md` and subsystem contract/runbook documents describe current boundaries. Keep this file focused on operational rules for agents and update it when commands, layout, or required gates change.

### Toolchain and Local Setup

- Node.js `>=22.12.0` and npm are required by the root and workspace package manifests. GitHub Actions workflows and the local Docker runner use Node 24.
- The desktop extension targets VS Code `^1.109.0` (required by `contributes.chatSkills` and `contributes.chatPromptFiles`).
- Run `npm install` from the repository root so workspace links and shared tooling resolve consistently.
- Optional extensions may require additional native/runtime dependencies; follow the README and verification script for the extension being changed.

## Build, Lint, Test Commands

### Build

```bash
npm run build              # Desktop extension, webviews, LSP, workers, and MCP bundles
npm run build:dev          # Same as build; retained for development workflows
npm run build:watch        # Watch all root esbuild entry points
npm run build:minified     # Opt-in minified desktop bundles
npm run build:sqlite-runtime # contracts -> shared SQLite Node runtime
npm run build:duckdb-runtime  # contracts -> shared DuckDB Node runtime
npm run build:netezza-runtime # contracts -> Netezza driver boundary/runtime
npm run clean              # Remove root dist/
```

The root build emits `dist/extension.js`, `dist/media/*`, `dist/server/main.js`, `dist/metadataDiskCompress.worker.js`, and `dist/mcp/mcpServer.js`. It also rebuilds the TanStack table/virtual webview globals in `media/`.

### Lint and Type Check

```bash
npm run lint               # ESLint check
npm run lint:extended      # Report lint baseline across media/packages/extensions
npm run lint:fix           # ESLint with auto-fix
npm run check-types        # TypeScript type check (no emit)
npm run check:architecture # Enforce current shared-package import boundaries
```

`lint:extended` currently reports an accepted warning baseline; do not introduce new warnings. The ratchet and cleanup targets are tracked in `docs/PROJECT_QUALITY_ROADMAP.md`.

### Test Commands

```bash
npm run test                                            # Root unit tests under src/__tests__
npm run test:fast                                       # Faster root Jest config
npm run test:serial                                     # Root tests with one worker
npm run test:validate                                   # Root validation Jest config
npm run test:parser                                     # Parser/linter/completion-focused tests
npm run test -- --testPathPatterns="sqlParser.test.ts" # Single test file
npm run test -- --testNamePattern="ConnectionManager"  # Tests by name pattern
npx jest src/__tests__/sqlParser/sqlParser.test.ts --runInBand  # Direct Jest
npm run test:watch                                      # Watch mode
npm run test:completion-parity                          # Completion parity tests
npm run test:quickfix-regression                        # Quickfix regression tests
npm run test:sqlite-runtime                             # Shared SQLite runtime unit/lifecycle tests
npm run test:duckdb-runtime                             # Shared DuckDB runtime unit/lifecycle tests
npm run test:netezza-runtime                            # Shared Netezza runtime unit/lifecycle tests
npm run test:coverage:ui                                # Shared UI package and VS Code webview coverage
npm run test:quality-tools                              # Quality and architecture tool tests
npm run test:extension-host                             # Production Extension Host result-panel gate
npm run test:playwright                                 # Browser/webview harness
```

Root Jest uses up to 50% of available workers by default; use `test:serial` or `--runInBand` for low-memory/parser work. Live database suites are excluded from the default root test command by `scripts/jestLiveDbIgnorePatterns.cjs`.

### Benchmark Commands (local performance baselines)

```bash
npm run benchmark:lsp                                   # LSP completion/hover/inlay/diagnostics
npm run benchmark:parser                                # Production-like parser/validator (compiled dist)
npm run benchmark:lsp-pipeline                          # Full LSP diagnostics handler (cold + warm)
npm run benchmark                                       # All benchmarks (suggest + lsp + parser + lsp-pipeline + result-panel)
LSP_BENCHMARK_ENFORCE=1 npm run benchmark:lsp           # Fail when latency budgets are exceeded
PARSER_PERFORMANCE_ENFORCE=1 npm run benchmark:parser   # Fail when the 10k-line median exceeds budget
LSP_PIPELINE_ENFORCE=1 npm run benchmark:lsp-pipeline   # Fail when 10k cold/warm medians exceed budget
```

Results are written locally to `Benchmark/lspFeature.results.md`, `Benchmark/parserPerformance.results.md`, `Benchmark/lspPipeline.results.md`, and `Benchmark/results.md` (gitignored — never commit benchmark timing artifacts).

### Integration and Optional Extension Checks

```bash
npm run test:metadata-cache:integration  # Local disk-restart/cache contract test
# Live NZPLSQL grammar matrix (requires NZ_DEV_* + NZ_DEV_ALLOW_FIXTURE_DDL=1):
# NZ_DEV_PASSWORD=... NZ_DEV_ALLOW_FIXTURE_DDL=1 npx jest --config jest.live.config.js --runInBand \
#   src/__tests__/integration/nzplsqlProcedureMatrix.live.integration.test.ts
npm run test:duckdb:integration
npm run test:file:integration
npm run test:access:integration
npm run test:access:read-parity # Jackcess read parity for every Access fixture (JDK 11+)
npm run test:access:csharp-ddl  # generated DDL replay with the C# UCanAccess port (.NET 10+)
ACCESS_COM_VALIDATE=1 npm run test:access:com  # DAO metadata/writes/properties (Windows + Access)
ACCESS_COM_VALIDATE=1 npm run test:access:sql  # DAO query-semantics parity (Windows + Access)
npm run test:db2:integration
npm run test:oracle:integration
npm run test:mssql:integration
npm run test:mysql:integration
npm run test:clickhouse:integration
npm run test:postgres:integration
npm run test:vertica:integration
npm run test:snowflake:integration
npm run test:netezza:integration

npm run verify:access
npm run verify:db2
npm run verify:duckdb
npm run verify:oracle
npm run verify:postgresql
npm run verify:vertica
npm run verify:snowflake
npm run verify:mssql
npm run verify:mysql
npm run verify:clickhouse
```

The database-backed suites require the corresponding environment variables and/or a running database. Do not add credentials to the repository. Optional extension tasks are dispatched through `scripts/run-optional-extension-task.js`.

### Parser Performance Guardrails

Parser construction (`createSqlParserInstance`, including Chevrotain self-analysis) is a
critical latency path. Keep cold construction below the hard `< 2000 ms` budget:

- MSSQL: `< 2000 ms` (`src/__tests__/sqlParser/mssqlParserPerf.test.ts`)
- Oracle: `< 2000 ms` (`src/__tests__/sqlParser/oracleParserPerf.test.ts`)

When changing a dialect parser:

- add a focused syntax regression test for every newly accepted keyword or block form;
- run the dialect construction-performance test and inspect
  `JUSTYBASE_PARSER_PERF=1` output when the budget changes;
- do not add the same token type to both `commandTailToken` and a dialect token list;
  Chevrotain will report ambiguous alternatives and self-analysis can become very slow;
- keep thin `BEGIN … END` rules acyclic and use the smallest dialect-specific keyword
  list needed by the block grammar. Do not replace them with broad recursive token ORs.

Parser-focused validation:

```bash
NODE_ENV=test npx jest src/__tests__/sqlParser --runInBand --no-cache
npm run check-types && npm run lint && npm run build
```

### Full Validation (before commits)

```bash
npm run verify:pr
npm run lint:extended && npm run docs:check && npm run version:check
```

`verify:pr` covers architecture boundaries, root and shared-package type checks, blocking and extended lint, quality-tool tests, shared-package tests, coverage gates, and the desktop build. It does not replace scope-specific browser/webview, Extension Host, companion, live-database, packaging, or benchmark gates; run the nearest applicable command for changed high-risk behavior. `check-types` includes VS Code webview media TypeScript (`tsconfig.media.json` with `strictNullChecks` and `noImplicitAny`). New code under `media/` must pass `npm run check-types:media` (alias: `check-types:media:strict`).

### Result Panel webview layout

The VS Code Result Panel is shared-only. `media/sharedResultPanel.ts` mounts the React surface in `media/resultPanel/sharedView.tsx`; the legacy DOM renderer, its `grid/` and `selection/` modules, and the `justybase.ui.mode` setting were removed.

| Area | Path | Role |
|------|------|------|
| Shared entry | `media/sharedResultPanel.ts` | Webview bootstrap; mounts the shared panel |
| Shared panel | `media/resultPanel/sharedView.tsx` | Host protocol, tabs, toolbar, grid and layout orchestration |
| Shared adapters | `media/resultPanel/shared*.ts(x)` | Analytical, range charts, clipboard |
| Explore | `media/resultPanel/explore/*` | DOM feature module hosted by React |
| Shared packages | `packages/ui-core`, `packages/ui-react` | State, grid, charts, dialogs, row view |

`media/resultPanel.css` was removed with the legacy renderer. Every webview now ships its own stylesheet; the Result Panel loads `dist/media/sharedResultGrid.css` and `dist/media/sharedResultPanel.js`.

### Optional Database Extensions

```bash
npm run verify:access       # Microsoft Access
npm run verify:db2          # Db2
npm run verify:duckdb       # DuckDB + Files
npm run verify:oracle       # Oracle
npm run verify:postgresql   # PostgreSQL
npm run verify:snowflake    # Snowflake
npm run verify:mssql        # Microsoft SQL Server
npm run verify:mysql        # MySQL
npm run verify:clickhouse   # ClickHouse
npm run verify:vertica      # Vertica
```

### Packaging

```bash
npm run vscode:prepublish  # Clean, build, and generate third-party notices
npm run package            # Build VSIX
npm run package:pre        # Build + package
npm run package:access     # Package one optional extension
npm run package:db2        # Package the portable Db2 VSIX
npm run package:clickhouse # Package ClickHouse
```

Optional extensions expose corresponding `package:<dialect>` and `package:<dialect>:full` scripts. Use `npm run version:check` / `version:set` / `version:bump` for repository version synchronization; never use `npm version`.

## Architecture

### Build System

- Extension uses **esbuild** for bundling (not tsc) - output goes to `dist/`
- Root bundles include `dist/extension.js`, `dist/media/*`, `dist/server/main.js`, `dist/metadataDiskCompress.worker.js`, and `dist/mcp/mcpServer.js`.
- Workspace packages use TypeScript builds into their own `dist/` directories; the desktop extension and webviews are bundled with esbuild.
- Root TypeScript `out/` is not used for desktop runtime.

### Shared Workspace Boundaries

- `@justybase/contracts` is the additive contract boundary. Keep new request/response fields compatible with the desktop extension and companion extensions.
- `@justybase/sql-core` must remain independent of VS Code. Importing `vscode` or desktop-only providers here breaks platform-neutral consumers.
- `@justybase/database-runtime` owns reusable execution and read-only safety helpers. Keep execution logic here when it is shared and not platform-specific.
- `@justybase/sqlite-runtime` owns SQLite sessions and Node I/O. Pass only product-authorized absolute paths or `:memory:`; sandbox and user authorization remain in the product adapter.
- `@justybase/duckdb-runtime` owns DuckDB sessions, module resolution, catalog serialization, bounded reads, cancellation, and instance ownership. File SQL conversion/view setup stays in the companion adapter.
- `@justybase/netezza-runtime` is the sole production owner of the Netezza driver import. Product adapters pass resolved credentials/targets; do not import the driver directly from desktop dialects, MCP, companion extensions, or compatibility helpers.
- `src/mcp/` contains the bundled Netezza MCP server. The server tool set and access tiers come from `src/core/assistant/toolCatalog.ts` and `toolPolicy.ts`; `justybase.ai.tools` (Settings → AI Tools) controls each surface. Read-only remains the default for stdio and HTTP. HTTP write mode additionally requires a per-run bearer token and the selected connection in `writableConnections`; never remove those two gates.
- Assistant tools share `src/core/assistant/executionService.ts` and `sqlAccess.ts`. Keep both free of `vscode` imports: the MCP bundle runs in a standalone Node process.

### Critical Patterns

- **ConnectionManager**: Stores credentials in VS Code secrets API (service: 'netezza-vscode-connections')
- **StreamingManager**: Singleton in `src/core/queryCancellation.ts` handles all query execution/cancellation
- **Logger**: Singleton - initialize once with `Logger.initialize()` during activation
- **URI normalization**: Use `normalizeUriKey` from `src/core/queryRunnerUtils.ts` for Windows compatibility
- **Thenable API**: VS Code's `Thenable` doesn't have `.catch()` - use `.then(undefined, handler)`
- **Metadata disk storage**: Disk serialization/compression lives under `src/metadata/diskStorage/`; compression runs in `metadataDiskCompress.worker.ts` and is bundled separately.

### Activation Flow

- `src/extension.ts` is the composition root
- Deferred features are scheduled by `src/activation/DeferredFeatureScheduler.ts` after activation
- Deferred init is skipped when `NODE_ENV=test`

### Dialect Registry

- `src/core/connectionFactory.ts` is the shared access point for connections
- Database-specific behavior uses `DatabaseDialect` contracts in `src/contracts/database/*`
- Do NOT add Netezza-only assumptions in shared providers

### Metadata and SQL Features

- `src/metadataCache.ts` is the shared metadata cache
- Parser scope helpers in `src/providers/parsers/parserSqlContext.ts` reused across features
- SQL validation uses Chevrotain lexer/parser in `src/dialects/netezza/sql/`

### SQL Parsing, Validation, and LSP (end-to-end)

**Layers (bottom to top):**

1. **TextMate** — `dialects/netezza/syntaxes/netezza.tmLanguage.json` (baseline highlighting; semantic tokens override where emitted)
2. **Chevrotain** — `src/dialects/netezza/sql/lexer.ts`, `src/sqlParser/BaseSqlParser.ts`, `src/dialects/netezza/sql/parser.ts`, `src/sqlParser/parsingRuntime.ts`
3. **Semantic** — `parserSqlContext.ts` (alias/CTE scope), `identifierRoleCollector.ts` (CST role map), `semanticTokensProvider.ts`

**Key files:**

| Area | Files |
|------|-------|
| Lexer / parser | `lexer.ts`, `parser.ts`, `BaseSqlParser.ts`, `parsingRuntime.ts` |
| Validator | `src/sqlParser/validator.ts`, `packages/sql-core/src/validation/visitor/sqlVisitorCore.ts` (the only CST visitor; `src/sqlParser/visitor/sqlVisitor.ts` is the desktop dialect-hook subclass) |
| Type comparison | `packages/sql-core/src/validation/visitor/typeComparisonUtils.ts` (SQL025/SQL026) |
| Completion | `src/server/completionEngine.ts`, `completionContextExtractor.ts`, `completionQualifierResolver.ts` |
| Linter / Problems | `src/providers/sqlLinterProvider.ts`, `src/providers/sqlQualityEngine.ts` |
| LSP diagnostics | `src/server/main.ts`, `src/server/lspSchemaProvider.ts`, `src/server/metadataBridge.ts` |
| Schema for validation | `src/sqlParser/metadataCacheAdapter.ts`, `src/sqlParser/schemaProvider.ts` |

**Two validation paths (both must preserve column `dataType`):**

- **Extension host linter** — `getInitializedSqlValidator()` → `MetadataCacheSchemaProvider` (reads `metadataCache`; maps `FORMAT_TYPE` → `ColumnInfo.dataType`)
- **LSP server** — `LspSchemaProvider` (reads `metadataBridge` cache; maps `MetadataColumnItem.type` → `ColumnInfo.dataType`)

Type-aware warnings **require** metadata with types. Without connection/cache, SQL003/004/007 still work; SQL025/SQL026 do not.

### NZPLSQL (Chevrotain-first)

**Layers:**

1. **Chevrotain** — `parser.ts` (`procedureStatement`, `createProcedureStatement`, string-body `StringLiteral`) + `sqlVisitor.ts` (`inProcedureContext`, `ProcedureScopeBuilder`)
2. **CST procedure semantics** — `src/sqlParser/procedure/procedureScopeBuilder.ts` emits **SQL037, SQL039–SQL040** (SELECT without INTO, unused variables, unassigned OUT/INOUT); **SQL038** (missing RETURN) is Oracle-only — Netezza allows `RETURNS` without `RETURN` (live-verified: `CALL` succeeds, result `NULL`)
3. **String-body** — `procedureStringBody.ts` re-parses `AS '…'` bodies with offset mapping
4. **Regex NZP** — `procedureRules.ts` calls `shouldUseProcedureRegexFallback()` from `procedureAnalysis.ts`; migrated rules (NZP004/005/006/008/011/013/017/022) run only when parse fails; NZP024 is retired (no-op — Netezza allows `RETURNS` without `RETURN`)

**Note:** SQL030 is reserved for grouped-query ORDER BY warnings; procedure codes use SQL037+.

**Structural NZP fallback invariants:** NZP004/005/006/017 only run when the parser reports actionable errors. Their scanner treats every `CASE … END` expression as a CASE closer (Netezza has no `CASE` *statement*), masks strings/comments, matches `END IF`/`END LOOP`/`END CASE`/`END_PROC` as single tokens, and resets CASE depth per statement. Do not reintroduce next-token allowlists for a bare `END` (`END + 1`, `END::INT`, `END WHERE`, `END IS NULL` are valid). An explicit "Validate SQL" result is retained for the same document version so the automatic large-script pass cannot delete it.

**Live-verified grammar (Netezza 11.2.2.1).** The NZPLSQL body is compiled lazily at first `CALL`, not at `CREATE`. `src/__tests__/sqlParser/procedure/procedureMatrixCases.ts` is the shared, live-proven case corpus (each row was executed live and, for negative rows, confirmed rejected). `procedureMatrix.test.ts` locks parser verdicts; `nzplsqlProcedureMatrix.live.integration.test.ts` re-verifies against a running database (opt-in, requires `NZ_DEV_*` + `NZ_DEV_ALLOW_FIXTURE_DDL=1`). Proven constraints to preserve:

- Header: `AS` only (`IS` rejected); `RETURNS` + `LANGUAGE NZPLSQL` required; body must be `BEGIN_PROC..END_PROC` or a quoted string.
- Arguments are **input types only** (`INT`, `(IN INT)`, `VARARGS`); named parameters and `OUT`/`INOUT` are rejected. Name arguments with `ALIAS FOR $n` in `DECLARE`. Wrong arity or an incompatible literal fails at runtime, not at `CREATE`.
- `DECLARE` supports `ALIAS FOR $n`, `CONSTANT`, `NOT NULL`, `:=`/`DEFAULT`, `VARRAY(n) OF`, `RECORD`, `%TYPE`, `%ROWTYPE`, nested sub-blocks (inner `DECLARE` shadows the outer variable). Reassigning a `CONSTANT` or assigning `NULL` to a `NOT NULL` variable fails at runtime.
- Cursor-style `FOR r IN SELECT|EXECUTE … LOOP` requires `r` to be declared `RECORD`. **Explicit cursors are not supported** (`DECLARE c CURSOR FOR …`, `OPEN`/`FETCH`/`CLOSE` are rejected).
- `COMMIT` and `ROLLBACK` inside the body are accepted by a singleton `CALL`.
- `RETURNS REFTABLE(t)` returns a result set via `CALL`; populate it with dynamic SQL against the special `REFTABLENAME` variable (`EXECUTE IMMEDIATE 'INSERT INTO ' || REFTABLENAME || …`), then `RETURN REFTABLE`.
- Exception handlers: only `WHEN OTHERS` and `WHEN TRANSACTION_ABORTED` (`SQLSTATE`/named exceptions rejected). `SQLERRM` is available inside a handler; `SQLSTATE` is not.
- `RAISE` severities: `DEBUG`, `NOTICE`, `EXCEPTION` only; a message string is required; trailing arguments must be variables/record fields (expressions, function calls and literals are rejected).
- Unsupported: `PERFORM`, `EXECUTE IMMEDIATE … USING`, `EXECUTE IMMEDIATE … INTO`, `INSERT … RETURNING … INTO`, `CASE`, `CONTINUE`, `GOTO`, `GET DIAGNOSTICS` (read `ROW_COUNT`), argument `DEFAULT`, bare `NULL;`, `$$` bodies. `ELSEIF` is accepted as an `ELSIF` synonym; `ELSE IF` is a valid nested IF.
- A plain `EXIT` inside a nested `BEGIN … END` leaves only that block, not the loop; use `EXIT label`. A sub-SELECT in `FROM` needs an alias (fails only at `CALL`). `hash`/`hash4`/`hash8` belong to the optional SQL Extensions Toolkit.
- Product NZPLSQL (snippets, procedure wizard templates, Copilot reference) is checked by `nzplsqlArtifacts.test.ts` and, live, by `nzplsqlArtifacts.live.integration.test.ts` (CREATE + CALL of every artifact).
- Known parser limitation: qualified function/procedure calls in a `SELECT` list (`SCHEMA.PROC()`) are not parsed by the shared expression grammar; reference the routine unqualified or use `CALL`.

When changing this grammar, update all of: `packages/sql-core/src/netezza/lexer.ts`, `.../parser.ts`, `packages/sql-core/src/validation/visitor/*`, `packages/sql-core/src/validation/procedureScopeBuilder.ts`, `src/dialects/netezza/sql/keywords.ts`, `dialects/netezza/syntaxes/netezza.tmLanguage.json`, and the live matrix corpus.

### Netezza Parser: Keywords as Identifiers

`NetezzaSqlParser` overrides shared ANSI-safe rules via `OVERRIDE_RULE`:

- **`identifier`** — broad keyword allowance (object names)
- **`alias` / `columnReference`** — narrow subset via shared rule **`netezzaRelaxedName`** (`getNetezzaRelaxedNameTokens()`)

**Important:** `columnReference` qualified names use `SUBRULE(netezzaRelaxedName)` — do **not** duplicate `CONSUME` for the same token in one rule (Chevrotain rejects duplicate `CONSUME`). Reuse `netezzaRelaxedName` for OR/OR1/OR2 positions.

When reading tokens from `columnReference` CST nodes, use **recursive** collection (walk nested `netezzaRelaxedName` children), not only direct `Identifier` children. Same pattern in:

- `identifierRoleCollector.ts` — `collectOrderedReferenceTokens`
- `parserSqlContext.ts` — `extractColumnFromExpression`, CTAS column inference
- `sqlVisitor.ts` / `symbols.ts` — `getOrderedReferenceTokens`

### Semantic Coloring (`identifierRoleCollector`)

- Strict parse required (`actionableParserErrors.length === 0`); parse failure → empty role map
- **Single parse:** `collectIdentifierOccurrences` uses `parseSemanticScopeWithParser().cst` (no second `parseCst`)
- DDL handlers: `dropStatement` → `visitChildren` + `dropTarget` → `qualifiedName`; `alterTableStatement`, `callStatement`, `createSequenceStatement` → `visitQualifiedTableDdl`
- `mergeStatement` override in Netezza parser exposes `tableName` for coloring

Tests: `identifierRoleCollector.test.ts`, `semanticTokensProvider.test.ts`

### Completion: Qualifier Paths

`extractQualifierColumnContext()` in `completionContextExtractor.ts` handles:

- `alias.` (trailing dot)
- `alias.partial` (e.g. `X.DATE_` — columns only, **no** functions/keywords)

When qualifier path is active, `completionQualifierResolver` returns filtered column items; do not fall through to `getSemanticScopeCompletions` (which mixes all aliases + functions).

Tests: `completionEngine.test.ts` (`X.|`, `X.ACC|` partial prefix)

### Type-Aware Comparison Warnings (SQL025 / SQL026)

Implemented in `sqlVisitor.validateComparisonExpressionTypes()` for `column = literal` (and ordered operators).

| Code | Condition | Severity |
|------|-----------|----------|
| **SQL025** | numeric column ↔ string literal, or text column ↔ numeric with `=` / `!=` | warning |
| **SQL026** | text column ↔ numeric with ordered operator (`>`, `<`, `>=`, `<=`) | warning |

Classification: `typeComparisonUtils.ts` (`classifyNetezzaDataType`, `classifyLiteralToken`).

**Metadata requirements:** `ColumnInfo.dataType` from `FORMAT_TYPE` (cache) or mock schema `{ name, dataType }`. `resolveColumnDataType` prefers `schemaProvider.getTable()` over in-scope column list.

Tests: `validator.test.ts`, `typeComparisonUtils.test.ts`, `lspSchemaProvider.test.ts`, `metadataCacheAdapter.test.ts`

### TextMate Grammar Notes

- **Comment/string exclusion** — use `injectionSelector` only (`L:source.sql - (string.quoted | comment…)`). Do **not** add per-rule line lookbehinds such as `(?m)(?<!^\s*--[^\n]*)` or variable-length CREATE/TABLE lookbehinds; they are O(n²) on long lines. Guard: `src/__tests__/syntax/tmLanguageLookbehindGuard.test.ts`
- **P16** — `DB.SCHEMA.TABLE` after table-like keywords via **`begin`/`end`** (not a `\s+` lookbehind); `beginCaptures` must preserve the base SQL scope of the consumed keyword — split into a DML rule (`FROM|JOIN|UPDATE` → `keyword.other.DML.sql`, matching microsoft/vscode `sql.tmLanguage.json`) and a DDL rule (`INTO|TABLE|VIEW|DROP|ALTER|TRUNCATE|GROOM` → `keyword.other.sql`); segment 2 uses `constant.other.schema-name.sql`
- **P17b** — `SCHEMA.TABLE` after `FROM`/`JOIN` via **`begin`/`end`** (not a `\s+` lookbehind); `beginCaptures` must preserve the base SQL scope of the consumed keyword (→ `keyword.other.DML.sql`); segment 1 = schema scope
- Lookbehinds, if unavoidable, must use bounded whitespace (`\s{1,16}`), never `\s+` / `\s*`
- Token colors in `package.json` `configurationDefaults` use **`[*Light*]`** and **`[*Dark*]`** theme selectors for both `editor.semanticTokenColorCustomizations` and `editor.tokenColorCustomizations` (do not use Dark+ hex globally)

### Live Netezza (optional)

For ambiguous syntax or implicit-cast behavior, a dev Netezza instance can confirm runtime acceptance vs linter warnings. Do **not** hardcode credentials in the repo; use env vars (`NZ_DEV_PASSWORD`, etc.) as in `linterLiveValidation.test.ts`.

GitHub Actions has no database, so live suites are local-only. Use the fail-loud runner and the full-corpus conformance gate described in `docs/LIVE_TESTING.md`:

```bash
npm run live:doctor
npm run live:run -- --dialect netezza
npm run conformance:full
# Ephemeral Oracle 23ai Free container in WSL2 (loopback only; password via env):
# npm run live:oracle:up   /   live:oracle:status   /   live:oracle:down
```

The runner exits non-zero when an explicitly selected dialect is unconfigured, and a suite that silently skips is reported as `not-executed`. Do not add database-backed gates to `.github/workflows/`.

## Code Style

### ESLint Rules

- `@typescript-eslint/no-explicit-any`: **error** (unusual - most projects use warn)
- `@typescript-eslint/no-unused-vars`: warn with `argsIgnorePattern: '^_'`
- `prefer-const`: warn
- `no-console`: error in specific files (batchQueryExecutor, connectionManager, etc.)

### TypeScript

- **TypeScript 7 compiles and type-checks the repository.** `@typescript/native` in
  the root `package.json` is the pinned `typescript@7.0.2` compiler. Every build and
  type check invokes it explicitly as
  `node ./node_modules/@typescript/native/bin/tsc` (workspaces use
  `node ../../node_modules/@typescript/native/bin/tsc`). Do not rely on `npx tsc` or
  `node_modules/.bin/tsc`: the `typescript` package installed for the tooling API
  owns the same binary name.

  Why two packages: TypeScript 7 has no compiler API yet, and
  `typescript-eslint`, the repository quality scripts
  (`scripts/architecture-check.mjs`, `scripts/quality-gate.mjs`), and the VS Code
  language service still import the TypeScript 6 API. The root `typescript`
  dependency stays on `6.0.x` for that API only; it is not the compiler that gates
  the build.
- Jest transpiles TypeScript with Babel (`scripts/jest-babel-transform.cjs`), not
  with `ts-jest`, so the test runner does not need the TypeScript API either.
  `scripts/jest-erase-type-fields-plugin.cjs` erases `field!: Type` declarations
  (TypeScript erases them for `useDefineForClassFields: false`), and
  `scripts/jest-hoist-plugin.cjs` hoists `jest.mock` calls and the helpers their
  factories close over. Type checking is a separate gate; the Babel transform does
  not type-check.
- The root program runs with `--skipLibCheck` because `@types/jsdom@21.1.7`
  (transitive through `jest-environment-jsdom`) declares `["Infinity"]` and `["NaN"]`
  as `number` properties on a `number`-indexed `Window` interface, which TypeScript 7
  rejects with TS2411. Workspace `check-types` and declaration emit still run
  without that flag.
- `strict: true` with `noUnusedLocals`, `noUnusedParameters`, `noImplicitReturns`
- `moduleResolution: bundler` with `module: commonjs` (root); extensions inherit via `extends` — no deprecated `baseUrl`
- Explicit `types: ["jest", "node"]` in root `tsconfig.json` (TS 6 default is `[]`)
- Target: ES2020
- Path aliases: `@core/*`, `@metadata/*`, `@types/*` (defined in tsconfig.json)

### Imports

- Use path aliases: `import { Foo } from '@core/foo'`
- Group imports: external packages first, then internal modules
- Use `import * as vscode from 'vscode'` for VS Code API

### Naming Conventions

- PascalCase for types, interfaces, classes
- camelCase for functions, variables, methods
- UPPER_SNAKE_CASE for constants
- Prefix unused parameters with underscore: `_context`

### Error Handling

- Use typed errors where possible
- Prefer `Error` objects over string throws
- Log errors with context using Logger

### Comments

- Use JSDoc for public APIs
- Comment complex algorithms and business logic
- Avoid obvious/redundant comments

### Commit Messages

- Use **Conventional Commits** format: `type(scope): description`
- Types: `feat`, `fix`, `refactor`, `docs`, `test`, `chore`, `perf`
- **NEVER** use generic messages like `fix`, `checkpoint`, `WIP`, `tmp`
- Always describe **what** was changed and **why**
- Keep first line under 72 characters
- Examples:
  - ✅ `fix(release): add contracts package to version sync workflow`
  - ✅ `feat(dialect): add MariaDB connection support`
  - ❌ `fix` or `checkpoint` or `tmp changes`

## Testing

### Test Structure

- Root extension tests: `src/__tests__/**/*.test.ts`
- Shared contract tests: `packages/contracts/__tests__/**/*.test.ts`
- Shared package tests: `packages/*/__tests__/**/*.test.*` and package-local test directories
- Browser/webview tests: `test-harness/tests/**/*.spec.ts`
- VS Code mock: `src/__tests__/__mocks__/vscode.ts`
- Root Jest uses `maxWorkers: 50%` by default; use `npm run test:serial` or `--runInBand` to reduce memory usage.
- Timeout: 60s

### Stateful and Asynchronous Behavior

For every persisted or asynchronous UI change, define the state owner and stable identity, preserved transitions, invalidation/migration rules, recovery behavior, and cleanup obligations before choosing tests. Cover the pure state transition first, bundled DOM/component behavior next, and a real browser or Extension Host boundary for high-risk lifecycle behavior. Do not rely on fixed sleeps; wait for observable readiness, layout, persistence, or protocol acknowledgements.

Result-panel changes must exercise state across result/Logs switching, result-set and source switching, hide/reveal, webview revival, refresh/new execution, pin/close index changes, streaming, cancellation, disk-backed data, empty results, and initially zero-sized layouts as applicable. Scroll tests must set and assert both a non-zero vertical anchor and horizontal offset after restoration, using stable result identity and an exact virtualizer anchor when available. The complete required matrix lives in `docs/TESTING_STRATEGY.md`.

### Extension Host result-panel gate

The deterministic result-panel gate runs the real extension in a fresh VS Code
Extension Host profile against a temporary SQLite database. It is a required
pull-request check on Linux and Windows:

```bash
npm run test:extension-host
```

The runner builds the extension, creates real `file:` and `untitled:` SQL
editors, invokes production commands through `vscode.commands.executeCommand`,
and drives filtering, grouping, aggregation, disk-backed queries, source
switching, refresh, pinning, DML, errors, and export through the result-panel
webview protocol. The test-only `justybase.test.extensionHostScenario` command
is registered only when `NODE_ENV=test`; it is not contributed in
`package.json` or available in production. Its bridge is additionally gated by
`JUSTYBASE_RESULT_PANEL_TRACE=1`.

The runner removes the temporary database, editors, connections, profile, and
work directory after a successful run. Set
`JUSTYBASE_EXTENSION_HOST_KEEP_ARTIFACTS=1` to retain diagnostics, or use
`JUSTYBASE_EXTENSION_HOST_REPEAT=20` for repeated source-switch/race coverage.
Reports and traces are sanitized: they contain command names, counters, phases,
and fingerprints only—never passwords, full SQL, or row values.

The desktop Table Designer regression gate runs the production create-table
command inside a real Extension Host and verifies that its webview opens,
the shared DDL implementation preserves SQLite and Netezza output, and
unsupported/read-only capability states remain disabled:

```bash
npm run test:extension-host:designer
```

The same scenario is available for a local development Netezza:

```bash
npm run test:extension-host:netezza
```

This command requires `NZ_DEV_HOST`, `NZ_DEV_PORT`, `NZ_DEV_USER`,
`NZ_DEV_PASSWORD`, and `NZ_DEV_DATABASE`; missing variables are a configuration
error, not a skipped test. It creates a uniquely named fixture table and drops
it in `finally`, without modifying durable user tables. Companion activation,
dialect registration, and declared-command smoke coverage is available through
`npm run test:extension-host:companions`.

The separate authoring Extension Host smoke runs three database-free scenarios
(`editor-lifecycle`, `navigation-refactoring`, and `command-settings`) against
the real SQL editor command registry and extension-host providers:

```bash
npm run test:extension-host:authoring
```

Renderer screenshots are opt-in. They are captured through CDP from the VS
Code Chromium renderer and stored outside source control below
`artifacts/extension-host/screenshots/` (or the directory selected by
`JUSTYBASE_EXTENSION_HOST_ARTIFACT_DIR`):

```bash
npm run test:extension-host:screenshots
npm run test:extension-host:authoring:screenshots
```

Screenshots can contain SQL and result values. Use controlled fixtures and do
not upload Netezza screenshots without reviewing their contents.

The deterministic Playwright complement runs the bundled webview fixture and
asserts rendered row counts/records for global and column filters, grouping,
Logs-before-data delivery, hidden-view initialization, and missing-shell
recovery:

```bash
npx playwright test --config=test-harness/data-grid-visual.playwright.config.ts test-harness/tests/result-panel-parity.spec.ts
```

Run the Extension Host command inside WSL2 for a local WSL check. Remote-WSL is
a separate host placement and must be tested separately after opening the
workspace through VS Code Remote-WSL when that deployment is in scope. CI and
local diagnostics belong in temporary/artifact directories, never in the
repository; do not commit credentials or generated reports.

### Integration Tests

- Database-backed integration tests are excluded from default `npm run test`.
- Run the matching `test:*:integration` script for Netezza, DuckDB, File SQL, Access, Db2, Oracle, MSSQL, MySQL, ClickHouse, PostgreSQL, Vertica, or Snowflake as appropriate.
- `npm run test:metadata-cache:integration` is a local disk-restart/cache contract test and does not require a live database.
- Playwright requires browser dependencies; install them with `npm run test:playwright:install` when needed.

### Parser / Linter Focused Tests

```bash
npm run test -- --testPathPatterns="identifierRoleCollector|semanticTokensProvider|completionEngine|validator.test|typeComparisonUtils|lspSchemaProvider|metadataCacheAdapter"
npm run test:metadata-cache:integration  # disk restart + SchemaProvider column expand (no live DB)
```

Metadata cache contract (layers, disk, views catalog, column load paths): `docs/METADATA_CACHE_CONTRACT.md`

Tests that need the real Chevrotain parser: `jest.unmock('chevrotain')` at top of file (see `identifierRoleCollector.test.ts`, `lspSchemaProvider.test.ts`).

## Key Conventions

### Parser Changes

When modifying SQL syntax, update ALL of:

- `src/dialects/netezza/sql/lexer.ts`
- `src/dialects/netezza/sql/parser.ts`
- `packages/sql-core/src/validation/visitor/sqlVisitorCore.ts` (every grammar rule needs its visitor method here; Chevrotain `validateVisitor()` throws at startup otherwise, and `sharedSqlVisitor.test.ts` catches it first. Do not add rule methods to the desktop subclass `src/sqlParser/visitor/sqlVisitor.ts`.)
- `src/dialects/netezza/sql/builtins.ts`
- `dialects/netezza/syntaxes/netezza.tmLanguage.json`
- `dialects/netezza/snippets/netezza.code-snippets`

If adding keyword tokens usable as column/alias names, extend `getNetezzaRelaxedNameTokens()` and ensure `netezzaRelaxedName` rule stays the single `CONSUME` site per token.

### Validator / Linter Changes

When adding or changing diagnostic codes:

- Implement checks in `sqlVisitor.ts` (CST walk) or `validator.ts` (pre/post-parse)
- Surface through `SqlQualityEngine` (maps `ValidationError` → `LintIssue` with `ruleId` = code)
- Add tests in `src/__tests__/sqlParser/validator.test.ts` and/or `sqlValidator.test.ts`
- If code depends on column types, verify **both** `MetadataCacheSchemaProvider` and `LspSchemaProvider` pass `dataType` through

### SQL Authoring

- Use parser-based logic via `src/providers/parsers/parserSqlContext.ts`
- Do NOT add ad-hoc regex-only completion or scope logic

### Metadata Cache

- Table-like objects (`TABLE`, `VIEW`, `NICKNAME`, `ALIAS`) share cache state
- When refreshing, merge new objects instead of replacing entire cache entry

### Netezza Notation

- `DB..TABLE` notation is first-class - preserve it in all changes
- Support formats: `TABLE`, `SCHEMA.TABLE`, `DB.SCHEMA.TABLE`, `DB..TABLE`

### Version Management

- **NEVER use `npm version` locally** - versions managed by GitHub Actions
- Use `node scripts/version-sync.js check` for version sync

## Copilot Integration

- Features are wired from `src/activation/copilotRegistration.ts`.
- Keep tool names, tags, and input keys aligned across `package.json` (`contributes.languageModelTools`), `src/services/copilotTools/*`, `src/contracts/copilotTools/contracts.ts`, and `src/services/copilotTools/aiToolPolicy.ts`.
- Agent workflows live in `skills/*/SKILL.md` (`contributes.chatSkills`) and explicit slash prompts in `prompts/*.prompt.md` (`contributes.chatPromptFiles`). These contribution points require VS Code `^1.109.0`.
- `justybase.copilot.enabled` gates language-model tool registration; the MCP server is gated separately by `justybase.mcp.enabled`.
- Do not add new prompt-orchestration commands that call `vscode.lm` directly; prefer tools and skills so the Copilot agent owns orchestration.

## Release Process

See `docs/RELEASE_PROCESS.md`. GitHub → Actions → Release → Run workflow.
