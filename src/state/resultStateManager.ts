import type { ExecutionLogDetails } from '../contracts/webviews/executionLogContracts';
import { compactSqlErrorMessage } from '@justybase/ui-core';
import * as vscode from 'vscode';
import { ResultSet } from '../types';
import { getLogger } from '../utils/logger';
import { getExtensionConfiguration } from '../compatibility/configuration';
import {
    getDiskBackedResultsSettings,
    getDiskBudgetBytes,
    getEffectiveSpillThreshold,
    isDiskBackedResultsAvailable,
} from '../core/resultDataProvider/diskBackedSettings';
import { diskBackedStoreRegistry, aggregateDiskBackedRows, countDiskBackedRows, distinctDiskBackedValues, queryDiskBackedGroupStats, queryDiskBackedGroups, queryDiskBackedRows } from '../core/resultDataProvider/diskBackedStoreRegistry';
import type { DiskAggregationRequest, DiskAggregationResult, DiskGroupLevel, DiskGroupPathItem, DiskGroupQueryResult, DiskGroupStatsRequest, DiskGroupStatsResult, DiskQuerySpec } from '../core/resultDataProvider/types';
import { detectEditSource } from '../results/editSourceDetector';
import { SqliteResultStore } from '../core/resultDataProvider/sqliteResultStore';
import { tempFileRegistry } from '../core/tempFileRegistry';
import {
    DISK_BACKED_FIRST_PAGE_SIZE,
    DISK_BACKED_WEBVIEW_STREAM_CAP,
    type DiskBackedActivateProps,
    type RowCountUpdateProps,
} from '../core/resultDataProvider/types';
import { createResultSetId, ensureResultSetId } from './resultSetIdentity';
import {
    ResultCoreStateAdapter,
    resultSetToCoreInput,
    type ResultCorePinSnapshot,
} from './resultCoreStateAdapter';

/** SQL truncation length for log entries */
const SQL_TRUNCATION_LENGTH = 200;

/** Human-readable size used by the disk-budget warning. */
function formatApproxBytes(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) {
        return '0 B';
    }
    const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
    let value = bytes;
    let unitIndex = 0;
    while (value >= 1024 && unitIndex < units.length - 1) {
        value /= 1024;
        unitIndex += 1;
    }
    const rounded = value >= 100 || unitIndex === 0 ? Math.round(value) : Math.round(value * 10) / 10;
    return `${rounded} ${units[unitIndex]}`;
}

function estimateValueBytes(value: unknown, depth = 0): number {
    if (value === null || value === undefined) return 1;
    if (typeof value === 'string') return Buffer.byteLength(value, 'utf8') + 16;
    if (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'boolean') return 16;
    if (value instanceof Date) return 16;
    if (Buffer.isBuffer(value)) return value.byteLength + 16;
    if (depth > 2) return 64;
    try {
        return Buffer.byteLength(JSON.stringify(value), 'utf8') + 32;
    } catch {
        return 64;
    }
}

function estimateRowsBytes(rows: unknown[][]): number {
    let bytes = 0;
    for (const row of rows) {
        bytes += 24;
        for (const value of row) bytes += estimateValueBytes(value);
    }
    return bytes;
}

interface ExecutionLogEntry {
    id: string;
    sql: string;
    truncatedSql: string;
    connectionName: string;
    startTime: number;
    endTime?: number;
    rowCount?: number;
    status: 'running' | 'success' | 'error' | 'cancelled' | 'retrying';
    errorMessage?: string;
}

const TERMINAL_EXECUTION_LOG_STATUSES = new Set<ExecutionLogEntry['status']>([
    'success',
    'error',
    'cancelled',
]);

type AppendStreamingResult =
    | { type: 'incremental'; props: AppendRowsMessage }
    | { type: 'diskBackedActivate'; props: DiskBackedActivateProps }
    | { type: 'rowCountUpdate'; props: RowCountUpdateProps }
    | { type: 'ignore' };

export interface StartExecutionOptions {
    /** Preserve existing tabs for an overlapping submission without creating manual pins. */
    preserveExistingResults?: boolean;
    /** Legacy explicit pin promotion, retained for callers that request durable pins. */
    pinExistingResults?: boolean;
}

interface AppendRowsMessage {
    command: 'appendRows';
    resultSetIndex: number;
    rows: unknown[][];
    totalRows: number;
    isLastChunk: boolean;
    limitReached: boolean;
    isFirstChunk?: boolean;
    isEditable?: boolean;
    editSource?: { db?: string; schema?: string; table: string } | null;
    columns?: { name: string; type?: string; scale?: number }[];
    sql?: string;
    refreshSql?: string;
    executionTimestamp?: number;
    resultSetId?: string;
}

interface LogAppendMessage {
    command: 'appendRows';
    sourceUri: string;
    resultSetIndex: number;
    rows: [string, string, ExecutionLogDetails?][];
    totalRows: number;
    fromRow: number;
    logExecutionTimestamp: number;
    isLastChunk: boolean;
    limitReached: boolean;
    isLog: true;
}

type OneChunk = {
    columns: { name: string; type?: string; scale?: number }[];
    rows: unknown[][];
    isFirstChunk: boolean;
    isLastChunk: boolean;
    totalRowsSoFar: number;
    limitReached: boolean;
    isCancelled?: boolean;
    fromRow?: number;
    chunkSequence?: number;
};

export interface PinnedResultInfo {
    sourceUri: string;
    resultSetIndex: number;
    timestamp: number;
    label: string;
}

export interface StreamingChunk {
    columns: { name: string; type?: string; scale?: number }[];
    rows: unknown[][];
    isFirstChunk: boolean;
    isLastChunk: boolean;
    totalRowsSoFar: number;
    limitReached: boolean;
}

export class ResultStateManager {
    // Map<sourceUri, resultSets[]>
    private _resultsMap: Map<string, ResultSet[]> = new Map();
    private _pinnedSources: Set<string> = new Set();
    // Map<resultId, {sourceUri, resultSetIndex, timestamp, label}>
    private _pinnedResults: Map<string, PinnedResultInfo> = new Map();
    private _autoPinnedResults: Set<string> = new Set(); // Track auto-pinned results for current execution
    private _activeSourceUri: string | undefined;
    private _activeResultSetIndexMap: Map<string, number> = new Map();
    private _resultIdCounter: number = 0;
    private _executingSources: Set<string> = new Set();
    private _cancelledSources: Set<string> = new Set();
    private _currentExecutionId: Map<string, number> = new Map(); // Track current execution per source
    private _resultCoreState = new ResultCoreStateAdapter();
    private _limitWarningShown: Set<string> = new Set(); // Track if limit warning was shown for current execution

    // Execution logs tracking
    private _executionLogs: Map<string, ExecutionLogEntry[]> = new Map(); // sourceUri -> logs
    /**
     * Plain `log()` rows emitted while no statement is running (e.g.
     * `Preparing SQL execution...`, `Connected...`, `Preparing query...`).
     * Buffered per source until the next `logExecutionStart()` assigns them
     * to a statement card, so the first run never renders loose lines above
     * its SUCCESS card and inter-statement lines never leak into the
     * previous terminal card.
     */
    private _pendingPreStatementLogs: Map<string, Array<{ timestamp: string; message: string }>> = new Map();
    /** `_executionLogs` length at the last `startExecution()` per source. */
    private _executionLogBatchStart: Map<string, number> = new Map();

    // Versioning for efficient updates
    private _dataVersions: Map<string, number> = new Map(); // Increment on metadata/data changes
    private _sentDataVersions: Map<string, number> = new Map(); // Last version sent to webview
    private _staleDataVersions: Set<string> = new Set(); // Track which sources need to be re-sent
    private _lastSentGlobalStateVersion: number = 0; // Tracks if global list of sources changed
    private _globalStateVersion: number = 0;

    // Track which source execution completed row streaming.
    // When all rows were sent incrementally to webview, skip full re-encode on finalize.
    private _streamingCompletedSources: Set<string> = new Set();

    // Event emitter for cancel notifications
    private _onDidCancel = new vscode.EventEmitter<string>();
    public readonly onDidCancel = this._onDidCancel.event;

    private _onDidSpillToDisk = new vscode.EventEmitter<DiskBackedActivateProps>();
    public readonly onDidSpillToDisk = this._onDidSpillToDisk.event;

    // Event emitter for state changes that might require view updates
    private _onDidChangeState = new vscode.EventEmitter<void>();
    public readonly onDidChangeState = this._onDidChangeState.event;

    private _panelVisible = true;
    private _lastAccessedAt = new Map<string, number>();
    private _idleSpillTimer: ReturnType<typeof setInterval> | null = null;
    private _disposed = false;

    constructor() {
        this._idleSpillTimer = setInterval(() => {
            if (!this._disposed) {
                this._runIdleSpillCheck();
            }
        }, 60_000);
        // Do not keep the process (or test workers) alive on account of the
        // background idle-spill timer; dispose() still clears it explicitly.
        this._idleSpillTimer.unref?.();
    }

    public dispose(): void {
        // Idempotent: owned timers are cancelled and nothing is rescheduled afterwards.
        this._disposed = true;
        this._lastAccessedAt.clear();
        this._manualLogsGroups.clear();
        this._executionGroups.clear();
        this._pendingPreStatementLogs.clear();
        this._executionLogBatchStart.clear();
        this.executionDocuments.clear();
        this.workspaceDocuments.clear();
        this.workspaceSelection.clear();
        this.workspaceAutoOwner.clear();
        if (this._idleSpillTimer) {
            clearInterval(this._idleSpillTimer);
            this._idleSpillTimer = null;
        }
    }

    private _resultAccessKey(sourceUri: string, resultSetIndex: number): string {
        return `${sourceUri}::${resultSetIndex}`;
    }

    public setPanelVisible(visible: boolean): void {
        if (this._disposed) {
            return;
        }
        const wasVisible = this._panelVisible;
        this._panelVisible = visible;
        if (wasVisible && !visible) {
            this._runIdleSpillCheck({ panelHidden: true });
        }
    }

    public touchResultSetAccess(sourceUri: string, resultSetIndex: number): void {
        if (this._disposed) {
            return;
        }
        this._lastAccessedAt.set(this._resultAccessKey(sourceUri, resultSetIndex), Date.now());
    }

    private _runIdleSpillCheck(options: { panelHidden?: boolean } = {}): void {
        if (this._disposed) {
            return;
        }
        const settings = getDiskBackedResultsSettings();
        if (!isDiskBackedResultsAvailable(settings) || settings.idleSpillMinutes <= 0) {
            return;
        }

        const idleMs = settings.idleSpillMinutes * 60_000;
        const now = Date.now();
        const activeSource = this._activeSourceUri;

        for (const [sourceUri, resultSets] of this._resultsMap.entries()) {
            const isActiveSource = sourceUri === activeSource;
            for (let resultSetIndex = 0; resultSetIndex < resultSets.length; resultSetIndex++) {
                const rs = resultSets[resultSetIndex];
                if (!rs || rs.isLog || rs.isError || rs.storageMode === 'sqlite') {
                    continue;
                }
                const rowCount = rs.totalRowCount ?? rs.data.length;
                if (rowCount < settings.idleSpillRowThreshold) {
                    continue;
                }

                const accessKey = this._resultAccessKey(sourceUri, resultSetIndex);
                const lastAccess = this._lastAccessedAt.get(accessKey) ?? rs.executionTimestamp ?? now;
                const idleFor = now - lastAccess;
                const spillImmediately = options.panelHidden === true && !this._panelVisible && !isActiveSource;
                if (!spillImmediately && idleFor < idleMs) {
                    continue;
                }

                const props = this.spillResultSetToDisk(
                    sourceUri,
                    rs,
                    resultSetIndex,
                    rowCount,
                    rs.limitReached === true,
                    true,
                );
                if (props) {
                    this._onDidSpillToDisk.fire(props);
                    getLogger().info(
                        `Idle spill for ${sourceUri} result ${resultSetIndex}: ${rowCount} rows`
                    );
                }
            }
        }
    }

