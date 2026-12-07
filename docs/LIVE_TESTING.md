# Local live database testing

GitHub Actions has no real database. Live evidence is produced locally, with an
explicit selection and a fail-loud contract. This document is the runbook for
`scripts/live/run.mjs` and for the local full-corpus conformance gate.

## Why local

- Every live suite is excluded from the default unit run by
  `scripts/jestLiveDbIgnorePatterns.cjs`.
- The PR workflow runs on Ubuntu with no database; a live gate there would be
  permanently skipped or permanently red.
- Live runs create and drop fixtures. They belong on a developer machine with a
  disposable database, not on shared CI.

Database-free gates (LSP protocol, parser/linter unit tests) still run in CI.
The full-corpus conformance gate also needs no database, but it reads a sibling
`JustyBase.SqlConformance` checkout, so it is local-only as well.

## Commands

```bash
npm run live:doctor                                  # environment + TCP reachability
npm run live:plan                                    # selected suites, no execution
npm run live:run -- --dialect netezza                # read-only profile (default)
npm run live:run -- --dialect netezza --profile all  # fixtures/DDL suites too
npm run live:run -- --dialect postgresql --suite postgresql/conformance
npm run live:run -- --dialect netezza --allow-missing # exclude unconfigured dialects
npm run live:run -- --dialect netezza --allow-destructive # session-kill suites
npm run live:run -- --dialect tunnel --suite tunnel/port-forward # manual setup
npm run live:netezza                                 # shortcut for the Netezza read-only run

npm run conformance:full                             # full shared corpus, local only
npm run conformance:baseline                         # rewrite the pinned baseline
npm run test:lsp:protocol                            # built server over JSON-RPC (no DB)
```

`--dialect all` (the default) means every dialect that can be configured through
environment variables. Manual setups — the SSH tunnel/relay (`tunnel`) — are
opt-in and must be named explicitly. `--suite` narrows the dialect preflight to
the dialects of the selected suites, so one configured database is enough when
the suite does not need the others.

`doctor` prints variable **names** only. Values, SQL text, and row data never
appear in the console or in `summary.md`.

## Environment matrix

| Dialect | Required | Optional |
|---|---|---|
| Netezza | `NZ_DEV_HOST`, `NZ_DEV_USER`, `NZ_DEV_PASSWORD`, `NZ_DEV_DATABASE` | `NZ_DEV_PORT`, `NZ_DEV_SCHEMA`, `NZ_DEV_SSL_CA` |
| PostgreSQL | `POSTGRES_LIVE_TEST_{HOST,USER,PASSWORD,DATABASE}` (or the `PG_LIVE_TEST_*` aliases) | `POSTGRES_LIVE_TEST_PORT` |
| Db2 | `DB2_LIVE_TEST_{HOST,USER,PASSWORD,DATABASE}` | `DB2_LIVE_TEST_PORT`, `DB2_LIVE_TEST_SCHEMA` |
| MS SQL | `MSSQL_LIVE_TEST_{HOST,USER,PASSWORD,DATABASE}` | `MSSQL_LIVE_TEST_PORT`, encrypt/trust flags |
| MySQL | `MYSQL_LIVE_TEST_{HOST,USER,PASSWORD,DATABASE}` + `RUN_MYSQL_INTEGRATION` | `MYSQL_LIVE_TEST_PORT` |
| Oracle | `ORACLE_LIVE_TEST_{HOST,USER,PASSWORD,DATABASE}` | `ORACLE_LIVE_TEST_PORT` |
| Vertica | `VERTICA_LIVE_TEST_{HOST,USER,DATABASE}` | `VERTICA_LIVE_TEST_PASSWORD` (optional; unset means empty), `VERTICA_LIVE_TEST_PORT` |
| Tunnel / relay | manual checkout-specific setup | `DATABASE_TUNNEL_PYTHON`, `JUSTYBASE_RELAY_LIVE_TLS` |

Netezza intentionally requires `NZ_DEV_DATABASE`: a live run must not silently
fall back to `JUST_DATA`.

## Fail-loud rules

- Selecting a dialect without its required variables exits with code 2 **before
  Jest starts**. Nothing is reported as green.
- A multi-dialect suite needs every dialect it lists; it is excluded as a whole
  instead of running a partial subset.
- `--allow-missing` excludes unconfigured dialects into explicit `excluded`
  entries; they are listed in the report, not hidden.
- A suite that produces zero passing assertions is reported as `not-executed`
  and fails the run. `describe.skip` can therefore never look like a pass.
