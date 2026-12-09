---
title: Data Grid performance benchmarks
description: Measure Result Panel import, export, search, and local SQLite paths with repeatable data and explicit boundaries.
audience: developer
category: Developers
status: Supported
last_verified: 2026-08-19
product_version: 3.23.4
---

# Data Grid performance benchmarks

This suite is a regression instrument for the VS Code Result Panel and Import Wizard. It is not a customer-facing SLA. The result format is versioned as `data-grid.v1` for stable operation, stage, and case identifiers.

## Scope and matrix

The deterministic generator uses a fixed seed and locale-independent values. It includes numbers, text, dates, timestamps, booleans, `NULL`, long text, and predictable `needle-start`, `needle-middle`, and missing-search cases.

| Profile | Rows × columns | Purpose |
| --- | ---: | --- |
| `small` | 1,000 × 8 | Fast smoke and optional live-import sample |
| `inline` | 10,000 × 8 | Normal in-memory grid and inline search |
| `worker-boundary-19999` | 19,999 × 8 | Just below the worker threshold |
| `worker-boundary-20000` | 20,000 × 8 | Just at the worker threshold |
| `large` | 100,000 × 16 | Worker cold/warm and SQLite search |
| `wide` | 10,000 × 32 | Reserved for width-sensitive additions |
| `filter-regression-4000x32` | 4,000 × 32 | Global-filter regression and render-count guard |
| `windowed-260k` | 260,000 × 8 | Single SQLite offset slice at the end of a >250k spilled result (window-jump regression shape) |

The Node/Jest matrix currently measures CSV preview/type analysis/validation/SQL generation, full import-stream preparation and consumption, CSV/CSV.GZ/CSV.ZST/JSON/XLSX/XLSB exports, inline search, worker cold and warm search, and SQLite `queryRows()` plus `countRows()`. XML, SQL, Markdown, Parquet, and XPT are registered as `SKIP` cases until they become part of the reference export matrix. The Node suite also measures one 2,000-row SQLite window slice at offset 258,000; fixture generation and insertion stay outside the timed section.

The Playwright matrix loads the real `dist/media/sharedResultPanel.js`, the shared grid harness (`test-harness/shared-data-grid.html`), and deterministic browser data. It measures shared renderer filtering, sorting, scrolling, viewport restoration after reload, and append anchoring. The `windowed-260k` profile additionally jumps from the first window to the last row of a 260,000-row logical result and asserts that exactly one 2,000-row replacement request serves the final window; its host slice is generated in-page, so it measures the grid-side jump while the Node suite measures the SQLite slice. The former legacy `dist/media/resultPanel.js` matrix (worker threshold, inline filter model, and export payload preparation) was retired together with the legacy renderer.

## Metrics and boundaries

Every measured record contains warm-up/sample timings, median, P95, minimum, maximum, row/byte throughput, input/output sizes where available, validation, status, and environment metadata (Node, OS, CPU, memory, Chromium, viewport, worker count, and commit).

- **UI time** is measured in the browser from the operation event to the observable Result Panel state. It includes debounce, worker messaging, and the grid update when that is part of the operation.
- **Worker time** includes structured-clone/load time for a cold worker and excludes the load for a warm worker.
- **Host payload time** ends when the webview posts the export request. Dialogs, database re-execution, file writing, compression in the host, and clipboard work are separate concerns.
- **SQLite time** is local disk-backed query work. It does not include inserting the benchmark fixture; insertion and disposal are setup/cleanup.
- **Network/database time** is not part of local Result Panel search. The optional live case measures the actual file → Netezza import → `COUNT(*)` path and always drops its unique table in `finally`.

Throughput is calculated using the median duration. P95 is a tail-latency signal, not an average. Compare only the same operation, stage, profile, mode, format, and compatible environment.

## Running the suites

```bash
npm run benchmark:data-grid
npm run benchmark:data-grid:live
npm run benchmark:data-grid:baseline -- run1.json run2.json run3.json
npm run test:playwright:data-grid-performance
```

The first command runs the local deterministic Jest suite. The live command is a separate opt-in entry point and is `SKIP` when any of `NZ_DEV_HOST`, `NZ_DEV_PORT`, `NZ_DEV_DATABASE`, `NZ_DEV_USER`, or `NZ_DEV_PASSWORD` is absent. The Playwright command builds the bundles, starts a static fixture server, and saves traces on failure.

The Node report is written to ignored `Benchmark/data-grid.v1.results.json` and `Benchmark/data-grid.v1.results.md`; the Playwright adapter uses `Benchmark/data-grid-playwright.v1.results.json` and `.md`, and the live adapter uses `Benchmark/data-grid-live.v1.results.json` and `.md`. Playwright traces are written below `test-results/data-grid-performance/`. The dedicated CI workflow also runs the parser benchmark (budget-enforced on every PR), the LSP diagnostics pipeline benchmark (report-only on PRs, budget-enforced on the weekly schedule and manual runs), and the typing benchmark (absolute budget report-only in CI until recalibrated for the runner class; its structural invariants — one full parse and one dirty statement per edit — fail the run on every event), and uploads all reports and traces as artifacts.