    /**
     * Get the maximum number of data results from configuration
     */
    private getMaxDataResults(): number {
        const config = getExtensionConfiguration('results');
        return config.get<number>('maxDataResults', 50) ?? 50;
    }

    /**
     * Get the maximum number of pinned data results from configuration
     */
    private getMaxPinnedDataResults(): number {
        const config = getExtensionConfiguration('results');
        return config.get<number>('maxPinnedDataResults', 50) ?? 50;
    }

    public get resultsMap() {
        return this._resultsMap;
    }
    public get pinnedSources() {
        return this._pinnedSources;
    }
    public get pinnedResults() {
        return this._pinnedResults;
    }
    public get activeSourceUri() {
        return this._activeSourceUri;
    }
    public get executingSources() {
        return this._executingSources;
    }

    /** Structural result state shared with the web adapter and lifecycle tests. */
    public get resultCoreState() {
        return this._resultCoreState.state;
    }

    private _coreExecutionId(sourceUri: string): string | undefined {
        const executionId = this._currentExecutionId.get(sourceUri);
        return executionId === undefined ? undefined : String(executionId);
    }

    private _coreResultSetId(resultSet: ResultSet): string {
        return resultSet.resultSetId ?? `legacy-result-${resultSet.executionTimestamp ?? 0}`;
    }

    private _syncResultCoreSource(sourceUri: string): void {
        const resultSets = this._resultsMap.get(sourceUri) ?? [];
        const pins: ResultCorePinSnapshot[] = Array.from(this._pinnedResults.entries())
            .map(([resultId, info]) => ({
                resultId,
                sourceId: info.sourceUri,
                resultSetIndex: info.resultSetIndex,
                timestamp: info.timestamp,
                label: info.label,
                automatic: this._autoPinnedResults.has(resultId),
            }));
        this._resultCoreState.syncSource(
            sourceUri,
            resultSets,
            pins,
            this.getActiveResultSetIndex(sourceUri) ?? 0,
            this._executingSources.has(sourceUri),
            this._coreExecutionId(sourceUri),
        );
    }

    private _applyCoreStartExecution(sourceUri: string, executionId: string, logResultSetId: string): ReadonlySet<string> {
        this._syncResultCoreSource(sourceUri);
        const next = this._resultCoreState.apply({
            type: 'start-execution',
            sourceId: sourceUri,
            executionId,
            logResultSetId,
        });
        const source = next.sources.get(sourceUri);
        return new Set(source?.resultSets.filter(resultSet => !resultSet.isLog).map(resultSet => resultSet.resultSetId) ?? []);
    }

    private _syncResultCoreAfterMutation(sourceUri: string): void {
        this._syncResultCoreSource(sourceUri);
        if (this._activeSourceUri === sourceUri && this._resultCoreState.state.activeSourceId !== sourceUri) {
            this._resultCoreState.apply({ type: 'set-active-source', sourceId: sourceUri });
        }
    }

    /** Sources whose current execution delivered all rows to the webview. */
    public get streamingCompletedSources(): ReadonlySet<string> {
        return this._streamingCompletedSources;
    }

    /** Mark a source as having completed streaming (all rows sent incrementally to webview). */
    public markStreamingCompleted(sourceUri: string): void {
        this._streamingCompletedSources.add(sourceUri);
    }

    /** Check if a source completed streaming (incremental delivery). */
    public isStreamingCompleted(sourceUri: string): boolean {
        return this._streamingCompletedSources.has(sourceUri);
    }

    /** Clear streaming completed flag (e.g., on new execution). */
    public clearStreamingCompleted(sourceUri: string): void {
        this._streamingCompletedSources.delete(sourceUri);
    }

    public get globalStateVersion() {
        return this._globalStateVersion;
    }
    public get lastSentGlobalStateVersion() {
        return this._lastSentGlobalStateVersion;
    }
    public set lastSentGlobalStateVersion(v: number) {
        this._lastSentGlobalStateVersion = v;
    }

    public getDataVersion(sourceUri: string) {
        return this._dataVersions.get(sourceUri) || 0;
    }
    public getSentDataVersion(sourceUri: string) {
        return this._sentDataVersions.get(sourceUri) || -1;
    }
    public setSentDataVersion(sourceUri: string, version: number) {
        this._sentDataVersions.set(sourceUri, version);
    }
    public isStale(sourceUri: string) {
        return this._staleDataVersions.has(sourceUri);
    }
    public clearStale(sourceUri: string) {
        this._staleDataVersions.delete(sourceUri);
    }
    public markStale(sourceUri: string) {
        this._staleDataVersions.add(sourceUri);
    }
    public markAllStale() {
        for (const sourceUri of this._resultsMap.keys()) {
            this._staleDataVersions.add(sourceUri);
        }
    }
    private readonly workspaceDocuments = new Set<string>();
    private readonly executionDocuments = new Map<string, string>();
    /** Execution sources whose session belonged to another identity than the tab. */
    private readonly oneOffExecutions = new Map<string, string>();
    private readonly workspaceSelection = new Map<string, string>();
    private readonly workspaceAutoOwner = new Map<string, string>();

    /** Register ownership in submission order, before asynchronous execution preparation. */
    public registerExecutionSource(documentUri: string, executionUri: string): void {
        if (documentUri === executionUri) return;
        this.workspaceDocuments.add(documentUri);
        this.executionDocuments.set(executionUri, documentUri);
    }

    /**
     * Remember that a result source ran on another identity (Run As) so later
     * refresh/filter/export operations replay it on the same profile instead of
     * silently switching to the tab connection.
     */
    public markOneOffExecution(executionUri: string, connectionName: string): void {
        this.oneOffExecutions.set(executionUri, connectionName);
    }

    public getOneOffConnectionName(sourceUri: string): string | undefined {
        return this.oneOffExecutions.get(sourceUri);
    }

    public getDocumentUri(sourceUri: string): string {
        return this.executionDocuments.get(sourceUri) ?? sourceUri;
    }

    public isWorkspace(sourceUri: string): boolean {
        return this.workspaceDocuments.has(sourceUri);
    }

    public getWorkspaceSources(documentUri: string): string[] {
        return [documentUri, ...[...this.executionDocuments].filter(([, owner]) => owner === documentUri).map(([source]) => source)];
    }

    public getWorkspaceEntries(documentUri: string): { sourceUri: string; resultSetIndex: number; result: ResultSet }[] {
        const entries = this.getWorkspaceSources(documentUri).flatMap(sourceUri =>
            (this._resultsMap.get(sourceUri) ?? []).map((result, resultSetIndex) => ({ sourceUri, resultSetIndex, result })));
        const logs = entries.filter(entry => entry.result.isLog);
        const data = entries.filter(entry => !entry.result.isLog);
        if (!logs.length) return data;
        const log = { ...logs[0].result, data: logs.flatMap(entry => entry.result.data).slice(-1000), resultSetId: `workspace-log:${documentUri}` };
        return [{ sourceUri: documentUri, resultSetIndex: 0, result: log }, ...data];
    }

    public getWorkspaceResults(sourceUri: string): ResultSet[] {
        return this.isWorkspace(sourceUri) ? this.getWorkspaceEntries(sourceUri).map(entry => entry.result) : this._resultsMap.get(sourceUri) ?? [];
    }

    public resolveWorkspaceResult(sourceUri: string, index: number): { sourceUri: string; resultSetIndex: number } | undefined {
        if (!this.isWorkspace(sourceUri)) return { sourceUri, resultSetIndex: index };
        return this.getWorkspaceEntries(sourceUri)[index];
    }

    public beginWorkspaceExecution(documentUri: string, executionUri: string, preserve: boolean): void {
        if (!preserve) {
            for (const source of this.getWorkspaceSources(documentUri)) {
                const results = this._resultsMap.get(source) ?? [];
                for (let index = results.length - 1; index >= 0; index--) {
                    const manualPin = [...this._pinnedResults].some(([id, pin]) => pin.sourceUri === source && pin.resultSetIndex === index && !this._autoPinnedResults.has(id));
                    if (!results[index].isLog && !manualPin) this.closeResult(source, index, true);
                }
                // Archive idle executions without data into the document Logs
                // and release their synthetic stores. Manual pins keep their owner.
                if (source !== documentUri && source !== executionUri && results.length && results.every(result => result.isLog) && ![...this._pinnedResults].some(([id, pin]) => pin.sourceUri === source && !this._autoPinnedResults.has(id))) {
                    const documentResults = this._resultsMap.get(documentUri) ?? [];
                    let documentLog = documentResults.find(result => result.isLog);
                    if (!documentLog) {
                        documentLog = { ...results[0], data: [] };
                        ensureResultSetId(documentLog);
                        documentResults.unshift(documentLog);
                        this._resultsMap.set(documentUri, documentResults);
                    }
                    documentLog.data = [...documentLog.data, ...results.flatMap(result => result.data)].slice(-1000);
                    this.closeSource(source);
                }
            }
        }
        this.workspaceAutoOwner.set(documentUri, executionUri);
    }

    public getSelectedExecutionSource(documentUri: string): string | undefined {
        if (!this.isWorkspace(documentUri)) return undefined;
        const selected = this.getWorkspaceEntries(documentUri)[this.getActiveResultSetIndex(documentUri) ?? 0];
        return selected && !selected.result.isLog ? selected.sourceUri : this.workspaceAutoOwner.get(documentUri);
    }

    public getWorkspacePinnedResults(): { id: string; sourceUri: string; resultSetIndex: number; timestamp: number; label: string }[] {
        return [...this._pinnedResults].map(([id, pin]) => {
            const owner = this.getDocumentUri(pin.sourceUri);
            const result = this._resultsMap.get(pin.sourceUri)?.[pin.resultSetIndex];
            const index = owner === pin.sourceUri ? pin.resultSetIndex : this.getWorkspaceResults(owner).indexOf(result!);
            return { id, ...pin, sourceUri: owner, resultSetIndex: index, label: `${owner.split(/[\\/]/).pop()} - Result ${index}` };
        }).filter(pin => pin.resultSetIndex >= 0);
    }

    private readonly _manualLogsGroups = new Set<string>();
    private _executionGroups = new Map<string, string>();

    /** Queue identity associates independent result sources with their editor lane. */
    public setExecutionGroups(groups: readonly { key: string; sources: readonly string[] }[]): void {
        const liveGroups = new Set(groups.map(group => group.key));
        this._executionGroups = new Map([...this._executionGroups].filter(([source, key]) => liveGroups.has(key) && this._resultsMap.has(source)));
        for (const group of groups) for (const source of group.sources) this._executionGroups.set(source, group.key);
        for (const key of this._manualLogsGroups) {
            if (!liveGroups.has(key) && !this._resultsMap.has(key)) this._manualLogsGroups.delete(key);
        }
    }

