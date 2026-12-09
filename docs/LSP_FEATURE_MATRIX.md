# SQL LSP Feature Matrix

For an editor-facing status board with the current Phase 2 completion baseline, see `docs/EDITOR_CAPABILITY_MATRIX.md`.

## Current Surface

| Feature | Transport | Primary Files | Status | Quality | Notes |
| --- | --- | --- | --- | --- | --- |
| Diagnostics (SQL/PAR) | LSP | `src/server/main.ts`, `src/sqlParser/validator.ts` | Working | Native | Parser diagnostics publish from the language server only when the client is running. |
| Diagnostics (NZ/NZP) | Extension host | `src/providers/sqlLinterProvider.ts`, `src/providers/sqlQualityEngine.ts` | Working | Native | Extension linter runs quality rules only when LSP is active; full parser+quality fallback when LSP is off. |
| Completion | LSP | `src/server/main.ts`, `src/server/completionEngine.ts` | Working | Parser + metadata + heuristic | Parser-based scopes, alias/CTE/local definitions, dialect paths and snippets; cache-backed exact/configured JOIN relationships rank before optional key/name heuristics; fuzzy identifier matching. |
| NZPLSQL completion | LSP | `src/server/completionProcedureResolver.ts` | Working | Token scan of the procedure + live-verified matrix | Netezza procedures: RETURNS types and header clauses, DECLARE types/modifiers, block closers for the innermost IF/LOOP/BEGIN, procedural statements, RAISE levels, `WHEN OTHERS`/`TRANSACTION_ABORTED` handlers, EXIT labels, variables and `FOUND`/`ROW_COUNT` in conditions, variables only as RAISE arguments. Every suggestion names its live-verified matrix case (`provenBy`); SQL clauses inside the body keep SQL completion. |
| JOIN ghost text | LSP request + host inline provider | `src/server/joinGhostSuggestion.ts`, `src/providers/joinGhostTextProvider.ts` | Working | Completion list + calibrated gate | Confident JOIN targets (explicit user decisions only) and unambiguous ON conditions as inline suggestions (`justybase.sql.joinGhostText`); GROUP BY list ghost (`justybase.sql.groupByGhostText`); shown/accepted counters in the JOIN knowledge status. |
| Hover | LSP | `src/server/main.ts`, `src/providers/parserHoverProvider.ts` | Working | Native | Production hover now routes through the language server; the extension-host provider remains test-only as a local fallback. |
| Go to Definition | LSP | `src/server/main.ts` | Working | Native | Symbol resolution uses parser-backed rename-symbol logic. |
| References | LSP | `src/server/main.ts`, `src/sqlParser/symbols.ts` | Working | Native | Parser-backed symbol collection. Extension-host fallback for test mode only. |
| Rename | LSP | `src/server/main.ts`, `src/sqlParser/symbols.ts` | Working | Native | Quote-aware rename via `formatSqlRenameReplacement`. Extension-host fallback for test mode only. |
| Inlay Hints | LSP | `src/server/inlayHintEngine.ts`, `src/server/main.ts` | Working | Native | Inline column-type hints in the language server. |
| Code Actions (linter) | LSP + Extension host | `src/server/handlers/signatureAndCodeActionHandlers.ts`, `src/providers/linterCodeActions.ts` | Working | Native | LSP serves SQL/PAR quick fixes; NZ/NZP codes remain on the extension host. |
| Code Actions (refactors) | Extension host | `src/activation/deferredFeatureRegistration.ts`, `src/providers/sqlRefactorCodeActions.ts` | Working, not migrated | Native | Parser-based; transport migration is orchestration work. |
| Signature Help | LSP | `src/server/handlers/signatureAndCodeActionHandlers.ts`, `src/server/main.ts` | Working | Native | Production signature help routes through the language server with request budgets. Extension-host provider remains test-mode fallback only. |
| Document Symbols | Extension host | `src/activation/sqlLanguageRegistration.ts`, `src/providers/documentSymbolProvider.ts` | Working, not migrated | Native | Candidate for LSP migration if outline latency becomes visible. |
| Folding Ranges | Extension host | `src/activation/sqlLanguageRegistration.ts`, `src/providers/foldingProvider.ts` | Working, not migrated | Native | Low urgency. |
| CodeLens | Extension host | `src/activation/sqlLanguageRegistration.ts`, `src/providers/sqlCodeLensProvider.ts` | Working, not migrated | Native | Depends on connection context. |
| Semantic Tokens | Extension host | `src/activation/sqlLanguageRegistration.ts`, `src/providers/semanticTokensProvider.ts` | Working | Native | Parser-backed roles via `identifierRoleCollector`; not routed through LSP. |
| Formatting | Extension host | `src/providers/sqlFormattingProvider.ts`, `src/activation/sqlLanguageRegistration.ts` | Working | Hybrid | Document/range formatting via `formatSql()` and dialect formatter profiles. |

### Quality Legend

| Quality | Description |
| --- | --- |
| **Native** | Backed by parser or metadata with deterministic results |
| **Fallback** | Working but uses secondary transport or heuristic approach |
| **Heuristic** | Relies on insertion order, regex, or best-effort matching |

## Diagnostics Split

| Source | Collection / transport | Codes | When active |
| --- | --- | --- | --- |
| LSP (`publishDiagnostics`) | VS Code Problems (server) | SQL*, PAR*, LEX* | `isSqlLanguageClientRunning()` after `client.start()` |
| Extension linter (`netezza-sql-linter`) | VS Code Problems (`source: Netezza Quality`) | NZ*, NZP* | Always (quality-only when LSP is running) |
| Extension linter fallback | VS Code Problems | SQL*, PAR*, NZ*, NZP* | LSP client not running (tests, degraded mode) |

