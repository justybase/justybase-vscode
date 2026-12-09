#!/usr/bin/env node
/**
 * Memory / long-run stability benchmark (plain Node, UX05)
 *
 * Exercises the long-lived owners that must not grow without bound in a
 * long editor session and measures heap/RSS retention across repeated
 * cycles, after forced GC:
 *
 * 1. Repeated streaming executions on one ResultStateManager (same source,
 *    previous spilled result released by the next startExecution).
 * 2. One large streaming spill (default 500k rows): after the SQLite spill
 *    activates, host row buffers must stay bounded while rows keep flowing.
 * 3. ResultPanelView recreation cycles (create -> spill a result -> dispose),
 *    a stricter lifecycle than VS Code's webview resolve, which reuses one
 *    provider instance.
 * 4. MetadataCache refresh cycles (populate tables/columns, drop the
 *    connection layer, repeat) on the in-memory store.
 *
 * Structural invariants (spill state, registry cleanup, cache clearing)
 * always fail the run. Heap/RSS growth budgets are enforced only with
 * MEMORY_STABILITY_ENFORCE=1 and require --expose-gc (the npm script sets
 * it), because retained-heap sampling without forced GC is not meaningful.
 *
 * Run: npm run benchmark:memory
 * Enforce: MEMORY_STABILITY_ENFORCE=1 npm run benchmark:memory
 * Overrides: MEMORY_STABILITY_SPILL_ROWS, MEMORY_STABILITY_ROUNDS
 */
"use strict";

// Must load the TypeScript sources before any timed iteration.
require("./plainNodeBenchmarkHarness");

const fs = require("fs");
const os = require("os");
const path = require("path");
const { performance } = require("perf_hooks");

const { repoRoot } = require("./plainNodeBenchmarkHarness");
const { Logger } = require("../src/utils/logger");
const { ResultStateManager } = require("../src/state/resultStateManager");
const { diskBackedStoreRegistry } = require("../src/core/resultDataProvider/diskBackedStoreRegistry");

const ENFORCE = process.env.MEMORY_STABILITY_ENFORCE === "1";
const SPILL_ROWS = intEnv("MEMORY_STABILITY_SPILL_ROWS", 500_000);
const REPEATED_ROUNDS = intEnv("MEMORY_STABILITY_ROUNDS", 5);
const REPEATED_ROWS = 30_000;
const CHUNK_ROWS = 5_000;
const PANEL_CYCLES = 8;
const METADATA_CYCLES = 8;
const METADATA_TABLES = 2_000;
const METADATA_COLUMN_TABLES = 200;
const METADATA_COLUMNS_PER_TABLE = 20;

const MB = 1024 * 1024;
const failures = [];
const sections = [];

