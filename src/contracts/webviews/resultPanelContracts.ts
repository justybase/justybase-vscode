import type { ExploreRequest, ExploreResponse } from '@justybase/contracts';
import type { ExcelExportMetadata, ExportMetadata } from '../../export/exportManager';
import type { ResultFormattingPayload, ResultFormattingUpdateRequest } from '../../results/resultFormattingTypes';
import type {
    DiskAggregationRequest,
    DiskAggregationResult,
    DiskDistinctValue,
    DiskGroupLevel,
    DiskGroupPathItem,
    DiskGroupQueryResult,
    DiskGroupStatsRequest,
    DiskGroupStatsResult,
    DiskQuerySpec,
} from '../../core/resultDataProvider/types';
import type {
    DatabaseAggregationRequest,
    DatabaseAggregationResult,
} from '../../results/databaseAggregationSql';
import type {
    DatabaseGroupingRequest,
    DatabaseGroupingResultColumn,
} from '../../results/databaseGroupingSql';
import type {
    ExploreFilterModel,
} from '../../results/explore/exploreFilters';
import type {
    FullStatisticName,
} from '../../results/explore/fullStatisticsSql';
import type {
    ExplorePivotConfig,
} from '../../results/explore/pivotSqlBuilder';
import type {
    ExploreComposerConfig,
} from '../../results/explore/composerSql';

export type ResultPanelExportFormat = 'csv' | 'csv.gz' | 'csv.zst' | 'json' | 'xml' | 'sql' | 'markdown' | 'parquet';
export type ResultPanelExportRowScope = 'loaded' | 'all';

export type ResultPanelExecutionState =
    | 'idle'
    | 'loading'
    | 'finalizing'
    | 'success'
    | 'error'
    | 'cancelled'
    | 'retrying';

export interface ResultPanelHydrationMetricsPayload {
    durationMs: number;
    payloadBytes?: number;
    activeSource: string | null;
    resultSetCount: number;
    totalRowCount: number;
    executionState: ResultPanelExecutionState;
}

export interface ResultPanelTraceEventPayload {
    phase: string;
    sourceUri?: string;
    command?: string;
    resultSetIndex?: number;
    resultSetCount?: number;
    rowCount?: number;
    totalRows?: number;
    isLog?: boolean;
    isFirstChunk?: boolean;
    isLastChunk?: boolean;
    visible?: boolean;
    ready?: boolean;
    viewportWidth?: number;
    viewportHeight?: number;
    scrollTop?: number;
    scrollLeft?: number;
    scrollAnchorIndex?: number;
    firstVisibleRowIndex?: number;
    reason?: string;
    delivered?: boolean;
    error?: string;
    webviewSeq?: number;
}

/**
 * Test-only request/response messages used by the real Extension Host
 * regression runner. They are intentionally not contributed as VS Code
 * commands and are enabled only by the bounded result-panel trace flag.
 */
export interface ResultPanelTestBridgeRequest {
    command: 'testBridge';
    requestId: string;
    action: string;
    args?: unknown;
    [key: string]: unknown;
}

export interface ResultPanelTestBridgeResult {
    command: 'testBridgeResult';
    requestId: string;
    action: string;
    ok: boolean;
    result?: unknown;
    error?: string;
}

export type UxPerfMetaValue = string | number | boolean | null;

export interface UxPerfDocContextPayload {
    uri?: string;
    chars?: number;
    lines?: number;
    ver?: number;
}

export interface UxPerfEventPayload {
    op: string;
    phase: string;
    traceId?: string;
    durationMs?: number;
    doc?: UxPerfDocContextPayload;
    meta?: Record<string, UxPerfMetaValue>;
}

export interface SelectionStatsPayload {
    cellCount: number;
    type: 'numeric' | 'date' | 'text' | 'mixed';
    count?: number;
    distinctCount?: number;
    sum?: number;
    min?: string | number;
    max?: string | number;
}

export interface SelectionStatsCalculatingPayload {
    state: 'calculating';
}

export type SelectionStatsUpdatePayload = SelectionStatsPayload | SelectionStatsCalculatingPayload;