    public getExecutionGroupSources(sourceUri: string): string[] {
        const documentUri = this.getDocumentUri(sourceUri);
        if (this.isWorkspace(documentUri)) return this.getWorkspaceSources(documentUri);
        const group = this._executionGroups.get(sourceUri);
        return group ? [...this._executionGroups].filter(([, key]) => key === group).map(([source]) => source) : [sourceUri];
    }

    public getActiveResultSetIndex(sourceUri: string) {
        if (this.isWorkspace(sourceUri)) {
            const entries = this.getWorkspaceEntries(sourceUri);
            const selected = this.workspaceSelection.get(sourceUri);
            const selectedIndex = entries.findIndex(entry => entry.result.resultSetId === selected);
            if (selectedIndex >= 0) return selectedIndex;
            const owner = this.workspaceAutoOwner.get(sourceUri);
            const latest = entries.map(entry => entry.sourceUri === owner && !entry.result.isLog).lastIndexOf(true);
            return latest >= 0 ? latest : 0;
        }
        if (this._manualLogsGroups.has(this._executionGroups.get(sourceUri) ?? sourceUri)) {
            const logs = this._resultsMap.get(sourceUri)?.findIndex(result => result.isLog);
            if (logs !== undefined && logs >= 0) return logs;
        }
        return this._activeResultSetIndexMap.get(sourceUri);
    }

    public setActiveSource(sourceUri: string): boolean {
        sourceUri = this.getDocumentUri(sourceUri);
        if (!this._isValidSourceUri(sourceUri)) {
            return false;
        }
        if (this._activeSourceUri === sourceUri) return false;

        this._activeSourceUri = this.getDocumentUri(sourceUri);

        if (!this._resultsMap.has(sourceUri)) {
            this._resultsMap.set(sourceUri, []);
        }
        const activeIndex = this._activeResultSetIndexMap.get(sourceUri) ?? 0;
        this.touchResultSetAccess(sourceUri, activeIndex);
        this._syncResultCoreAfterMutation(sourceUri);
        this._onDidChangeState.fire();
        return true;
    }

    private _isValidSourceUri(sourceUri: string): boolean {
        return sourceUri.startsWith('file:') || sourceUri.startsWith('untitled:');
    }

    public startExecution(sourceUri: string, options?: StartExecutionOptions): { clearedUnpinnedResults: boolean } {
        if (!this._isValidSourceUri(sourceUri)) {
            return { clearedUnpinnedResults: false };
        }
        this._executingSources.add(sourceUri);
        this._cancelledSources.delete(sourceUri);
        this._streamingCompletedSources.delete(sourceUri); // Fresh execution, no streaming yet
        // Anchor plain-log attribution to this batch: `log()` must not reuse
        // the previous batch's terminal card. Pre-statement rows stay buffered
        // until the first `logExecutionStart()` claims them.
        this._executionLogBatchStart.set(sourceUri, this._executionLogs.get(sourceUri)?.length ?? 0);

        // Generate a monotonic execution identity even when two executions
        // start in the same millisecond.
        const previousExecutionId = this._currentExecutionId.get(sourceUri) ?? 0;
        const newExecutionId = Math.max(Date.now(), previousExecutionId + 1);
        this._currentExecutionId.set(sourceUri, newExecutionId);
        this._limitWarningShown.delete(sourceUri); // Reset warning flag for new execution

        const existingResults = this._resultsMap.get(sourceUri) || [];

        for (const resultSet of existingResults) {
            ensureResultSetId(resultSet);
        }
        const existingLog = existingResults.find(resultSet => resultSet.isLog);
        const logResultSetId = existingLog?.resultSetId ?? createResultSetId();
        // Queued tasks preserve prior result tabs: normalize the log position
        // first so promoted pin indexes are final, then pin everything before
        // the core retention snapshot below observes the pins.
        const preserveExisting = options?.pinExistingResults === true;
        if (preserveExisting) {
            this._ensureLogResultAtFront(sourceUri, existingResults, logResultSetId);
            this._pinAllDataResults(sourceUri, existingResults);
        }
        const retainedResultSetIds = this._applyCoreStartExecution(
            sourceUri,
            String(newExecutionId),
            logResultSetId,
        );

        // Remove all unpinned data results from previous executions
        // Keep only: logs and manually pinned results
        const resultsToRemove: number[] = [];
        existingResults.forEach((rs, index) => {
            // Keep logs and manually pinned results
            if (!options?.preserveExistingResults && !rs.isLog && !retainedResultSetIds.has(this._coreResultSetId(rs))) {
                resultsToRemove.push(index);
            }
        });

        // Remove unpinned results (in reverse order to preserve indices)
        if (resultsToRemove.length > 0) {
            resultsToRemove.sort((a, b) => b - a);
            for (const index of resultsToRemove) {
                const rs = existingResults[index];
                if (rs) {
                    this._releaseResultSetResources(rs);
                }
                existingResults.splice(index, 1);

                // Update pins - remove auto-pins and adjust indices
                const pins = Array.from(this._pinnedResults.entries()).filter(([_, info]) => info.sourceUri === sourceUri);
                for (const [id, info] of pins) {
                    if (info.resultSetIndex === index) {
                        this._pinnedResults.delete(id);
                        this._autoPinnedResults.delete(id);
                    } else if (info.resultSetIndex > index) {
                        info.resultSetIndex--;
                    }
                }
            }
        }

        if (!preserveExisting) {
            this._ensureLogResultAtFront(sourceUri, existingResults, logResultSetId);
        }

        this._resultsMap.set(sourceUri, existingResults);
        this._pinnedSources.add(sourceUri);
        this._activeSourceUri = this.getDocumentUri(sourceUri);
        this._activeResultSetIndexMap.set(sourceUri, 0);
        this._syncResultCoreAfterMutation(sourceUri);

        // Bump the version so the webview receives executingSources and loading state.
        this._incrementDataVersion(sourceUri);
        this._onDidChangeState.fire();
        return { clearedUnpinnedResults: resultsToRemove.length > 0 };
    }

    /**
     * Ensure the Logs result exists at index 0. No marker rows are appended:
     * the per-statement terminal entry (e.g. ✓ SUCCESS with SQL, connection,
     * duration and row count) already aggregates the execution.
     */
    private _ensureLogResultAtFront(sourceUri: string, existingResults: ResultSet[], logResultSetId: string): void {
        const existingLogIndex = existingResults.findIndex(r => r.isLog);
        if (existingLogIndex !== -1) {
            const logResultSet = existingResults[existingLogIndex];
            ensureResultSetId(logResultSet);
            logResultSet.message = 'Execution started...';
            logResultSet.executionTimestamp = Date.now();
            // Drop the initial empty-state seed once a real execution starts:
            // without an executionId it would render as a loose line above the
            // first statement card.
            if (Array.isArray(logResultSet.data)) {
                logResultSet.data = logResultSet.data.filter(
                    row =>
                        !(row?.[1] === 'No results yet' && !(row?.[2] as ExecutionLogDetails | undefined)?.executionId),
                );
            }

            // Move log to front if it's not already
            if (existingLogIndex !== 0) {
                existingResults.splice(existingLogIndex, 1);
                existingResults.unshift(logResultSet);
                // Update pins accordingly
                this._updatePinsOnReorder(sourceUri);
            }
        } else {
            const logResultSet = {
                columns: [
                    { name: 'Time', type: 'string' },
                    { name: 'Message', type: 'string' }
                ],
                data: [],
                message: 'Execution started...',
                executionTimestamp: Date.now(),
                isLog: true,
                name: 'Logs',
                resultSetId: logResultSetId,
            } as ResultSet;
            existingResults.unshift(logResultSet);
            this._updatePinsOnReorder(sourceUri);
        }
    }

    /**
     * Promote every non-log result tab to a durable manual pin so a queued
     * follow-up execution keeps prior results instead of clearing them.
     * Auto-pins become manual pins (no automatic unpin on finalize); unpinned
     * tabs receive a fresh manual pin. The pin-count setting is deliberately
     * not enforced here — system preservation must not fail execution start.
     * Note: manual pins are protected from pruning, so tabs accumulate until
     * the user closes them (closeResult/closeAllResults).
     */
    private _pinAllDataResults(sourceUri: string, results: ResultSet[]): void {
        const filename = sourceUri.split(/[\\/]/).pop() || sourceUri;
        results.forEach((rs, index) => {
            if (!rs || rs.isLog) {
                return;
            }
            const existing = Array.from(this._pinnedResults.entries()).find(
                ([, info]) => info.sourceUri === sourceUri && info.resultSetIndex === index,
            );
            if (existing) {
                this._autoPinnedResults.delete(existing[0]);
                return;
            }
            const resultId = `result_${++this._resultIdCounter}`;
            this._pinnedResults.set(resultId, {
                sourceUri,
                resultSetIndex: index,
                timestamp: Date.now(),
                label: `${filename} - ${rs.name || `Result ${index}`}`,
            });
        });
    }

    /** Begin a read-only panel operation without clearing the user's existing result tabs. */
    public startAuxiliaryExecution(sourceUri: string): boolean {
        if (!this._isValidSourceUri(sourceUri) || this._executingSources.has(sourceUri)) {
            return false;
        }
        this._executingSources.add(sourceUri);
        this._cancelledSources.delete(sourceUri);
        this._activeSourceUri = this.getDocumentUri(sourceUri);
        this._incrementDataVersion(sourceUri);
        this._syncResultCoreAfterMutation(sourceUri);
        this._onDidChangeState.fire();
        return true;
    }

    /** Append an auxiliary read-only result while preserving prior tabs and their pins. */
    public appendAuxiliaryResultSet(sourceUri: string, resultSet: ResultSet): number {
        if (!this._isValidSourceUri(sourceUri)) {
            throw new Error('Invalid result source.');
        }
        if (!resultSet.executionTimestamp) resultSet.executionTimestamp = Date.now();
        ensureResultSetId(resultSet);
        const results = this._resultsMap.get(sourceUri) ?? [];
        const resultSetIndex = results.length;
        results.push(resultSet);
        this._resultsMap.set(sourceUri, results);
        this._pinnedSources.add(sourceUri);
        this._activeSourceUri = this.getDocumentUri(sourceUri);
        this._activeResultSetIndexMap.set(sourceUri, resultSetIndex);

        const filename = sourceUri.split(/[\\/]/).pop() || sourceUri;
        const resultId = `result_${++this._resultIdCounter}`;
        this._pinnedResults.set(resultId, {
            sourceUri,
            resultSetIndex,
            timestamp: Date.now(),
            label: `${filename} - ${resultSet.name || `Related rows ${resultSetIndex}`}`,
        });
        this._autoPinnedResults.add(resultId);
        this._incrementDataVersion(sourceUri);
        this._pruneResults(sourceUri);
        this._syncResultCoreAfterMutation(sourceUri);
        this._globalStateVersion++;
        this._onDidChangeState.fire();
        return resultSetIndex;
    }

    /** Finish an auxiliary operation without applying normal-query pin cleanup. */
    public finishAuxiliaryExecution(sourceUri: string): void {
        if (!this._executingSources.delete(sourceUri)) return;
        this._incrementDataVersion(sourceUri);
        this._syncResultCoreAfterMutation(sourceUri);
        this._onDidChangeState.fire();
    }

