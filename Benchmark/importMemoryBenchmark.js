#!/usr/bin/env node
/**
 * Import Memory Benchmark (plain Node)
 *
 * Measures peak memory usage during CSV/Excel import streaming. Ensures
 * that streaming imports (createDataStream) do not materialize entire files
 * in RAM, while the legacy getAllRows() path does. Runs the real TypeScript
 * sources in a plain Node process with --expose-gc (see the npm script), so
 * heap deltas are measured without Jest overhead and GC pauses are explicit.
 *
 * Run: npm run benchmark:import-memory
 */
"use strict";

// Must load the TypeScript sources before any timed iteration.
require("./plainNodeBenchmarkHarness");

const fs = require("fs");
const os = require("os");
const path = require("path");
const { performance } = require("perf_hooks");
const { NetezzaImporter } = require("../src/import/dataImporter");

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/** Generate a CSV file of approximately `targetSizeMB` and return the row count. */
function generateCsvFile(filePath, targetSizeMB) {
  const header = "id,name,email,amount,created_at\n";
  const targetBytes = targetSizeMB * 1024 * 1024;
  const batchSize = 64 * 1024; // 64 KB batch to reduce syscall overhead

  const fd = fs.openSync(filePath, "w");
  fs.writeSync(fd, header);
  let written = Buffer.byteLength(header, "utf8");
  let rowIndex = 1;
  let batchBuffer = "";

  while (written < targetBytes) {
    const line = `${rowIndex},user_${rowIndex},user${rowIndex}@example.com,${(rowIndex % 1000) * 1.5},2026-01-${String((rowIndex % 28) + 1).padStart(2, "0")}\n`;
    const lineBytes = Buffer.byteLength(line, "utf8");
    if (written + lineBytes > targetBytes) break;
    batchBuffer += line;
    written += lineBytes;
    rowIndex++;

    if (Buffer.byteLength(batchBuffer, "utf8") >= batchSize) {
      fs.writeSync(fd, batchBuffer);
      batchBuffer = "";
    }
  }

  if (batchBuffer) {
    fs.writeSync(fd, batchBuffer);
  }

  fs.closeSync(fd);
  return rowIndex - 1;
}

function tryGc() {
  if (typeof global.gc === "function") {
    global.gc();
  }
}

/** Consume a Readable stream fully (drain all data). */
async function consumeStream(stream) {
  let totalBytes = 0;
  for await (const chunk of stream) {
    totalBytes += Buffer.byteLength(String(chunk), "utf8");
  }
  return totalBytes;
}

const results = [];
const failures = [];

function check(condition, message) {
  if (!condition) {
    failures.push(message);
  }
}

