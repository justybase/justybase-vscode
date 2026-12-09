#!/usr/bin/env node
/**
 * Result Panel Hydration Benchmark (plain Node)
 *
 * Measures a synthetic but repeatable large-result pipeline for the result panel:
 * 1. host-side hydrate payload preparation
 * 2. webview-side MessagePack decode
 * 3. a lightweight first-paint simulation over decoded result sets
 *
 * Runs the real TypeScript sources in a plain Node process (see
 * plainNodeBenchmarkHarness.js) instead of under Jest/Babel, so the numbers
 * carry no transform overhead and are comparable with the other runners.
 *
 * Run: npm run benchmark:result-panel
 * Enforce budgets: HYDRATION_BENCHMARK_ENFORCE=1 npm run benchmark:result-panel
 */
"use strict";

// Must load the TypeScript sources before any timed iteration.
require("./plainNodeBenchmarkHarness");

const fs = require("fs");
const path = require("path");
const { performance } = require("perf_hooks");
const { encode, decode } = require("@msgpack/msgpack");
const { MessagePackEncoder } = require("../src/core/streaming/MessagePackEncoder");
const { ResultStateManager } = require("../src/state/resultStateManager");

const ITERATIONS = 10;
const WARMUP_ITERATIONS = 2;
const ENFORCE_BUDGETS = process.env.HYDRATION_BENCHMARK_ENFORCE === "1";

// Per-scenario regression tripwires (median/p95 ms), roughly 3x the observed
// workstation medians so slower CI runners keep headroom while a genuine
// hydration regression (payload growth, extra copies, slower serialization)
// still trips the budget on enforced runs.
const BUDGETS = {
  "Small (1k rows)": {
    host_prepare_hydrate: { median: 20, p95: 40 },
    webview_decode_msgpack: { median: 10, p95: 25 },
    webview_first_paint_simulated: { median: 15, p95: 35 },
  },
  "Medium (5k rows)": {
    host_prepare_hydrate: { median: 60, p95: 120 },
    webview_decode_msgpack: { median: 25, p95: 60 },
    webview_first_paint_simulated: { median: 45, p95: 100 },
  },
  "Large (15k rows)": {
    host_prepare_hydrate: { median: 200, p95: 400 },
    webview_decode_msgpack: { median: 75, p95: 150 },
    webview_first_paint_simulated: { median: 150, p95: 300 },
  },
};

const SCENARIOS = [
  { name: "Small (1k rows)", rowCount: 1_000, stringWidth: 32 },
  { name: "Medium (5k rows)", rowCount: 5_000, stringWidth: 48 },
  { name: "Large (15k rows)", rowCount: 15_000, stringWidth: 72 },
];

const STAGES = [
  "host_prepare_hydrate",
  "webview_decode_msgpack",
  "webview_first_paint_simulated",
];

function benchmark(fn) {
  for (let i = 0; i < WARMUP_ITERATIONS; i += 1) {
    fn();
  }

  const times = [];
  for (let i = 0; i < ITERATIONS; i += 1) {
    const startedAt = performance.now();
    fn();
    times.push(performance.now() - startedAt);
  }

  times.sort((a, b) => a - b);
  return {
    medianMs: times[Math.floor(times.length / 2)],
    minMs: times[0],
    maxMs: times[times.length - 1],
    p95Ms: times[Math.floor(times.length * 0.95)],
  };
}

function buildString(prefix, width, index) {
  const base = `${prefix}-${index.toString().padStart(6, "0")}-`;
  const fillerWidth = Math.max(0, width - base.length);
  return `${base}${"x".repeat(fillerWidth)}`;
}