- Suite-level capabilities are declared in `scripts/live/manifest.mjs`
  (`requires`). Examples: `NZ_DEV_SSL_CA`, `NZ_DEV_ALLOW_FIXTURE_DDL`,
  `NZ_DEV_ALLOW_SESSION_KILL`, `NZ_DEV_DOUBLE_DOT_DB`,
  `NZ_DEV_RUN_TIMEOUT_TESTS`. Boolean opt-ins must be truthy (`1`, `true`,
  `yes`, `on`); `0` counts as not set. Missing capabilities exclude the suite
  with a reason instead of failing it.
- Fixture suites never set `NZ_DEV_ALLOW_FIXTURE_DDL` themselves. With
  `--profile all`, a missing opt-in is a configuration error.
- Suites marked `ungatedWrites` create objects without `NZ_DEV_ALLOW_FIXTURE_DDL`.
  They require the explicit cross-dialect `JUSTYBASE_LIVE_ALLOW_WRITES=1`
  opt-in; `--profile all` alone never authorises them.
- Suites marked `destructive` (session cancel/kill) are excluded unless
  `--allow-destructive` is passed. This is separate from dialect configuration.
- `JUSTYBASE_LIVE_STRICT=1` is set by the runner. The shared harnesses throw a
  clear error instead of calling `describe.skip` in that mode. A direct
  `jest --config jest.live.config.js` run without the flag keeps the historical
  exploratory skip behaviour.

## Profiles and safety

- `read-only` (default): suites that do not create durable objects. Session
  kills are still possible in `sessionMonitorCancel`; that suite is marked
  `destructive` and needs `--allow-destructive`.
- `all`: adds fixture/DDL suites. Review the selected list in `live:plan` before
  running. Suites marked `ungatedWrites` additionally need
  `JUSTYBASE_LIVE_ALLOW_WRITES=1`; `--profile all` alone does not authorise
  unguarded DDL.

`doctor` checks TCP reachability only; it never authenticates. A reachable port
does not prove the password or database name is valid.

## Artifacts

Every run writes to `artifacts/live/<timestamp>/` (gitignored):

- `summary.md` — per-suite status, counts, duration, failure titles, exclusions;
- `summary.json` — machine-readable form of the same data;
- `jest.json` — raw Jest report, for local diagnosis only.

`artifacts/sql-conformance/<timestamp>/` follows the same pattern for the full
corpus (`typescript.json`, `applicability.json`, `summary.json`, `summary.md`).

Do not attach raw Jest reports to tickets without reviewing them: failure
messages can contain SQL text.

## Adding a live suite

1. Add the `*.live.integration.test.ts` file under `src/__tests__/integration/`.
2. Add one entry to `LIVE_SUITES` in `scripts/live/manifest.mjs` with its
   dialects, mode, and required capabilities.
3. Run `node --test scripts/live/live.test.mjs`. It fails when the manifest and
   the files on disk diverge.
4. Do not assume the selected database has every object type. Discover a
   database that actually has the required object (for example an external
   table) or skip that single assertion with a warning; never fail on an
   environment assumption.

## Full-corpus conformance

`npm run conformance:full` bundles the shared TypeScript adapter from the
`JustyBase.SqlConformance` checkout against this repository, runs the whole
corpus (2,568 cases at the time of writing), and compares the result with
`quality/sqlConformanceBaseline.json`.

- Baseline rules: no failing case, no unresolved P0 `needs-verification`, and no
  dialect/priority whose pass count decreases.
- `--update-baseline` refuses to write a run with failures unless `--force` is
  passed, and refuses to run together with `--dialect`/`--filter`: a filtered
  baseline would silently drop the regression checks for every other dialect.
  Review the report first.
- An unrecognised priority or status in adapter output fails the gate; unknown
  priorities are counted as P0 and unknown statuses as failures.
- `--filter` runs are diagnostic: they still fail on failing or unresolved P0
  cases, but skip the pass-count comparison because they cover only a subset of
  the corpus.
- The corpus is a sibling checkout, so this gate is local-only by design.

## LSP protocol gate

`npm run test:lsp:protocol` builds `dist/server/main.js` and drives every
advertised capability over JSON-RPC: completion, diagnostics (open and change),
hover, inlay hints, signature help, definition/references/rename, join
knowledge/ghost, metadata invalidation, and unknown documents. It needs no
database and runs in `verify:pr` and the local CI `tests` stage.