    private _updatePinsOnReorder(_sourceUri: string) {
        // This is a naive way to fix pins when we don't know the exact shift.
        // But since we only move Log to 0, or prune, we can handle it better.
        // For now, we'll rely on the logic in closeResult/pruneResults.
    }

    public log(sourceUri: string, message: string): LogAppendMessage | undefined {
        const results = this._resultsMap.get(sourceUri);
        if (!results || results.length === 0) return undefined;

        const logResultSetIndex = results.findIndex(r => r.isLog);

        if (logResultSetIndex !== -1) {
            const logResultSet = results[logResultSetIndex];
            const timestamp = new Date().toLocaleTimeString();
            const logs = this._executionLogs.get(sourceUri);
            const batchStart = this._executionLogBatchStart.get(sourceUri) ?? 0;
            const lastExecution =
                logs && logs.length > batchStart ? logs[logs.length - 1] : undefined;
            const hasRunningStatement =
                lastExecution?.status === 'running' || lastExecution?.status === 'retrying';
            if (!hasRunningStatement && this._executingSources.has(sourceUri)) {
                // No statement owns this row yet (batch lead-in or gap between
                // statements). Buffer it so the next `logExecutionStart()`
                // can claim it for the correct card instead of rendering it
                // loose above the first card or inside the previous one.
                const pending = this._pendingPreStatementLogs.get(sourceUri) ?? [];
                pending.push({ timestamp, message });
                this._pendingPreStatementLogs.set(sourceUri, pending);
                return undefined;
            }
            const row: [string, string, ExecutionLogDetails?] = lastExecution ? [timestamp, message, { executionId: lastExecution.id, event: 'message' }] : [timestamp, message];
            const fromRow = logResultSet.data.length;

            logResultSet.data.push(row);
            this._incrementDataVersion(sourceUri);
            this._syncResultCoreAfterMutation(sourceUri);

            return {
                command: 'appendRows',
                sourceUri,
                resultSetIndex: logResultSetIndex,
                rows: [row],
                totalRows: logResultSet.data.length,
                fromRow,
                logExecutionTimestamp: logResultSet.executionTimestamp ?? 0,
                isLastChunk: false,
                limitReached: false,
                isLog: true
            };
        }
        return undefined;
    }

    /**
     * Truncate SQL to specified length
     */
    private truncateSql(sql: string, maxLength: number = SQL_TRUNCATION_LENGTH): string {
        if (sql.length <= maxLength) {
            return sql;
        }
        return sql.substring(0, maxLength) + '...';
    }

