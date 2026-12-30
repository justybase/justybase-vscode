/**
 * Core Commands - Connection, Database, ETL, and utility commands
 * Extracted from extension.ts to reduce activate() size.
 */

import * as vscode from 'vscode';
import { ConnectionManager } from '../core/connectionManager';
import { MetadataCache } from '../metadataCache';
import { computeRefreshDurationP95 } from '../metadata/cacheStats';
import { SchemaProvider } from '../providers/schemaProvider';
import { runtimeErrorSpan } from '../providers/runtimeErrorDiagnostics';
import { normalizeUriKey } from '../core/uriUtils';
import { ResultPanelView } from '../views/resultPanelView';
import { LoginPanel } from '../views/loginPanel';
import { SettingsView } from '../views/settingsView';
import { SqlParser } from '../sql/sqlParser';
import { requestSqlColumnCatalogTarget } from '../activation/lspRegistration';
import { EditDataProvider, EditDataItem } from '../views/editDataProvider';
import { EtlDesignerView } from '../views/etlDesignerView';
import { EtlProjectManager } from '../etl/etlProjectManager';
import { buildExecCommand } from '../utils/shellUtils';
import {
    runQueryRaw,
    runQueriesWithStreaming,
    runQueriesSequentially,
    queryResultToRows,
} from '../core/queryRunner';
import {
    buildExplainRequest,
    formatExplainErrorForDialect,
    normalizeExplainOutputForDisplay,
} from '../core/explain/explainRequest';
import { runExplainRequest } from '../core/explain/runExplain';
import {
    supportsLegacyMetadataPrefetch,
    supportsLegacyMetadataPrefetchForConnection,
} from '../metadata/prefetchSupport';
import { createConnectionScopedMetadataQueryRunner } from '../metadata/connectionScopedMetadataQueryRunner';
import { METADATA_QUERY_TIMEOUT_SECONDS } from '../metadata/metadataQueryLimiter';
import { createPerformanceTimer, formatPerformanceEvent } from '../services/perf/performanceEvents';
import { getUxPerfSession } from '../services/perf/uxPerfSession';
import { findVisibleQueryFlowEditor } from '../utils/queryFlowEditor';
import { getExtensionConfiguration } from '../compatibility/configuration';
import type { QueryFlowNode } from '../sqlParser';
import type { TableDdlSynchronizer } from '../metadata/tableDdlSynchronizer';
import type { BatchQueryRunOptions } from '../core/queryRunner';
import { confirmSafeExecute } from './query/queryCommandSafety';
import type { DatabaseErrorDetails } from '@justybase/contracts';
import { extractDatabaseErrorDetails } from '@justybase/database-runtime';
import {
    extractProcedureBlock,
    extractViewStatement,
} from '../sqlParser/procedure/procedureCodeLens';
import { registerSaveAccessFileAsConnectionCommand } from './saveAccessFileAsConnection';
import { createConnectionQuickPickItems } from '../utils/connectionQuickPick';
import { tryAcquireQueryExecution } from './query/queryExecutionGate';
import { recordJoinKnowledgeSuccessfulStatement } from '../knowledge/joinKnowledgeRuntime';
import { createQueryExecutionRecovery } from './query/queryExecutionRecovery';
import { getRequiredDatabaseQueryProfileProvider } from '../core/connectionFactory';
import { describeQueryError } from '../core/errorPresentation';

/**
 * Attaches serialisable backend diagnostics (SQLSTATE, severity, detail, hint)
 * to a failed result without changing its message.
 */
function errorDetailFields(error: unknown): { errorDetails?: DatabaseErrorDetails } {
    const errorDetails = extractDatabaseErrorDetails(error);
    return errorDetails === undefined ? {} : { errorDetails };
}

export interface CoreCommandsContext {
    context: vscode.ExtensionContext;
    connectionManager: ConnectionManager;
    metadataCache: MetadataCache;
    schemaProvider: SchemaProvider;
    resultPanelProvider: ResultPanelView;
    refreshConnectionCapsule: () => void | Promise<void>;
    getDatabaseList: (
        context: vscode.ExtensionContext,
        connectionManager: ConnectionManager,
        connectionName: string,
        metadataCache?: MetadataCache,
    ) => Promise<string[]>;
    tableDdlSynchronizer?: TableDdlSynchronizer;
}

export interface StartupCommandsContext {
    context: vscode.ExtensionContext;
    connectionManager: ConnectionManager;
    openGettingStartedWalkthrough: () => Promise<void>;
}

export function registerStartupCommands(ctx: StartupCommandsContext): vscode.Disposable[] {
    const { context, connectionManager, openGettingStartedWalkthrough } = ctx;

    return [
        vscode.commands.registerCommand('netezza.openLogin', () => {
            LoginPanel.createOrShow(context.extensionUri, connectionManager);
        }),
        vscode.commands.registerCommand('netezza.openGettingStarted', async () => {
            await openGettingStartedWalkthrough();
        }),
        vscode.commands.registerCommand('netezza.openLoginNew', () => {
            LoginPanel.createNew(context.extensionUri, connectionManager);
        }),
        vscode.commands.registerCommand('netezza.openSettings', () => {
            SettingsView.createOrShow(context.extensionUri, context);
        }),
        vscode.commands.registerCommand('netezza.toggleCodeLens', async () => {
            const config = vscode.workspace.getConfiguration('justybase');
            const current = config.get<boolean>('codeLens.enabled', false);
            const newValue = !current;
            await config.update('codeLens.enabled', newValue, vscode.ConfigurationTarget.Global);
            await vscode.commands.executeCommand('setContext', 'justybase.codeLensEnabled', newValue);
            vscode.window.showInformationMessage(`JustyBase CodeLens: ${newValue ? 'ON' : 'OFF'}`);
        }),
        vscode.commands.registerCommand('netezza.toggleCodeLensOff', async () => {
            const config = vscode.workspace.getConfiguration('justybase');
            const current = config.get<boolean>('codeLens.enabled', false);
            const newValue = !current;
            await config.update('codeLens.enabled', newValue, vscode.ConfigurationTarget.Global);
            await vscode.commands.executeCommand('setContext', 'justybase.codeLensEnabled', newValue);
            vscode.window.showInformationMessage(`JustyBase CodeLens: ${newValue ? 'ON' : 'OFF'}`);
        }),
    ];
}