export interface ResultPanelViewData {
    sqlQueueJson?: string;
    sourcesJson: string;
    pinnedSourcesJson: string;
    pinnedResultsJson: string;
    activeSourceJson: string;
    resultSetsMsgPack: Uint8Array;
    activeResultSetIndex: number;
    executingSourcesJson: string;
    formatSettings: ResultFormattingPayload;
    queryRowLimit: number;
    maxDataResults: number;
    /** When true, webview may cap streamed rows above DISK_BACKED_WEBVIEW_STREAM_CAP (host-aligned). */
    diskBackedStreamCapEnabled: boolean;
    /** Bumps whenever active-source result data changes; used to avoid stale hydrate dedup. */
    dataVersion?: number;
    /** Sources whose current execution delivered all rows but is still finalizing on the host. */
    streamingCompletedSourcesJson?: string;
    /** Enables bounded result-panel diagnostics for controlled regression runs. */
    resultPanelTraceEnabled?: boolean;
    /** Changes only when the host answers a webview state-recovery request. */
    resultSyncVersion?: number;
}

export type ResultPanelWebviewToHostMessage =
  | { command: 'ready' }
  | { command: 'sqlQueueAction'; sourceKey: string; action: string; jobId?: string }
  | { command: 'migrateResult'; sourceUri: string; resultSetIndex: number }
  | { command: 'logRowsApplied'; sourceUri: string; executionTimestamp: number; totalRows: number }
  | { command: 'requestLogSync'; sourceUri: string; executionTimestamp?: number; currentRows: number }
  | { command: 'requestResultSync'; sourceUri: string; reason: string }
  | { command: 'selectAll' }
  | { command: 'reportHydrationMetrics'; metrics: ResultPanelHydrationMetricsPayload }
  | { command: 'reportResultPanelTrace'; event: ResultPanelTraceEventPayload }
  | ResultPanelTestBridgeResult
  | { command: 'reportUxPerf'; event: UxPerfEventPayload }
    | { command: 'describeWithCopilot'; data: unknown; sql?: string }
    | { command: 'fixSqlError'; errorMessage: string; sql: string }
    | { command: 'initiateExport'; data: ExportMetadata }
    | {
        command: 'initiateExportWithSelection';
        data: ExportMetadata;
        format: string;
        destination: string;
        rowScope?: ResultPanelExportRowScope;
      }
    | { command: 'queryLocallyDuckDB'; data: ExportMetadata }
    | { command: 'exportJupyterNotebook'; sourceUri: string; resultSetIndex: number }
    | { command: 'exportCsv'; data: string | ExportMetadata }
    | { command: 'openInExcel'; data: unknown; sql?: string }
    | { command: 'openInFilePreview'; data: unknown; sql?: string }
    | { command: 'addFileToDataWorkspace' }
    | { command: 'copyAsExcel'; data: unknown; sql?: string }
    | { command: 'openInExcelXlsx'; data: unknown; sql?: string }
    | { command: 'exportAllResultSetsToExcel'; data: ExcelExportMetadata }
    | { command: 'exportJson'; data: string | ExportMetadata }
    | { command: 'exportXml'; data: string | ExportMetadata }
    | { command: 'exportSqlInsert'; data: string | ExportMetadata }
    | { command: 'exportMarkdown'; data: string | ExportMetadata }
    | { command: 'exportParquet'; data: string | ExportMetadata }
    | {
        command: 'exportToMdFile';
        data: { sourceUri: string; mdDocument: string; resultSetIndices?: number[]; rowScope?: ResultPanelExportRowScope };
      }
    | {
        command: 'export';
        format: ResultPanelExportFormat;
        sourceUri: string;
        resultSetIndex: number;
        rowIndices?: number[];
        columnIds?: string[];
        /** Test-only absolute destination; normal UI continues to use the save dialog. */
        destination?: string;
    }
    | { command: 'switchSource'; sourceUri: string }
    | { command: 'togglePin'; sourceUri: string }
    | { command: 'toggleResultPin'; sourceUri: string; resultSetIndex: number; resultSetId?: string }
    | { command: 'switchToPinnedResult'; resultId: string }
    | { command: 'unpinResult'; resultId: string }
    | { command: 'closeSource'; sourceUri: string }
    | { command: 'closeResult'; sourceUri: string; resultSetIndex: number; resultSetId?: string }
    | { command: 'refreshResult'; sourceUri: string; resultSetIndex: number; limitValue?: string }
    | { command: 'clearRefreshFailure'; sourceUri: string; resultSetIndex: number }
    | {
        command: 'requestDatabaseAggregations';
        sourceUri: string;
        resultSetIndex: number;
        requestId: number;
        aggregations: DatabaseAggregationRequest[];
        querySpec?: DiskQuerySpec;
        timeoutSeconds?: number;
        isRetry?: boolean;
      }
    | {
        command: 'requestDatabaseFilterValues';
        sourceUri: string;
        resultSetIndex: number;
        columnIndex: number;
        requestId: number;
        querySpec?: DiskQuerySpec;
        timeoutSeconds?: number;
        isRetry?: boolean;
      }
    | {
        command: 'applyDatabaseFilter';
        sourceUri: string;
        resultSetIndex: number;
        requestId: number;
        querySpec?: DiskQuerySpec;
        timeoutSeconds?: number;
        isRetry?: boolean;
      }
    | {
        command: 'openRelatedRows';
        sourceUri: string;
        resultSetIndex: number;
        rowIndex: number;
        columnIndex: number;
      }
    | { command: 'closeAllResults'; sourceUri: string }
    | { command: 'cancelQuery'; sourceUri: string; currentRowCounts?: number[] }
    | { command: 'copyToClipboard'; text: string }
    | { command: 'info'; text: string }
    | { command: 'error'; text: string }
    | { command: 'focusView' }
    | { command: 'setContext'; key: string; value: unknown }
    | { command: 'clearLogs'; sourceUri: string }
    | { command: 'switchResultSet'; sourceUri: string; resultSetIndex: number; resultSetId?: string }
    | { command: 'selectionStatsChanged'; stats: SelectionStatsUpdatePayload | null }
    | { command: 'insertCellContent'; text: string; dataType?: string; sqlText?: string }
    | ({ command: 'updateResultFormatting' } & ResultFormattingUpdateRequest)
    | {
        command: 'saveEdits';
        sourceUri: string;
        resultSetIndex: number;
        editSource: { db?: string; schema?: string; table: string };
        edits: { rowIndex: number; columnIndex: number; newValue: unknown }[];
        deleteRowIndices?: number[];
      }
    | { command: 'webviewFocused' }
    | { command: 'webviewBlurred' }
    | { command: 'updateGridFontFamily'; fontFamily: string }
    | { command: 'updateGridFontSize'; fontSize: number }
    | { command: 'saveChartImage'; dataUrl: string; fileName?: string }
    | {
        command: 'requestRows';
        sourceUri: string;
        resultSetIndex: number;
        offset: number;
        limit: number;
        requestId: number;
        querySpec?: DiskQuerySpec;
    }
    | {
        command: 'diskQuery';
        sourceUri: string;
        resultSetIndex: number;
        requestId: number;
        action: 'window' | 'count' | 'distinct' | 'aggregate' | 'group' | 'groupStats';
        querySpec?: DiskQuerySpec;
        offset?: number;
        limit?: number;
        columnIndex?: number;
        distinctLimit?: number;
        aggregations?: DiskAggregationRequest[];
        grouping?: DiskGroupLevel[];
        groupStats?: DiskGroupStatsRequest;
        groupPath?: DiskGroupPathItem[];
    }
    | { command: 'moveToDisk'; sourceUri: string; resultSetIndex: number }
    | { command: 'moveAllToDisk'; sourceUri: string }
    | {
        command: 'requestDatabaseGrouping';
        sourceUri: string;
        resultSetIndex: number;
        requestId: number;
        grouping: DatabaseGroupingRequest;
        timeoutSeconds?: number;
    }
    | { command: 'cancelDatabaseGrouping'; sourceUri: string; resultSetIndex: number; requestId: number }
    | {
        command: 'previewDatabaseGrouping';
        sourceUri: string;
        resultSetIndex: number;
        requestId: number;
        grouping: DatabaseGroupingRequest;
    }
    | {
        command: 'requestExploreFullStats';
        sourceUri: string;
        resultSetIndex: number;
        requestId: number;
        columnIndex: number;
        filters?: ExploreFilterModel;
        timeoutSeconds?: number;
    }
    | {
        command: 'requestExplorePivot';
        sourceUri: string;
        resultSetIndex: number;
        requestId: number;
        pivot: ExplorePivotConfig;
        timeoutSeconds?: number;
    }
    | {
        command: 'previewExplorePivot';
        sourceUri: string;
        resultSetIndex: number;
        requestId: number;
        pivot: ExplorePivotConfig;
        pivotValues: string[];
    }
    | {
        command: 'requestExploreComposer';
        sourceUri: string;
        resultSetIndex: number;
        requestId: number;
        composer: ExploreComposerConfig;
        timeoutSeconds?: number;
    }
    | {
        command: 'previewExploreComposer';
        sourceUri: string;
        resultSetIndex: number;
        requestId: number;
        composer: ExploreComposerConfig;
    }
    | {
        command: 'previewExploreFilteredSql';
        sourceUri: string;
        resultSetIndex: number;
        requestId: number;
        filters: ExploreFilterModel;
    }
    | ({ command: 'requestExploreOperation' } & ExploreRequest)
    | { command: 'cancelExploreOperation'; requestId: number }
    | {
        command: 'openExploreSqlInEditor';
        sql: string;
        label?: string;
    }
    | {
        command: 'columnAction';
        sourceUri: string;
        resultSetIndex: number;
        action: 'copyQualifiedName' | 'addToSelect' | 'commentOnColumn' | 'findReferences' | 'toggleFavorite';
        columnName: string;
        editSource?: { db?: string; schema?: string; table: string };
    };