function intEnv(name, fallback) {
  const parsed = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function tryGc() {
  if (typeof global.gc === "function") {
    global.gc();
    global.gc();
  }
}

function sample(label) {
  tryGc();
  const usage = process.memoryUsage();
  return {
    label,
    heapMB: usage.heapUsed / MB,
    rssMB: usage.rss / MB,
    externalMB: usage.external / MB,
  };
}

function check(condition, message) {
  if (!condition) {
    failures.push(message);
  }
}

/**
 * Retained-growth check: samples[baselineIndex] is taken after warmup, so
 * one-time module/native arena growth is excluded; linear growth across the
 * remaining cycles is what a leak looks like.
 */
function checkGrowth(name, samples, baselineIndex, heapTolMB, rssTolMB) {
  const baseline = samples[baselineIndex];
  const last = samples[samples.length - 1];
  if (!baseline || !last || samples.length < 2) return { heapGrowthMB: 0, rssGrowthMB: 0 };
  const heapGrowthMB = last.heapMB - baseline.heapMB;
  const rssGrowthMB = last.rssMB - baseline.rssMB;
  if (ENFORCE) {
    check(
      heapGrowthMB <= heapTolMB,
      `${name}: heap grew ${heapGrowthMB.toFixed(1)} MB after warmup (budget ${heapTolMB} MB)`,
    );
    check(
      rssGrowthMB <= rssTolMB,
      `${name}: RSS grew ${rssGrowthMB.toFixed(1)} MB after warmup (budget ${rssTolMB} MB)`,
    );
  }
  return { heapGrowthMB, rssGrowthMB };
}

function streamExecution(manager, sourceUri, totalRows, onChunk) {
  manager.startExecution(sourceUri);
  let rowsSoFar = 0;
  while (rowsSoFar < totalRows) {
    const count = Math.min(CHUNK_ROWS, totalRows - rowsSoFar);
    const rows = Array.from({ length: count }, (_, index) => {
      const id = rowsSoFar + index + 1;
      return [id, `payload-${id}-${"x".repeat(48)}`];
    });
    rowsSoFar += count;
    manager.appendStreamingChunk(sourceUri, {
      columns: [
        { name: "id", type: "INTEGER" },
        { name: "payload", type: "VARCHAR" },
      ],
      rows,
      isFirstChunk: rowsSoFar === count,
      isLastChunk: rowsSoFar >= totalRows,
      totalRowsSoFar: rowsSoFar,
      limitReached: false,
    }, "SELECT memory_stability");
    onChunk?.(rowsSoFar);
  }
  return manager.resultsMap.get(sourceUri)?.find((resultSet) => !resultSet.isLog);
}

function scenarioRepeatedExecutions() {
  const manager = new ResultStateManager();
  const sourceUri = "file:///memory-stability/repeated.sql";
  const samples = [];
  const durations = [];
  try {
    for (let round = 0; round < REPEATED_ROUNDS; round++) {
      const startedAt = performance.now();
      const resultSet = streamExecution(manager, sourceUri, REPEATED_ROWS);
      durations.push(performance.now() - startedAt);
      check(resultSet?.storageMode === "sqlite", `repeated round ${round}: expected sqlite spill, got ${resultSet?.storageMode}`);
      check(resultSet?.data.length === 0, `repeated round ${round}: host data must be empty after spill, got ${resultSet?.data.length}`);
      check(resultSet?.totalRowCount === REPEATED_ROWS, `repeated round ${round}: totalRowCount=${resultSet?.totalRowCount}`);
      check(diskBackedStoreRegistry.count() === 1, `repeated round ${round}: expected 1 registered store, got ${diskBackedStoreRegistry.count()}`);
      const dataResults = (manager.resultsMap.get(sourceUri) ?? []).filter((rs) => !rs.isLog);
      check(dataResults.length === 1, `repeated round ${round}: expected exactly 1 retained data result, got ${dataResults.length}`);
      samples.push(sample(`round-${round}`));
    }
  } finally {
    manager.disposeAllDiskStores();
    manager.dispose();
  }
  check(diskBackedStoreRegistry.count() === 0, `repeated: stores remain after disposeAll (${diskBackedStoreRegistry.count()})`);
  const growth = checkGrowth("repeated executions", samples, Math.min(1, samples.length - 1), 16, 48);
  sections.push({
    title: "Repeated streaming executions (same source, 30k rows each)",
    samples,
    durations,
    growth,
    notes: ["Previous unpinned result incl. its disk store must be released by the next startExecution."],
  });
}

function scenarioLargeSpill() {
  const manager = new ResultStateManager();
  const sourceUri = "file:///memory-stability/spill.sql";
  // 30k is just past the default 25k in-memory spill threshold, so every
  // sample is post-spill even in reduced-row smoke runs.
  const thresholds = [...new Set([
    30_000,
    ...[0.25, 0.5, 0.75, 1].map((fraction) => Math.floor(SPILL_ROWS * fraction)),
  ])]
    .filter((value) => value > 0 && value <= SPILL_ROWS)
    .sort((a, b) => a - b);
  const samples = [];
  const durations = [];
  let diskBytes = 0;
  try {
    // Two full spills on the same manager/source. The first warms the native
    // SQLite page cache (up to ~128 MB by design) and allocator arenas; the
    // growth budget applies between the first sample of cycle 2 and its
    // last sample, which separates a bounded cache from a native leak.
    for (let cycle = 0; cycle < 2; cycle++) {
      let boundedViolation;
      const startedAt = performance.now();
      const resultSet = streamExecution(manager, sourceUri, SPILL_ROWS, (rowsSoFar) => {
        const current = manager.resultsMap.get(sourceUri)?.find((rs) => !rs.isLog);
        if (current?.storageMode === "sqlite" && current.data.length > CHUNK_ROWS && boundedViolation === undefined) {
          boundedViolation = `spill cycle ${cycle}: host data grew to ${current.data.length} rows at ${rowsSoFar} streamed rows`;
        }
        if (thresholds.includes(rowsSoFar)) {
          samples.push(sample(`cycle${cycle} ${rowsSoFar.toLocaleString()} rows`));
        }
      });
      durations.push(performance.now() - startedAt);
      check(boundedViolation === undefined, boundedViolation ?? "");
      check(resultSet?.storageMode === "sqlite", `spill cycle ${cycle}: expected sqlite storage, got ${resultSet?.storageMode}`);
      check(resultSet?.data.length === 0, `spill cycle ${cycle}: host data must be empty, got ${resultSet?.data.length}`);
      check(resultSet?.totalRowCount === SPILL_ROWS, `spill cycle ${cycle}: totalRowCount=${resultSet?.totalRowCount}`);
      const store = resultSet?.diskStoreId ? diskBackedStoreRegistry.get(resultSet.diskStoreId) : undefined;
      const lastRows = store?.getRows({ offset: SPILL_ROWS - 1, limit: 1 });
      check(lastRows?.[0]?.[0] === SPILL_ROWS, `spill cycle ${cycle}: last row id mismatch (${lastRows?.[0]?.[0]})`);
      diskBytes = diskBackedStoreRegistry.totalDiskBytes();
    }
  } finally {
    manager.disposeAllDiskStores();
    manager.dispose();
  }
  check(diskBackedStoreRegistry.count() === 0, `spill: stores remain after disposeAll (${diskBackedStoreRegistry.count()})`);
  const samplesPerCycle = thresholds.length;
  const firstPostSpill = thresholds.findIndex((value) => value >= 30_000);
  const growth = checkGrowth(
    "large spill (cycle 2)",
    samples,
    samplesPerCycle + (firstPostSpill >= 0 ? firstPostSpill : 0),
    32,
    64,
  );
  const totalDuration = durations.reduce((sum, value) => sum + value, 0);
  sections.push({
    title: `Large streaming spill (${SPILL_ROWS.toLocaleString()} rows x2)`,
    samples,
    durations,
    growth,
    notes: [
      `Duration ${totalDuration.toFixed(0)} ms for both cycles (${Math.round((SPILL_ROWS * 2) / (totalDuration / 1000)).toLocaleString()} rows/s), disk bytes ${diskBytes.toLocaleString()} at end of cycle 2.`,
      "Heap/RSS sampled at post-spill thresholds of each stream; the enforced growth budget covers cycle 2 only, after cycle 1 warmed the native cache/arenas.",
    ],
  });
}

function scenarioPanelRecreation() {
  const vscode = require("vscode");
  const { ResultPanelView } = require("../src/views/resultPanelView");
  const extensionUri = vscode.Uri.file(repoRoot);
  const sourceUri = "file:///memory-stability/panel.sql";
  const baselineStores = diskBackedStoreRegistry.count();

  // Warm up module loading and one-time subscriptions before sampling.
  for (let i = 0; i < 2; i++) {
    const warmup = new ResultPanelView(extensionUri);
    warmup.dispose();
  }
  const baseline = sample("after warmup");
  const samples = [];
  const durations = [];
  for (let cycle = 0; cycle < PANEL_CYCLES; cycle++) {
    const startedAt = performance.now();
    const view = new ResultPanelView(extensionUri);
    try {
      const resultSet = streamExecution(view._stateManager, sourceUri, REPEATED_ROWS);
      check(resultSet?.storageMode === "sqlite", `panel cycle ${cycle}: expected sqlite spill, got ${resultSet?.storageMode}`);
    } finally {
      view._stateManager.disposeAllDiskStores();
      view.dispose();
    }
    durations.push(performance.now() - startedAt);
    check(
      diskBackedStoreRegistry.count() === baselineStores,
      `panel cycle ${cycle}: store count ${diskBackedStoreRegistry.count()} != baseline ${baselineStores} after dispose`,
    );
    samples.push(sample(`cycle-${cycle}`));
  }
  const growthSamples = [baseline, ...samples];
  const growth = checkGrowth("panel recreation", growthSamples, 0, 16, 64);
  sections.push({
    title: "ResultPanelView recreation (create/spill/dispose)",
    samples: growthSamples,
    durations,
    growth,
    notes: ["Provider recreation is stricter than VS Code webview resolve, which reuses one provider instance."],
  });
}

async function scenarioMetadataRefresh() {
  const { MetadataCache } = require("../src/metadataCache");
  const cache = new MetadataCache({}, { getConnectionDatabaseKind: () => "netezza" });
  const connection = "memory-stability";
  const layer = "JUST_DATA.ADMIN";
  const samples = [];
  try {
    for (let cycle = 0; cycle < METADATA_CYCLES; cycle++) {
      cache.clearConnectionMetadata(connection);
      const tables = Array.from({ length: METADATA_TABLES }, (_, index) => ({
        OBJNAME: `T_${index}`,
        SCHEMA: "ADMIN",
        objType: "TABLE",
        label: `T_${index}`,
        kind: 6,
      }));
      cache.setTables(connection, layer, tables, new Map());
      for (let table = 0; table < METADATA_COLUMN_TABLES; table++) {
        const columns = Array.from({ length: METADATA_COLUMNS_PER_TABLE }, (_, index) => ({
          ATTNAME: `C_${index}`,
          FORMAT_TYPE: "INTEGER",
          label: `C_${index}`,
        }));
        cache.setColumns(connection, `${layer}.T_${table}`, columns);
      }
      check(cache.getTables(connection, layer)?.length === METADATA_TABLES, `metadata cycle ${cycle}: tables not populated`);
      check(
        cache.getColumns(connection, `${layer}.T_0`)?.length === METADATA_COLUMNS_PER_TABLE,
        `metadata cycle ${cycle}: columns not populated`,
      );
      cache.clearConnectionMetadata(connection);
      check(cache.getTables(connection, layer) === undefined, `metadata cycle ${cycle}: tables survive clear`);
      samples.push(sample(`cycle-${cycle}-cleared`));
    }
  } finally {
    await cache.dispose();
  }
  const growth = checkGrowth("metadata refresh", samples, Math.min(1, samples.length - 1), 8, 32);
  sections.push({
    title: `MetadataCache refresh cycles (${METADATA_TABLES} tables + ${METADATA_COLUMN_TABLES * METADATA_COLUMNS_PER_TABLE} columns per cycle)`,
    samples,
    durations: [],
    growth,
    notes: ["In-memory store only (no globalStorageUri), so disk persistence/watcher layers are out of scope for this scenario."],
  });
}

function writeResults() {
  const gcAvailable = typeof global.gc === "function";
  const lines = [
    "# Memory / Long-Run Stability Benchmark Results",
    "",
    `Generated: ${new Date().toISOString()}`,
    `Runtime: Node ${process.version}, ${os.platform()} ${os.arch()}, gc exposed: ${gcAvailable}`,
    `Enforcement: ${ENFORCE ? "on (MEMORY_STABILITY_ENFORCE=1)" : "off (report only; structural invariants always enforced)"}`,
    "",
  ];
  for (const section of sections) {
    lines.push(`## ${section.title}`);
    lines.push("");
    lines.push("| Sample | Heap MB | RSS MB | External MB |");
    lines.push("|---|---:|---:|---:|");
    for (const entry of section.samples) {
      lines.push(`| ${entry.label} | ${entry.heapMB.toFixed(1)} | ${entry.rssMB.toFixed(1)} | ${entry.externalMB.toFixed(1)} |`);
    }
    lines.push("");
    lines.push(`Retained growth after warmup: heap ${section.growth.heapGrowthMB.toFixed(1)} MB, RSS ${section.growth.rssGrowthMB.toFixed(1)} MB.`);
    for (const note of section.notes) {
      lines.push(`- ${note}`);
    }
    lines.push("");
  }
  if (failures.length > 0) {
    lines.push("## Failures");
    lines.push("");
    for (const failure of failures) {
      lines.push(`- ${failure}`);
    }
    lines.push("");
  }
  const outPath = path.join(__dirname, "memoryStability.results.md");
  fs.writeFileSync(outPath, lines.join("\n"), "utf8");
  console.log(`Benchmark results saved to ${outPath}`);
}

async function main() {
  Logger.initialize({ appendLine() {}, show() {}, dispose() {} });
  const gcAvailable = typeof global.gc === "function";
  console.log(`GC available: ${gcAvailable} (run via npm script for --expose-gc)`);
  if (ENFORCE && !gcAvailable) {
    failures.push("MEMORY_STABILITY_ENFORCE=1 requires --expose-gc; run via npm run benchmark:memory");
  }

  const scenarios = [
    ["repeated executions", scenarioRepeatedExecutions],
    ["large spill", scenarioLargeSpill],
    ["panel recreation", scenarioPanelRecreation],
    ["metadata refresh", scenarioMetadataRefresh],
  ];
  for (const [name, run] of scenarios) {
    try {
      await run();
    } catch (error) {
      failures.push(`${name}: threw ${error?.stack ?? error}`);
    }
  }

  writeResults();

  if (failures.length > 0) {
    throw new Error(`Memory stability failures:\n  ${failures.join("\n  ")}`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
