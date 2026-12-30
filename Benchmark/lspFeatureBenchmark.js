#!/usr/bin/env node
/**
 * LSP Feature Performance Benchmark (plain Node)
 *
 * End-to-end timing for completion, hover, inlay hint, and diagnostics
 * engines with synthetic SQL documents and mock metadata. Runs the real
 * TypeScript sources in a plain Node process (see
 * plainNodeBenchmarkHarness.js) instead of under Jest/Babel, so the numbers
 * carry no transform overhead and are comparable with the parser and LSP
 * pipeline runners.
 *
 * Run: npm run benchmark:lsp
 * Enforce budgets: LSP_BENCHMARK_ENFORCE=1 npm run benchmark:lsp
 */
"use strict";

// Must load the TypeScript sources before any timed iteration.
require("./plainNodeBenchmarkHarness");

const { execSync } = require("child_process");
const { performance } = require("perf_hooks");
const fs = require("fs");
const path = require("path");
const {
  CompletionTriggerKind,
  Position,
} = require("vscode-languageserver/node");
const { TextDocument } = require("vscode-languageserver-textdocument");
const { generateBenchmarkDocuments } = require("./sqlGenerator.ts");
const { getDatabaseSqlAuthoring } = require("../src/core/connectionFactory");
const { LspCompletionEngine } = require("../src/server/completionEngine");
const { LspInlayHintEngine } = require("../src/server/inlayHintEngine");
const { provideHover } = require("../src/server/hoverEngine");
const { toDocumentParseRequest } = require("../src/server/documentParseRequest");
const {
  DocumentParseSession,
  DocumentValidationSession,
  resolveSqlRenameSymbolWithSession,
  SqlValidator,
} = require("../src/sqlParser");
const { SqlParser } = require("../src/sql/sqlParser");

const ITERATIONS = 8;
const WARMUP = 2;

const BUDGETS_MS = {
  completionMedian: 150,
  completionP95: 300,
  hoverMedian: 150,
  hoverP95: 300,
  definitionMedian: 150,
  definitionP95: 300,
  referencesMedian: 150,
  referencesP95: 300,
  inlayMedian: 600,
  inlayP95: 1200,
  diagnosticsMedian: 500,
  diagnosticsP95: 1000,
};

/** Relaxed tier for 3000-line diagnostics until incremental validation lands. */
const XLARGE_BUDGETS_MS = {
  diagnosticsMedian: 800,
  diagnosticsP95: 850,
  inlayMedian: 1800,
  inlayP95: 1900,
};

/** Enforce latency budgets locally; CI only records results (shared runners vary). */
const ENFORCE_LSP_BUDGETS = process.env.LSP_BENCHMARK_ENFORCE === "1";