export type ResultPanelHostToWebviewMessage =
    | { command: 'exploreOperationResult'; requestId: number; resultSetId?: string; result?: ExploreResponse; error?: string }
  | { command: 'sqlQueueState'; lanesJson: string }
  | { command: 'hydrate'; data: ResultPanelViewData; uxTraceId?: string }
  | ResultPanelTestBridgeRequest
    | {
      command: 'setActiveSource';
      sourceUri: string;
      activeResultSetIndex: number;
      executingSourcesJson: string;
      sourcesJson: string;
      pinnedSourcesJson: string;
      pinnedResultsJson?: string;
      formatSettings?: ResultFormattingPayload;
      diskBackedStreamCapEnabled?: boolean;
      /** Sources whose current execution delivered all rows but is still finalizing on the host. */
      streamingCompletedSourcesJson?: string;
      uxTraceId?: string;
    }
  | { command: 'uxPerfSession'; active: boolean }
  | { command: 'focusGrid' }
  | { command: 'saveScrollState' }
  | { command: 'refreshView' }
  | { command: 'copySelection'; copyFormat?: 'tabbed' | 'markdown' | 'csv' | 'csv-semicolon' }
  | { command: 'updateCopyFormat'; copyFormat: 'tabbed' | 'markdown' | 'csv' | 'csv-semicolon' }
  | { command: 'updateDefaultExcelFormat'; defaultExcelFormat: 'xlsb' | 'xlsx' }
  | { command: 'selectAll' }
    | { command: 'cancelExecution'; sourceUri: string }
    | {
        command: 'appendRows';
        sourceUri?: string;
        resultSetIndex: number;
        rows: Uint8Array | unknown[][];
        totalRows: number;
        isLastChunk: boolean;
        limitReached: boolean;
        isLog?: boolean;
        /** Log-only cursor used to detect gaps and make retries idempotent. */
        fromRow?: number;
        /** Identifies the current log execution when isLog is true. */
        logExecutionTimestamp?: number;
        isFirstChunk?: boolean;
        columns?: { name: string; type?: string; scale?: number }[];
        sql?: string;
        refreshSql?: string;
        executionTimestamp?: number;
        /** Stable host-issued identity for the result being streamed. */
        resultSetId?: string;
        /** Monotonic sequence of tabular append messages for this result. */
        chunkSequence?: number;
        /** Mirrors host isDiskBackedResultsAvailable — webview caps rows only when true. */
        diskBackedStreamCapEnabled?: boolean;
        /** This append belongs to one result in a document-owned concurrent workspace. */
        workspace?: boolean;
    }
    | {
        command: 'streamingComplete';
        sourceUri: string;
        resultSetIndex: number;
        totalRows: number;
        limitReached: boolean;
        resultSetId?: string;
        lastChunkSequence?: number;
        /** Completion applies to this result only; sibling executions may still be streaming. */
        workspace?: boolean;
    }
    | { command: 'switchToResultSet'; resultSetIndex: number }
    | { command: 'resultFormattingState'; data: ResultFormattingPayload }
    | { command: 'saveEdits'; sourceUri: string; resultSetIndex: number; editSource: unknown; edits: unknown[]; deleteRowIndices?: number[] }
    | {
        command: 'diskBackedActivate';
        sourceUri: string;
        resultSetIndex: number;
        resultSetId?: string;
        totalRows: number;
        columns: { name: string; type?: string; scale?: number }[];
        rows: Uint8Array | unknown[][];
        limitReached: boolean;
    }
    | {
        command: 'rowCountUpdate';
        sourceUri: string;
        resultSetIndex: number;
        resultSetId?: string;
        totalRows: number;
        limitReached: boolean;
    }
    | {
        command: 'rowWindow';
        sourceUri: string;
        resultSetIndex: number;
        offset: number;
        rows: Uint8Array | unknown[][];
        requestId: number;
        totalRows?: number;
        filteredCount?: number;
    }
    | {
        command: 'diskQueryResult';
        sourceUri: string;
        resultSetIndex: number;
        requestId: number;
        action: 'window' | 'count' | 'distinct' | 'aggregate' | 'group' | 'groupStats';
        rows?: Uint8Array | unknown[][];
        offset?: number;
        filteredCount?: number;
        totalRows?: number;
        distinctValues?: DiskDistinctValue[];
        distinctTruncated?: boolean;
        aggregations?: DiskAggregationResult[];
        groupResult?: DiskGroupQueryResult;
        groupStatsResult?: DiskGroupStatsResult;
    }
    | {
        command: 'databaseAggregationResult';
        sourceUri: string;
        resultSetIndex: number;
        requestId: number;
        aggregations?: DatabaseAggregationResult[];
        error?: string;
    }
    | {
        command: 'databaseFilterValuesResult';
        sourceUri: string;
        resultSetIndex: number;
        columnIndex: number;
        requestId: number;
        values?: DiskDistinctValue[];
        truncated?: boolean;
        error?: string;
    }
    | {
        command: 'databaseFilterApplyResult';
        sourceUri: string;
        resultSetIndex: number;
        requestId: number;
        error?: string;
    }
    | {
        command: 'databaseGroupingResult';
        sourceUri: string;
        resultSetIndex: number;
        requestId: number;
        columns?: DatabaseGroupingResultColumn[];
        rows?: unknown[][];
        totalRows?: number;
        truncated?: boolean;
        sql?: string;
        error?: string;
    }
    | {
        command: 'databaseGroupingPreviewResult';
        sourceUri: string;
        resultSetIndex: number;
        requestId: number;
        sql?: string;
        error?: string;
    }
    | {
        command: 'exploreFullStatsResult';
        requestId: number;
        columnIndex: number;
        values?: Partial<Record<FullStatisticName, number | null>>;
        percentilesUnavailable?: boolean;
        stddevUnavailable?: boolean;
        sql?: string;
        error?: string;
    }
    | {
        command: 'explorePivotResult';
        requestId: number;
        columns?: Array<{ name: string; type?: string; kind: 'row' | 'value' }>;
        rows?: unknown[][];
        totalRows?: number;
        pivotValues?: string[];
        truncated?: boolean;
        sql?: string;
        error?: string;
    }
    | {
        command: 'explorePivotPreviewResult';
        requestId: number;
        sql?: string;
        error?: string;
    }
    | {
        command: 'exploreComposerResult';
        requestId: number;
        columnIndexes?: {
            bucket: number;
            dimension: number | undefined;
            split: number | undefined;
            measure: number;
            previous: number | undefined;
        };
        rows?: unknown[][];
        sql?: string;
        error?: string;
    }
    | {
        command: 'exploreComposerPreviewResult';
        requestId: number;
        sql?: string;
        error?: string;
    }
    | {
        command: 'exploreFilteredSqlPreviewResult';
        requestId: number;
        sql?: string;
        error?: string;
    };

