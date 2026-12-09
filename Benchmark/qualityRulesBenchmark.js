#!/usr/bin/env node
/**
 * Quality Rules Performance Benchmark (plain Node)
 *
 * Measures extension-host quality rule latency without parser diagnostics.
 * Runs the real TypeScript sources in a plain Node process (see
 * plainNodeBenchmarkHarness.js) instead of under Jest/Babel, so the numbers
 * carry no transform overhead and are comparable with the parser and LSP
 * pipeline runners.
 *
 * Run: npm run benchmark:quality
 * Enforce budgets: QUALITY_BENCHMARK_ENFORCE=1 npm run benchmark:quality
 */
"use strict";

// Must load the TypeScript sources before any timed iteration.
require("./plainNodeBenchmarkHarness");

const fs = require("fs");
const path = require("path");
const { performance } = require("perf_hooks");
const { generateBenchmarkDocuments } = require("./sqlGenerator.ts");
const { getDatabaseSqlAuthoring } = require("../src/core/connectionFactory");
const { SqlValidator } = require("../src/sqlParser");
const { SqlQualityEngine } = require("../src/providers/sqlQualityEngine");

const ITERATIONS = 8;
const WARMUP = 2;
const ENFORCE_QUALITY_BUDGETS = process.env.QUALITY_BENCHMARK_ENFORCE === "1";

const BUDGETS_MS = {
  median: 160,
  p95: 260,
};

const XLARGE_BUDGETS_MS = {
  median: 550,
  p95: 700,
};

function percentile(sorted, p) {
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;
}

function isXLargeDocument(documentName) {
  return documentName.includes("3000");
}

function writeResults(rows) {
  const outPath = path.join(__dirname, "qualityRules.results.md");
  const lines = [
    "# Quality Rules Benchmark Results",
    "",
    "| Document | Median ms | P95 ms | Issues |",
    "|----------|-----------|--------|--------|",
    ...rows.map(
      (row) =>
        `| ${row.doc} | ${row.medianMs.toFixed(2)} | ${row.p95Ms.toFixed(2)} | ${row.issueCount} |`,
    ),
    "",
  ];
  fs.writeFileSync(outPath, lines.join("\n"));
}

function main() {
  const validator = new SqlValidator();
  const engine = new SqlQualityEngine(
    validator,
    getDatabaseSqlAuthoring("netezza").qualityRules,
  );
  const rows = [];

  for (const doc of generateBenchmarkDocuments()) {
    let issueCount = 0;
    for (let i = 0; i < WARMUP; i++) {
      issueCount = engine.analyzeQualityRulesOnly(doc.sql).issues.length;
    }

    const times = [];
    for (let i = 0; i < ITERATIONS; i++) {
      const start = performance.now();
      issueCount = engine.analyzeQualityRulesOnly(doc.sql).issues.length;
      times.push(performance.now() - start);
    }

    times.sort((a, b) => a - b);
    rows.push({
      doc: doc.name,
      medianMs: percentile(times, 0.5),
      p95Ms: percentile(times, 0.95),
      issueCount,
    });
  }

  writeResults(rows);

  if (!ENFORCE_QUALITY_BUDGETS) {
    return;
  }

  const failures = [];
  for (const row of rows) {
    const budget = isXLargeDocument(row.doc) ? XLARGE_BUDGETS_MS : BUDGETS_MS;
    if (row.medianMs > budget.median) {
      failures.push(`${row.doc} median ${row.medianMs.toFixed(2)} ms exceeds ${budget.median} ms`);
    }
    if (row.p95Ms > budget.p95) {
      failures.push(`${row.doc} p95 ${row.p95Ms.toFixed(2)} ms exceeds ${budget.p95} ms`);
    }
  }
  if (failures.length > 0) {
    throw new Error(`Quality rules budget exceeded:\n  ${failures.join("\n  ")}`);
  }
}

main();
