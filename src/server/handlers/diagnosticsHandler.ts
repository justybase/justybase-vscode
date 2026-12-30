import type { Connection } from "vscode-languageserver/node";
import type { TextDocument } from "vscode-languageserver-textdocument";
import {
  createPerformanceTimer,
  formatPerformanceEvent,
} from "../../services/perf/performanceEvents";
import { NETEZZA_UX_PERF_NOTIFICATION } from "../../lsp/protocol";
import {
  SqlValidator,
  DocumentParseSession,
  DocumentValidationSession,
} from "../../sqlParser";
import { SqlCoreBackedValidator } from "../../sqlParser/sqlCoreBackedValidator";
import type { SqlValidationService } from "../../sqlParser/validationService";
import {
  LSP_DIAGNOSTICS_CHAR_THRESHOLD,
  LSP_DIAGNOSTICS_LINE_THRESHOLD,
  LARGE_SCRIPT_LINT_DEBOUNCE_MS,
  LSP_LARGE_DIAGNOSTICS_LINE_THRESHOLD,
} from "../../sqlParser/validationConfig";
import {
  prepareIncrementalValidation,
  runValidationPipeline,
} from "../../sqlParser/validationPipeline";
import { groupDiagnosticsByStatement } from "../../sqlParser/statementIndex";
import type {
  StatementIndex,
  ValidationError,
} from "../../sqlParser";
import {
  getDatabaseSqlAuthoring,
} from "../../core/connectionFactory";
import type { RuleSeverityConfig } from "../../providers/linterRules";
import { isParserDiagnosticEnabled } from "../../providers/parserDiagnosticRuleConfig";
import { LspSchemaProvider } from "../lspSchemaProvider";
import type { MetadataBridge } from "../metadataBridge";
import {
  isDiagnosticsSuperseded,
  toDiagnostic,
} from "../diagnosticsUtils";

const LINT_DEBOUNCE_MS = 400;
const DIAGNOSTICS_SLOW_LOG_MS = 750;

export interface DiagnosticsHandlerDeps {
  connection: Connection;
  metadataBridge: MetadataBridge;
  documentParseSession: DocumentParseSession;
  documentValidationSession: DocumentValidationSession;
  /**
   * Optional overrides for the automatic-diagnostics cutoffs. Production uses
   * the shared `validationConfig` defaults; benchmarks and tests can raise the
   * cutoffs to measure the pipeline above the normal limits.
   */
  diagnosticsLimits?: {
    maxTextLength: number;
    maxLineCount: number;
  };
}

export interface DiagnosticsHandler {
  scheduleDiagnostics: (document: TextDocument) => void;
  clearScheduledDiagnostics: (documentUri: string) => void;
  onDocumentClosed: (documentUri: string) => void;
  dispose: () => void;
}