export type ResultPanelInboundMessage = ResultPanelWebviewToHostMessage;
export type ResultPanelOutboundMessage = ResultPanelHostToWebviewMessage;

export const RESULT_PANEL_WEBVIEW_TO_HOST_COMMANDS = ['sqlQueueAction', 'openRelatedRows',
  'ready',
  'migrateResult',
  'logRowsApplied',
  'requestLogSync',
  'requestResultSync',
  'selectAll',
  'reportHydrationMetrics',
  'reportResultPanelTrace',
  'testBridgeResult',
  'reportUxPerf',
  'describeWithCopilot',
  'fixSqlError',
  'initiateExport',
  'initiateExportWithSelection',
  'queryLocallyDuckDB',
  'exportJupyterNotebook',
  'exportCsv',
  'openInExcel',
  'openInFilePreview',
  'addFileToDataWorkspace',
  'copyAsExcel',
  'openInExcelXlsx',
  'exportAllResultSetsToExcel',
  'exportJson',
  'exportXml',
  'exportSqlInsert',
  'exportMarkdown',
  'exportParquet',
  'exportToMdFile',
  'export',
  'switchSource',
  'togglePin',
  'toggleResultPin',
  'switchToPinnedResult',
  'unpinResult',
  'closeSource',
  'closeResult',
  'refreshResult',
  'clearRefreshFailure',
  'requestDatabaseAggregations',
  'requestDatabaseFilterValues',
  'applyDatabaseFilter',
  'closeAllResults',
  'cancelQuery',
  'copyToClipboard',
  'info',
  'error',
  'focusView',
  'setContext',
  'clearLogs',
  'switchResultSet',
  'selectionStatsChanged',
  'insertCellContent',
  'updateResultFormatting',
  'saveEdits',
  'updateGridFontFamily',
  'updateGridFontSize',
  'saveChartImage',
  'webviewFocused',
  'webviewBlurred',
  'requestRows',
  'diskQuery',
  'moveToDisk',
  'moveAllToDisk',
  'requestDatabaseGrouping',
  'cancelDatabaseGrouping',
  'previewDatabaseGrouping',
  'requestExploreFullStats',
  'requestExplorePivot',
  'previewExplorePivot',
  'requestExploreComposer',
  'previewExploreComposer',
  'previewExploreFilteredSql',
  'requestExploreOperation',
  'cancelExploreOperation',
  'openExploreSqlInEditor',
  'columnAction'
] as const satisfies readonly ResultPanelWebviewToHostMessage['command'][];