function buildScenarioResultSets(scenario) {
  const midpoint = Math.ceil(scenario.rowCount / 2);
  const activeRows = Array.from({ length: midpoint }, (_, index) => [
    index + 1,
    buildString("customer", scenario.stringWidth, index),
    buildString("region", Math.max(16, Math.floor(scenario.stringWidth / 2)), index),
    (index % 97) * 10,
    `2026-04-${String((index % 28) + 1).padStart(2, "0")}`,
  ]);
  const backgroundRows = Array.from({ length: scenario.rowCount - midpoint }, (_, index) => [
    midpoint + index + 1,
    buildString("job", scenario.stringWidth, midpoint + index),
    index % 5 === 0 ? "done" : index % 3 === 0 ? "running" : "queued",
    100 + (index % 250),
    `batch-${(index % 12) + 1}`,
  ]);

  return [
    {
      name: "Customers",
      sql: "SELECT * FROM benchmark_customers",
      columns: [
        { name: "id", type: "INT4" },
        { name: "customer_name", type: `VARCHAR(${scenario.stringWidth})` },
        { name: "region", type: "VARCHAR(24)" },
        { name: "score", type: "INT4" },
        { name: "created_on", type: "DATE" },
      ],
      data: activeRows,
    },
    {
      name: "Jobs",
      sql: "SELECT * FROM benchmark_jobs",
      columns: [
        { name: "job_id", type: "INT4" },
        { name: "job_name", type: `VARCHAR(${scenario.stringWidth})` },
        { name: "status", type: "VARCHAR(16)" },
        { name: "duration_ms", type: "INT4" },
        { name: "batch", type: "VARCHAR(16)" },
      ],
      data: backgroundRows,
    },
  ];
}

function prepareScenario(scenario) {
  const stateManager = new ResultStateManager();
  const encoder = new MessagePackEncoder();
  const sourceUri = `file:///benchmark/${scenario.rowCount}.sql`;
  stateManager.startExecution(sourceUri);
  const execution = stateManager.logExecutionStart(sourceUri, "SELECT * FROM benchmark", "benchmark");
  const resultSets = buildScenarioResultSets(scenario);
  stateManager.updateResults(resultSets, sourceUri, false);
  stateManager.logExecutionEnd(execution.id, scenario.rowCount, "success");

  const activeSource = stateManager.activeSourceUri;
  const activeResultSets = (activeSource && stateManager.resultsMap.get(activeSource)) || [];
  const encoded = encode(encoder.sanitizeForMessagePack(activeResultSets));
  return {
    scenario,
    payloadBytes: encoded.byteLength,
    encoded,
  };
}

function inferExecutionStateFromDecoded(resultSets) {
  const typed = Array.isArray(resultSets) ? resultSets : [];
  const nonLog = typed.filter((resultSet) => !resultSet?.isLog);
  if (nonLog.some((resultSet) => resultSet?.isError)) {
    return "error";
  }
  if (nonLog.some((resultSet) => resultSet?.isCancelled)) {
    return "cancelled";
  }
  return nonLog.length > 0 ? "success" : "idle";
}

function simulateFirstPaint(encoded) {
  const decoded = decode(encoded);
  let cellVisits = 0;
  const totalRows = decoded.reduce((sum, resultSet) => sum + (Array.isArray(resultSet?.data) ? resultSet.data.length : 0), 0);
  const executionState = inferExecutionStateFromDecoded(decoded);

  for (const resultSet of decoded) {
    if (!Array.isArray(resultSet?.data)) {
      continue;
    }
    for (const row of resultSet.data) {
      if (!Array.isArray(row)) {
        continue;
      }
      for (const cell of row) {
        cellVisits += String(cell ?? "").length;
      }
    }
  }

  if (totalRows <= 0 || executionState !== "success" || cellVisits <= 0) {
    throw new Error("Invalid first-paint simulation output");
  }
}