## Warm-ups, samples, baselines, and alerts

Local measurements use two warm-ups and eight samples. Fixture creation, input-file creation, worker setup for warm runs, and SQLite insertion are outside the timed section. The live suite uses two warm-ups and a small configurable sample count (`DATA_GRID_PERF_LIVE_SAMPLES`, default 3) because each sample performs a remote import and cleanup.

`Benchmark/baselines/data-grid.v1.json` is populated by `npm run benchmark:data-grid:baseline -- run1.json run2.json run3.json`, which requires at least three runs with the same runtime, Node major, platform, architecture, worker count, and Chromium major, and stores the median across runs of each run's median and P95. Cases that are skipped, invalid, or missing in any run are excluded. Capture runs on the CI runner class (Ubuntu/Node 24); the workflow's manual `capture_baseline` input runs the Node suite three times and uploads the candidate baseline as a reviewable artifact instead of committing it automatically. Keep the committed file empty until a captured baseline has been reviewed — a missing or incompatible baseline produces `BASELINE_PENDING` rather than a pretend pass. With a compatible baseline, a median regression over 20% or a P95 regression over 25% produces `WARN`, and the CI workflow sets `DATA_GRID_PERF_ENFORCE=1` so those warnings fail the Node benchmark step.

Do not compare a laptop run to a Linux baseline, a different Node major, a different Chromium major, or a different worker count. Populate the baseline only after investigating machine noise and repeating three stable runs.

## Memory and long-run stability

`npm run benchmark:memory` (`Benchmark/memoryStabilityBenchmark.js`, plain Node with `--expose-gc`) exercises the long-lived owners that must not grow without bound: repeated streaming executions on one `ResultStateManager`, a large streaming spill (default 500,000 rows, sampled post-spill; the enforced RSS budget covers the second cycle, after the first warmed the native SQLite cache/arenas), `ResultPanelView` recreation cycles, and `MetadataCache` refresh cycles on the in-memory store. Structural invariants (spill state, disk-store registry cleanup, cache clearing) always fail the run; heap/RSS growth budgets enforce only with `MEMORY_STABILITY_ENFORCE=1`. `MEMORY_STABILITY_SPILL_ROWS` and `MEMORY_STABILITY_ROUNDS` reduce the work for smoke runs. The metadata scenario does not cover disk persistence, and provider recreation is stricter than VS Code webview resolve, which reuses one provider instance.

`npm run benchmark:import-memory` proves CSV streaming import stays O(1) in heap (1/10/100 MB scenarios), and `npm run benchmark:sqlite-insert` compares disk-backed insert profiles. Both were promoted from ad-hoc Jest files to plain-Node scripts. In CI the smoke memory run (60k spill rows) executes on performance-path PRs, while the full enforced memory run, import-memory, and sqlite-insert execute on the weekly schedule and manual runs.

## Adding a case

1. Add a profile or deterministic value to `Benchmark/dataGridPerformance/data.ts` and document its boundary.
2. Give the operation a stable `operation`, `stage`, `caseId`, `gridMode`, and `format`; do not encode timestamps or machine names in the case ID.
3. Keep setup and cleanup outside the timed section. Validate headers, row counts, decompression, or workbook readability in the same test.
4. Add the browser equivalent only when the operation is observable in a real webview; do not replace the real bundle with a mock implementation.
5. Record a note when a format is registered but deliberately skipped. Never silently drop a matrix cell.

## Troubleshooting

- `BASELINE_PENDING` means the profile/environment has no compatible baseline, not that the operation is healthy or unhealthy.
- A worker cold result includes data loading; compare it with worker warm only when the user workflow actually reuses loaded data.
- A slow XLSX/XLSB result may be writer finalization or workbook serialization. It is not the same as CSV payload preparation.
- A search count mismatch is a correctness failure and should be fixed before interpreting timings.
- If Playwright cannot load `dist/media/sharedResultPanel.js`, run the build first or use the dedicated Playwright script. If the browser emits errors, inspect the retained trace and the fixture console capture.
- For live Netezza failures, verify the five required variables, schema privilege, table cleanup, and whether the driver accepted the generated external stream SQL. Credentials must remain in the environment, never in a fixture or report.

## What the benchmark does not measure

The suite does not measure database query planning, network throughput for normal Result Panel queries, VS Code paint scheduling outside Chromium, OS file-picker latency, clipboard transfer, user think time, or production telemetry. It also does not claim that a deterministic synthetic distribution represents every customer dataset.

See [Data Grid and Result Exploration](guide/user/data-grid/), [Import and export](guide/user/import-export/), and [Performance and reliability](guide/user/performance-reliability/) for user-facing boundaries.