class BenchmarkMetadataProvider {
  constructor() {
    this.tableCount = 200;
    this.tableCache = undefined;
    this.joinTargetCache = undefined;
    this.activeReads = 0;
    this.metadataReads = 0;
    this.maxReadConcurrency = 0;

    this.getContext = async () => ({
      effectiveDatabase: "JUST_DATA",
      effectiveSchema: "ADMIN",
      databaseKind: "netezza",
    });

    this.getDatabases = async () => [
      { name: "JUST_DATA", detail: "Database" },
    ];

    this.getSchemas = async () => [
      { name: "ADMIN", detail: "Schema" },
    ];

    this.getTables = async () => {
      if (!this.tableCache) {
        this.tableCache = await this.trackedRead(() =>
          Array.from({ length: this.tableCount }, (_, index) => ({
            name: `TABLE_${index}`,
            detail: "Table",
          })),
        );
      }
      return this.tableCache;
    };

    this.getViews = async () => [];

    this.getProcedures = async () =>
      Array.from({ length: 50 }, (_, index) => ({
        name: `PROC_${index}`,
        detail: `PROC_${index}(INTEGER, VARCHAR)`,
      }));

    this.getColumns = async () =>
      Array.from({ length: 80 }, (_, index) => ({
        name: `COL_${index}`,
        type: "INTEGER",
      }));

    this.getCachedJoinTargets = async (
      _documentUri,
      _database,
      sources,
    ) => {
      if (!this.joinTargetCache) {
        const targets = [];
        let nextTable = 1;
        const load = async () => {
          while (nextTable < this.tableCount) {
            const index = nextTable;
            nextTable += 1;
            const item = await this.trackedRead(() => ({
              name: `TABLE_${index}`,
              database: "JUST_DATA",
              schema: "ADMIN",
              objectType: "table",
              joinMatches: [{
                sourceTable: "TABLE_0",
                sourceSchema: "ADMIN",
                sourceColumn: "ID",
                targetColumn: `TABLE_${index}_ID`,
                relationType: "heuristic",
              }],
            }));
            targets.push(item);
          }
        };
        await Promise.all(Array.from({ length: Math.min(8, this.tableCount) }, () => load()));
        this.joinTargetCache = targets;
      }
      const sourceTables = new Set(sources.map((source) => source.table.toUpperCase()));
      return this.joinTargetCache.filter((target) =>
        target.joinMatches?.some((match) => sourceTables.has(match.sourceTable.toUpperCase())),
      );
    };

    this.getTableInfo = async () => null;
    this.getCachedTableInfo = async () => undefined;
  }

  resetScenario(tableCount = this.tableCount, clearJoinIndex = true) {
    this.tableCount = tableCount;
    this.tableCache = undefined;
    if (clearJoinIndex) this.joinTargetCache = undefined;
  }

  resetReadMetrics() {
    this.metadataReads = 0;
    this.maxReadConcurrency = 0;
  }

  async trackedRead(action) {
    this.activeReads += 1;
    this.maxReadConcurrency = Math.max(this.maxReadConcurrency, this.activeReads);
    this.metadataReads += 1;
    try {
      await Promise.resolve();
      return action();
    } finally {
      this.activeReads -= 1;
    }
  }
}

async function benchmarkAsync(fn) {
  for (let i = 0; i < WARMUP; i++) {
    await fn();
  }

  const times = [];
  for (let i = 0; i < ITERATIONS; i++) {
    const start = performance.now();
    await fn();
    times.push(performance.now() - start);
  }

  times.sort((a, b) => a - b);
  return {
    medianMs: times[Math.floor(times.length / 2)] ?? 0,
    p95Ms: times[Math.floor(times.length * 0.95)] ?? 0,
  };
}

async function benchmarkColdCompletionAsync(
  metadata,
  reset,
  fn,
) {
  const times = [];
  let totalReads = 0;
  let maxReadConcurrency = 0;
  for (let iteration = 0; iteration < ITERATIONS; iteration += 1) {
    reset();
    metadata.resetReadMetrics();
    const start = performance.now();
    await fn();
    times.push(performance.now() - start);
    totalReads += metadata.metadataReads;
    maxReadConcurrency = Math.max(maxReadConcurrency, metadata.maxReadConcurrency);
  }
  times.sort((a, b) => a - b);
  return {
    medianMs: times[Math.floor(times.length / 2)] ?? 0,
    p95Ms: times[Math.floor(times.length * 0.95)] ?? 0,
    metadataReads: totalReads / ITERATIONS,
    maxReadConcurrency,
  };
}

