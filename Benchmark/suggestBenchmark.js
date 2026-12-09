#!/usr/bin/env node
/**
 * Suggest Performance Benchmark (plain Node)
 *
 * Measures the execution time of each stage in the SQL suggest/autocomplete
 * pipeline across documents of varying size and complexity. Runs the real
 * TypeScript sources in a plain Node process (see
 * plainNodeBenchmarkHarness.js) instead of under Jest/Babel, so the numbers
 * carry no transform overhead and are comparable with the other runners.
 *
 * Run: npm run benchmark:suggest
 * Enforce budgets: SUGGEST_BENCHMARK_ENFORCE=1 npm run benchmark:suggest
 */
"use strict";

// Must load the TypeScript sources before any timed iteration.
require("./plainNodeBenchmarkHarness");

const fs = require("fs");
const path = require("path");
const { performance } = require("perf_hooks");
const { generateBenchmarkDocuments } = require("./sqlGenerator.ts");
const { stripComments } = require("../src/providers/parsers/commentStripper");
const { parseLocalDefinitions } = require("../src/providers/parsers/sqlParser");
const {
  parseLocalDefinitionsWithParser,
  parseAliasBindingsWithParser,
} = require("../src/providers/parsers/parserSqlContext");
const { parseVariables } = require("../src/providers/parsers/variableParser");
const { SqlLexer } = require("../src/sqlParser");
const { SqlParser } = require("../src/sql/sqlParser");

const ITERATIONS = 10;
const WARMUP_ITERATIONS = 2;
const ENFORCE_BUDGETS = process.env.SUGGEST_BENCHMARK_ENFORCE === "1";

// Per-stage regression tripwires (median/p95 ms). The parser-backed stages
// are an order of magnitude slower than the regex/lexer stages, and the
// mixed generator makes some mid-size documents the worst case, so caps are
// set per stage (about 3x the worst observed document median) rather than
// scaled by line count.
const BUDGETS = {
  stripComments: { median: 2, p95: 10 },
  "parseLocalDefs (regex)": { median: 3, p95: 10 },
  "parseLocalDefs (parser)": { median: 60, p95: 150 },
  parseVariables: { median: 1, p95: 3 },
  "SqlLexer.tokenize": { median: 10, p95: 25 },
  parseAliasBindings: { median: 60, p95: 150 },
  getStatementAtPos: { median: 10, p95: 25 },
  "FULL PIPELINE": { median: 60, p95: 150 },
};

function benchmark(fn) {
  for (let i = 0; i < WARMUP_ITERATIONS; i++) {
    fn();
  }

  const times = [];
  for (let i = 0; i < ITERATIONS; i++) {
    const start = performance.now();
    fn();
    times.push(performance.now() - start);
  }

  times.sort((a, b) => a - b);
  const medianMs = times[Math.floor(times.length / 2)];
  const minMs = times[0];
  const maxMs = times[times.length - 1];
  const p95Ms = times[Math.floor(times.length * 0.95)];

  return { medianMs, minMs, maxMs, p95Ms };
}

function logStageResult(stage, doc, result) {
  const line = `  ${stage.padEnd(26)} | ${doc.name.padEnd(22)} | median: ${result.medianMs.toFixed(2).padStart(8)} ms | min: ${result.minMs.toFixed(2).padStart(8)} ms | max: ${result.maxMs.toFixed(2).padStart(8)} ms`;
  console.log(line);
}

function printResultsTable(results) {
  console.log("\n\n");
  console.log("=".repeat(120));
  console.log("  SUGGEST PERFORMANCE BENCHMARK \u2014 RESULTS SUMMARY");
  console.log("=".repeat(120));

  const stages = [...new Set(results.map((r) => r.stage))];
  const docNames = [...new Set(results.map((r) => r.docName))];

  const header = "  Stage".padEnd(30) + docNames.map((d) => d.padStart(20)).join("");
  console.log(header);
  console.log("-".repeat(30 + docNames.length * 20));

  for (const stage of stages) {
    const stageResults = results.filter((r) => r.stage === stage);
    const values = docNames.map((d) => {
      const r = stageResults.find((sr) => sr.docName === d);
      return r ? `${r.medianMs.toFixed(2)} ms`.padStart(20) : "".padStart(20);
    }).join("");
    const isFull = stage === "FULL PIPELINE";
    console.log(`${isFull ? "\u25b8 " : "  "}${stage.padEnd(28)}${values}`);
  }

  console.log("-".repeat(30 + docNames.length * 20));
  console.log("  (all values are median of 10 iterations, in milliseconds)");
  console.log("=".repeat(120));
  console.log("\n");
}