function saveResults() {
  const outPath = path.join(__dirname, "importMemory.results.md");
  const lines = [];

  lines.push("# Import Memory Benchmark Results");
  lines.push("");
  lines.push("Measures peak heap memory (`heapUsed`) during CSV import streaming.");
  lines.push("");
  lines.push("## Summary");
  lines.push("");
  lines.push("| Scenario | File Size | Rows | Analysis \u0394MB | Stream \u0394MB | Consume \u0394MB | Peak \u0394MB |");
  lines.push("|---|---|---:|---:|---:|---:|---:|");
  for (const r of results) {
    lines.push(
      `| ${r.scenario} | ${r.fileSizeMB} MB | ${r.rowCount.toLocaleString()} | ${r.analysisHeapDeltaMB.toFixed(2)} | ${r.streamHeapDeltaMB.toFixed(2)} | ${r.consumeHeapDeltaMB.toFixed(2)} | ${r.peakHeapOverBaselineMB.toFixed(2)} |`,
    );
  }

  lines.push("");
  lines.push("## Detailed Results");
  lines.push("");
  lines.push("| Scenario | File Size | Rows | Analysis (ms) | Analysis \u0394MB | Stream (ms) | Stream \u0394MB | Consume (ms) | Consume \u0394MB | Peak \u0394MB |");
  lines.push("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
  for (const r of results) {
    lines.push(
      `| ${r.scenario} | ${r.fileSizeMB} MB | ${r.rowCount.toLocaleString()} | ${r.analysisTimeMs.toFixed(1)} | ${r.analysisHeapDeltaMB.toFixed(2)} | ${r.streamTimeMs.toFixed(1)} | ${r.streamHeapDeltaMB.toFixed(2)} | ${r.consumeTimeMs.toFixed(1)} | ${r.consumeHeapDeltaMB.toFixed(2)} | ${r.peakHeapOverBaselineMB.toFixed(2)} |`,
    );
  }

  lines.push("");
  lines.push("## Interpretation");
  lines.push("");
  lines.push("- **Analysis \u0394MB**: heap delta from `analyzeDataTypes()`. For CSV > 10 MB uses streaming analysis (should be O(1)).");
  lines.push("- **Stream \u0394MB**: heap delta from `createDataStream()`. Should be O(1) \u2014 only allocates the generator closure.");
  lines.push("- **Consume \u0394MB**: heap delta after fully consuming the stream. Should be near zero (stream is drained and GC'd).");
  lines.push("- **Peak \u0394MB**: highest heap footprint increase over baseline during the entire import pipeline.");
  lines.push("");
  lines.push("All deltas are sampled after a forced GC, so they measure retained heap rather than uncollected allocation churn (which varies with runner heap sizing and GC timing).");
  lines.push("For true streaming, all deltas should be independent of file size (within buffer overhead).");

  fs.writeFileSync(outPath, lines.join("\n"), "utf8");
  console.log(`\nBenchmark results saved to ${outPath}`);
}

async function measureStreamingImport(csvPath, { readRowCountFromImporter = false } = {}) {
  const importer = new NetezzaImporter(csvPath, "BENCH_TABLE");
  // All heap samples below are taken after a forced GC. Without it,
  // heapUsed includes uncollected allocation churn from parsing (for a
  // 100 MB CSV that alone varied 105-184 MB run-to-run locally and hit
  // 167 MB on the GitHub runner, against a 150 MB budget), which depends
  // on runner heap sizing and GC timing rather than on what the importer
  // retains. Post-GC deltas measure retained heap, which is the O(1)
  // streaming property this benchmark exists to prove.
  tryGc();
  const memBeforeAnalysis = process.memoryUsage();
  const t0 = performance.now();
  await importer.analyzeDataTypes();
  const analysisTime = performance.now() - t0;
  tryGc();
  const memAfterAnalysis = process.memoryUsage();
  const analysisHeapDelta = memAfterAnalysis.heapUsed - memBeforeAnalysis.heapUsed;
  const measuredRowCount = readRowCountFromImporter ? importer.getRowsCount() : undefined;

  const memBeforeStream = process.memoryUsage();
  const t1 = performance.now();
  const stream = await importer.createDataStream();
  const streamTime = performance.now() - t1;
  tryGc();
  const memAfterStream = process.memoryUsage();
  const streamHeapDelta = memAfterStream.heapUsed - memBeforeStream.heapUsed;

  const t2 = performance.now();
  const consumedBytes = await consumeStream(stream);
  const consumeTime = performance.now() - t2;
  tryGc();
  const memAfterConsume = process.memoryUsage();
  const consumeHeapDelta = memAfterConsume.heapUsed - memBeforeAnalysis.heapUsed;

  const peakHeap =
    Math.max(
      memAfterAnalysis.heapUsed,
      memAfterStream.heapUsed,
      memAfterConsume.heapUsed,
    ) - memBeforeAnalysis.heapUsed;

  return {
    importer,
    measuredRowCount,
    analysisTime,
    analysisHeapDelta,
    streamTime,
    streamHeapDelta,
    consumeTime,
    consumeHeapDelta,
    consumedBytes,
    peakHeap,
  };
}

async function main() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "import-mem-bench-"));
  const gcAvailable = typeof global.gc === "function";
  console.log(`GC available: ${gcAvailable}`);
  console.log(`Temp dir: ${tempDir}`);
  if (!gcAvailable) {
    failures.push("import memory measurements require --expose-gc; run via npm run benchmark:import-memory");
  }

  try {
    // 1 MB CSV \u2014 baseline to measure minimum overhead.
    {
      const csvPath = path.join(tempDir, "bench_1mb.csv");
      const rowCount = generateCsvFile(csvPath, 1);
      const m = await measureStreamingImport(csvPath);
      results.push({
        scenario: "CSV 1MB streaming",
        fileSizeMB: 1,
        rowCount,
        analysisTimeMs: m.analysisTime,
        analysisHeapDeltaMB: m.analysisHeapDelta / (1024 * 1024),
        streamTimeMs: m.streamTime,
        streamHeapDeltaMB: m.streamHeapDelta / (1024 * 1024),
        consumeTimeMs: m.consumeTime,
        consumeHeapDeltaMB: m.consumeHeapDelta / (1024 * 1024),
        peakHeapOverBaselineMB: m.peakHeap / (1024 * 1024),
      });
      console.log(
        `\n  1MB CSV \u2014 rows: ${rowCount.toLocaleString()}` +
        `\n    analyzeDataTypes: ${m.analysisTime.toFixed(1)} ms, heap \u0394: ${formatBytes(m.analysisHeapDelta)}` +
        `\n    createDataStream: ${m.streamTime.toFixed(1)} ms, heap \u0394: ${formatBytes(m.streamHeapDelta)}` +
        `\n    consume stream:   ${m.consumeTime.toFixed(1)} ms, heap \u0394: ${formatBytes(m.consumeHeapDelta)}` +
        `\n    consumed: ${formatBytes(m.consumedBytes)}` +
        `\n    peak \u0394: ${formatBytes(m.peakHeap)}`,
      );
      check(m.streamHeapDelta < 5 * 1024 * 1024, `1MB stream heap delta ${formatBytes(m.streamHeapDelta)} exceeds 5 MB`);
    }

    // 10 MB CSV \u2014 compare streaming vs getAllRows() memory difference.
    {
      const csvPath = path.join(tempDir, "bench_10mb.csv");
      generateCsvFile(csvPath, 10);
      let streamPeakDelta;
      {
        const importer = new NetezzaImporter(csvPath, "BENCH_TABLE");
        await importer.analyzeDataTypes();
        tryGc();
        const memBase = process.memoryUsage();
        const stream = await importer.createDataStream();
        tryGc();
        const memAfterStream = process.memoryUsage();
        streamPeakDelta = memAfterStream.heapUsed - memBase.heapUsed;
        await consumeStream(stream);
        tryGc();
      }
      {
        const importer = new NetezzaImporter(csvPath, "BENCH_TABLE");
        await importer.analyzeDataTypes();
        tryGc();
        const memBefore = process.memoryUsage();
        const t0 = performance.now();
        const allRows = await importer.getAllRows();
        const getAllTime = performance.now() - t0;
        const memAfter = process.memoryUsage();
        const getAllHeapDelta = memAfter.heapUsed - memBefore.heapUsed;
        console.log(
          `\n  10MB CSV \u2014 streaming peak \u0394: ${formatBytes(streamPeakDelta)}, ` +
          `getAllRows \u0394: ${formatBytes(getAllHeapDelta)} (${getAllTime.toFixed(1)} ms, ${allRows.length.toLocaleString()} rows)`,
        );
        check(getAllHeapDelta > 5 * 1024 * 1024, `10MB getAllRows heap delta ${formatBytes(getAllHeapDelta)} should exceed 5 MB`);
        check(streamPeakDelta < getAllHeapDelta / 2, `10MB streaming peak ${formatBytes(streamPeakDelta)} should be < half of getAllRows ${formatBytes(getAllHeapDelta)}`);
      }
    }

    // 100 MB CSV \u2014 prove streaming is O(1) for large files.
    {
      const csvPath = path.join(tempDir, "bench_100mb.csv");
      generateCsvFile(csvPath, 100);
      const m = await measureStreamingImport(csvPath, { readRowCountFromImporter: true });
      results.push({
        scenario: "CSV 100MB streaming",
        fileSizeMB: 100,
        rowCount: m.measuredRowCount,
        analysisTimeMs: m.analysisTime,
        analysisHeapDeltaMB: m.analysisHeapDelta / (1024 * 1024),
        streamTimeMs: m.streamTime,
        streamHeapDeltaMB: m.streamHeapDelta / (1024 * 1024),
        consumeTimeMs: m.consumeTime,
        consumeHeapDeltaMB: m.consumeHeapDelta / (1024 * 1024),
        peakHeapOverBaselineMB: m.peakHeap / (1024 * 1024),
      });
      console.log(
        `\n  100MB CSV \u2014 rows: ${m.measuredRowCount.toLocaleString()}` +
        `\n    analyzeDataTypes: ${m.analysisTime.toFixed(1)} ms, heap \u0394: ${formatBytes(m.analysisHeapDelta)}` +
        `\n    createDataStream: ${m.streamTime.toFixed(1)} ms, heap \u0394: ${formatBytes(m.streamHeapDelta)}` +
        `\n    consume stream:   ${m.consumeTime.toFixed(1)} ms, heap \u0394: ${formatBytes(m.consumeHeapDelta)}` +
        `\n    consumed: ${formatBytes(m.consumedBytes)}` +
        `\n    peak \u0394: ${formatBytes(m.peakHeap)}`,
      );
      check(m.streamHeapDelta < 10 * 1024 * 1024, `100MB stream heap delta ${formatBytes(m.streamHeapDelta)} exceeds 10 MB (streaming must stay O(1))`);
      // Retained-peak budget, recalibrated 2026-12-11: peak is now sampled
      // after forced GC (see measureStreamingImport), so it measures what
      // the pipeline keeps, not uncollected churn. Three local runs gave a
      // retained peak of ~0 MB (deltas within +/-3 MB of GC compaction
      // noise); 50 MB leaves >10x headroom over that noise while still
      // catching materialization regressions (the getAllRows path retains
      // ~142 MB per 10 MB of CSV, i.e. ~1.4 GB at 100 MB). The previous
      // 150 MB limit applied to garbage-inclusive heapUsed and failed
      // nondeterministically (105-184 MB across identical local runs,
      // 167 MB on the GitHub runner) depending on GC timing.
      check(m.peakHeap < 50 * 1024 * 1024, `100MB retained peak heap ${formatBytes(m.peakHeap)} exceeds 50 MB`);
    }
  } finally {
    saveResults();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }

  if (failures.length > 0) {
    throw new Error(`Import memory failures:\n  ${failures.join("\n  ")}`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