async function focusQueryEditor(panel: ResultPanelView, revealQuery: boolean): Promise<void> {
    const origin = panel.getResultOrigin();
    const document = origin && vscode.workspace.textDocuments.find(candidate =>
        normalizeUriKey(candidate.uri.toString()) === normalizeUriKey(origin.uri));
    if (!document) {
        void vscode.window.showWarningMessage('The SQL editor for this result is no longer open.');
        return;
    }
    const visible = vscode.window.visibleTextEditors.find(editor => editor.document === document);
    const editor = await vscode.window.showTextDocument(document, { viewColumn: visible?.viewColumn, preserveFocus: false });
    if (!revealQuery) return;
    const text = document.getText();
    const sql = origin.sql;
    const start = sql ? text.indexOf(sql) : -1;
    if (start < 0 || text.lastIndexOf(sql) !== start) {
        void vscode.window.showInformationMessage('Cannot uniquely locate this query in the current SQL document.');
        return;
    }
    const [from, to] = runtimeErrorSpan(sql, origin.position) ?? [0, sql.length];
    editor.selection = new vscode.Selection(document.positionAt(start + from), document.positionAt(start + to));
    editor.revealRange(editor.selection, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
}

export function registerCoreCommands(ctx: CoreCommandsContext): vscode.Disposable[] {
    const {
        context,
        connectionManager,
        metadataCache,
        schemaProvider,
        resultPanelProvider,
        refreshConnectionCapsule,
        getDatabaseList,
        tableDdlSynchronizer,
    } = ctx;

    const ddlBatchOptions: BatchQueryRunOptions = {
        confirmSafeExecute: sql => confirmSafeExecute([sql]),
        onStatementSucceeded: async event => {
            await tableDdlSynchronizer?.handleStatementSucceeded(event);
            await recordJoinKnowledgeSuccessfulStatement(event, connectionManager);
        },
        onStatementFailed: event => {
            tableDdlSynchronizer?.handleExecutionFailure(event.connectionName, event.documentUri);
        },
    };

    let queryFlowRevealDecoration: vscode.TextEditorDecorationType | undefined;
    let queryFlowRevealTimeout: ReturnType<typeof setTimeout> | undefined;
    let queryFlowHighlightedEditor: vscode.TextEditor | undefined;

    const getQueryFlowRevealDecoration = (): vscode.TextEditorDecorationType => {
        if (!queryFlowRevealDecoration) {
            queryFlowRevealDecoration = vscode.window.createTextEditorDecorationType({
                backgroundColor: 'rgba(147, 197, 253, 0.18)',
                border: '1px solid rgba(96, 165, 250, 0.65)',
                isWholeLine: false,
                rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
            });
        }

        return queryFlowRevealDecoration;
    };

    const clearQueryFlowReveal = (editor?: vscode.TextEditor): void => {
        if (editor && queryFlowRevealDecoration) {
            editor.setDecorations(queryFlowRevealDecoration, []);
        }
    };

    const resolveActiveConnectionName = (): string | undefined => {
        const documentUri = vscode.window.activeTextEditor?.document?.uri?.toString();
        return (
            connectionManager.getConnectionForExecution(documentUri) ||
            connectionManager.getActiveConnectionName() ||
            undefined
        );
    };

    const ensureSnowflakeConnection = (connectionName: string | undefined): string | undefined => {
        if (!connectionName) {
            vscode.window.showErrorMessage('No database connection. Please connect first.');
            return undefined;
        }

        if (connectionManager.getConnectionDatabaseKind(connectionName) !== 'snowflake') {
            vscode.window.showErrorMessage('This command is available only for Snowflake connections.');
            return undefined;
        }

        return connectionName;
    };

    const openDraft = async (content: string, language: string, connectionName?: string): Promise<void> => {
        const document = await vscode.workspace.openTextDocument({
            content,
            language,
        });
        await vscode.window.showTextDocument(document, { preview: false });
        if (connectionName) {
            connectionManager.setDocumentConnection(document.uri.toString(), connectionName);
        }
    };

    const renderMetadataCacheStatsReport = (connectionName: string): string | undefined => {
        const snapshot = metadataCache.getStatsSnapshot(connectionName);
        if (!snapshot) {
            return undefined;
        }

        const refreshP95 = computeRefreshDurationP95(snapshot.refreshOps);
        const lines: string[] = [
            `# Metadata Cache Stats`,
            ``,
            `Connection: ${snapshot.connectionName}`,
            `Total entries: ${snapshot.totalEntries}`,
            `Estimated memory: ${(snapshot.estimatedMemoryBytes / (1024 * 1024)).toFixed(1)} MB`,
            `TTL evictions: ${snapshot.ttlEvictions}`,
            `Refresh duration p95: ${refreshP95 === undefined ? 'n/a' : `${refreshP95} ms`}`,
            ``,
            `## Hits and Misses`,
            ``,
            `| Layer | Hits | Misses | Hit rate |`,
            `| --- | ---: | ---: | ---: |`,
        ];

        for (const layer of Object.keys(snapshot.hits) as Array<keyof typeof snapshot.hits>) {
            const hits = snapshot.hits[layer];
            const misses = snapshot.misses[layer];
            const total = hits + misses;
            const hitRate = total === 0 ? 'n/a' : `${((hits / total) * 100).toFixed(1)}%`;
            lines.push(`| ${layer} | ${hits} | ${misses} | ${hitRate} |`);
        }

        lines.push('', '## Recent Refreshes', '');

        if (snapshot.refreshOps.length === 0) {
            lines.push(`No refresh operations recorded yet.`);
        } else {
            lines.push(`| Layer | Key | Duration (ms) | Entries |`, `| --- | --- | ---: | ---: |`);
            for (const refresh of snapshot.refreshOps.slice(-10).reverse()) {
                lines.push(
                    `| ${refresh.layer} | ${refresh.key} | ${refresh.durationMs} | ${refresh.entryCount} |`,
                );
            }
        }

        const databaseSnapshots = metadataCache.getDatabaseSnapshotStates(connectionName);
        lines.push('', '## Database Snapshots', '');
        const snapshotEntries = Object.entries(databaseSnapshots);
        if (snapshotEntries.length === 0) {
            lines.push('No per-database snapshots recorded yet.');
        } else {
            lines.push(
                `| Database | Scope | Completed | Fresh |`,
                `| --- | --- | --- | --- |`,
            );
            for (const [database, state] of snapshotEntries) {
                lines.push(
                    `| ${database} | ${state.scope} | ${new Date(state.prefetchCompletedAt).toISOString()} | ${
                        metadataCache.isDatabaseSnapshotFresh(connectionName, database) ? 'yes' : 'stale'
                    } |`,
                );
            }
        }

        lines.push('', '## Live Catalog Queries', '');
        const liveQueries = Object.entries(snapshot.liveQueries);
        if (liveQueries.length === 0) {
            lines.push('No live catalog fallbacks recorded in this session.');
        } else {
            lines.push(`| Source | Queries |`, `| --- | ---: |`);
            for (const [source, count] of liveQueries.sort(([, left], [, right]) => right - left)) {
                lines.push(`| ${source} | ${count} |`);
            }
            if (snapshot.lastLiveQueryAt !== undefined) {
                lines.push('', `Last live query: ${new Date(snapshot.lastLiveQueryAt).toISOString()}`);
            }
        }

        const ddlDiagnostics = tableDdlSynchronizer?.getDiagnostics();
        if (ddlDiagnostics) {
            lines.push(
                '',
                '## DDL Coalescing',
                '',
                `| Refreshed | Merged | Cache-only | Pending batches |`,
                `| ---: | ---: | ---: | ---: |`,
                `| ${ddlDiagnostics.refreshed} | ${ddlDiagnostics.merged} | ${ddlDiagnostics.skipped} | ${ddlDiagnostics.pending} |`,
            );
        }

        return lines.join('\n');
    };

    const revealQueryFlowNode = async (
        uri: vscode.Uri,
        node: QueryFlowNode,
        preferredViewColumn?: vscode.ViewColumn,
    ): Promise<void> => {
        const visibleEditor = findVisibleQueryFlowEditor(vscode.window.visibleTextEditors, uri, preferredViewColumn);
        const existingDocument = vscode.workspace.textDocuments.find(
            (document) => document.uri.toString() === uri.toString(),
        );
        const document = visibleEditor?.document ?? existingDocument ?? (await vscode.workspace.openTextDocument(uri));
        const editor =
            visibleEditor ??
            (await vscode.window.showTextDocument(document, {
                preview: false,
                preserveFocus: true,
                viewColumn: preferredViewColumn,
            }));
        const range = new vscode.Range(document.positionAt(node.startOffset), document.positionAt(node.endOffset));

        if (queryFlowRevealTimeout) {
            clearTimeout(queryFlowRevealTimeout);
            queryFlowRevealTimeout = undefined;
        }

        if (queryFlowHighlightedEditor && queryFlowHighlightedEditor !== editor) {
            clearQueryFlowReveal(queryFlowHighlightedEditor);
        }

        editor.selection = new vscode.Selection(range.start, range.end);
        editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
        editor.setDecorations(getQueryFlowRevealDecoration(), [range]);
        queryFlowHighlightedEditor = editor;

        queryFlowRevealTimeout = setTimeout(() => {
            editor.setDecorations(getQueryFlowRevealDecoration(), []);
            if (queryFlowHighlightedEditor === editor) {
                queryFlowHighlightedEditor = undefined;
            }
            queryFlowRevealTimeout = undefined;
        }, 2500);
    };

    return [
        registerSaveAccessFileAsConnectionCommand({
            connectionManager,
            metadataCache,
            schemaProvider,
        }),
        // View / Edit Data
        vscode.commands.registerCommand('netezza.viewEditData', (item: EditDataItem) => {
            EditDataProvider.createOrShow(context.extensionUri, item, context, connectionManager);
        }),

        // Object details (Structure tab first; views and procedures open read-only)
        vscode.commands.registerCommand('netezza.showObjectDetails', (item: EditDataItem) => {
            EditDataProvider.createOrShow(context.extensionUri, item, context, connectionManager, {
                initialTab: 'structure',
            });
        }),

        // Toggle Keep Connection for current tab
        vscode.commands.registerCommand('netezza.toggleKeepConnectionForTab', () => {
            const editor = vscode.window.activeTextEditor;
            if (!editor || editor.document.languageId !== 'sql') {
                vscode.window.showWarningMessage('Please open a SQL file first.');
                return;
            }

            const documentUri = editor.document.uri.toString();
            const newState = connectionManager.toggleDocumentKeepConnectionOpen(documentUri);
            void refreshConnectionCapsule();

            vscode.window.showInformationMessage(
                newState
                    ? `Keep connection: ENABLED for this tab - connection will remain open after queries`
                    : `Keep connection: DISABLED for this tab - connection will be closed after each query`,
            );
        }),

        // Select active connection
        vscode.commands.registerCommand('netezza.selectActiveConnection', async () => {
            const connections = await connectionManager.getConnections();
            if (connections.length === 0) {
                vscode.window.showWarningMessage('No connections configured. Please connect first.');
                return;
            }

            const selected = await vscode.window.showQuickPick(
                createConnectionQuickPickItems(connections, connectionManager.getActiveConnectionName()),
                { placeHolder: 'Select Active Connection' },
            );

            if (selected) {
                await connectionManager.setActiveConnection(selected.name);
                vscode.window.showInformationMessage(`Active connection set to: ${selected.name}`);
            }
        }),

        // Select connection for tab
        vscode.commands.registerCommand('netezza.selectConnectionForTab', async () => {
            const editor = vscode.window.activeTextEditor;
            if (!editor || editor.document.languageId !== 'sql') {
                vscode.window.showWarningMessage('This command is only available for SQL files');
                return;
            }

            const connections = await connectionManager.getConnections();
            if (connections.length === 0) {
                vscode.window.showWarningMessage('No connections configured. Please connect first.');
                return;
            }

            const documentUri = editor.document.uri.toString();
            const currentConnection =
                connectionManager.getDocumentConnection(documentUri) || connectionManager.getActiveConnectionName();

            const items = createConnectionQuickPickItems(connections, currentConnection);

            const selected = await vscode.window.showQuickPick(items, {
                placeHolder: 'Select connection for this SQL tab',
            });

            if (selected) {
                await connectionManager.setDocumentConnection(documentUri, selected.name);
                vscode.window.showInformationMessage(`Connection for this tab set to: ${selected.name}`);
            }
        }),

        // Select database for current tab
        vscode.commands.registerCommand('netezza.selectDatabaseForTab', async () => {
            const editor = vscode.window.activeTextEditor;
            if (!editor || editor.document.languageId !== 'sql') {
                vscode.window.showWarningMessage('This command is only available for SQL files');
                return;
            }

            const documentUri = editor.document.uri.toString();
            const connectionName = connectionManager.getConnectionForExecution(documentUri);

            if (!connectionName) {
                vscode.window.showWarningMessage('No connection selected. Please select a connection first.');
                return;
            }

            try {
                const databases = await getDatabaseList(context, connectionManager, connectionName, metadataCache);

                if (databases.length === 0) {
                    vscode.window.showWarningMessage('No databases found on server.');
                    return;
                }

                const currentDatabase = await connectionManager.getEffectiveDatabase(documentUri);

                const items = databases.map((db) => ({
                    label: db,
                    description: db === currentDatabase ? '$(check) Currently selected' : '',
                    database: db,
                }));

                const selected = await vscode.window.showQuickPick(items, {
                    placeHolder: `Select database for this SQL tab (current: ${currentDatabase || 'default'})`,
                });

                if (selected) {
                    await connectionManager.setDocumentDatabase(documentUri, selected.database);
                    vscode.window.showInformationMessage(
                        `Database for this tab set to: ${selected.database} (reconnecting...)`,
                    );
                }
            } catch (error) {
                const msg = error instanceof Error ? error.message : String(error);
                vscode.window.showErrorMessage(`Failed to get database list: ${msg}`);
            }
        }),

        vscode.commands.registerCommand('netezza.snowflake.switchWarehouse', async () => {
            const connectionName = ensureSnowflakeConnection(resolveActiveConnectionName());
            if (!connectionName) {
                return;
            }

            try {
                const warehouseResult = await runQueryRaw({
                    context,
                    query: 'SHOW WAREHOUSES ->> SELECT "name" AS NAME, "state" AS STATE FROM $1 ORDER BY "name"',
                    silent: true,
                    connectionManager,
                    connectionName,
                    isUserQuery: false,
                });
                const warehouses = queryResultToRows<{ NAME?: string; STATE?: string }>(warehouseResult).filter(
                    (row) => typeof row.NAME === 'string' && row.NAME.trim().length > 0,
                );
                if (warehouses.length === 0) {
                    vscode.window.showWarningMessage('No Snowflake warehouses were returned for this account.');
                    return;
                }

                const selected = await vscode.window.showQuickPick(
                    warehouses.map((row) => ({
                        label: row.NAME!,
                        description: row.STATE ? `State: ${row.STATE}` : '',
                    })),
                    { placeHolder: 'Select Snowflake warehouse' },
                );
                if (!selected) {
                    return;
                }

                await runQueryRaw({
                    context,
                    query: `USE WAREHOUSE "${selected.label.replace(/"/g, '""')}"`,
                    silent: true,
                    connectionManager,
                    connectionName,
                    isUserQuery: false,
                });
                vscode.window.showInformationMessage(`Snowflake warehouse switched to ${selected.label}.`);
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                vscode.window.showErrorMessage(`Failed to switch Snowflake warehouse: ${message}`);
            }
        }),

        vscode.commands.registerCommand('netezza.snowflake.switchRole', async () => {
            const connectionName = ensureSnowflakeConnection(resolveActiveConnectionName());
            if (!connectionName) {
                return;
            }

            try {
                const rolesResult = await runQueryRaw({
                    context,
                    query: 'SHOW ROLES ->> SELECT "name" AS NAME FROM $1 ORDER BY "name"',
                    silent: true,
                    connectionManager,
                    connectionName,
                    isUserQuery: false,
                });
                const roles = queryResultToRows<{ NAME?: string }>(rolesResult).filter(
                    (row) => typeof row.NAME === 'string' && row.NAME.trim().length > 0,
                );
                if (roles.length === 0) {
                    vscode.window.showWarningMessage('No Snowflake roles were returned for this account.');
                    return;
                }

                const selected = await vscode.window.showQuickPick(
                    roles.map((row) => ({ label: row.NAME! })),
                    { placeHolder: 'Select Snowflake role' },
                );
                if (!selected) {
                    return;
                }

                await runQueryRaw({
                    context,
                    query: `USE ROLE "${selected.label.replace(/"/g, '""')}"`,
                    silent: true,
                    connectionManager,
                    connectionName,
                    isUserQuery: false,
                });
                vscode.window.showInformationMessage(`Snowflake role switched to ${selected.label}.`);
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                vscode.window.showErrorMessage(`Failed to switch Snowflake role: ${message}`);
            }
        }),

        vscode.commands.registerCommand('netezza.snowflake.showRecentQueryProfile', async () => {
            const connectionName = ensureSnowflakeConnection(resolveActiveConnectionName());
            if (!connectionName) {
                return;
            }

            try {
                const queryProfileProvider = getRequiredDatabaseQueryProfileProvider('snowflake');

                const historyResult = await runQueryRaw({
                    context,
                    query: queryProfileProvider.buildRecentQueryHistoryQuery(15),
                    silent: true,
                    connectionManager,
                    connectionName,
                    isUserQuery: false,
                });
                const historyRows = queryResultToRows<{
                    QUERY_ID?: string;
                    QUERY_TEXT?: string;
                    DATABASE_NAME?: string;
                    SCHEMA_NAME?: string;
                    WAREHOUSE_NAME?: string;
                    EXECUTION_STATUS?: string;
                }>(historyResult).filter((row) => typeof row.QUERY_ID === 'string' && row.QUERY_ID.trim().length > 0);

                if (historyRows.length === 0) {
                    vscode.window.showWarningMessage(
                        'No recent Snowflake query history was returned for this session.',
                    );
                    return;
                }

                const selected = await vscode.window.showQuickPick(
                    historyRows.map((row) => ({
                        label: row.QUERY_ID!,
                        description: [row.WAREHOUSE_NAME, row.EXECUTION_STATUS].filter(Boolean).join(' | '),
                        detail: (row.QUERY_TEXT || '').slice(0, 120),
                    })),
                    { placeHolder: 'Select a recent Snowflake query to inspect' },
                );
                if (!selected) {
                    return;
                }

                const profileResult = await runQueryRaw({
                    context,
                    query: queryProfileProvider.buildQueryOperatorStatsQuery(`'${selected.label.replace(/'/g, "''")}'`),
                    silent: true,
                    connectionManager,
                    connectionName,
                    isUserQuery: false,
                });
                const profileRows = queryResultToRows<Record<string, unknown>>(profileResult);
                const markdown = [
                    queryProfileProvider.renderQueryProfileMarkdown(profileRows),
                    '',
                    '## Query Text',
                    '',
                    '```sql',
                    historyRows.find((row) => row.QUERY_ID === selected.label)?.QUERY_TEXT || '-- unavailable --',
                    '```',
                ].join('\n');
                await openDraft(markdown, 'markdown', connectionName);
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                vscode.window.showErrorMessage(`Failed to load Snowflake query profile: ${message}`);
            }
        }),

        // Refresh schema
        vscode.commands.registerCommand('netezza.refreshSchema', async (connectionName?: unknown) => {
            // Commands contributed to a view can receive a UI item as their
            // argument. Only a string is a valid connection selector; treat
            // any other runtime value like the no-argument refresh form.
            const requestedConnectionName = typeof connectionName === 'string' ? connectionName.trim() : undefined;
            if (requestedConnectionName) {
                metadataCache.clearConnectionMetadata(requestedConnectionName);
                schemaProvider.clearConnectionError(requestedConnectionName);
                schemaProvider.refresh();

                if (supportsLegacyMetadataPrefetchForConnection(connectionManager, requestedConnectionName)) {
                    metadataCache.triggerConnectionPrefetch(
                        requestedConnectionName,
                        createConnectionScopedMetadataQueryRunner({
                            context,
                            connectionManager,
                            connectionName: requestedConnectionName,
                            maxRows: 1000000,
                            timeoutSeconds: METADATA_QUERY_TIMEOUT_SECONDS,
                        }),
                        { manual: true },
                    );
                    vscode.window.showInformationMessage('Schema refreshed. Metadata is rebuilding in background...');
                } else {
                    vscode.window.showInformationMessage('Schema refreshed (Cache cleared).');
                }
                return;
            }

            await metadataCache.clearCache();
            schemaProvider.clearAllErrors();
            schemaProvider.refresh();

            const editor = vscode.window.activeTextEditor;
            const documentUri = editor?.document?.uri?.toString();
            const activeConnectionName =
                connectionManager.getConnectionForExecution(documentUri) || connectionManager.getActiveConnectionName();

            if (
                activeConnectionName &&
                supportsLegacyMetadataPrefetch(connectionManager.getConnectionDatabaseKind(activeConnectionName))
            ) {
                metadataCache.triggerConnectionPrefetch(
                    activeConnectionName,
                    createConnectionScopedMetadataQueryRunner({
                        context,
                        connectionManager,
                        connectionName: activeConnectionName,
                        maxRows: 1000000,
                        timeoutSeconds: METADATA_QUERY_TIMEOUT_SECONDS,
                    }),
                    { manual: true },
                );
                vscode.window.showInformationMessage('Schema refreshed. Metadata is rebuilding in background...');
            } else {
                vscode.window.showInformationMessage('Schema refreshed (Cache cleared).');
            }
        }),

        // Jump to schema from cursor
        vscode.commands.registerCommand('netezza.jumpToSchema', async () => {
            const editor = vscode.window.activeTextEditor;
            if (!editor) return;

            const document = editor.document;
            const selection = editor.selection;
            const offset = document.offsetAt(selection.active);

            // A physical column (or the physical origin of a local projection)
            // reveals its catalog column; relations keep the object reveal.
            const column = await requestSqlColumnCatalogTarget(document, selection.active);
            if (column?.database && column.schema) {
                await vscode.commands.executeCommand('netezza.revealSchemaColumn', {
                    database: column.database,
                    schema: column.schema,
                    table: column.relation,
                    column: column.column,
                });
                return;
            }

            const objectInfo = SqlParser.getObjectAtPosition(document.getText(), offset);

            if (objectInfo) {
                vscode.commands.executeCommand('netezza.revealInSchema', objectInfo);
            } else {
                vscode.window.showWarningMessage('No object found at cursor');
            }
        }),

        // Run script from CodeLens
        vscode.commands.registerCommand('netezza.runScriptFromLens', async (uri: vscode.Uri, range: vscode.Range) => {
            try {
                const doc = await vscode.workspace.openTextDocument(uri);
                const text = doc.getText(range).trim() || doc.lineAt(range.start.line).text.trim();
                if (!text) {
                    vscode.window.showWarningMessage('No script command found');
                    return;
                }

                const tokens = text.split(/\s+/);
                const first = tokens[0] || '';
                const isPythonExec =
                    /python(\.exe)?$/i.test(first) && tokens.length >= 2 && tokens[1].toLowerCase().endsWith('.py');
                const isScriptDirect = first.toLowerCase().endsWith('.py');
                const config = getExtensionConfiguration();
                const pythonPath = config.get<string>('pythonPath') || 'python';

                let cmd = '';
                if (isPythonExec) {
                    const py = tokens[0];
                    const script = tokens[1];
                    const args = tokens.slice(2);
                    cmd = buildExecCommand(py, script, args);
                } else if (isScriptDirect) {
                    const script = first;
                    const args = tokens.slice(1);
                    cmd = buildExecCommand(pythonPath, script, args);
                } else {
                    const args = tokens;
                    cmd = buildExecCommand(pythonPath, '', args);
                }

                const term = vscode.window.createTerminal({ name: 'JustyBase: Script' });
                term.show(true);
                term.sendText(cmd, true);
                vscode.window.showInformationMessage(`Running script: ${cmd}`);
            } catch (e: unknown) {
                const errorMsg = e instanceof Error ? e.message : String(e);
                vscode.window.showErrorMessage(`Error running script: ${errorMsg}`);
            }
        }),

        // Clear autocomplete cache
        vscode.commands.registerCommand('netezza.clearAutocompleteCache', async () => {
            const confirm = await vscode.window.showWarningMessage(
                'Are you sure you want to clear the autocomplete cache? This will remove all cached databases, schemas, tables, and columns.',
                { modal: true },
                'Clear Cache',
            );

            if (confirm === 'Clear Cache') {
                await metadataCache.clearCache();
                vscode.window.showInformationMessage(
                    'Autocomplete cache cleared successfully. Cache will be rebuilt on next use.',
                );
            }
        }),

        vscode.commands.registerCommand('netezza.showMetadataCacheStats', async () => {
            const connectionName = resolveActiveConnectionName();
            if (!connectionName) {
                vscode.window.showWarningMessage('No active connection. Select a connection first.');
                return;
            }

            const report = renderMetadataCacheStatsReport(connectionName);
            if (!report) {
                vscode.window.showInformationMessage(
                    `No metadata cache stats recorded yet for connection: ${connectionName}`,
                );
                return;
            }

            metadataCache.logStats(connectionName);
            await openDraft(report, 'markdown', connectionName);
        }),

        vscode.commands.registerCommand('netezza.showResultPanelPerformanceStats', async () => {
            const report = resultPanelProvider.getPerformanceStatsReport();
            if (!report) {
                vscode.window.showInformationMessage(
                    'No result panel performance samples recorded yet. Run queries and open results first.'
                );
                return;
            }

            await openDraft(report, 'markdown', resolveActiveConnectionName());
        }),

        vscode.commands.registerCommand('netezza.clearResultPanelPerformanceStats', async () => {
            const confirm = await vscode.window.showWarningMessage(
                'Clear stored result panel first-paint samples? This resets the local runtime baseline used for dogfooding reports.',
                { modal: true },
                'Clear Stats',
            );

            if (confirm !== 'Clear Stats') {
                return;
            }

            await resultPanelProvider.clearPerformanceStats();
            vscode.window.showInformationMessage('Result panel performance stats cleared.');
        }),

        vscode.commands.registerCommand('netezza.uxPerf.startSession', async () => {
            getUxPerfSession().attachExtensionContext(context);
            getUxPerfSession().setWebviewNotifier(active => {
                resultPanelProvider.notifyUxPerfSession(active);
            });
            const started = await getUxPerfSession().startSession();
            vscode.window.showInformationMessage(
                `UX perf session started. Log: ${started.logPath}`,
            );
        }),

        vscode.commands.registerCommand('netezza.uxPerf.stopSession', async () => {
            const summary = await getUxPerfSession().stopSession();
            if (!summary) {
                vscode.window.showInformationMessage('No active UX perf session.');
                return;
            }
            const slowOps = Object.entries(summary.byOp)
                .filter(([, stats]) => stats.slowCount > 0)
                .map(([op, stats]) => `${op}: slow=${stats.slowCount} max=${stats.maxMs}ms p95=${stats.p95Ms}ms`)
                .join('; ');
            vscode.window.showInformationMessage(
                `UX perf stopped (${summary.eventCount} events). ${slowOps || 'No slow events.'} Log: ${summary.logPath}`,
            );
        }),

        vscode.commands.registerCommand('netezza.uxPerf.openLog', async () => {
            await getUxPerfSession().openLog();
        }),

        vscode.commands.registerCommand('justybase.results.focusGrid', async () => {
            await vscode.commands.executeCommand('netezza.results.focus');
            resultPanelProvider.focusResultGrid();
        }),
        vscode.commands.registerCommand('justybase.results.focusEditor', () => focusQueryEditor(resultPanelProvider, false)),
        vscode.commands.registerCommand('justybase.results.revealQuery', () => focusQueryEditor(resultPanelProvider, true)),

  // Copy selection from results
  vscode.commands.registerCommand('netezza.copySelection', () => {
    resultPanelProvider.triggerCopySelection();
  }),

// Select All in results grid
	vscode.commands.registerCommand('netezza.resultsSelectAll', () => {
		resultPanelProvider.triggerSelectAll();
	}),

// Export the active result as a Jupyter notebook (df = <select>)
  vscode.commands.registerCommand('justybase.results.toJupyterNotebook', () => {
    void resultPanelProvider.exportActiveResultToJupyterNotebook();
  }),

  // ETL Designer Commands
        vscode.commands.registerCommand('netezza.openEtlDesigner', () => {
            EtlDesignerView.setConnectionManager(connectionManager);
            EtlDesignerView.createOrShow(context);
        }),

        vscode.commands.registerCommand('netezza.newEtlProject', async () => {
            const name = await vscode.window.showInputBox({
                prompt: 'Enter ETL project name',
                value: 'New ETL Project',
            });
            if (name) {
                const projectManager = EtlProjectManager.getInstance();
                projectManager.createProject(name);
                EtlDesignerView.setConnectionManager(connectionManager);
                EtlDesignerView.createOrShow(context);
            }
        }),

        vscode.commands.registerCommand('netezza.openEtlProject', async () => {
            const files = await vscode.window.showOpenDialog({
                filters: { 'ETL Project': ['etl.json'] },
                canSelectMany: false,
            });
            if (files && files[0]) {
                try {
                    const projectManager = EtlProjectManager.getInstance();
                    const project = await projectManager.loadProject(files[0].fsPath);
                    EtlDesignerView.setConnectionManager(connectionManager);
                    EtlDesignerView.createOrShow(context, project);
                    vscode.window.showInformationMessage(`ETL project loaded: ${project.name}`);
                } catch (error) {
                    vscode.window.showErrorMessage(`Failed to load ETL project: ${error}`);
                }
            }
        }),

        vscode.commands.registerCommand('netezza.runEtlProject', async () => {
            const projectManager = EtlProjectManager.getInstance();
            const project = projectManager.getCurrentProject();
            if (!project) {
                vscode.window.showWarningMessage(
                    'No ETL project is currently open. Please open or create a project first.',
                );
                return;
            }
            EtlDesignerView.setConnectionManager(connectionManager);
            EtlDesignerView.createOrShow(context, project);
            vscode.window.showInformationMessage('ETL project opened. Use the Run button in the designer to execute.');
        }),

        // ========== CodeLens Commands ==========

        // Run single statement from CodeLens
        vscode.commands.registerCommand(
            'netezza.runStatementFromLens',
            async (uri: vscode.Uri, statementSqlOrOffset: string | number) => {
                if (uri.scheme === 'vscode-notebook-cell') {
                    return;
                }

                const statementSql = typeof statementSqlOrOffset === 'number'
                    ? extractViewStatement((await vscode.workspace.openTextDocument(uri)).getText(), statementSqlOrOffset)
                    : statementSqlOrOffset;
                if (!statementSql || !statementSql.trim()) {
                    vscode.window.showWarningMessage('No SQL statement to execute');
                    return;
                }

                const sourceUri = uri.toString();
                const queries = [statementSql.trim()];
                const sourceDocument = vscode.workspace.textDocuments?.find(
                    document => document.uri.toString() === sourceUri,
                );
                const connectionName = connectionManager.getConnectionForExecution(sourceUri)
                    ?? connectionManager.getActiveConnectionName()
                    ?? undefined;
                const executionGate = await tryAcquireQueryExecution(sourceUri, resultPanelProvider, {
                    document: sourceDocument,
                    origin: 'Run Statement from CodeLens',
                    recovery: createQueryExecutionRecovery(connectionManager, sourceUri, connectionName),
                });
                if (!executionGate) {
                    return;
                }

                const timer = createPerformanceTimer('query.run_from_lens', {
                    payloadSize: statementSql.length,
                });

                try {
                    executionGate.markRunning();
                    resultPanelProvider.setActiveSource(sourceUri);
                    resultPanelProvider.startExecution(sourceUri);

                    const config = getExtensionConfiguration();
                    const enableStreaming = config.get<boolean>('enableStreaming', true);
                    const streamingChunkSize = config.get<number>('streamingChunkSize', 5000);

                    const queryStartCallback = (_queryIndex: number, sql: string, connName: string): string => {
                        if (!executionGate.isCurrent()) {
                            return `stale-${executionGate.executionId}`;
                        }
                        return resultPanelProvider.logExecutionStart(sourceUri, sql.trim(), connName);
                    };

                    const queryEndCallback = (
                        executionId: string,
                        rowCount: number,
                        _durationMs: number,
                        status: 'success' | 'error' | 'cancelled' | 'retrying',
                        error?: string,
                    ) => {
                        if (!executionGate.isCurrent()) {
                            return;
                        }
                        resultPanelProvider.logExecutionEnd(executionId, rowCount, status, error);
                    };

                    await vscode.window.withProgress(
                        {
                            location: vscode.ProgressLocation.Window,
                            title: `Running statement from CodeLens...`,
                            cancellable: false,
                        },
                        async () => {
                            if (enableStreaming) {
                                await runQueriesWithStreaming(
                                    context,
                                    queries,
                                    connectionManager,
                                    sourceUri,
                                    (msg) => {
                                        if (executionGate.isCurrent()) {
                                            resultPanelProvider.log(sourceUri, msg);
                                        }
                                    },
                                    (queryIndex, chunk, sql) => {
                                        if (executionGate.isCurrent()) {
                                            resultPanelProvider.appendStreamingChunk(sourceUri, queryIndex, chunk, sql);
                                        }
                                    },
                                    streamingChunkSize,
                                    undefined,
                                    false,
                                    undefined,
                                    queryStartCallback,
                                    queryEndCallback,
                                    undefined,
                                    0,
                                    undefined,
                                    {
                                        ...ddlBatchOptions,
                                        isExecutionCurrent: () => executionGate.isCurrent(),
                                    },
                                );
                            } else {
                                await runQueriesSequentially(
                                    context,
                                    queries,
                                    connectionManager,
                                    sourceUri,
                                    (msg) => {
                                        if (executionGate.isCurrent()) {
                                            resultPanelProvider.log(sourceUri, msg);
                                        }
                                    },
                                    (queryResults) => {
                                        if (executionGate.isCurrent()) {
                                            resultPanelProvider.updateResults(queryResults, sourceUri, true);
                                        }
                                    },
                                    undefined,
                                    false,
                                    undefined,
                                    queryStartCallback,
                                    queryEndCallback,
                                    undefined,
                                    0,
                                    undefined,
                                    [],
                                    {
                                        ...ddlBatchOptions,
                                        isExecutionCurrent: () => executionGate.isCurrent(),
                                    },
                                );
                            }
                        },
                    );

                    const executionStillCurrent = executionGate.isCurrent();
                    executionGate.dispose();
                    if (!executionStillCurrent) {
                        return;
                    }
                    resultPanelProvider.finalizeExecution(sourceUri);
                    await vscode.commands.executeCommand('netezza.results.focus');
                    const ev = timer.finish({ result: 'ok', metadata: { query_count: 1 } });
                    console.log(formatPerformanceEvent(ev));
                } catch (err: unknown) {
                    const executionStillCurrent = executionGate.isCurrent();
                    executionGate.dispose();
                    if (!executionStillCurrent) {
                        return;
                    }
                    const msg = describeQueryError(err);
                    if (msg.includes('Query cancelled')) {
                        resultPanelProvider.log(sourceUri, 'Query execution cancelled by user.');
                        resultPanelProvider.finalizeExecution(sourceUri);
                        return;
                    }
                    resultPanelProvider.updateResults(
                        [{ columns: [], data: [], message: msg, isError: true, sql: statementSql, ...errorDetailFields(err) }],
                        sourceUri,
                        true,
                    );
                    resultPanelProvider.finalizeExecution(sourceUri);
                    const ev = timer.finish({ result: 'error', errorCode: msg.slice(0, 50) });
                    console.log(formatPerformanceEvent(ev));
                    vscode.window.showErrorMessage(`Error executing query: ${msg}`);
                } finally {
                    executionGate.dispose();
                }
            },
        ),

        // Compile full CREATE PROCEDURE block from CodeLens
        vscode.commands.registerCommand(
            'netezza.compileProcedureFromLens',
            async (uri: vscode.Uri, procedureSqlOrOffset: string | number) => {
                if (uri.scheme === 'vscode-notebook-cell') {
                    return;
                }
                const procedureSql = typeof procedureSqlOrOffset === 'number'
                    ? extractProcedureBlock((await vscode.workspace.openTextDocument(uri)).getText(), procedureSqlOrOffset)
                    : procedureSqlOrOffset;
                if (!procedureSql || !procedureSql.trim()) {
                    vscode.window.showWarningMessage('No procedure block to compile');
                    return;
                }

                const sourceUri = uri.toString();
                const sql = procedureSql.trim();
                const sourceDocument = vscode.workspace.textDocuments?.find(
                    document => document.uri.toString() === sourceUri,
                );
                const connectionName = connectionManager.getConnectionForExecution(sourceUri)
                    ?? connectionManager.getActiveConnectionName()
                    ?? undefined;
                const executionGate = await tryAcquireQueryExecution(sourceUri, resultPanelProvider, {
                    document: sourceDocument,
                    origin: 'Compile Procedure from CodeLens',
                    recovery: createQueryExecutionRecovery(connectionManager, sourceUri, connectionName),
                });
                if (!executionGate) {
                    return;
                }
                const timer = createPerformanceTimer('query.compile_procedure_from_lens', {
                    payloadSize: sql.length,
                });

                try {
                    executionGate.markRunning();
                    resultPanelProvider.setActiveSource(sourceUri);
                    resultPanelProvider.startExecution(sourceUri);

                    const queryStartCallback = (_queryIndex: number, query: string, connName: string): string => {
                        if (!executionGate.isCurrent()) {
                            return `stale-${executionGate.executionId}`;
                        }
                        return resultPanelProvider.logExecutionStart(sourceUri, query.trim(), connName);
                    };

                    const queryEndCallback = (
                        executionId: string,
                        rowCount: number,
                        _durationMs: number,
                        status: 'success' | 'error' | 'cancelled' | 'retrying',
                        error?: string,
                    ) => {
                        if (!executionGate.isCurrent()) {
                            return;
                        }
                        resultPanelProvider.logExecutionEnd(executionId, rowCount, status, error);
                    };

                    await vscode.window.withProgress(
                        {
                            location: vscode.ProgressLocation.Window,
                            title: 'Compiling stored procedure...',
                            cancellable: false,
                        },
                        async () => {
                            await runQueriesSequentially(
                                context,
                                [sql],
                                connectionManager,
                                sourceUri,
                                (msg) => {
                                    if (executionGate.isCurrent()) {
                                        resultPanelProvider.log(sourceUri, msg);
                                    }
                                },
                                (queryResults) => {
                                    if (executionGate.isCurrent()) {
                                        resultPanelProvider.updateResults(queryResults, sourceUri, true);
                                    }
                                },
                                undefined,
                                false,
                                undefined,
                                queryStartCallback,
                                queryEndCallback,
                                undefined,
                                0,
                                undefined,
                                [],
                                {
                                    ...ddlBatchOptions,
                                    isExecutionCurrent: () => executionGate.isCurrent(),
                                },
                            );
                        },
                    );

                    const executionStillCurrent = executionGate.isCurrent();
                    executionGate.dispose();
                    if (!executionStillCurrent) {
                        return;
                    }
                    resultPanelProvider.finalizeExecution(sourceUri);
                    await vscode.commands.executeCommand('netezza.results.focus');
                    const ev = timer.finish({ result: 'ok', metadata: { query_count: 1 } });
                    console.log(formatPerformanceEvent(ev));
                } catch (err: unknown) {
                    const executionStillCurrent = executionGate.isCurrent();
                    executionGate.dispose();
                    if (!executionStillCurrent) {
                        return;
                    }
                    const msg = describeQueryError(err);
                    if (msg.includes('Query cancelled')) {
                        resultPanelProvider.log(sourceUri, 'Procedure compilation cancelled by user.');
                        resultPanelProvider.finalizeExecution(sourceUri);
                        const ev = timer.finish({ result: 'cancelled', errorCode: 'QUERY_CANCELLED' });
                        console.log(formatPerformanceEvent(ev));
                        return;
                    }

                    resultPanelProvider.updateResults(
                        [{
                            columns: [],
                            data: [],
                            message: msg,
                            isError: true,
                            sql,
                            ...errorDetailFields(err),
                        }],
                        sourceUri,
                        true,
                    );
                    resultPanelProvider.finalizeExecution(sourceUri);
                    const ev = timer.finish({ result: 'error', errorCode: msg.slice(0, 50) });
                    console.log(formatPerformanceEvent(ev));
                    vscode.window.showErrorMessage(`Procedure compilation failed: ${msg}`);
                } finally {
                    executionGate.dispose();
                }
            },
        ),

        // Explain statement from CodeLens
        vscode.commands.registerCommand(
            'netezza.explainStatementFromLens',
            async (uri: vscode.Uri, statementSql: string) => {
                if (!statementSql || !statementSql.trim()) {
                    vscode.window.showWarningMessage('No SQL statement to explain');
                    return;
                }

                const sourceUri = uri.toString();
                const connectionName = connectionManager.getConnectionForExecution(sourceUri);
                if (!connectionName) {
                    vscode.window.showErrorMessage('No database connection. Please connect first.');
                    return;
                }
                const sourceDocument = vscode.workspace.textDocuments?.find(
                    document => document.uri.toString() === sourceUri,
                );
                const executionGate = await tryAcquireQueryExecution(sourceUri, resultPanelProvider, {
                    document: sourceDocument,
                    origin: 'Explain Statement from CodeLens',
                    recovery: createQueryExecutionRecovery(connectionManager, sourceUri, connectionName),
                });
                if (!executionGate) {
                    return;
                }

                try {
                    const databaseKind = connectionManager.getExecutionDatabaseKind(sourceUri);
                    const explainRequest = buildExplainRequest(statementSql, databaseKind, { verbose: true });

                    executionGate.markRunning();
                    const explainResult = await vscode.window.withProgress(
                        {
                            location: vscode.ProgressLocation.Window,
                            title: 'Running EXPLAIN...',
                            cancellable: false,
                        },
                        async () => {
                            return await runExplainRequest(
                                context,
                                connectionManager,
                                connectionName,
                                sourceUri,
                                explainRequest,
                            );
                        },
                    );
                    const executionStillCurrent = executionGate.isCurrent();
                    executionGate.dispose();
                    if (!executionStillCurrent) {
                        return;
                    }

                    if (explainResult && explainResult.trim()) {
                        const normalized = normalizeExplainOutputForDisplay(explainResult, databaseKind);
                        const doc = await vscode.workspace.openTextDocument({
                            content: normalized,
                            language: 'plaintext',
                        });
                        await vscode.window.showTextDocument(doc, { preview: true });
                    } else {
                        vscode.window.showInformationMessage('EXPLAIN returned no output.');
                    }
                } catch (err: unknown) {
                    const executionStillCurrent = executionGate.isCurrent();
                    executionGate.dispose();
                    if (!executionStillCurrent) {
                        return;
                    }
                    const msg = formatExplainErrorForDialect(
                        err instanceof Error ? err.message : String(err),
                        connectionManager.getExecutionDatabaseKind(sourceUri),
                    );
                    vscode.window.showErrorMessage(`EXPLAIN failed: ${msg}`);
                } finally {
                    executionGate.dispose();
                }
            },
        ),

        // Export statement from CodeLens
        vscode.commands.registerCommand(
            'netezza.exportStatementFromLens',
            async (uri: vscode.Uri, statementSql: string) => {
                if (!statementSql || !statementSql.trim()) {
                    vscode.window.showWarningMessage('No SQL statement to export');
                    return;
                }

                const sourceUri = uri.toString();
                const connectionName = connectionManager.getConnectionForExecution(sourceUri);
                if (!connectionName) {
                    vscode.window.showErrorMessage('No database connection. Please connect first.');
                    return;
                }

                // Ask for export format
                const format = await vscode.window.showQuickPick(
                    [
                        {
                            label: '$(file-binary) XLSB',
                            description: 'Excel Binary Workbook (faster, smaller)',
                            value: 'xlsb',
                        },
                        { label: '$(file) XLSX', description: 'Excel Workbook (wider compatibility)', value: 'xlsx' },
                        { label: '$(file-text) CSV', description: 'Comma-Separated Values', value: 'csv' },
                        { label: '$(file-zip) CSV.GZ', description: 'Gzip-compressed CSV', value: 'csv.gz' },
                        { label: '$(file-zip) CSV.ZST', description: 'Zstandard-compressed CSV', value: 'csv.zst' },
                        { label: '$(database) Parquet', description: 'Apache Parquet (columnar, compressed)', value: 'parquet' },
                        { label: '$(file-binary) SAS XPORT', description: 'SAS Transport Format v5 (.xpt)', value: 'xpt' },
                    ],
                    { placeHolder: 'Select export format' },
                );

                if (!format) return;

                // Show save dialog with appropriate filter
                const filters: Record<string, string[]> =
                    format.value === 'xlsb'
                        ? { 'Excel Binary Workbook': ['xlsb'] }
                        : format.value === 'xlsx'
                          ? { 'Excel Workbook': ['xlsx'] }
                          : format.value === 'parquet'
                            ? { 'Parquet Files': ['parquet'] }
                            : format.value === 'xpt'
                              ? { 'SAS XPORT Files': ['xpt'] }
                              : format.value === 'csv.gz'
                                ? { 'CSV.GZ Files': ['csv.gz'] }
                                : format.value === 'csv.zst'
                                  ? { 'CSV.ZST Files': ['csv.zst'] }
                                  : { 'CSV Files': ['csv'] };

                const saveUri = await vscode.window.showSaveDialog({
                    filters,
                    saveLabel: `Export to ${format.value.toUpperCase()}`,
                });

                if (!saveUri) return;

                try {
                    const connectionDetails = await connectionManager.getConnection(connectionName);
                    if (!connectionDetails) {
                        throw new Error('Connection not configured. Please connect via Netezza: Connect...');
                    }

                    const config = getExtensionConfiguration();
                    const queryTimeout = config.get<number>('query.executionTimeout', 1800);

                    await vscode.window.withProgress(
                        {
                            location: vscode.ProgressLocation.Window,
                            title: `Exporting to ${format.value.toUpperCase()}...`,
                            cancellable: true,
                        },
                        async (progress, token) => {
                            if (format.value === 'csv' || format.value === 'csv.gz' || format.value === 'csv.zst') {
                                const { exportToCsv } = await import('../export/csvExporter');
                                await exportToCsv(
                                    connectionDetails,
                                    statementSql.trim(),
                                    saveUri.fsPath,
                                    progress,
                                    queryTimeout,
                                    token,
                                );
                            } else if (format.value === 'xlsx') {
                                const { exportQueryToXlsx } = await import('../export/xlsxExporter');
                                const result = await exportQueryToXlsx(
                                    connectionDetails,
                                    statementSql.trim(),
                                    saveUri.fsPath,
                                    false,
                                    (message: string) => {
                                        progress.report({ message });
                                    },
                                    queryTimeout,
                                    token,
                                );
                                if (!result.success) {
                                    throw new Error(result.message);
                                }
                            } else if (format.value === 'parquet') {
                                const { exportQueryToParquet } = await import('../export/parquetExporter');
                                const result = await exportQueryToParquet(
                                    connectionDetails,
                                    statementSql.trim(),
                                    saveUri.fsPath,
                                    false,
                                    (message: string) => {
                                        progress.report({ message });
                                    },
                                    queryTimeout,
                                    token,
                                );
                                if (!result.success) {
                                    throw new Error(result.message);
                                }
                            } else if (format.value === 'xpt') {
                                const { exportQueryToXpt } = await import('../export/xptExporter');
                                const result = await exportQueryToXpt(
                                    connectionDetails,
                                    statementSql.trim(),
                                    saveUri.fsPath,
                                    false,
                                    (message: string) => {
                                        progress.report({ message });
                                    },
                                    queryTimeout,
                                    token,
                                );
                                if (!result.success) {
                                    throw new Error(result.message);
                                }
                            } else {
                                const { exportQueryToXlsb } = await import('../export/xlsbExporter');
                                const result = await exportQueryToXlsb(
                                    connectionDetails,
                                    statementSql.trim(),
                                    saveUri.fsPath,
                                    false,
                                    (message: string) => {
                                        progress.report({ message });
                                    },
                                    queryTimeout,
                                    token,
                                );
                                if (!result.success) {
                                    throw new Error(result.message);
                                }
                            }
                        },
                    );

                    vscode.window.showInformationMessage(`Results exported to ${saveUri.fsPath}`);
                } catch (err: unknown) {
                    const msg = err instanceof Error ? err.message : String(err);
                    vscode.window.showErrorMessage(`Export failed: ${msg}`);
                }
            },
        ),

        vscode.commands.registerCommand(
            'netezza.visualizeQueryFlow',
            async (uri: vscode.Uri, statementStartOffset: number) => {
                try {
                    const existingDocument = vscode.workspace.textDocuments.find(
                        (document) => document.uri.toString() === uri.toString(),
                    );
                    const document = existingDocument ?? (await vscode.workspace.openTextDocument(uri));
                    const activeEditor =
                        vscode.window.activeTextEditor?.document.uri.toString() === uri.toString()
                            ? vscode.window.activeTextEditor
                            : undefined;
                    const sourceEditor =
                        activeEditor ?? findVisibleQueryFlowEditor(vscode.window.visibleTextEditors, uri);
                    const [{ analyzeSqlQueryStructures }, { QueryFlowView }] = await Promise.all([
                        import('../sqlParser/queryStructureAnalyzer'),
                        import('../views/queryFlowView'),
                    ]);
                    const analysis = analyzeSqlQueryStructures(
                        document.getText(),
                        connectionManager.getExecutionDatabaseKind(uri.toString()),
                    );
                    const graph =
                        analysis.statementFlows.find(
                            (flow) => flow.statementRange.startOffset === statementStartOffset,
                        ) ??
                        analysis.statementFlows.find(
                            (flow) =>
                                statementStartOffset >= flow.statementRange.startOffset &&
                                statementStartOffset <= flow.statementRange.endOffset,
                        );

                    if (!graph) {
                        vscode.window.showWarningMessage(
                            'No visualizable query flow was found for the selected statement.',
                        );
                        return;
                    }

                    QueryFlowView.createOrShow(graph, (node) =>
                        revealQueryFlowNode(uri, node, sourceEditor?.viewColumn),
                    );
                } catch (error: unknown) {
                    const message = error instanceof Error ? error.message : String(error);
                    vscode.window.showErrorMessage(`Unable to visualize query flow: ${message}`);
                }
            },
        ),

        // Export with format picker (for top-level CodeLens)
        vscode.commands.registerCommand(
            'netezza.exportWithFormatPicker',
            async () => {
                const format = await vscode.window.showQuickPick(
                    [
                        { label: '$(file-binary) XLSB', description: 'Excel Binary Workbook (faster, smaller)', value: 'xlsb' },
                        { label: '$(file) XLSX', description: 'Excel Workbook (wider compatibility)', value: 'xlsx' },
                        { label: '$(file-text) CSV', description: 'Comma-Separated Values', value: 'csv' },
                        { label: '$(file-zip) CSV.GZ', description: 'Gzip-compressed CSV', value: 'csv.gz' },
                        { label: '$(file-zip) CSV.ZST', description: 'Zstandard-compressed CSV', value: 'csv.zst' },
                        { label: '$(database) Parquet', description: 'Apache Parquet (columnar, compressed)', value: 'parquet' },
                    ],
                    { placeHolder: 'Select export format' },
                );
                if (!format) return;

                if (format.value === 'csv' || format.value === 'csv.gz' || format.value === 'csv.zst') {
                    await vscode.commands.executeCommand('netezza.exportToCsv', { format: format.value });
                    return;
                }

                await vscode.commands.executeCommand(
                    'netezza.exportTo' + format.value.charAt(0).toUpperCase() + format.value.slice(1),
                    { format: format.value },
                );
            },
        ),

        {
            dispose: () => {
                if (queryFlowRevealTimeout) {
                    clearTimeout(queryFlowRevealTimeout);
                    queryFlowRevealTimeout = undefined;
                }
                clearQueryFlowReveal(queryFlowHighlightedEditor);
                queryFlowHighlightedEditor = undefined;
                queryFlowRevealDecoration?.dispose();
                queryFlowRevealDecoration = undefined;
            },
        },
    ];
}