function saveResultsFile(results, docs) {
  const stages = [...new Set(results.map((r) => r.stage))];
  const docNames = [...new Set(results.map((r) => r.docName))];
  const lines = [];
  lines.push("# Suggest Performance Benchmark Results");
  lines.push("");
  lines.push(`> Iterations: ${ITERATIONS} (+ ${WARMUP_ITERATIONS} warmup)`);
  lines.push("");
  lines.push("## Document Sizes");
  lines.push("");
  lines.push("| Document | Target Lines | Actual Lines | Characters |");
  lines.push("|----------|-------------|-------------|------------|");
  for (const doc of docs) {
    lines.push(`| ${doc.name} | ${doc.targetLines} | ${doc.actualLines} | ${doc.actualChars.toLocaleString()} |`);
  }
  lines.push("");
  lines.push("## Results (median ms)");
  lines.push("");
  lines.push(`| Stage | ${docNames.join(" | ")} |`);
  lines.push(`| --- | ${docNames.map(() => "---:").join(" | ")} |`);

  for (const stage of stages) {
    const vals = docNames.map((d) => {
      const r = results.find((sr) => sr.stage === stage && sr.docName === d);
      return r ? r.medianMs.toFixed(2) : "-";
    });
    lines.push(`| ${stage} | ${vals.join(" | ")} |`);
  }
  lines.push("");
  lines.push("## Detailed Results (min / median / max / p95)");
  lines.push("");
  for (const stage of stages) {
    lines.push(`### ${stage}`);
    lines.push("");
    lines.push("| Document | Min (ms) | Median (ms) | Max (ms) | P95 (ms) |");
    lines.push("|----------|---------|------------|---------|---------|");
    for (const doc of docs) {
      const r = results.find((sr) => sr.stage === stage && sr.docName === doc.name);
      if (r) {
        lines.push(`| ${doc.name} | ${r.minMs.toFixed(2)} | ${r.medianMs.toFixed(2)} | ${r.maxMs.toFixed(2)} | ${r.p95Ms.toFixed(2)} |`);
      }
    }
    lines.push("");
  }

  lines.push("## Budgets");
  lines.push("");
  for (const [stage, budget] of Object.entries(BUDGETS)) {
    lines.push(`- ${stage}: median \u2264 ${budget.median} ms, p95 \u2264 ${budget.p95} ms`);
  }
  lines.push("");
  lines.push(`Budget enforcement: ${ENFORCE_BUDGETS ? "on (SUGGEST_BENCHMARK_ENFORCE=1)" : "off (report only)"}`);

  const outPath = path.join(__dirname, "suggestBenchmark.results.md");
  fs.writeFileSync(outPath, lines.join("\n"), "utf-8");
  console.log(`  Results saved to: ${outPath}`);
}

function main() {
  const docs = generateBenchmarkDocuments();
  const allResults = [];

  console.log("\nGenerated Benchmark Documents:");
  console.log("-".repeat(60));
  for (const doc of docs) {
    console.log(`  ${doc.name.padEnd(22)} -> ${doc.actualLines} lines, ${doc.actualChars.toLocaleString()} chars`);
  }
  console.log("-".repeat(60));
  console.log(`  Iterations: ${ITERATIONS} (+ ${WARMUP_ITERATIONS} warmup)\n`);

  const runStage = (stage, doc, fn) => {
    const result = benchmark(fn);
    allResults.push({ stage, docName: doc.name, actualLines: doc.actualLines, actualChars: doc.actualChars, ...result });
    logStageResult(stage, doc, result);
  };

  for (const doc of docs) {
    const cleanSql = stripComments(doc.sql);
    runStage("stripComments", doc, () => {
      stripComments(doc.sql);
    });
    runStage("parseLocalDefs (regex)", doc, () => {
      parseLocalDefinitions(cleanSql);
    });
    runStage("parseLocalDefs (parser)", doc, () => {
      parseLocalDefinitionsWithParser(cleanSql);
    });
    runStage("parseVariables", doc, () => {
      parseVariables(cleanSql);
    });
    runStage("SqlLexer.tokenize", doc, () => {
      SqlLexer.tokenize(cleanSql);
    });
    runStage("parseAliasBindings", doc, () => {
      parseAliasBindingsWithParser(cleanSql);
    });
    // Position cursor at ~75% through the document.
    const offset = Math.floor(doc.sql.length * 0.75);
    runStage("getStatementAtPos", doc, () => {
      SqlParser.getStatementAtPosition(doc.sql, offset);
    });
    runStage("FULL PIPELINE", doc, () => {
      const pipelineSql = stripComments(doc.sql);
      parseLocalDefinitionsWithParser(pipelineSql);
      parseVariables(pipelineSql);
    });
  }

  printResultsTable(allResults);
  saveResultsFile(allResults, docs);

  if (!ENFORCE_BUDGETS) {
    return;
  }
  const failures = [];
  for (const result of allResults) {
    const budget = BUDGETS[result.stage];
    if (!budget) continue;
    if (result.medianMs > budget.median) {
      failures.push(`${result.stage} / ${result.docName} median ${result.medianMs.toFixed(2)} ms exceeds ${budget.median} ms`);
    }
    if (result.p95Ms > budget.p95) {
      failures.push(`${result.stage} / ${result.docName} p95 ${result.p95Ms.toFixed(2)} ms exceeds ${budget.p95} ms`);
    }
  }
  if (failures.length > 0) {
    throw new Error(`Suggest budget exceeded:\n  ${failures.join("\n  ")}`);
  }
}

main();