function saveResultsFile(results) {
  const lines = [];
  lines.push("# Result Panel Hydration Benchmark Results");
  lines.push("");
  lines.push(`> Iterations: ${ITERATIONS} (+ ${WARMUP_ITERATIONS} warmup)`);
  lines.push("");
  lines.push("## Scenarios");
  lines.push("");
  lines.push("| Scenario | Total Rows | Approx Payload |");
  lines.push("|---|---:|---:|");
  for (const scenario of SCENARIOS) {
    const scenarioResults = results.find((result) => result.scenario === scenario.name);
    lines.push(`| ${scenario.name} | ${scenario.rowCount.toLocaleString()} | ${(scenarioResults?.payloadBytes ?? 0).toLocaleString()} bytes |`);
  }
  lines.push("");
  lines.push("## Results (median ms)");
  lines.push("");
  lines.push("| Stage | Small (1k rows) | Medium (5k rows) | Large (15k rows) |");
  lines.push("|---|---:|---:|---:|");

  for (const stage of STAGES) {
    const stageResults = SCENARIOS.map(
      (scenario) => results.find((result) => result.stage === stage && result.scenario === scenario.name)?.medianMs.toFixed(2) ?? "-",
    );
    lines.push(`| ${stage} | ${stageResults.join(" | ")} |`);
  }

  lines.push("");
  lines.push("## Detailed Results");
  lines.push("");
  for (const stage of STAGES) {
    lines.push(`### ${stage}`);
    lines.push("");
    lines.push("| Scenario | Payload Bytes | Min (ms) | Median (ms) | Max (ms) | P95 (ms) |");
    lines.push("|---|---:|---:|---:|---:|---:|");
    for (const result of results.filter((entry) => entry.stage === stage)) {
      lines.push(
        `| ${result.scenario} | ${result.payloadBytes.toLocaleString()} | ${result.minMs.toFixed(2)} | ${result.medianMs.toFixed(2)} | ${result.maxMs.toFixed(2)} | ${result.p95Ms.toFixed(2)} |`,
      );
    }
    lines.push("");
  }

  lines.push("## Budgets");
  lines.push("");
  for (const scenario of SCENARIOS) {
    for (const stage of STAGES) {
      const budget = BUDGETS[scenario.name][stage];
      lines.push(`- \`${scenario.name}\` ${stage}: median \u2264 ${budget.median} ms, p95 \u2264 ${budget.p95} ms`);
    }
  }
  lines.push("");
  lines.push(`Budget enforcement: ${ENFORCE_BUDGETS ? "on (HYDRATION_BENCHMARK_ENFORCE=1)" : "off (report only)"}`);
  lines.push("");
  lines.push("## Notes");
  lines.push("");
  lines.push("1. `host_prepare_hydrate` measures `ResultPanelView` payload preparation and MessagePack serialization.");
  lines.push("2. `webview_decode_msgpack` measures raw MessagePack decode cost.");
  lines.push("3. `webview_first_paint_simulated` is a synthetic proxy for post-decode row walking and status derivation, not a full browser paint benchmark.");
  lines.push("4. Use runtime `result_panel.first_paint` telemetry to compare real webview behavior release-to-release.");

  const outPath = path.join(__dirname, "resultPanelHydration.results.md");
  fs.writeFileSync(outPath, lines.join("\n"), "utf8");
  console.log(`Benchmark results saved to ${outPath}`);
}

function main() {
  const allResults = [];
  const preparedScenarios = new Map();

  // The state manager logs through the Logger/console; keep benchmark output
  // clean, mirroring the Jest version's console spies.
  const originalLog = console.log;
  const originalError = console.error;
  console.log = () => undefined;
  console.error = () => undefined;
  try {
    for (const scenario of SCENARIOS) {
      preparedScenarios.set(scenario.name, prepareScenario(scenario));
    }

    for (const scenario of SCENARIOS) {
      const prepared = preparedScenarios.get(scenario.name);
      allResults.push({
        stage: "host_prepare_hydrate",
        scenario: scenario.name,
        rowCount: scenario.rowCount,
        payloadBytes: prepared.payloadBytes,
        ...benchmark(() => {
          prepareScenario(scenario);
        }),
      });
    }

    for (const scenario of SCENARIOS) {
      const prepared = preparedScenarios.get(scenario.name);
      allResults.push({
        stage: "webview_decode_msgpack",
        scenario: scenario.name,
        rowCount: scenario.rowCount,
        payloadBytes: prepared.payloadBytes,
        ...benchmark(() => {
          decode(prepared.encoded);
        }),
      });
    }

    for (const scenario of SCENARIOS) {
      const prepared = preparedScenarios.get(scenario.name);
      allResults.push({
        stage: "webview_first_paint_simulated",
        scenario: scenario.name,
        rowCount: scenario.rowCount,
        payloadBytes: prepared.payloadBytes,
        ...benchmark(() => {
          simulateFirstPaint(prepared.encoded);
        }),
      });
    }
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }

  saveResultsFile(allResults);

  if (!ENFORCE_BUDGETS) {
    return;
  }
  const failures = [];
  for (const result of allResults) {
    const budget = BUDGETS[result.scenario]?.[result.stage];
    if (!budget) continue;
    if (result.medianMs > budget.median) {
      failures.push(`${result.scenario} ${result.stage} median ${result.medianMs.toFixed(2)} ms exceeds ${budget.median} ms`);
    }
    if (result.p95Ms > budget.p95) {
      failures.push(`${result.scenario} ${result.stage} p95 ${result.p95Ms.toFixed(2)} ms exceeds ${budget.p95} ms`);
    }
  }
  if (failures.length > 0) {
    throw new Error(`Hydration budget exceeded:\n  ${failures.join("\n  ")}`);
  }
}

main();