export const RESULT_PANEL_HOST_TO_WEBVIEW_COMMANDS = ['exploreOperationResult','sqlQueueState',
  'hydrate',
  'testBridge',
  'setActiveSource',
  'uxPerfSession',
  'focusGrid',
  'saveScrollState',
  'refreshView',
  'copySelection',
  'updateCopyFormat',
  'updateDefaultExcelFormat',
  'selectAll',
  'cancelExecution',
  'appendRows',
  'streamingComplete',
  'switchToResultSet',
  'resultFormattingState',
  'saveEdits',
  'diskBackedActivate',
  'rowCountUpdate',
  'rowWindow',
  'diskQueryResult',
  'databaseAggregationResult',
  'databaseFilterValuesResult',
  'databaseFilterApplyResult',
  'databaseGroupingResult',
  'databaseGroupingPreviewResult',
  'exploreFullStatsResult',
  'explorePivotResult',
  'explorePivotPreviewResult',
  'exploreComposerResult',
  'exploreComposerPreviewResult',
  'exploreFilteredSqlPreviewResult'
] as const satisfies readonly ResultPanelHostToWebviewMessage['command'][];

export const RESULT_PANEL_INBOUND_COMMANDS = RESULT_PANEL_WEBVIEW_TO_HOST_COMMANDS;
export const RESULT_PANEL_OUTBOUND_COMMANDS = RESULT_PANEL_HOST_TO_WEBVIEW_COMMANDS;