    /**
     * Log the start of SQL execution
     * @param sourceUri The source URI
     * @param sql The SQL query being executed
     * @param connectionName The connection name
     * @returns The execution log entry ID
     */
    public logExecutionStart(sourceUri: string, sql: string, connectionName: string): { id: string; incrementalUpdate?: LogAppendMessage } {
        // A batch can execute several statements without creating a new tabular
        // result for each one (for example SELECT followed by DML). Completion
        // belongs to the statement that produced the rows, never to the source
        // as a whole, so clear it before every statement starts.
        this._streamingCompletedSources.delete(sourceUri);
        const executionId = `exec_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
        const truncatedSql = this.truncateSql(sql);

        const entry: ExecutionLogEntry = {
            id: executionId,
            sql,
            truncatedSql,
            connectionName,
            startTime: Date.now(),
            status: 'running'
        };

        // Store in execution logs
        if (!this._executionLogs.has(sourceUri)) {
            this._executionLogs.set(sourceUri, []);
        }
        this._executionLogs.get(sourceUri)!.push(entry);

        // Also add to the visual log for display
        const results = this._resultsMap.get(sourceUri);
        let incrementalUpdate: LogAppendMessage | undefined;

        if (results && results.length > 0) {
            const logResultSetIndex = results.findIndex(r => r.isLog);
            if (logResultSetIndex !== -1) {
                const logResultSet = results[logResultSetIndex];
                const timestamp = new Date().toLocaleTimeString();
                // Format: [time] ▶ RUNNING: [sql truncated] | [connection]
                const logMessage = `▶ RUNNING: ${truncatedSql} | ${connectionName}`;
                const fromRow = logResultSet.data.length;
                // Claim buffered lead-in rows (Preparing/Connected/...) for
                // this statement so they render inside its card timeline.
                const pending = this._pendingPreStatementLogs.get(sourceUri) ?? [];
                this._pendingPreStatementLogs.delete(sourceUri);
                const rows: [string, string, ExecutionLogDetails][] = pending.map(item => [
                    item.timestamp,
                    item.message,
                    { executionId, event: 'message' as const },
                ]);
                const row: [string, string, ExecutionLogDetails] = [timestamp, logMessage, { executionId, event: 'start', status: 'running', sql: sql.slice(0, 64_000), connectionName }];
                rows.push(row);

                logResultSet.data.push(...rows);
                this._incrementDataVersion(sourceUri);
                this._syncResultCoreAfterMutation(sourceUri);

                incrementalUpdate = {
                    command: 'appendRows',
                    sourceUri,
                    resultSetIndex: logResultSetIndex,
                    rows,
                    totalRows: logResultSet.data.length,
                    fromRow,
                    logExecutionTimestamp: logResultSet.executionTimestamp ?? 0,
                    isLastChunk: false,
                    limitReached: false,
                    isLog: true
                };
            }
        }

        return { id: executionId, incrementalUpdate };
    }

    /**
     * Log the end of SQL execution
     * @param executionId The execution ID returned from logExecutionStart
     * @param rowCount Number of rows returned
     * @param status Status: 'success', 'error', 'cancelled', or 'retrying'
     * @param errorMessage Optional error message if status is 'error'
     * @returns The appended log update, or undefined for a late update after a terminal status
     */
    public logExecutionEnd(
        executionId: string,
        rowCount: number,
        status: 'success' | 'error' | 'cancelled' | 'retrying',
        errorMessage?: string
    ): LogAppendMessage | undefined {
        // Find and update the execution log entry
        for (const [sourceUri, logs] of this._executionLogs.entries()) {
            const entry = logs.find(e => e.id === executionId);
            if (entry) {
                if (TERMINAL_EXECUTION_LOG_STATUSES.has(entry.status)) {
                    return undefined;
                }
                entry.endTime = Date.now();
                entry.rowCount = rowCount;
                entry.status = status;
                // Netezza repeats the whole statement before the parser
                // diagnostic; keep the diagnostic and a short SQL excerpt so a
                // long failing statement does not bury the error in Logs.
                const displayError = errorMessage === undefined
                    ? undefined
                    : compactSqlErrorMessage(errorMessage);
                entry.errorMessage = displayError;

                // Calculate execution time
                const executionTime = entry.endTime - entry.startTime;
                const timeStr = this.formatExecutionTime(executionTime);

                // Format status indicator
                let statusIcon: string;
                let statusText: string;
                switch (status) {
                    case 'success':
                        statusIcon = '✓';
                        statusText = 'SUCCESS';
                        break;
                    case 'error':
                        statusIcon = '✗';
                        statusText = 'ERROR';
                        break;
                    case 'cancelled':
                        statusIcon = '⊘';
                        statusText = 'CANCELLED';
                        break;
                    case 'retrying':
                        statusIcon = '↻';
                        statusText = 'RETRYING';
                        break;
                }

                // Add to visual log
                const results = this._resultsMap.get(sourceUri);
                if (results && results.length > 0) {
                    const logResultSetIndex = results.findIndex(r => r.isLog);
                    if (logResultSetIndex !== -1) {
                        const logResultSet = results[logResultSetIndex];
                        const timestamp = new Date().toLocaleTimeString();
                        let logMessage: string;

                        if (status === 'retrying') {
                            logMessage = `${statusIcon} ${statusText}: ${entry.truncatedSql} | ${entry.connectionName}${displayError ? ` | ${displayError}` : ''}`;
                        } else if (status === 'error' && displayError) {
                            // For errors, show the error message
                            logMessage = `${statusIcon} ${statusText}: ${entry.truncatedSql} | ${entry.connectionName} | ${timeStr} | ${rowCount} rows | ${displayError}`;
                        } else {
                            logMessage = `${statusIcon} ${statusText}: ${entry.truncatedSql} | ${entry.connectionName} | ${timeStr} | ${rowCount} rows`;
                        }

                        const row: [string, string, ExecutionLogDetails] = [timestamp, logMessage, { executionId, event: 'end', status, durationMs: executionTime, rowCount }];
                        const fromRow = logResultSet.data.length;
                        logResultSet.data.push(row);
                        this._incrementDataVersion(sourceUri);
                        this._syncResultCoreAfterMutation(sourceUri);

                        if (status === 'retrying') {
                            entry.startTime = Date.now();
                            entry.endTime = undefined;
                            entry.rowCount = undefined;
                            entry.errorMessage = undefined;
                        }

                        return {
                            command: 'appendRows',
                            sourceUri,
                            resultSetIndex: logResultSetIndex,
                            rows: [row],
                            totalRows: logResultSet.data.length,
                            fromRow,
                            logExecutionTimestamp: logResultSet.executionTimestamp ?? 0,
                            isLastChunk: false,
                            limitReached: false,
                            isLog: true
                        };
                    }
                }

                break;
            }
        }
        return undefined;
    }

    /** Build an authoritative log delta for webview gap recovery. */
    public getLogSyncUpdate(sourceUri: string, fromRow: number): LogAppendMessage | undefined {
        const results = this._resultsMap.get(sourceUri);
        const resultSetIndex = results?.findIndex(result => result.isLog) ?? -1;
        if (!results || resultSetIndex < 0) {
            return undefined;
        }

        const logResultSet = results[resultSetIndex];
        const safeFromRow = Math.max(0, Math.min(fromRow, logResultSet.data.length));
        return {
            command: 'appendRows',
            sourceUri,
            resultSetIndex,
            rows: logResultSet.data.slice(safeFromRow) as [string, string][],
            totalRows: logResultSet.data.length,
            fromRow: safeFromRow,
            logExecutionTimestamp: logResultSet.executionTimestamp ?? 0,
            isLastChunk: false,
            limitReached: false,
            isLog: true,
        };
    }

    /**
     * Format execution time in human-readable format
     */
    private formatExecutionTime(ms: number): string {
        if (ms < 1000) {
            return `${ms}ms`;
        } else if (ms < 60000) {
            const seconds = (ms / 1000).toFixed(2);
            return `${seconds}s`;
        } else {
            const minutes = Math.floor(ms / 60000);
            const seconds = ((ms % 60000) / 1000).toFixed(0);
            return `${minutes}m ${seconds}s`;
        }
    }

    /**
     * Get execution logs for a source URI
     */
    public getExecutionLogs(sourceUri: string): ExecutionLogEntry[] {
        return this._executionLogs.get(sourceUri) || [];
    }

    /**
     * Clear execution logs for a source URI
     */
    public clearExecutionLogs(sourceUri: string): void {
        this._executionLogs.delete(sourceUri);
        this._pendingPreStatementLogs.delete(sourceUri);
        this._executionLogBatchStart.delete(sourceUri);
    }

    /**
     * Flush buffered pre-statement rows when an execution settles without a
     * statement claiming them. Attaches to the last card of the current batch
     * when one exists, otherwise keeps them as loose lines so failures before
     * the first `statement-started` stay visible. Relies on the state-change
     * hydrate (no incremental update) because finalization has no log channel.
     */
    private _flushPendingPreStatementLogs(sourceUri: string): void {
        const pending = this._pendingPreStatementLogs.get(sourceUri);
        if (!pending || pending.length === 0) {
            this._pendingPreStatementLogs.delete(sourceUri);
            return;
        }
        this._pendingPreStatementLogs.delete(sourceUri);
        const results = this._resultsMap.get(sourceUri);
        const logResultSet = results?.find(r => r.isLog);
        if (!logResultSet || !Array.isArray(logResultSet.data)) return;
        const logs = this._executionLogs.get(sourceUri);
        const batchStart = this._executionLogBatchStart.get(sourceUri) ?? 0;
        const lastExecution = logs && logs.length > batchStart ? logs[logs.length - 1] : undefined;
        if (lastExecution) {
            for (const item of pending) {
                logResultSet.data.push([
                    item.timestamp,
                    item.message,
                    { executionId: lastExecution.id, event: 'message' },
                ]);
            }
        } else {
            for (const item of pending) {
                logResultSet.data.push([item.timestamp, item.message]);
            }
        }
    }

    public isCancelled(sourceUri: string): boolean {
        return this._cancelledSources.has(sourceUri);
    }

    public cancelExecution(sourceUri: string, currentRowCounts?: number[]) {
        const results = this._resultsMap.get(sourceUri) || [];
        this._syncResultCoreSource(sourceUri);
        this._resultCoreState.apply({
            type: 'cancel-execution',
            sourceId: sourceUri,
            executionId: this._coreExecutionId(sourceUri),
            resultSetIds: results.filter(resultSet => !resultSet.isLog).flatMap(resultSet => resultSet.resultSetId ? [resultSet.resultSetId] : []),
            resultSetIndices: results.flatMap((resultSet, index) => resultSet.isLog ? [] : [index]),
            currentRowCounts,
        });
        if (this._executingSources.has(sourceUri)) {
            this._executingSources.delete(sourceUri);
        }
        this._cancelledSources.add(sourceUri);
        this._onDidCancel.fire(sourceUri);

        results.forEach((rs, index) => {
            rs.isCancelled = true;
            if (currentRowCounts && currentRowCounts[index] !== undefined) {
                const rowCount = currentRowCounts[index]!;
                if (rs.storageMode === 'sqlite' && rs.diskStoreId) {
                    const store = diskBackedStoreRegistry.get(rs.diskStoreId);
                    store?.truncateToRowCount(rowCount);
                    rs.totalRowCount = rowCount;
                } else {
                    rs.data = rs.data.slice(0, rowCount);
                    rs.totalRowCount = rowCount;
                }
            }
        });

        this._incrementDataVersion(sourceUri);
        this._syncResultCoreAfterMutation(sourceUri);
        this._onDidChangeState.fire();
    }

    public finalizeExecution(sourceUri: string) {
        this._syncResultCoreSource(sourceUri);
        this._resultCoreState.apply({
            type: 'finalize-execution',
            sourceId: sourceUri,
            executionId: this._coreExecutionId(sourceUri),
        });
        this._executingSources.delete(sourceUri);
        // Flush lead-in rows when no statement ever started (e.g. connection
        // failed before `statement-started`): keep them visible rather than
        // dropping. Prefer the last card of this batch when one exists.
        this._flushPendingPreStatementLogs(sourceUri);

        const results = this._resultsMap.get(sourceUri);
        if (results) {
            for (const rs of results) {
                if (rs.storageMode === 'sqlite' && rs.diskStoreId) {
                    diskBackedStoreRegistry.get(rs.diskStoreId)?.finalizeBulkInsert();
                }
            }
        }

        // Switch active tab to the last (most recent) result
        if (results && results.length > 1) {
            this._activeResultSetIndexMap.set(sourceUri, results.length - 1);
        }

        // Remove auto-pinned results for this source
        const autoPinsToDelete = Array.from(this._autoPinnedResults).filter(id => {
            const pin = this._pinnedResults.get(id);
            return pin && pin.sourceUri === sourceUri;
        });

        for (const id of autoPinsToDelete) {
            this._pinnedResults.delete(id);
            this._autoPinnedResults.delete(id);
        }

        this._incrementDataVersion(sourceUri);
        this._syncResultCoreAfterMutation(sourceUri);
        this._onDidChangeState.fire();
    }

    public startResultRefresh(sourceUri: string, resultSetIndex: number): boolean {
        const results = this._resultsMap.get(sourceUri);
        const resultSet = results?.[resultSetIndex];
        if (!resultSet || resultSet.isLog || resultSet.isTextContent || resultSet.isError) {
            return false;
        }

        this._executingSources.add(sourceUri);
        this._cancelledSources.delete(sourceUri);
        this._streamingCompletedSources.delete(sourceUri);
        this._activeSourceUri = this.getDocumentUri(sourceUri);
        this._activeResultSetIndexMap.set(sourceUri, resultSetIndex);
        this._incrementDataVersion(sourceUri);
        this._syncResultCoreAfterMutation(sourceUri);
        this._onDidChangeState.fire();
        return true;
    }

    public finalizeResultRefresh(sourceUri: string, resultSetIndex: number): void {
        this._executingSources.delete(sourceUri);
        this._activeResultSetIndexMap.set(sourceUri, resultSetIndex);
        this._incrementDataVersion(sourceUri);
        this._syncResultCoreAfterMutation(sourceUri);
        this._onDidChangeState.fire();
    }

    public setResultSetRefreshFailure(
        sourceUri: string,
        resultSetIndex: number,
        failure: { message: string; sql?: string },
    ): void {
        const results = this._resultsMap.get(sourceUri);
        const resultSet = results?.[resultSetIndex];
        if (!resultSet || resultSet.isLog) {
            return;
        }

        resultSet.refreshFailure = {
            message: failure.message,
            sql: failure.sql,
            failedAt: Date.now(),
        };
        this._incrementDataVersion(sourceUri);
        this._onDidChangeState.fire();
    }

    public clearResultSetRefreshFailure(sourceUri: string, resultSetIndex: number): void {
        const results = this._resultsMap.get(sourceUri);
        const resultSet = results?.[resultSetIndex];
        if (!resultSet?.refreshFailure) {
            return;
        }

        delete resultSet.refreshFailure;
        this._incrementDataVersion(sourceUri);
        this._onDidChangeState.fire();
    }

    public replaceResultSet(
        sourceUri: string,
        resultSetIndex: number,
        resultSet: ResultSet,
        preserveIdentity = false,
    ): void {
        const results = this._resultsMap.get(sourceUri);
        if (!results || resultSetIndex < 0 || resultSetIndex >= results.length) {
            throw new Error('Result set not found');
        }

        const existing = results[resultSetIndex];
        if (!existing || existing.isLog) {
            throw new Error('Result set cannot be refreshed');
        }

        this._releaseResultSetResources(existing);

        if (!resultSet.executionTimestamp) {
            resultSet.executionTimestamp = Date.now();
        }

        // A SQL refresh is a new result identity; an in-place database filter
        // update keeps the same logical result for session-local filter history.
        resultSet.resultSetId = preserveIdentity ? existing.resultSetId : undefined;
        ensureResultSetId(resultSet);

        if (!resultSet.refreshSql && existing.refreshSql) {
            resultSet.refreshSql = existing.refreshSql;
        }

        if (resultSet.refreshSql) {
            const editSource = detectEditSource(resultSet.refreshSql);
            resultSet.isEditable = editSource !== null;
            resultSet.editSource = editSource ?? undefined;
        }

        results[resultSetIndex] = resultSet;
        this._activeSourceUri = this.getDocumentUri(sourceUri);
        this._activeResultSetIndexMap.set(sourceUri, resultSetIndex);
        this.touchResultSetAccess(sourceUri, resultSetIndex);

        // Replaced result sets must be delivered via full hydrate, not streaming lightweight updates.
        this.clearStreamingCompleted(sourceUri);
        this.markStale(sourceUri);

        if (!resultSet.isLog && !resultSet.isError) {
            const rowCount = resultSet.totalRowCount ?? resultSet.data.length;
            if (this._shouldUseDiskBacking(rowCount, resultSet.data.length, resultSet.bufferedBytes ?? estimateRowsBytes(resultSet.data))) {
                const props = this.spillResultSetToDisk(
                    sourceUri,
                    resultSet,
                    resultSetIndex,
                    rowCount,
                    resultSet.limitReached === true,
                );
                if (props) {
                    this._onDidSpillToDisk.fire(props);
                }
            }
        }

        this._incrementDataVersion(sourceUri);
        this._syncResultCoreAfterMutation(sourceUri);
        this._onDidChangeState.fire();
    }

    public updateResults(results: ResultSet[], sourceUri: string, _append: boolean = false) {
        if (!this._resultsMap.has(sourceUri)) {
            this._pinnedSources.add(sourceUri);
        }

        const newResultSets = Array.isArray(results) ? results : [results];
        newResultSets.forEach(rs => {
            if (!rs.executionTimestamp) rs.executionTimestamp = Date.now();
            ensureResultSetId(rs);
        });

        this._syncResultCoreSource(sourceUri);
        this._resultCoreState.apply({
            type: 'update-results',
            sourceId: sourceUri,
            executionId: this._coreExecutionId(sourceUri),
            resultSets: newResultSets.map(resultSet => resultSetToCoreInput(sourceUri, this._coreExecutionId(sourceUri), resultSet)),
        });

        const currentResults = this._resultsMap.get(sourceUri) || [];

        // Remove all unpinned (non-auto-pinned) data results before adding new ones
        // Keep only: logs and manually pinned results
        const pinnedIndices = new Set<number>();
        for (const [id, info] of this._pinnedResults.entries()) {
            if (info.sourceUri === sourceUri && !this._autoPinnedResults.has(id)) {
                pinnedIndices.add(info.resultSetIndex);
            }
        }

        const resultsToRemove: number[] = [];
        currentResults.forEach((rs, index) => {
            // Keep logs and manually pinned results
            if (!rs.isLog && !pinnedIndices.has(index)) {
                resultsToRemove.push(index);
            }
        });

        // Remove unpinned results (in reverse order to preserve indices)
        if (resultsToRemove.length > 0) {
            // Show info to user about removed results
            const filename = sourceUri.split(/[\\/]/).pop() || sourceUri;
            vscode.window.showInformationMessage(
                `Removed ${resultsToRemove.length} ${resultsToRemove.length === 1 ? 'unpinned result' : 'unpinned results'} from "${filename}". ` +
                `Unpinned results are automatically cleared when running new SQL. ` +
                `Pin important results to keep them across executions.`
            );

            resultsToRemove.sort((a, b) => b - a);
            for (const index of resultsToRemove) {
                const rs = currentResults[index];
                if (rs) {
                    this._releaseResultSetResources(rs);
                }
                currentResults.splice(index, 1);

                // Update pins - remove auto-pins and adjust indices
                const pins = Array.from(this._pinnedResults.entries()).filter(([_, info]) => info.sourceUri === sourceUri);
                for (const [id, info] of pins) {
                    if (info.resultSetIndex === index) {
                        this._pinnedResults.delete(id);
                        this._autoPinnedResults.delete(id);
                    } else if (info.resultSetIndex > index) {
                        info.resultSetIndex--;
                    }
                }
            }

            // Update pinnedIndices after removal
            pinnedIndices.clear();
            for (const [id, info] of this._pinnedResults.entries()) {
                if (info.sourceUri === sourceUri && !this._autoPinnedResults.has(id)) {
                    pinnedIndices.add(info.resultSetIndex);
                }
            }
        }

        // Add new results
        currentResults.push(...newResultSets);
        this._resultsMap.set(sourceUri, currentResults);

        // Auto-pin new results
        const filename = sourceUri.split(/[\\/]/).pop() || sourceUri;
        newResultSets.forEach(rs => {
            const resultId = `result_${++this._resultIdCounter}`;
            const resultIndex = currentResults.indexOf(rs);
            if (resultIndex === -1) return;

            this._pinnedResults.set(resultId, {
                sourceUri,
                resultSetIndex: resultIndex,
                timestamp: Date.now(),
                label: rs.isLog ? `${filename} - Logs` : `${filename} - Result ${resultIndex}`
            });
            this._autoPinnedResults.add(resultId);
        });

        if (!this._activeSourceUri || this._activeSourceUri === sourceUri) {
            this._activeSourceUri = this.getDocumentUri(sourceUri);
        }
        const lastNewResultIndex = newResultSets.length > 0
            ? currentResults.indexOf(newResultSets[newResultSets.length - 1])
            : currentResults.length - 1;
        if (lastNewResultIndex >= 0) {
            this._activeResultSetIndexMap.set(sourceUri, lastNewResultIndex);
        }

        for (const rs of newResultSets) {
            if (rs.isLog || rs.isError) {
                continue;
            }
            const resultIndex = currentResults.indexOf(rs);
            if (resultIndex < 0) {
                continue;
            }
            const rowCount = rs.totalRowCount ?? rs.data.length;
            if (this._shouldUseDiskBacking(rowCount, rs.data.length, rs.bufferedBytes ?? estimateRowsBytes(rs.data))) {
                const props = this.spillResultSetToDisk(
                    sourceUri,
                    rs,
                    resultIndex,
                    rowCount,
                    rs.limitReached === true,
                );
                if (props) {
                    this._onDidSpillToDisk.fire(props);
                }
            }
            this.touchResultSetAccess(sourceUri, resultIndex);
        }

        this._pruneResults(sourceUri);
        this._syncResultCoreAfterMutation(sourceUri);
        this._incrementDataVersion(sourceUri);
        this._onDidChangeState.fire();
    }

    private _pruneResults(sourceUri: string) {
        const results = this._resultsMap.get(sourceUri);
        if (!results) return;

        const maxDataResults = this.getMaxDataResults();

        // Extract data results with their original indices
        const dataResults = results
            .map((rs, index) => ({ rs, index }))
            .filter(item => !item.rs.isLog);

        const warningThreshold = Math.floor(maxDataResults * 0.8);
        if (dataResults.length >= warningThreshold && dataResults.length <= maxDataResults) {
            getLogger().warn(
                `Approaching result limit: ${dataResults.length}/${maxDataResults} results for ${sourceUri}. ` +
                `Older unpinned results will be pruned when limit is exceeded.`
            );
        }

        if (dataResults.length <= maxDataResults) {
            return;
        }

        // Determine which ones are pinned (manually or auto)
        // Auto-pinned results are treated as unpinned for pruning purposes
        const unpinnedDataResults = dataResults
            .filter(item => {
                const pinEntry = Array.from(this._pinnedResults.entries()).find(
                    ([_, info]) => info.sourceUri === sourceUri && info.resultSetIndex === item.index
                );
                // Consider as unpinned if not pinned OR if auto-pinned
                const isPinned = pinEntry && !this._autoPinnedResults.has(pinEntry[0]);
                return !isPinned;
            })
            // Sort by execution timestamp (oldest first)
            .sort((a, b) => (a.rs.executionTimestamp || 0) - (b.rs.executionTimestamp || 0));

        const toRemoveCount = dataResults.length - maxDataResults;
        const toRemoveIndices = unpinnedDataResults.slice(0, toRemoveCount).map(item => item.index);

        if (toRemoveIndices.length === 0) return;

        // Log when results are being pruned
        getLogger().info(
            `Pruning ${toRemoveIndices.length} result(s) for ${sourceUri} ` +
            `(limit: ${maxDataResults}, current: ${dataResults.length})`
        );

        // Show warning to user about pruned results (only once per execution)
        if (!this._limitWarningShown.has(sourceUri)) {
            this._limitWarningShown.add(sourceUri);
            const filename = sourceUri.split(/[\\/]/).pop() || sourceUri;
            vscode.window.showWarningMessage(
                `Result limit (${maxDataResults}) reached for "${filename}". ` +
                `${toRemoveIndices.length} ${toRemoveIndices.length === 1 ? 'unpinned result was' : 'unpinned results were'} removed. ` +
                `Pin important results or increase the limit in settings.`,
                'Open Settings'
            ).then(selection => {
                if (selection === 'Open Settings') {
                    vscode.commands.executeCommand('workbench.action.openSettings', 'netezza.results.maxDataResults');
                }
            });
        }

        // Sort indices descending to splice without affecting subsequent indices in the same loop
        toRemoveIndices.sort((a, b) => b - a);

        for (const index of toRemoveIndices) {
            const rs = results[index];
            if (rs) {
                this._releaseResultSetResources(rs);
            }
            results.splice(index, 1);

            // Update pins for this source
            const pins = Array.from(this._pinnedResults.entries()).filter(([_, info]) => info.sourceUri === sourceUri);
            for (const [id, info] of pins) {
                if (info.resultSetIndex === index) {
                    this._pinnedResults.delete(id);
                    this._autoPinnedResults.delete(id);
                } else if (info.resultSetIndex > index) {
                    info.resultSetIndex--;
                }
            }

            // Update active index if it was affected
            const activeIndex = this._activeResultSetIndexMap.get(sourceUri);
            if (activeIndex !== undefined) {
                if (activeIndex === index) {
                    this._activeResultSetIndexMap.set(sourceUri, Math.max(0, index - 1));
                } else if (activeIndex > index) {
                    this._activeResultSetIndexMap.set(sourceUri, activeIndex - 1);
                }
            }
        }
    }

    private _incrementDataVersion(sourceUri: string) {
        const documentUri = this.getDocumentUri(sourceUri);
        if (documentUri !== sourceUri) {
            this._dataVersions.set(documentUri, (this._dataVersions.get(documentUri) ?? 0) + 1);
            this._globalStateVersion++;
        }
        const current = this._dataVersions.get(sourceUri) || 0;
        this._dataVersions.set(sourceUri, current + 1);
        if (!this._activeSourceUri || this._activeSourceUri === sourceUri) {
            this._globalStateVersion++;
        }
    }

    private _shouldUseDiskBacking(
        totalRowsSoFar: number,
        bufferedRowCount?: number,
        bufferedBytes?: number,
    ): boolean {
        const settings = getDiskBackedResultsSettings();
        if (!isDiskBackedResultsAvailable(settings)) {
            return false;
        }
        const threshold = getEffectiveSpillThreshold(settings);
        const effectiveCount = bufferedRowCount !== undefined
            ? Math.max(totalRowsSoFar, bufferedRowCount)
            : totalRowsSoFar;
        return effectiveCount >= threshold
            || (bufferedBytes ?? 0) >= (settings.memoryByteThreshold ?? Number.POSITIVE_INFINITY);
    }

    private _diskBudgetWarningShown = false;

    /**
     * A result that would cross the shared on-disk budget stays in memory. The
     * user is warned once per window so a streaming batch cannot spam messages.
     */
    private _reportDiskBudgetExceeded(projectedBytes: number, budgetBytes: number): void {
        const message = 'Result kept in memory: disk-backed results would use '
            + `${formatApproxBytes(projectedBytes)} of a ${formatApproxBytes(budgetBytes)} budget.`;
        getLogger().warn(`[ResultStateManager] ${message}`);
        if (this._diskBudgetWarningShown) {
            return;
        }
        this._diskBudgetWarningShown = true;
        try {
            void vscode.window?.showWarningMessage?.(
                `JustyBase: ${message} Raise justybase.results.diskBackedResults.diskBudgetMb or close large results to free space.`,
            );
        } catch {
            // The VS Code test mock does not implement window messages.
        }
    }

    /**
     * Force-spill a result set to SQLite regardless of the spill threshold.
     * Delegates to spillResultSetToDisk with force=true.
     */
    public spillResultSetToDiskForced(
        sourceUri: string,
        targetResultSet: ResultSet,
        resultSetIndex: number,
        limitReached: boolean,
    ): DiskBackedActivateProps | null {
        const totalRows = targetResultSet.data.length;
        return this.spillResultSetToDisk(
            sourceUri,
            targetResultSet,
            resultSetIndex,
            totalRows,
            limitReached,
            true,
        );
    }

    public spillResultSetToDisk(
        sourceUri: string,
        targetResultSet: ResultSet,
        resultSetIndex: number,
        totalRowsSoFar: number,
        limitReached: boolean,
        force = false,
    ): DiskBackedActivateProps | null {
        if (targetResultSet.storageMode === 'sqlite' || targetResultSet.isLog) {
            return null;
        }
        if (!force && !this._shouldUseDiskBacking(
            totalRowsSoFar,
            targetResultSet.data.length,
            targetResultSet.bufferedBytes,
        )) {
            return null;
        }

        const settings = getDiskBackedResultsSettings();
        const rowsToSpill = targetResultSet.data;
        const budgetBytes = getDiskBudgetBytes(settings);
        const projectedBytes = diskBackedStoreRegistry.totalDiskBytes()
            + Math.max(0, targetResultSet.bufferedBytes ?? 0);
        if (projectedBytes > budgetBytes) {
            this._reportDiskBudgetExceeded(projectedBytes, budgetBytes);
            return null;
        }
        let store: SqliteResultStore | null = null;

        try {
            store = SqliteResultStore.create(targetResultSet.columns, settings.insertBatchSize);
            const batchSize = settings.insertBatchSize;
            for (let offset = 0; offset < rowsToSpill.length; offset += batchSize) {
                const batch = rowsToSpill.slice(offset, offset + batchSize);
                store.insertRows(batch);
            }

            diskBackedStoreRegistry.register(store);
            tempFileRegistry.register(store.id, store.dbPath);
            if (force) {
                store.finalizeBulkInsert();
            }

            targetResultSet.storageMode = 'sqlite';
            targetResultSet.diskStoreId = store.id;
            targetResultSet.storageSessionId = store.id;
            targetResultSet.totalRowCount = totalRowsSoFar;
            targetResultSet.data = [];
            targetResultSet.bufferedBytes = 0;
            targetResultSet.isEditable = false;

            this._incrementDataVersion(sourceUri);

            const firstPage = store.getRows({ offset: 0, limit: DISK_BACKED_FIRST_PAGE_SIZE });
            getLogger().info(
                `Disk-backed results activated${force ? ' (forced)' : ''} for ${sourceUri} result ${resultSetIndex}: ${totalRowsSoFar} rows`
            );

            return {
                command: 'diskBackedActivate',
                sourceUri,
                resultSetIndex,
                resultSetId: targetResultSet.resultSetId,
                totalRows: totalRowsSoFar,
                columns: targetResultSet.columns,
                firstPageRows: firstPage,
                limitReached,
            };
        } catch (error) {
            store?.dispose();
            getLogger().error(
                `Failed to migrate result set to SQLite; continuing in memory: ${
                    error instanceof Error ? error.message : String(error)
                }`
            );
            return null;
        }
    }

    private _tryMigrateResultSetToDisk(
        sourceUri: string,
        targetResultSet: ResultSet,
        resultSetIndex: number,
        totalRowsSoFar: number,
        limitReached: boolean,
        force = false,
    ): AppendStreamingResult | null {
        const props = this.spillResultSetToDisk(
            sourceUri,
            targetResultSet,
            resultSetIndex,
            totalRowsSoFar,
            limitReached,
            force,
        );
        if (!props) {
            return null;
        }

        return {
            type: 'diskBackedActivate',
            props,
        };
    }

    private _disposeDiskStoreForResultSet(rs: ResultSet): void {
        if (!rs.diskStoreId) {
            return;
        }
        diskBackedStoreRegistry.dispose(rs.diskStoreId);
        tempFileRegistry.unregister(rs.diskStoreId);
        rs.diskStoreId = undefined;
        rs.storageSessionId = undefined;
        rs.storageMode = 'memory';
        rs.totalRowCount = undefined;
    }

    private _releaseResultSetResources(rs: ResultSet): void {
        this._disposeDiskStoreForResultSet(rs);
        rs.data = [];
    }

    public getDiskBackedRows(storeId: string, offset: number, limit: number): unknown[][] {
        return diskBackedStoreRegistry.get(storeId)?.getRows({ offset, limit }) ?? [];
    }

    public queryDiskBackedRows(
        storeId: string,
        spec: DiskQuerySpec | undefined,
        offset: number,
        limit: number,
    ): unknown[][] {
        return queryDiskBackedRows(storeId, spec, { offset, limit }) ?? [];
    }

    public countDiskBackedRows(storeId: string, spec: DiskQuerySpec | undefined): number {
        return countDiskBackedRows(storeId, spec) ?? 0;
    }

    public distinctDiskBackedValues(
        storeId: string,
        spec: DiskQuerySpec | undefined,
        columnIndex: number,
        limit: number,
    ): { values: Array<{ raw: unknown; count: number }>; truncated: boolean } {
        return distinctDiskBackedValues(storeId, spec, columnIndex, limit) ?? { values: [], truncated: false };
    }

    public aggregateDiskBackedRows(
        storeId: string,
        spec: DiskQuerySpec | undefined,
        requests: DiskAggregationRequest[],
    ): DiskAggregationResult[] {
        return aggregateDiskBackedRows(storeId, spec, requests) ?? [];
    }

    /** Exact group statistics over the whole spilled result; an unknown store yields an empty result. */
    public queryDiskBackedGroupStats(storeId: string, request: DiskGroupStatsRequest): DiskGroupStatsResult {
        return queryDiskBackedGroupStats(storeId, request) ?? {
            groupColumns: request.groupColumns,
            totalRows: 0,
            totalGroups: 0,
            groups: [],
            unlistedRows: 0,
            population: [],
        };
    }

    public queryDiskBackedGroups(
        storeId: string,
        spec: DiskQuerySpec | undefined,
        grouping: DiskGroupLevel[],
        path: DiskGroupPathItem[],
        offset: number,
        limit: number,
        aggregations: DiskAggregationRequest[] = [],
    ): DiskGroupQueryResult {
        return queryDiskBackedGroups(
            storeId,
            spec,
            grouping,
            path,
            { offset, limit },
            aggregations,
        ) ?? {
            kind: path.length >= grouping.length ? 'leafRows' : 'groups',
            path,
            depth: path.length,
            totalCount: 0,
            groups: [],
            rows: [],
            aggregations: [],
        };
    }

    public disposeAllDiskStores(): void {
        diskBackedStoreRegistry.disposeAll();
        tempFileRegistry.disposeAll();
    }

    public appendStreamingChunk(
        sourceUri: string,
        chunk: OneChunk,
        sql: string,
        refreshSql?: string,
    ): AppendStreamingResult {
        if (this._cancelledSources.has(sourceUri)) {
            return { type: 'ignore' };
        }

        const existingResults = this._resultsMap.get(sourceUri) || [];
        const isFirstDataChunk = chunk.isFirstChunk && chunk.columns.length > 0;
        const existingStreamingResult = [...existingResults].reverse().find(resultSet => !resultSet.isLog);
        const resultSetId = isFirstDataChunk
            ? createResultSetId()
            : existingStreamingResult?.resultSetId;
        let coreResultSetIndex = existingStreamingResult
            ? existingResults.indexOf(existingStreamingResult)
            : -1;

        if (isFirstDataChunk || (resultSetId !== undefined && chunk.rows.length > 0)) {
            const executionId = this._coreExecutionId(sourceUri);
            this._syncResultCoreSource(sourceUri);
            const beforeCore = this._resultCoreState.state;
            const afterCore = this._resultCoreState.apply({
                type: 'append-streaming-chunk',
                sourceId: sourceUri,
                executionId,
                resultSetId: resultSetId ?? createResultSetId(),
                chunk: {
                    columns: chunk.columns,
                    rows: chunk.rows,
                    isFirstChunk: chunk.isFirstChunk,
                    isLastChunk: chunk.isLastChunk,
                    totalRowsSoFar: chunk.totalRowsSoFar,
                    limitReached: chunk.limitReached,
                    isCancelled: chunk.isCancelled,
                    fromRow: chunk.fromRow,
                    chunkSequence: chunk.chunkSequence,
                },
                autoPin: isFirstDataChunk
                    ? { timestamp: Date.now() }
                    : undefined,
            });
            if (afterCore === beforeCore) return { type: 'ignore' };
            const coreResult = afterCore.sources.get(sourceUri)?.resultSets.find(result => result.resultSetId === resultSetId);
            coreResultSetIndex = coreResult ? afterCore.sources.get(sourceUri)!.resultSets.indexOf(coreResult) : coreResultSetIndex;
        }

        if (isFirstDataChunk) {
            const directSql = refreshSql ?? sql;
            const editSource = directSql ? detectEditSource(directSql) : null;
            const isEditable = editSource !== null;
            const newResultSet: ResultSet = {
                columns: chunk.columns,
                data: chunk.rows,
                executionTimestamp: Date.now(),
                sql,
                refreshSql: refreshSql ?? sql,
                limitReached: chunk.limitReached,
                isCancelled: chunk.isCancelled,
                lastChunkSequence: chunk.chunkSequence,
                bufferedBytes: estimateRowsBytes(chunk.rows),
                isEditable,
                editSource: editSource ?? undefined,
                resultSetId,
            };

            existingResults.push(newResultSet);
            this._resultsMap.set(sourceUri, existingResults);

            const filename = sourceUri.split(/[\\/]/).pop() || sourceUri;
            const resultId = `result_${++this._resultIdCounter}`;
            const resultSetIndex = coreResultSetIndex >= 0 ? coreResultSetIndex : existingResults.length - 1;
            this._pinnedResults.set(resultId, {
                sourceUri,
                resultSetIndex,
                timestamp: Date.now(),
                label: `${filename} - Result ${resultSetIndex}`
            });
            this._autoPinnedResults.add(resultId);

            if (!this._activeSourceUri || this._activeSourceUri === sourceUri) {
                this._activeSourceUri = this.getDocumentUri(sourceUri);
            }
            // Show streaming data as it arrives — Logs remain available on tab 0
            this._activeResultSetIndexMap.set(sourceUri, resultSetIndex);

            this._incrementDataVersion(sourceUri);
            this._pruneResults(sourceUri);

            const migrateResult = this._tryMigrateResultSetToDisk(
                sourceUri,
                newResultSet,
                resultSetIndex,
                chunk.totalRowsSoFar,
                chunk.limitReached,
                chunk.totalRowsSoFar > DISK_BACKED_WEBVIEW_STREAM_CAP
                    && isDiskBackedResultsAvailable(getDiskBackedResultsSettings()),
            );
            if (migrateResult) {
                this._syncResultCoreAfterMutation(sourceUri);
                return migrateResult;
            }

            this._syncResultCoreAfterMutation(sourceUri);
            return {
                type: 'incremental',
                props: {
                    command: 'appendRows',
                    resultSetIndex,
                    rows: chunk.rows,
                    totalRows: chunk.totalRowsSoFar,
                    isLastChunk: chunk.isLastChunk,
                    limitReached: newResultSet.limitReached === true,
                    isFirstChunk: true,
                    isEditable,
                    editSource: editSource ?? undefined,
                    columns: chunk.columns,
                    sql,
                    refreshSql: refreshSql ?? sql,
                    executionTimestamp: newResultSet.executionTimestamp,
                    resultSetId: newResultSet.resultSetId,
                },
            };
        } else if (chunk.rows.length > 0) {
            const resultSetIndex = coreResultSetIndex >= 0 ? coreResultSetIndex : existingResults.length - 1;
            const targetResultSet = existingResults[resultSetIndex];
            if (targetResultSet && !targetResultSet.isLog) {
                if (targetResultSet.storageMode === 'sqlite' && targetResultSet.diskStoreId) {
                    const store = diskBackedStoreRegistry.get(targetResultSet.diskStoreId);
                    store?.insertRows(chunk.rows);
                    targetResultSet.totalRowCount = chunk.totalRowsSoFar;
                    targetResultSet.limitReached = targetResultSet.limitReached === true || chunk.limitReached === true;
                    targetResultSet.isCancelled = targetResultSet.isCancelled === true || chunk.isCancelled === true;
                    if (chunk.chunkSequence !== undefined) {
                        targetResultSet.lastChunkSequence = chunk.chunkSequence;
                    }
                    this._incrementDataVersion(sourceUri);
                    this._syncResultCoreAfterMutation(sourceUri);

                    return {
                        type: 'rowCountUpdate',
                        props: {
                            command: 'rowCountUpdate',
                            sourceUri,
                            resultSetIndex,
                            resultSetId: targetResultSet.resultSetId,
                            totalRows: chunk.totalRowsSoFar,
                            limitReached: targetResultSet.limitReached === true,
                        },
                    };
                }

                targetResultSet.data.push(...chunk.rows);
                targetResultSet.bufferedBytes = (targetResultSet.bufferedBytes ?? 0) + estimateRowsBytes(chunk.rows);
                targetResultSet.limitReached = targetResultSet.limitReached === true || chunk.limitReached === true;
                targetResultSet.isCancelled = targetResultSet.isCancelled === true || chunk.isCancelled === true;
                if (chunk.chunkSequence !== undefined) {
                    targetResultSet.lastChunkSequence = chunk.chunkSequence;
                }

                const migrateResult = this._tryMigrateResultSetToDisk(
                    sourceUri,
                    targetResultSet,
                    resultSetIndex,
                    chunk.totalRowsSoFar,
                    targetResultSet.limitReached === true,
                    chunk.totalRowsSoFar > DISK_BACKED_WEBVIEW_STREAM_CAP
                        && isDiskBackedResultsAvailable(getDiskBackedResultsSettings()),
                );
                if (migrateResult) {
                    this._syncResultCoreAfterMutation(sourceUri);
                    return migrateResult;
                }

                this._syncResultCoreAfterMutation(sourceUri);
                return {
                    type: 'incremental',
                    props: {
                        command: 'appendRows',
                        resultSetIndex,
                        rows: chunk.rows,
                        totalRows: chunk.totalRowsSoFar,
                        isLastChunk: chunk.isLastChunk,
                        limitReached: targetResultSet.limitReached === true,
                        resultSetId: targetResultSet.resultSetId,
                    }
                };
            }
        }

        if (chunk.isLastChunk) {
            this._incrementDataVersion(sourceUri);
        }

        this._syncResultCoreAfterMutation(sourceUri);

        return { type: 'ignore' };
    }

    public togglePin(sourceUri: string) {
        if (this._pinnedSources.has(sourceUri)) {
            this._pinnedSources.delete(sourceUri);
        } else {
            this._pinnedSources.add(sourceUri);
        }
        this._syncResultCoreAfterMutation(sourceUri);
        this._globalStateVersion++;
        this._onDidChangeState.fire();
    }

    public toggleResultPin(sourceUri: string, resultSetIndex: number) {
        const existingPinEntry = Array.from(this._pinnedResults.entries()).find(
            ([_, info]) => info.sourceUri === sourceUri && info.resultSetIndex === resultSetIndex
        );

        if (existingPinEntry) {
            // Unpin
            this._pinnedResults.delete(existingPinEntry[0]);
            this._autoPinnedResults.delete(existingPinEntry[0]);
        } else {
            // Pin
            const maxPinnedDataResults = this.getMaxPinnedDataResults();
            const currentPinnedCount = Array.from(this._pinnedResults.entries()).filter(
                ([id, info]) => info.sourceUri === sourceUri && !this._autoPinnedResults.has(id)
            ).length;

            if (currentPinnedCount >= maxPinnedDataResults) {
                const error = `Maximum of ${maxPinnedDataResults} pinned results reached. ` +
                    `Unpin some results or increase the limit in settings (netezza.results.maxPinnedDataResults).`;
                getLogger().warn(error);
                throw new Error(error);
            }

            // Log warning when approaching pinned limit (80% threshold)
            const warningThreshold = Math.floor(maxPinnedDataResults * 0.8);
            if (currentPinnedCount >= warningThreshold) {
                getLogger().warn(
                    `Approaching pinned result limit: ${currentPinnedCount}/${maxPinnedDataResults} for ${sourceUri}. ` +
                    `Consider unpinning older results or increasing the limit in settings.`
                );
            }

            const resultId = `result_${++this._resultIdCounter}`;
            const timestamp = Date.now();
            const filename = sourceUri.split(/[\\/]/).pop() || sourceUri;
            const label = `${filename} - Result ${resultSetIndex + 1}`;

            this._pinnedResults.set(resultId, {
                sourceUri,
                resultSetIndex,
                timestamp,
                label
            });
        }
        this._syncResultCoreAfterMutation(sourceUri);
        this._globalStateVersion++;
        this._onDidChangeState.fire();
    }

    public switchToPinnedResult(resultId: string) {
        const pinnedResult = this._pinnedResults.get(resultId);
        if (pinnedResult) {
            this._activeSourceUri = pinnedResult.sourceUri;
            this.setActiveResultSetIndex(pinnedResult.sourceUri, pinnedResult.resultSetIndex);
            this._syncResultCoreAfterMutation(pinnedResult.sourceUri);
            this._onDidChangeState.fire();
            return pinnedResult.resultSetIndex;
        }
        return undefined;
    }

    public unpinResult(resultId: string) {
        const sourceUri = this._pinnedResults.get(resultId)?.sourceUri;
        this._pinnedResults.delete(resultId);
        this._autoPinnedResults.delete(resultId);
        if (sourceUri) this._syncResultCoreAfterMutation(sourceUri);
        this._globalStateVersion++;
        this._onDidChangeState.fire();
    }

    public addTextContentResult(sourceUri: string, content: string, name?: string): number {
        const existingResults = this._resultsMap.get(sourceUri) || [];
        const newResult: ResultSet = {
            columns: [],
            data: [[content]],
            executionTimestamp: Date.now(),
            name: name || 'MD Export',
            isTextContent: true
        };
        ensureResultSetId(newResult);
        existingResults.push(newResult);
        this._resultsMap.set(sourceUri, existingResults);

        const filename = sourceUri.split(/[\\/]/).pop() || sourceUri;
        const resultId = `result_${++this._resultIdCounter}`;
        const resultSetIndex = existingResults.length - 1;
        this._pinnedResults.set(resultId, {
            sourceUri,
            resultSetIndex,
            timestamp: Date.now(),
            label: `${filename} - MD Export`
        });
        this._autoPinnedResults.add(resultId);
        this._activeResultSetIndexMap.set(sourceUri, resultSetIndex);
        this._activeSourceUri = this.getDocumentUri(sourceUri);
        this._incrementDataVersion(sourceUri);
        this._pruneResults(sourceUri);
        this._syncResultCoreAfterMutation(sourceUri);
        this._globalStateVersion++;
        this._onDidChangeState.fire();
        return resultSetIndex;
    }

    public closeSource(sourceUri: string) {
        if (this.isWorkspace(sourceUri)) {
            for (const execution of this.getWorkspaceSources(sourceUri).slice(1)) this.closeSource(execution);
            this.workspaceSelection.delete(sourceUri);
            this.workspaceAutoOwner.delete(sourceUri);
            this.workspaceDocuments.delete(sourceUri);
        }
        this.executionDocuments.delete(sourceUri);
        this.oneOffExecutions.delete(sourceUri);
        this._executionGroups.delete(sourceUri);
        this._syncResultCoreSource(sourceUri);
        this._resultCoreState.apply({ type: 'close-source', sourceId: sourceUri });
        const results = this._resultsMap.get(sourceUri);
        if (results) {
            for (const rs of results) {
                this._releaseResultSetResources(rs);
            }
        }

        if (this._resultsMap.has(sourceUri)) {
            this._resultsMap.delete(sourceUri);
            this._pinnedSources.delete(sourceUri);
            this._executingSources.delete(sourceUri);
            this._streamingCompletedSources.delete(sourceUri);

            const pinnedResultsToRemove = Array.from(this._pinnedResults.entries())
                .filter(([_, info]) => info.sourceUri === sourceUri)
                .map(([id, _]) => id);
            pinnedResultsToRemove.forEach(id => {
                this._pinnedResults.delete(id);
                this._autoPinnedResults.delete(id);
            });

            if (this._activeSourceUri === sourceUri) {
                const remainingSources = Array.from(this._resultsMap.keys());
                this._activeSourceUri = remainingSources.length > 0 ? remainingSources[0] : undefined;
            }
            if (this._activeSourceUri) {
                this._syncResultCoreAfterMutation(this._activeSourceUri);
            }
            this._globalStateVersion++;
            this._onDidChangeState.fire();
        }
    }

    public closeResult(sourceUri: string, resultSetIndex: number, preserveSelection = false) {
        const results = this._resultsMap.get(sourceUri);
        if (!results || resultSetIndex < 0 || resultSetIndex >= results.length) return;

        const rs = results[resultSetIndex];
        const documentUri = this.getDocumentUri(sourceUri);
        if (!preserveSelection && this.isWorkspace(documentUri) && this.workspaceSelection.get(documentUri) === rs?.resultSetId) {
            const projected = this.getWorkspaceResults(documentUri);
            const previous = projected[Math.max(0, projected.indexOf(rs) - 1)];
            if (previous?.resultSetId) this.workspaceSelection.set(documentUri, previous.resultSetId);
        }
        if (rs) {
            ensureResultSetId(rs);
            this._syncResultCoreSource(sourceUri);
            this._resultCoreState.apply({ type: 'close-result', sourceId: sourceUri, resultSetId: rs.resultSetId });
            this._releaseResultSetResources(rs);
        }
        results.splice(resultSetIndex, 1);

        // Update pins
        const pins = Array.from(this._pinnedResults.entries()).filter(([_, info]) => info.sourceUri === sourceUri);
        for (const [id, info] of pins) {
            if (info.resultSetIndex === resultSetIndex) {
                this._pinnedResults.delete(id);
                this._autoPinnedResults.delete(id);
            } else if (info.resultSetIndex > resultSetIndex) {
                info.resultSetIndex--;
            }
        }

        // Update active index
        const activeIndex = this._activeResultSetIndexMap.get(sourceUri);
        if (activeIndex !== undefined) {
            if (activeIndex === resultSetIndex) {
                this._activeResultSetIndexMap.set(sourceUri, Math.max(0, resultSetIndex - 1));
            } else if (activeIndex > resultSetIndex) {
                this._activeResultSetIndexMap.set(sourceUri, activeIndex - 1);
            }
        }

        this._incrementDataVersion(sourceUri);
        this.markStale(sourceUri);
        this._syncResultCoreAfterMutation(sourceUri);
        this._globalStateVersion++;
        this._onDidChangeState.fire();
    }

    public closeAllResults(sourceUri: string) {
        const results = this._resultsMap.get(sourceUri);
        if (!results || results.length === 0) return;

        const logResult = results.find(r => r.isLog);

        results.forEach(r => {
            if (r !== logResult) {
                this._releaseResultSetResources(r);
            }
        });

        results.splice(0);
        if (logResult) {
            results.push(logResult);
        }

        // Remove all non-log pins for this source
        const pinsToKeep = Array.from(this._pinnedResults.entries()).filter(([_, info]) => {
            if (info.sourceUri !== sourceUri) return true;
            return info.resultSetIndex === 0 && results[0]?.isLog;
        });

        const allSourcePins = Array.from(this._pinnedResults.entries()).filter(([_, info]) => info.sourceUri === sourceUri);
        for (const [id] of allSourcePins) {
            if (!pinsToKeep.some(k => k[0] === id)) {
                this._pinnedResults.delete(id);
                this._autoPinnedResults.delete(id);
            }
        }

        this._activeResultSetIndexMap.set(sourceUri, 0);
        this._syncResultCoreAfterMutation(sourceUri);
        this._incrementDataVersion(sourceUri);
        this.markStale(sourceUri);
        this._globalStateVersion++;
        this._onDidChangeState.fire();
    }

    public clearLogs(sourceUri: string) {
        // Explicit user clear drops buffered lead-in rows as well.
        this._pendingPreStatementLogs.delete(sourceUri);
        const results = this._resultsMap.get(sourceUri);
        if (results) {
            const logResultSet = results.find(r => r.isLog);
            if (logResultSet) {
                logResultSet.data = [];
                const timestamp = new Date().toLocaleTimeString();
                logResultSet.data.push([timestamp, '--- Logs Cleared ---']);
                this._incrementDataVersion(sourceUri);
                this.markStale(sourceUri);
                this._syncResultCoreAfterMutation(sourceUri);
                this._onDidChangeState.fire();
            }
        }
    }

    public setActiveResultSetIndex(sourceUri: string, index: number) {
        const documentUri = this.getDocumentUri(sourceUri);
        if (this.isWorkspace(documentUri)) {
            const result = sourceUri === documentUri ? this.getWorkspaceResults(documentUri)[index] : this._resultsMap.get(sourceUri)?.[index];
            if (result?.resultSetId) this.workspaceSelection.set(documentUri, result.resultSetId);
        }
        const group = this._executionGroups.get(sourceUri) ?? sourceUri;
        if (this._resultsMap.get(sourceUri)?.[index]?.isLog) this._manualLogsGroups.add(group);
        else this._manualLogsGroups.delete(group);
        this._activeResultSetIndexMap.set(sourceUri, index);
        this._syncResultCoreAfterMutation(sourceUri);
    }
}