When LSP is active, expect **two Problems sources** on SQL/PAR files:

1. **Parser diagnostics** from the language server (`SQL*`, `PAR*`, `LEX*`) — schema via `LspSchemaProvider` / `metadataBridge`.
2. **Quality rules** from the extension host (`NZ*`, `NZP*`) — Netezza style and NZPLSQL checks; NZP rules run only when the document contains `CREATE PROCEDURE`.

`netezza.validateSelectedSql` runs the parser for the whole document (or the selected text) and publishes its findings to the Problems panel under `Netezza Parser (on demand)` / `Netezza Parser (selection)`. This is the explicit path for scripts above the automatic LSP limits (`400,000` characters or `10,000` lines); quality rules remain in the separate on-demand `Lint SQL` command.

Schema parity between LSP and extension-host validation is covered by `src/__tests__/schemaProviderParity.test.ts`. Mirrored system-catalog lookups remain extension-host only.

## Parse session

LSP features that need a Chevrotain CST share a per-server `DocumentParseSession` (`src/sqlParser/documentParseSession.ts`):

- **Cached:** lexer + parser output (`parseSqlStatements`) keyed by content hash and parsing runtime.
- **Derived per request:** semantic scope walks and `SqlValidator` visitor passes (visitor state is not shared).
- **Wired in:** `publishDiagnostics`, completion, inlay hints, and hover (`src/server/main.ts` and completion/inlay engines).

On a single document version, diagnostics plus completion should trigger at most one full-document parse; inlay hints reuse statement-scoped parse entries from the same session. Extension-host features (semantic tokens, quality linter) still parse independently until a later migration phase.

Benchmark: `npm run benchmark:lsp` reports `parseCalls` for the multi-feature xlarge scenario; the budget can be enforced locally with `LSP_BENCHMARK_ENFORCE=1`.

## Incremental validation

LSP diagnostics use a `DocumentValidationSession` to track statement boundaries and cache statement-level diagnostics across document versions:

- **Statement index:** `src/sqlParser/statementIndex.ts` derives stable per-statement hashes from `SqlParser.splitStatementsWithPositions`.
- **Dirty detection:** `publishDiagnostics` compares the previous and current statement index and uses the incremental path when only a small subset changed.
- **Diagnostics cache:** unchanged statements reuse cached `ValidationError` entries; dirty statements are revalidated and merged before publishing.
- **Fallback:** cold opens, parse failures, mass edits, and missing cache entries still use full-document validation.

The benchmark includes an XLarge incremental-edit scenario and reports `validatedStatements` so the diagnostics budget reflects the number of statements that were actually revisited.

## Immediate Gaps

- NZ/NZP linter code actions remain extension-host only (SQL/PAR fixes are already on LSP).
- Refactor code actions remain extension-host only.
- Completion ranking has deterministic context tiers and identifier matching, but does not yet score candidates by usage frequency or recent history.
- Full-document XLarge diagnostics median (~580 ms) is within budget but tight; incremental validation path is the preferred hot-edit route.

## Metadata & Completion Ranking Status

JOIN completion uses workspace `justybase.sql.joinRelations`, cached declared FK column mappings, and optional name/key heuristics. Generated aliases can be disabled or overridden with `justybase.sql.autoJoinAliases` and `justybase.sql.joinAliases`. Exact catalog relationship queries run only during metadata refresh for Netezza, Db2, MSSQL, MySQL, Oracle, PostgreSQL, and Vertica. Completion reads the in-memory/disk cache and does not query catalogs while typing. `justybase.sql.joinNameHeuristics` controls only the lower-priority fallback.

| Item type | Current ranking | Sort mechanism | Quality |
| --- | --- | --- | --- |
| Variables | 1st | `sortText: "0_..."` | Native |
| Wildcard expand | 2nd | `sortText: "0000_expand"` | Native |
| PK columns | 3rd | `sortText: "0_col"` | Native |
| FK columns | 4th | `sortText: "1_col"` | Native |
| Local definitions (aliases, CTEs) | Early | `sortText: "1_..."` | Native |
| Scoped/local columns | Context-aware | `sortText: "2_..."` plus scoped-column disambiguation | Native |
| Metadata tables | Mid | `sortText: "3_..."` | Native |
| Metadata columns (non-scoped) | Mid | `sortText: "3_..."` | Native |
| Functions | Later | `sortText: "4_..."` | Native |
| Keywords | Last | `sortText: "5_..."` | Fallback |

## Baseline Notes

- Parser/context regression harness: `Benchmark/suggestBenchmark.js` (plain Node).
- End-to-end LSP engine latency (completion, hover, inlay, diagnostics validator): `Benchmark/lspFeatureBenchmark.js` (plain Node; results written locally to `Benchmark/lspFeature.results.md`, gitignored).
- Completion includes ordinary and JOIN cold/warm cache scenarios at 200 and 1000 tables; rows report metadata reads and maximum parallel read count and use the standard 150 ms median / 300 ms p95 completion budget.
- CI enforces Medium/Large budgets when `LSP_BENCHMARK_ENFORCE=1`; full-document XLarge diagnostics keep a separate tier, while the incremental XLarge edit scenario uses the standard diagnostics budget.
- Benchmark harness sources live under `Benchmark/`; generated timing artifacts (`*.results.md`) are never committed.

## Recommended Next Slice

1. Continue tightening full-document XLarge diagnostics toward the standard 500 ms median budget now that incremental edits are covered.
2. Migrate refactor code actions to LSP only if outline/latency pressure justifies the orchestration cost.
3. Enrich completion ranking with metadata relevance scoring beyond `sortText` tiers.