export function createDiagnosticsHandler(
  deps: DiagnosticsHandlerDeps,
): DiagnosticsHandler {
  const {
    connection,
    metadataBridge,
    documentParseSession,
    documentValidationSession,
    diagnosticsLimits,
  } = deps;
  const maxTextLength = diagnosticsLimits?.maxTextLength ?? LSP_DIAGNOSTICS_CHAR_THRESHOLD;
  const maxLineCount = diagnosticsLimits?.maxLineCount ?? LSP_DIAGNOSTICS_LINE_THRESHOLD;
  const lintTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const diagnosticsGeneration = new Map<string, number>();

  // A reopened URI can have the same document version as an outstanding request.
  let sequence = 0;
  const scheduleDiagnostics = (document: TextDocument): void => {
    clearScheduledDiagnostics(document.uri);
    const currentGen = ++sequence;
    diagnosticsGeneration.set(document.uri, currentGen);
    const debounceMs =
      document.lineCount > LSP_LARGE_DIAGNOSTICS_LINE_THRESHOLD
        ? LARGE_SCRIPT_LINT_DEBOUNCE_MS
        : LINT_DEBOUNCE_MS;
    const timer = setTimeout(() => {
      lintTimers.delete(document.uri);
      void publishDiagnostics(document, currentGen);
    }, debounceMs);
    lintTimers.set(document.uri, timer);
  };

  const clearScheduledDiagnostics = (documentUri: string): void => {
    const timer = lintTimers.get(documentUri);
    if (timer) {
      clearTimeout(timer);
      lintTimers.delete(documentUri);
    }
  };

  const dispose = (): void => {
    for (const timer of lintTimers.values()) {
      clearTimeout(timer);
    }
    lintTimers.clear();
    diagnosticsGeneration.clear();
  };

  async function publishDiagnostics(document: TextDocument, currentGen: number): Promise<void> {
    const sql = document.getText();
    if (
      sql.length > maxTextLength ||
      document.lineCount > maxLineCount
    ) {
      connection.sendDiagnostics({ uri: document.uri, diagnostics: [] });
      return;
    }
    const versionAtStart = document.version;
    const superseded = (): boolean => isDiagnosticsSuperseded(
      diagnosticsGeneration, document.uri, currentGen, document.version, versionAtStart,
    );
    const timer = createPerformanceTimer("lsp.request.diagnostics", {
      payloadSize: sql.length,
    });
    // The timer intentionally covers metadata context + cache warmup as well as
    // validation: this is the end-to-end latency a user observes after typing.
    // `duration_ms` in the performance event therefore includes those awaits.

    try {
      // Metadata failures must be handled here: everything below this point is
      // optional enrichment of a diagnostics result, never a reason to leak an
      // unhandled rejection out of the debounced timer.
      const initialContext = await metadataBridge.getContext(document.uri);
      if (superseded()) {
        logCancelledDiagnostics(connection.console, timer, document.uri);
        return;
      }
      const preparedForWarmup = prepareIncrementalValidation({
        databaseKind: initialContext.databaseKind,
        documentUri: document.uri,
        sql,
        validationSession: documentValidationSession,
        expandScriptContext: true,
      });
      const validationState = preparedForWarmup.validationState;
      const incrementalCandidate = !!preparedForWarmup.incrementalValidation;
      const initialDirtyIndices = preparedForWarmup.incrementalValidation?.dirtyIndices
        ?? validationState.nextIndex.statements.map((statement) => statement.index);
      const dirtySqlFragments = incrementalCandidate
        ? initialDirtyIndices
            .map((index) => validationState.nextIndex.statements[index]?.sql)
            .filter((statementSql): statementSql is string => !!statementSql)
        : undefined;

      const context = await metadataBridge.warmValidationCache(
        document.uri,
        sql,
        dirtySqlFragments,
      );
      const metadataEpoch = metadataBridge.getValidationMetadataEpoch(
        document.uri,
      );
      if (superseded()) {
        logCancelledDiagnostics(connection.console, timer, document.uri);
        return;
      }

      documentValidationSession.syncMetadataEpoch(document.uri, metadataEpoch);
      const schemaProvider = new LspSchemaProvider(
        metadataBridge,
        document.uri,
        context.effectiveDatabase,
        context.databaseKind,
      );
      const authoring = getDatabaseSqlAuthoring(context.databaseKind);
      const validator: SqlValidationService =
        !context.databaseKind || context.databaseKind === "netezza"
          ? new SqlCoreBackedValidator(schemaProvider, authoring.validation)
          : new SqlValidator(schemaProvider, authoring.validation, { serverVersionNum: context.serverVersionNum });
      const pipelineResult = await runValidationPipeline({
        sql,
        documentUri: document.uri,
        validationSession: documentValidationSession,
        parseSession: documentParseSession,
        parseRequest: {
          documentUri: document.uri,
          documentVersion: document.version,
          sql,
          databaseKind: context.databaseKind,
          validationProfile: getDatabaseSqlAuthoring(context.databaseKind)
            .validation,
        },
        validator,
        incremental: {
          metadataEpoch,
          expandScriptContext: true,
          requireFullCacheCoverage: true,
        },
      });
      const result = pipelineResult.validationResult;
      if (!result) {
        return;
      }
      const rulesConfig = await readLinterRulesConfig(connection, document.uri);
      const validationIssues = [...result.errors, ...result.warnings].filter(
        (issue) => isParserDiagnosticEnabled(issue.code, rulesConfig),
      );
      const diagnostics = validationIssues.map((issue) => {
        const diagnostic = toDiagnostic(issue);
        if (issue.suggestedFix) {
          diagnostic.data = { suggestedFix: issue.suggestedFix, documentVersion: versionAtStart };
        }
        return diagnostic;
      });
      const dirtyIndices =
        pipelineResult.dirtyIndices ??
        validationState.nextIndex.statements.map((statement) => statement.index);

      if (superseded()) {
        logCancelledDiagnostics(connection.console, timer, document.uri);
        return;
      }
      if (metadataBridge.getValidationMetadataEpoch(document.uri) !== metadataEpoch) {
        // Metadata advanced while this pass was running. Re-run instead of
        // silently dropping diagnostics or committing them under a stale epoch.
        scheduleDiagnostics(document);
        logCancelledDiagnostics(connection.console, timer, document.uri);
        return;
      }

      storeDiagnosticsByStatement(
        document.uri,
        validationState.nextIndex,
        validationIssues,
        metadataEpoch,
        documentValidationSession,
        dirtyIndices,
      );
      documentValidationSession.commitDocumentIndex(
        document.uri,
        validationState.nextIndex,
      );
      // Delay only parser errors adjacent to a dangling qualifier. Retain the
      // full statement cache and publish without re-parsing after a short pause.
      const immediate = diagnostics.filter((diagnostic) => {
        if (!String(diagnostic.code).startsWith("PAR")) return true;
        const offset = document.offsetAt(diagnostic.range.start);
        const nearby = sql.slice(Math.max(0, offset - 32), offset + 1);
        return !/[\w"`\]]\.[ \t]*.?$/.test(nearby);
      });
      connection.sendDiagnostics({ uri: document.uri, diagnostics: immediate });
      if (immediate.length !== diagnostics.length) {
        const delayed = setTimeout(() => {
          lintTimers.delete(document.uri);
          // Parser diagnostics are independent of metadata epoch; never drop
          // the delayed completion of the already-published set after a
          // metadata refresh. Only a newer edit/close may cancel it.
          if (!superseded()) connection.sendDiagnostics({ uri: document.uri, diagnostics });
        }, 800);
        lintTimers.set(document.uri, delayed);
      }

      const event = timer.finish({
        result: "ok",
        metadata: {
          document_uri: document.uri,
          diagnostic_count: diagnostics.length,
          validated_statements: dirtyIndices.length,
        },
      });
      if (event.duration_ms >= DIAGNOSTICS_SLOW_LOG_MS) {
        connection.console.log(formatPerformanceEvent(event));
      }
      void connection.sendNotification(NETEZZA_UX_PERF_NOTIFICATION, {
        op: "lsp.diagnostics",
        phase: "end",
        durationMs: event.duration_ms,
        doc: {
          uri: document.uri,
          chars: sql.length,
          ver: document.version,
        },
        meta: {
          diagnosticCount: diagnostics.length,
          validatedStatements: dirtyIndices.length,
          incremental: incrementalCandidate,
        },
      });
    } catch (error: unknown) {
      connection.console.error(
        `Failed to publish diagnostics for ${document.uri}: ${toErrorMessage(error)}`,
      );
      const errorEvent = timer.finish({
        result: "error",
        errorCode: "HANDLER_ERROR",
        metadata: {
          document_uri: document.uri,
          error_message: toErrorMessage(error),
        },
      });
      connection.console.log(formatPerformanceEvent(errorEvent));
      void connection.sendNotification(NETEZZA_UX_PERF_NOTIFICATION, {
        op: "lsp.diagnostics",
        phase: "end",
        durationMs: errorEvent.duration_ms,
        doc: {
          uri: document.uri,
          chars: sql.length,
          ver: document.version,
        },
        meta: {
          error: true,
          errorMessage: toErrorMessage(error),
        },
      });
    }
  }

  const onDocumentClosed = (documentUri: string): void => {
    clearScheduledDiagnostics(documentUri);
    diagnosticsGeneration.delete(documentUri);
  };

  return {
    scheduleDiagnostics,
    clearScheduledDiagnostics,
    onDocumentClosed,
    dispose,
  };
}

function logCancelledDiagnostics(
  logger: { log: (message: string) => void },
  timer: ReturnType<typeof createPerformanceTimer>,
  documentUri: string,
): void {
  const event = timer.finish({
    result: "cancelled",
    metadata: {
      document_uri: documentUri,
      reason: "superseded",
    },
  });
  if (event.duration_ms >= DIAGNOSTICS_SLOW_LOG_MS) {
    logger.log(formatPerformanceEvent(event));
  }
}

function storeDiagnosticsByStatement(
  documentUri: string,
  statementIndex: StatementIndex,
  diagnostics: ValidationError[],
  metadataEpoch: number,
  documentValidationSession: DocumentValidationSession,
  dirtyIndices: readonly number[],
): void {
  const dirty = new Set(dirtyIndices);
  const grouped = groupDiagnosticsByStatement(
    statementIndex.statements,
    diagnostics,
  );
  for (const statement of statementIndex.statements) {
    if (!dirty.has(statement.index)) {
      continue;
    }
    documentValidationSession.storeStatementDiagnostics(
      documentUri,
      statement,
      grouped.get(statement.index) ?? [],
      metadataEpoch,
    );
  }
}

function toErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

async function readLinterRulesConfig(
  connection: Connection,
  documentUri: string,
): Promise<Record<string, RuleSeverityConfig>> {
  try {
    const rules = await connection.workspace.getConfiguration({
      scopeUri: documentUri,
      section: "justybase.linter.rules",
    });
    if (rules && typeof rules === "object") {
      return rules as Record<string, RuleSeverityConfig>;
    }
  } catch (error: unknown) {
    connection.console.error(
      `Failed to read linter rules configuration: ${toErrorMessage(error)}`,
    );
  }
  return {};
}