async function benchmarkWarmCompletionAsync(
  metadata,
  fn,
) {
  for (let iteration = 0; iteration < WARMUP; iteration += 1) await fn();
  metadata.resetReadMetrics();
  const times = [];
  for (let iteration = 0; iteration < ITERATIONS; iteration += 1) {
    const start = performance.now();
    await fn();
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  return {
    medianMs: times[Math.floor(times.length / 2)] ?? 0,
    p95Ms: times[Math.floor(times.length * 0.95)] ?? 0,
    metadataReads: metadata.metadataReads / ITERATIONS,
    maxReadConcurrency: metadata.maxReadConcurrency,
  };
}

function isXLargeDocument(documentName) {
  return documentName.includes("3000") && !documentName.includes("incremental");
}

function getBudgetLimits(stage, documentName) {
  if (
    (stage === "diagnostics" || stage === "inlay") &&
    isXLargeDocument(documentName)
  ) {
    return {
      median:
        stage === "diagnostics"
          ? XLARGE_BUDGETS_MS.diagnosticsMedian
          : XLARGE_BUDGETS_MS.inlayMedian,
      p95:
        stage === "diagnostics"
          ? XLARGE_BUDGETS_MS.diagnosticsP95
          : XLARGE_BUDGETS_MS.inlayP95,
      tier: "xlarge",
    };
  }

  switch (stage) {
    case "typing":
      return { median: 100, p95: documentName.endsWith("-dot") ? 75 : 100, tier: "interactive" };
    case "completion":
      return { median: BUDGETS_MS.completionMedian, p95: BUDGETS_MS.completionP95, tier: "standard" };
    case "hover":
      return { median: BUDGETS_MS.hoverMedian, p95: BUDGETS_MS.hoverP95, tier: "standard" };
    case "definition":
      return { median: BUDGETS_MS.definitionMedian, p95: BUDGETS_MS.definitionP95, tier: "standard" };
    case "references":
      return { median: BUDGETS_MS.referencesMedian, p95: BUDGETS_MS.referencesP95, tier: "standard" };
    case "inlay":
      return { median: BUDGETS_MS.inlayMedian, p95: BUDGETS_MS.inlayP95, tier: "standard" };
    case "diagnostics":
      return { median: BUDGETS_MS.diagnosticsMedian, p95: BUDGETS_MS.diagnosticsP95, tier: "standard" };
    default:
      return { median: Number.POSITIVE_INFINITY, p95: Number.POSITIVE_INFINITY, tier: "standard" };
  }
}

function getBudgetStatus(stage, documentName, medianMs, p95Ms) {
  const limits = getBudgetLimits(stage, documentName);
  return medianMs <= limits.median && p95Ms <= limits.p95 ? "PASS" : "FAIL";
}

function tryGetGitCommit() {
  try {
    return execSync("git rev-parse --short HEAD", { encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

async function benchmarkIncrementalDiagnostics(
  validator,
  parseSession,
  validationProfile,
  sql,
) {
  const uri = "benchmark://incremental-diagnostics.sql";
  const validationSession = new DocumentValidationSession();
  const baseState = validationSession.prepareDocument(uri, sql);
  for (const statement of baseState.nextIndex.statements) {
    validationSession.storeStatementDiagnostics(uri, statement, []);
  }
  validationSession.commitDocumentIndex(uri, baseState.nextIndex);

  const targetStatement =
    baseState.nextIndex.statements[
      Math.floor(baseState.nextIndex.statements.length / 2)
    ];
  const editedSql = targetStatement
    ? `${sql.slice(0, targetStatement.endOffset)} /* incremental */${sql.slice(targetStatement.endOffset)}`
    : `${sql}\nSELECT 1;`;
  const nextState = validationSession.prepareDocument(uri, editedSql);
  const dirtyIndices = nextState.diff.dirtyIndices;
  const cachedDiagnostics = new Map();
  for (const statement of nextState.nextIndex.statements) {
    if (dirtyIndices.includes(statement.index)) {
      continue;
    }
    const cached = validationSession.getCachedDiagnostics(uri, statement);
    if (cached) {
      cachedDiagnostics.set(statement.index, cached);
    }
  }

  const timing = await benchmarkAsync(async () => {
    parseSession.clear();
    void validationProfile;
    validator.validateIncrementalFromStatements(
      editedSql,
      nextState.nextIndex.statements,
      dirtyIndices,
      cachedDiagnostics,
    );
  });

  return {
    timing,
    validatedStatements: dirtyIndices.length,
  };
}

// Parse-call counting uses the session cache counters instead of a Jest
// spyOn on the parsingRuntime module: tsx exposes those exports as
// getter-only bindings, so they cannot be monkey-patched in plain Node.
// A cache miss in DocumentParseSession is exactly one real
// parseSqlStatements call, and clear() resets both counters.

function writeResults(results) {
  const commit = tryGetGitCommit();
  const baselineRows = results.map((row) => ({
    ...row,
    budget: getBudgetStatus(row.stage, row.doc, row.medianMs, row.p95Ms),
    tier: getBudgetLimits(row.stage, row.doc).tier,
  }));

  const lines = [
    "# LSP Feature Benchmark Results",
    "",
    `Commit: ${commit}`,
    "",
    "| Stage | Document | Median (ms) | P95 (ms) | Parse calls | Validated statements | Metadata reads/request | Max read concurrency |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |",
    ...results.map(
      (row) =>
        `| ${row.stage} | ${row.doc} | ${row.medianMs.toFixed(2)} | ${row.p95Ms.toFixed(2)} | ${row.parseCalls ?? "\u2014"} | ${row.validatedStatements ?? "\u2014"} | ${row.metadataReads === undefined ? "\u2014" : row.metadataReads.toFixed(1)} | ${row.maxReadConcurrency ?? "\u2014"} |`,
    ),
    "",
    "## Baseline",
    "",
    `Recorded: (${commit})`,
    "",
    "| Stage | Document | Median (ms) | P95 (ms) | Tier | Budget |",
    "| --- | --- | ---: | ---: | :---: | :---: |",
    ...baselineRows.map(
      (row) =>
        `| ${row.stage} | ${row.doc} | ${row.medianMs.toFixed(2)} | ${row.p95Ms.toFixed(2)} | ${row.tier} | ${row.budget} |`,
    ),
    "",
    "## Budgets",
    "",
    `- completion median \u2264 ${BUDGETS_MS.completionMedian}ms, p95 \u2264 ${BUDGETS_MS.completionP95}ms`,
    `- cached column typing (six dialects) p95 ≤ 75ms after a dot and ≤ 100ms during editing or a database switch`,
    `- ordinary and JOIN completion for 200/1000 tables records cold/warm-cache latency and metadata-read concurrency under the same completion budgets`,
    `- hover median \u2264 ${BUDGETS_MS.hoverMedian}ms, p95 \u2264 ${BUDGETS_MS.hoverP95}ms`,
    `- definition median \u2264 ${BUDGETS_MS.definitionMedian}ms, p95 \u2264 ${BUDGETS_MS.definitionP95}ms`,
    `- references median \u2264 ${BUDGETS_MS.referencesMedian}ms, p95 \u2264 ${BUDGETS_MS.referencesP95}ms`,
    `- inlay median \u2264 ${BUDGETS_MS.inlayMedian}ms, p95 \u2264 ${BUDGETS_MS.inlayP95}ms`,
    `- diagnostics median \u2264 ${BUDGETS_MS.diagnosticsMedian}ms, p95 \u2264 ${BUDGETS_MS.diagnosticsP95}ms`,
    `- inlay xlarge (3000 lines) median \u2264 ${XLARGE_BUDGETS_MS.inlayMedian}ms, p95 \u2264 ${XLARGE_BUDGETS_MS.inlayP95}ms`,
    `- diagnostics xlarge (3000 lines) median \u2264 ${XLARGE_BUDGETS_MS.diagnosticsMedian}ms, p95 \u2264 ${XLARGE_BUDGETS_MS.diagnosticsP95}ms`,
    `- multi-feature xlarge: diagnostics + completion + inlay share one DocumentParseSession full-document parse (re-request is a cache hit)`,
    `- definition/references xlarge symbol-parse-dedup: session parse misses = 1 for two resolves`,
    "",
    `Budget enforcement: ${ENFORCE_LSP_BUDGETS ? "on (LSP_BENCHMARK_ENFORCE=1)" : "off (report only)"}`,
  ];
  const outputPath = path.join(__dirname, "lspFeature.results.md");
  fs.writeFileSync(outputPath, lines.join("\n"), "utf8");
}

async function main() {
  const docs = generateBenchmarkDocuments().filter(
    (doc) =>
      doc.name.includes("500") ||
      doc.name.includes("1000") ||
      doc.name.includes("3000"),
  );
  const metadata = new BenchmarkMetadataProvider();
  const documentParseSession = new DocumentParseSession();
  const completionEngine = new LspCompletionEngine(
    metadata,
    documentParseSession,
  );
  const inlayEngine = new LspInlayHintEngine(metadata, documentParseSession);
  const validationProfile = getDatabaseSqlAuthoring("netezza").validation;
  const diagnosticsValidator = new SqlValidator(undefined, validationProfile);

  const hoverDeps = {
    resolveSqlRenameSymbol: (_sql, offset, databaseKind) =>
      resolveSqlRenameSymbolWithSession(
        documentParseSession,
        toDocumentParseRequest(
          { uri: "benchmark://hover.sql", version: 1 },
          _sql,
          databaseKind,
        ),
        offset,
      ),
    getStatementAtPosition: (sql, offset) =>
      SqlParser.getStatementAtPosition(sql, offset),
    getAliasBindings: (statementSql, statementOffset, databaseKind) =>
      documentParseSession.getSemanticScope({
        ...toDocumentParseRequest(
          { uri: "benchmark://hover.sql", version: 1 },
          statementSql,
          databaseKind,
        ),
        cursorOffset: statementOffset,
      }).preferredAliasBindings,
    getCompletionLocalDefinitions: () => [],
    findLocalDefinition: () => undefined,
    formatObjectPath: (db, schema, table) =>
      [db, schema, table].filter(Boolean).join("."),
    isCancellationRequested: () => false,
  };

  const results = [];
  const failures = [];
  const enforceBudget = (stage, documentName, timing) => {
    if (!ENFORCE_LSP_BUDGETS) {
      return;
    }
    const limits = getBudgetLimits(stage, documentName);
    if (timing.medianMs > limits.median) {
      failures.push(`${stage} ${documentName} median ${timing.medianMs.toFixed(2)} ms exceeds ${limits.median} ms`);
    }
    if (timing.p95Ms > limits.p95) {
      failures.push(`${stage} ${documentName} p95 ${timing.p95Ms.toFixed(2)} ms exceeds ${limits.p95} ms`);
    }
  };
  const check = (condition, message) => {
    if (!condition) {
      failures.push(message);
    }
  };

  for (const kind of ["netezza", "postgresql", "oracle", "db2", "mysql", "mssql"]) {
    const cache = new BenchmarkMetadataProvider();
    let database = "JUST_DATA";
    cache.getContext = async () => ({ effectiveDatabase: database, databaseKind: kind });
    const cachedColumns = await cache.getColumns();
    cache.getColumns = async (_uri, db) => db === "ALT_DB"
      ? [{ name: "COL_100", type: "INTEGER" }] : cachedColumns;
    const engine = new LspCompletionEngine(cache, new DocumentParseSession());
    let version = 0;
    for (const mode of ["dot", "edit", "switch"]) {
      const prefixes = mode === "dot" ? [""] : ["C", "CO", "COL", "COL_1", "COL", "CO"];
      const name = kind + "-" + mode;
      const timing = await benchmarkAsync(async () => {
        database = mode === "switch" && version % 2 ? "ALT_DB" : "JUST_DATA";
        const prefix = prefixes[version % prefixes.length];
        const left = "SELECT t." + prefix;
        const document = TextDocument.create("benchmark://typing-" + kind + ".sql",
          "sql", ++version, left + " FROM TABLE_0 t");
        const items = await engine.provideCompletionItems(document, document.positionAt(left.length),
          mode === "dot" ? CompletionTriggerKind.TriggerCharacter : CompletionTriggerKind.Invoked);
        const expected = database === "ALT_DB" ? "COL_100" : "COL_1";
        const stale = database === "ALT_DB" ? "COL_1" : "COL_100";
        check(items.some(item => item.label.toUpperCase() === expected), name + " missing " + expected);
        check(!items.some(item => item.label.toUpperCase() === stale), name + " leaked " + stale);
      });
      results.push({ stage: "typing", doc: name, ...timing });
      enforceBudget("typing", name, timing);
    }
  }

  for (const doc of docs) {
    const textDocument = TextDocument.create(
      `benchmark://${doc.name}.sql`,
      "sql",
      1,
      doc.sql,
    );
    const position = Position.create(
      Math.max(0, doc.actualLines - 2),
      10,
    );

    {
      const timing = await benchmarkAsync(async () => {
        await completionEngine.provideCompletionItems(
          textDocument,
          position,
          CompletionTriggerKind.Invoked,
        );
      });
      results.push({ stage: "completion", doc: doc.name, ...timing });
      enforceBudget("completion", doc.name, timing);
    }

    {
      const timing = await benchmarkAsync(async () => {
        await provideHover(textDocument, { position }, hoverDeps, metadata);
      });
      results.push({ stage: "hover", doc: doc.name, ...timing });
      enforceBudget("hover", doc.name, timing);
    }

    {
      const timing = await benchmarkAsync(() => {
        const symbol = resolveSqlRenameSymbolWithSession(
          documentParseSession,
          toDocumentParseRequest(textDocument, doc.sql, "netezza"),
          textDocument.offsetAt(position),
        );
        void (
          symbol?.occurrences.find((occurrence) => occurrence.role === "definition") ??
          symbol?.target
        );
      });
      results.push({ stage: "definition", doc: doc.name, ...timing });
      enforceBudget("definition", doc.name, timing);
    }

    {
      const timing = await benchmarkAsync(() => {
        const symbol = resolveSqlRenameSymbolWithSession(
          documentParseSession,
          toDocumentParseRequest(textDocument, doc.sql, "netezza"),
          textDocument.offsetAt(position),
        );
        void symbol?.occurrences;
      });
      results.push({ stage: "references", doc: doc.name, ...timing });
      enforceBudget("references", doc.name, timing);
    }

    {
      const timing = await benchmarkAsync(async () => {
        await inlayEngine.provideInlayHints(textDocument, {
          start: Position.create(0, 0),
          end: Position.create(textDocument.lineCount, 0),
        });
      });
      results.push({ stage: "inlay", doc: doc.name, ...timing });
      enforceBudget("inlay", doc.name, timing);
    }

    {
      const timing = await benchmarkAsync(() => {
        diagnosticsValidator.validate(doc.sql);
      });
      results.push({ stage: "diagnostics", doc: doc.name, ...timing });
      enforceBudget("diagnostics", doc.name, timing);
    }
  }

  for (const tableCount of [200, 1000]) {
    for (const context of ["ordinary", "join"]) {
      const sql = context === "ordinary"
        ? "SELECT * FROM "
        : "SELECT * FROM TABLE_0 T JOIN ";
      const textDocument = TextDocument.create(
        `benchmark://completion-${context}-${tableCount}.sql`,
        "sql",
        1,
        sql,
      );
      const position = Position.create(0, sql.length);
      const complete = async () => {
        await completionEngine.provideCompletionItems(
          textDocument,
          position,
          context === "join"
            ? CompletionTriggerKind.TriggerCharacter
            : CompletionTriggerKind.Invoked,
        );
      };

      {
        const timing = await benchmarkColdCompletionAsync(
          metadata,
          () => metadata.resetScenario(tableCount),
          complete,
        );
        results.push({ stage: "completion", doc: `${context}-${tableCount}-cold`, ...timing });
        enforceBudget("completion", `${context}-${tableCount}-cold`, timing);
      }

      {
        const timing = await benchmarkWarmCompletionAsync(metadata, complete);
        results.push({ stage: "completion", doc: `${context}-${tableCount}-warm`, ...timing });
        enforceBudget("completion", `${context}-${tableCount}-warm`, timing);
      }
    }
  }

  const xlargeDoc = docs.find((doc) => doc.name.includes("3000"));
  if (xlargeDoc) {
    const { timing, validatedStatements } =
      await benchmarkIncrementalDiagnostics(
        diagnosticsValidator,
        documentParseSession,
        validationProfile,
        xlargeDoc.sql,
      );

    results.push({
      stage: "diagnostics",
      doc: `${xlargeDoc.name}-incremental-edit`,
      ...timing,
      validatedStatements,
    });
    enforceBudget("diagnostics", `${xlargeDoc.name}-incremental-edit`, timing);
    check(validatedStatements > 0, `incremental diagnostics validatedStatements ${validatedStatements} must be > 0`);
    check(validatedStatements <= 2, `incremental diagnostics validatedStatements ${validatedStatements} must be <= 2`);
  }

  if (xlargeDoc) {
    const textDocument = TextDocument.create(
      `benchmark://${xlargeDoc.name}-symbols.sql`,
      "sql",
      1,
      xlargeDoc.sql,
    );
    const position = Position.create(
      Math.max(0, xlargeDoc.actualLines - 2),
      10,
    );
    const offset = textDocument.offsetAt(position);
    const parseRequest = toDocumentParseRequest(textDocument, xlargeDoc.sql, "netezza");
    documentParseSession.clear();

    resolveSqlRenameSymbolWithSession(documentParseSession, parseRequest, offset);
    resolveSqlRenameSymbolWithSession(documentParseSession, parseRequest, offset + 1);
    const dedupStats = documentParseSession.getParseCacheStats();
    const parseCalls = dedupStats.misses;

    results.push({
      stage: "definition",
      doc: `${xlargeDoc.name}-symbol-parse-dedup`,
      medianMs: 0,
      p95Ms: 0,
      parseCalls,
    });

    check(parseCalls === 1, `symbol-parse-dedup parse misses ${parseCalls} must be 1`);
    check(dedupStats.hits >= 1, `symbol-parse-dedup second resolve must hit the cache (hits=${dedupStats.hits})`);
  }

  if (xlargeDoc) {
    const textDocument = TextDocument.create(
      `benchmark://${xlargeDoc.name}-multi.sql`,
      "sql",
      1,
      xlargeDoc.sql,
    );
    const position = Position.create(
      Math.max(0, xlargeDoc.actualLines - 2),
      10,
    );
    documentParseSession.clear();

    diagnosticsValidator.validateWithSession(
      xlargeDoc.sql,
      documentParseSession,
      {
        documentUri: textDocument.uri,
        documentVersion: textDocument.version,
        sql: xlargeDoc.sql,
        databaseKind: "netezza",
        validationProfile,
      },
    );
    await completionEngine.provideCompletionItems(
      textDocument,
      position,
      CompletionTriggerKind.Invoked,
    );
    await inlayEngine.provideInlayHints(textDocument, {
      start: Position.create(0, 0),
      end: Position.create(textDocument.lineCount, 0),
    });

    const multiStats = documentParseSession.getParseCacheStats();
    const parseCalls = multiStats.misses;
    // The full-document parse must be shared: asking the session for the
    // full text again must be a cache hit, not another parse miss.
    documentParseSession.getParseResult(
      toDocumentParseRequest(textDocument, xlargeDoc.sql, "netezza"),
    );
    const fullDocumentParseCalls =
      documentParseSession.getParseCacheStats().misses - multiStats.misses;

    results.push({
      stage: "diagnostics",
      doc: `${xlargeDoc.name}-multi-feature`,
      medianMs: 0,
      p95Ms: 0,
      parseCalls,
    });

    check(parseCalls > 0, `multi-feature parse misses ${parseCalls} must be > 0`);
    check(
      fullDocumentParseCalls === 0,
      `multi-feature full document must be served from the shared session parse (extra misses=${fullDocumentParseCalls})`,
    );
  }

  writeResults(results);

  if (failures.length > 0) {
    throw new Error(`LSP feature benchmark failures:\n  ${failures.join("\n  ")}`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
