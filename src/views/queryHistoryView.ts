import * as vscode from 'vscode';
import {
    isWebviewMessageRecord,
    isWebviewTypeMessage,
    toQueryHistoryEntryDtos,
    toQueryHistoryEntryDto,
    type QueryHistoryInboundMessage,
    type QueryHistoryOutboundMessage,
    type QueryHistoryUiState,
} from '../contracts/webviews';
import { QueryHistoryManager, HistoryFilter, QueryParameter, QueryHistoryEntry } from '../core/queryHistoryManager';
import type { ConnectionManager } from '../core/connectionManager';
import { logWithFallback } from '../utils/logger';

export class QueryHistoryView implements vscode.WebviewViewProvider {
    public static readonly viewType = 'netezza.queryHistory';
    private _view?: vscode.WebviewView;
    private _extendedPanel?: vscode.WebviewPanel;
    private _currentOffset = 0;
    private static readonly PAGE_SIZE = 50;

    constructor(
        private readonly _extensionUri: vscode.Uri,
        private readonly _context: vscode.ExtensionContext,
        private readonly _connectionManager?: ConnectionManager,
    ) { }

    public resolveWebviewView(
        webviewView: vscode.WebviewView,
        _context: vscode.WebviewViewResolveContext,
        _token: vscode.CancellationToken
    ) {
        this._view = webviewView;

        webviewView.webview.options = {
            enableScripts: true,
            localResourceRoots: [this._extensionUri]
        };

        // Subscribe to history updates
        const historyManager = QueryHistoryManager.getInstance(this._context);
        const disposable = historyManager.onDidAddEntry(async entry => {
            const stats = await historyManager.getStats();
            const msg: QueryHistoryOutboundMessage = {
                type: 'entryAdded',
                entry: toQueryHistoryEntryDto(entry),
                stats
            };
            if (this._view) {
                this._postMessage(this._view.webview, msg);
            }
            if (this._extendedPanel) {
                this._postMessage(this._extendedPanel.webview, msg);
            }
        });
        // We really should dispose this listener when view is disposed, 
        // but webviewView.onDidDispose is not exposed here easily inside resolveWebviewView?
        // Actually it is: webviewView.onDidDispose
        webviewView.onDidDispose(() => {
            disposable.dispose();
        });

        webviewView.webview.html = this._getHtmlForWebview(webviewView.webview);

        // Handle messages from the webview — the webview sends 'getHistory' on load
        // to request its initial data, so we don't need to push it preemptively.
        webviewView.webview.onDidReceiveMessage(async (raw: unknown) => {
            if (!isWebviewTypeMessage<QueryHistoryInboundMessage>(raw)) {
                return;
            }
            const data = raw;
            try {
                switch (data.type) {
                    case 'refresh':
                        this.refresh();
                        break;
                    case 'loadMore':
                        await this.loadMore();
                        break;
                    case 'searchArchive':
                        if (typeof data.term !== 'string') return;
                        await this.searchArchive(data.term);
                        break;
                    case 'search':
                        if (typeof data.term !== 'string') return;
                        await this.handleSearch(data.term);
                        break;
                    case 'clearAll':
                        await this.clearAllHistory();
                        break;
                    case 'deleteEntry':
                        if (typeof data.id !== 'string') return;
                        await this.deleteEntry(data.id, typeof data.query === 'string' ? data.query : undefined);
                        break;
                    case 'copyQuery':
                        if (typeof data.query !== 'string') return;
                        await vscode.env.clipboard.writeText(data.query);
                        vscode.window.showInformationMessage('Query copied to clipboard');
                        break;
                    case 'executeQuery':
                        if (typeof data.queryId === 'string') {
                            await this.executeQuery(data.queryId);
                        } else if ('query' in data && typeof data.query === 'string') {
                            // Keep already-open webviews functional during an
                            // extension upgrade. New webviews always send queryId.
                            await this.openUntitledQuery(data.query);
                        }
                        break;
                    case 'getHistory':
                        await this.sendHistoryToWebview(true);
                        break;
                    case 'toggleFavorite':
                        if (typeof data.id !== 'string') return;
                        await this.toggleFavorite(data.id);
                        break;
                    case 'updateEntry':
                        if (typeof data.id !== 'string') return;
                        await this.updateEntry(
                            data.id,
                            typeof data.tags === 'string' ? data.tags : undefined,
                            typeof data.description === 'string' ? data.description : undefined,
                        );
                        break;
                    case 'requestEdit':
                        if (typeof data.id !== 'string') return;
                        await this.requestEdit(data.id);
                        break;
                    case 'requestTagFilter':
                        if (!Array.isArray(data.tags)) return;
                        await this.requestTagFilter(data.tags.filter((tag): tag is string => typeof tag === 'string'));
                        break;
                    case 'showFavoritesOnly':
                        await this.sendFavoritesToWebview();
                        break;
                    case 'filterByTag':
                        if (typeof data.tag !== 'string') return;
                        await this.sendFilteredByTagToWebview(data.tag);
                        break;
                    case 'showExtendedView':
                        await this.showExtendedView();
                        break;
                    case 'exportHistory':
                        await this.exportHistory();
                        break;
                    case 'getSavedViews':
                        await this.sendSavedViewsToWebview();
                        break;
                    case 'saveView':
                        if (
                            typeof data.name !== 'string'
                            || typeof data.description !== 'string'
                            || !isWebviewMessageRecord(data.filter)
                        ) {
                            return;
                        }
                        await this.saveView(data.name, data.filter, data.description);
                        break;
                    case 'deleteView':
                        if (typeof data.viewId !== 'string') return;
                        await this.deleteView(data.viewId);
                        break;
                    case 'applyView':
                        if (typeof data.viewId !== 'string') return;
                        await this.applyView(data.viewId);
                        break;
                    case 'parseQueryParameters':
                        if (typeof data.query !== 'string') return;
                        await this.parseQueryParameters(data.query);
                        break;
                    case 'quickRerun':
                        if (typeof data.queryId !== 'string' || !Array.isArray(data.parameters)) return;
                        await this.quickRerun(
                            data.queryId,
                            data.parameters.filter((parameter): parameter is NonNullable<typeof parameter> => isWebviewMessageRecord(parameter)) as typeof data.parameters,
                        );
                        break;
                }
            } catch (error) {
                this.sendErrorState(
                    webviewView.webview,
                    'history',
                    'Query history action failed',
                    error,
                    'getHistory',
                );
            }
        });
    }

    public refresh() {
        if (this._view) {
            this.sendHistoryToWebview(true);
        }
    }

    private async loadMore() {
        if (!this._view) return;
        this._currentOffset += QueryHistoryView.PAGE_SIZE;
        this.sendHistoryToWebview(false); // false = append
    }

    private async searchArchive(term: string) {
        if (!this._view) return;

        const webview = this._view.webview;
        this._postMessage(webview, {
            type: 'uiState',
            state: {
                kind: 'loading',
                scope: 'search',
                message: 'Searching archived query history...'
            }
        });

        try {
            const historyManager = QueryHistoryManager.getInstance(this._context);
            const results = await historyManager.searchArchive(term);
            const stats = await historyManager.getStats();
            const sanitized = toQueryHistoryEntryDtos(results);

            if (sanitized.length === 0) {
                this._postMessage(webview, {
                    type: 'uiState',
                    state: {
                        kind: 'empty',
                        scope: 'search',
                        title: 'No archived matches',
                        detail: `No archived query history matched "${term}".`,
                        stats,
                        action: { label: 'Show All', messageType: 'getHistory' }
                    }
                });
                return;
            }

            this._postMessage(webview, {
                type: 'archiveSearchResults',
                history: sanitized,
                stats,
                term
            });
        } catch (error) {
            this.sendErrorState(webview, 'search', 'Archive search failed', error, 'getHistory');
        }
    }

    private async handleSearch(term: string) {
        if (!this._view) return;

        const webview = this._view.webview;
        this._postMessage(webview, {
            type: 'uiState',
            state: {
                kind: 'loading',
                scope: 'search',
                message: `Searching query history for "${term}"...`
            }
        });

        try {
            const historyManager = QueryHistoryManager.getInstance(this._context);

            // Search ALL active entries first
            const results = await historyManager.searchAll(term);
            const stats = await historyManager.getStats();
            const sanitized = toQueryHistoryEntryDtos(results);

            // If results < 50, also search archive and combine
            if (results.length < 50) {
                const archiveResults = await historyManager.searchArchive(term);
                const archiveSanitized = toQueryHistoryEntryDtos(archiveResults);
                // Merge archive results (avoid duplicates by id)
                const existingIds = new Set(sanitized.map(entry => entry.id));
                const newFromArchive = archiveSanitized.filter(entry => !existingIds.has(entry.id));
                sanitized.push(...newFromArchive);
            }

            if (sanitized.length === 0) {
                this._postMessage(webview, {
                    type: 'uiState',
                    state: {
                        kind: 'empty',
                        scope: 'search',
                        title: 'No search results',
                        detail: `No query history matched "${term}".`,
                        stats,
                        action: { label: 'Show All', messageType: 'getHistory' }
                    }
                });
                return;
            }

            this._postMessage(webview, {
                type: 'searchResults',
                history: sanitized,
                stats,
                term,
                source: results.length < 50 ? 'active+archive' : 'active'
            });
        } catch (error) {
            this.sendErrorState(webview, 'search', 'Search failed', error, 'getHistory');
        }
    }

    private async sendHistoryToWebview(reset: boolean = false) {
        if (!this._view) {
            return;
        }

        const webview = this._view.webview;

        if (reset) {
            this._currentOffset = 0;
        }

        if (reset) {
            this._postMessage(webview, {
                type: 'uiState',
                state: {
                    kind: 'loading',
                    scope: 'history',
                    message: 'Loading query history...'
                }
            });
        }

        try {
            const historyManager = QueryHistoryManager.getInstance(this._context);
            const history = await historyManager.getHistory(QueryHistoryView.PAGE_SIZE, this._currentOffset);
            const stats = await historyManager.getStats();
            const sanitized = toQueryHistoryEntryDtos(history);

            logWithFallback('info', `QueryHistoryView: sending history to webview, entries=${history.length}, offset=${this._currentOffset}, reset=${reset}`);

            if (reset && sanitized.length === 0) {
                this._postMessage(webview, {
                    type: 'uiState',
                    state: {
                        kind: 'empty',
                        scope: 'history',
                        title: 'No query history yet',
                        detail: 'Run a query to populate history.',
                        stats,
                        action: { label: 'Refresh', messageType: 'refresh' }
                    }
                });
                return;
            }

            this._postMessage(webview, {
                type: 'historyData',
                history: sanitized,
                stats,
                reset
            });
        } catch (error) {
            this.sendErrorState(webview, 'history', 'Unable to load query history', error, 'refresh');
        }
    }

    private async clearAllHistory() {
        const confirm = await vscode.window.showWarningMessage(
            'Are you sure you want to clear all query history?',
            { modal: true },
            'Clear All'
        );

        if (confirm === 'Clear All') {
            const historyManager = QueryHistoryManager.getInstance(this._context);
            await historyManager.clearHistory();
            this.refresh();
            vscode.window.showInformationMessage('Query history cleared');
        }
    }

    private async deleteEntry(id: string, query?: string) {
        const queryText = query ? `: ${query.substring(0, 50)}${query.length > 50 ? '...' : ''}` : '';
        const answer = await vscode.window.showWarningMessage(
            `Are you sure you want to delete this query${queryText}?`,
            { modal: true },
            'Delete'
        );

        if (answer === 'Delete') {
            const historyManager = QueryHistoryManager.getInstance(this._context);
            await historyManager.deleteEntry(id);
            // Don't full refresh, just let UI remove it or refresh current view?
            // Simple refresh for now.
            if (this._view) {
                this._postMessage(this._view.webview, { type: 'entryDeleted', id });
            }
            // Update stats
            const stats = await historyManager.getStats();
            if (this._view) {
                this._postMessage(this._view.webview, { type: 'updateStats', stats });
            }
        }
    }

    private async executeQuery(queryId: string): Promise<void> {
        const historyManager = QueryHistoryManager.getInstance(this._context);
        const entry = await this.findHistoryEntry(historyManager, queryId);
        if (!entry) {
            vscode.window.showErrorMessage('Query not found');
            return;
        }

        await this.openHistoryQuery(entry, entry.query);
    }

    private async openHistoryQuery(entry: QueryHistoryEntry, query: string): Promise<void> {
        // Create a new untitled document with the query. Opening is deliberately
        // separate from execution; the user still confirms with F5/Ctrl+Enter.
        const doc = await this.openUntitledQuery(query);

        const connectionName = entry.connectionName?.trim();
        if (!connectionName || !this._connectionManager) {
            return;
        }

        const documentUri = doc.uri.toString();
        await this._connectionManager.setDocumentConnection(documentUri, connectionName);
        if (entry.database) {
            await this._connectionManager.setDocumentDatabase(documentUri, entry.database);
        }

        const available = await this._connectionManager.getConnection(connectionName);
        if (!available) {
            if (typeof this._connectionManager.getConnectionForExecution === 'function') {
                // ConnectionManager owns the once-per-document warning and
                // keeps the missing name as the effective context.
                this._connectionManager.getConnectionForExecution(documentUri);
            } else {
                vscode.window.showWarningMessage(
                    `Connection '${connectionName}' from query history is no longer available. The SQL was opened, but it will not run until you select a valid connection for this tab.`,
                );
            }
        }
    }

    private async openUntitledQuery(query: string): Promise<vscode.TextDocument> {
        const doc = await vscode.workspace.openTextDocument({
            content: query,
            language: 'sql'
        });
        await vscode.window.showTextDocument(doc, { preview: false });
        return doc;
    }

    private async findHistoryEntry(
        historyManager: QueryHistoryManager,
        id: string,
    ): Promise<QueryHistoryEntry | undefined> {
        if (typeof historyManager.getEntryById === 'function') {
            return historyManager.getEntryById(id);
        }

        // Compatibility with lightweight test doubles and an already-loaded
        // older extension host while the new manager API is being adopted.
        const history = await historyManager.getHistory();
        return history.find(entry => entry.id === id);
    }

    private async toggleFavorite(id: string) {
        const historyManager = QueryHistoryManager.getInstance(this._context);
        await historyManager.toggleFavorite(id);
        // We could refresh, but better to just update UI state locally in webview if possible.
        // For now, let's keep it consistent by refreshing visible data? 
        // Or specific message 'entryUpdated'.
        this.refresh();
    }

    private async updateEntry(id: string, tags?: string, description?: string) {
        const historyManager = QueryHistoryManager.getInstance(this._context);
        const activeEntries = await historyManager.getHistory();
        if (!activeEntries.some(activeEntry => activeEntry.id === id)) {
            vscode.window.showWarningMessage('Archived query history entries are read-only.');
            return;
        }

        await historyManager.updateEntry(id, tags, description);
        this.refresh();
        vscode.window.showInformationMessage('Entry updated successfully');
    }

    private async requestEdit(id: string) {
        const historyManager = QueryHistoryManager.getInstance(this._context);
        const entry = await this.findHistoryEntry(historyManager, id);
        if (!entry) {
            vscode.window.showErrorMessage('Entry not found (might be archived)');
            return;
        }

        const activeEntries = await historyManager.getHistory();
        if (!activeEntries.some(activeEntry => activeEntry.id === id)) {
            vscode.window.showWarningMessage('Archived query history entries are read-only.');
            return;
        }

        // Get tags from user
        const tags = await vscode.window.showInputBox({
            prompt: 'Enter tags (comma separated)',
            value: entry.tags || '',
            placeHolder: 'tag1, tag2, tag3'
        });

        if (tags === undefined) {
            return; // User cancelled
        }

        // Get description from user
        const description = await vscode.window.showInputBox({
            prompt: 'Enter description',
            value: entry.description || '',
            placeHolder: 'Description for this query'
        });

        if (description === undefined) {
            return; // User cancelled
        }

        await this.updateEntry(id, tags, description);
    }

    private async requestTagFilter(tags: string[]) {
        if (tags.length === 1) {
            // Only one tag, filter by it directly
            await this.sendFilteredByTagToWebview(tags[0]);
        } else if (tags.length > 1) {
            // Multiple tags, let user choose
            const selectedTag = await vscode.window.showQuickPick(tags, {
                placeHolder: 'Filter by which tag?'
            });

            if (selectedTag) {
                await this.sendFilteredByTagToWebview(selectedTag);
            }
        }
    }

    private async sendFavoritesToWebview() {
        if (!this._view) {
            return;
        }

        const webview = this._view.webview;

        try {
            const historyManager = QueryHistoryManager.getInstance(this._context);
            const favorites = await historyManager.getFavorites();
            const stats = await historyManager.getStats();
            const sanitized = toQueryHistoryEntryDtos(favorites);

            if (sanitized.length === 0) {
                this._postMessage(webview, {
                    type: 'uiState',
                    state: {
                        kind: 'empty',
                        scope: 'history',
                        title: 'No favorite queries',
                        detail: 'Mark a query with the star button to keep it in favorites.',
                        stats,
                        action: { label: 'Show All', messageType: 'getHistory' }
                    }
                });
                return;
            }

            this._postMessage(webview, {
                type: 'historyData',
                history: sanitized,
                stats,
                filter: 'favorites',
                reset: true
            });
        } catch (error) {
            this.sendErrorState(webview, 'history', 'Unable to load favorites', error, 'getHistory');
        }
    }

    private async sendFilteredByTagToWebview(tag: string) {
        if (!this._view) {
            return;
        }

        const webview = this._view.webview;

        try {
            const historyManager = QueryHistoryManager.getInstance(this._context);
            const entries = await historyManager.getByTag(tag);
            const stats = await historyManager.getStats();
            const sanitized = toQueryHistoryEntryDtos(entries);

            if (sanitized.length === 0) {
                this._postMessage(webview, {
                    type: 'uiState',
                    state: {
                        kind: 'empty',
                        scope: 'search',
                        title: 'No tagged queries',
                        detail: `No query history is currently tagged with "${tag}".`,
                        stats,
                        action: { label: 'Show All', messageType: 'getHistory' }
                    }
                });
                return;
            }

            this._postMessage(webview, {
                type: 'historyData',
                history: sanitized,
                stats,
                filter: `tag: ${tag}`,
                reset: true
            });
        } catch (error) {
            this.sendErrorState(webview, 'search', 'Unable to filter by tag', error, 'getHistory');
        }
    }

    private async exportHistory() {
        const historyManager = QueryHistoryManager.getInstance(this._context);
        const allHistory = await historyManager.getAllHistory();

        if (allHistory.length === 0) {
            vscode.window.showInformationMessage('No query history to export.');
            return;
        }

        const format = await vscode.window.showQuickPick(['CSV', 'JSON'], {
            placeHolder: 'Select export format'
        });

        if (!format) return;

        const filters: { [name: string]: string[] } = format === 'CSV' ? { 'CSV Files': ['csv'] } : { 'JSON Files': ['json'] };
        const uri = await vscode.window.showSaveDialog({
            filters,
            saveLabel: `Export to ${format}`
        });

        if (!uri) return;

        try {
            if (format === 'JSON') {
                const fs = await import('fs/promises');
                await fs.writeFile(uri.fsPath, JSON.stringify(allHistory, null, 2), 'utf-8');
            } else if (format === 'CSV') {
                const csvRows = [];
                // headers
                csvRows.push(['id', 'timestamp', 'host', 'database', 'schema', 'is_favorite', 'tags', 'description', 'status', 'duration_ms', 'rows_affected', 'error_message', 'query'].join(','));

                for (const entry of allHistory) {
                    const cleanTags = (entry.tags || '').replace(/"/g, '""');
                    const cleanDesc = (entry.description || '').replace(/"/g, '""');
                    const cleanQuery = entry.query.replace(/"/g, '""');
                    const cleanError = (entry.errorMessage || '').replace(/"/g, '""');

                    const row = [
                        entry.id,
                        new Date(entry.timestamp).toISOString(),
                        entry.host,
                        entry.database || '',
                        entry.schema || '',
                        entry.is_favorite ? 'true' : 'false',
                        `"${cleanTags}"`,
                        `"${cleanDesc}"`,
                        entry.status || '',
                        entry.durationMs !== undefined ? String(entry.durationMs) : '',
                        entry.rowsAffected !== undefined ? String(entry.rowsAffected) : '',
                        `"${cleanError}"`,
                        `"${cleanQuery}"`
                    ];
                    csvRows.push(row.join(','));
                }
                const fs = await import('fs/promises');
                await fs.writeFile(uri.fsPath, csvRows.join('\n'), 'utf-8');
            }

            vscode.window.showInformationMessage(`Query history exported successfully to ${uri.fsPath}`);
        } catch (error) {
            logWithFallback('error', 'Error exporting history:', error);
            vscode.window.showErrorMessage(`Failed to export history: ${error}`);
        }
    }

    private async showExtendedView() {
        // Dispose previous panel if exists
        if (this._extendedPanel) {
            this._extendedPanel.dispose();
        }

        // Create a new webview panel for extended view
        const panel = vscode.window.createWebviewPanel(
            'netezza.queryHistoryExtended',
            'Query History - Extended View',
            vscode.ViewColumn.One,
            {
                enableScripts: true,
                retainContextWhenHidden: true,
                localResourceRoots: [this._extensionUri]
            }
        );
        this._extendedPanel = panel;

        panel.onDidDispose(() => {
            if (this._extendedPanel === panel) {
                this._extendedPanel = undefined;
            }
        });

        // Get URIs for external resources
        const styleUri = panel.webview.asWebviewUri(vscode.Uri.joinPath(this._extensionUri, 'media', 'queryHistoryExtended.css'));
        const scriptUri = panel.webview.asWebviewUri(vscode.Uri.joinPath(this._extensionUri, 'dist', 'media', 'queryHistoryExtended.js'));
        const tanstackTableUri = panel.webview.asWebviewUri(vscode.Uri.joinPath(this._extensionUri, 'media', 'tanstack-table-core.js'));
        const tanstackVirtualUri = panel.webview.asWebviewUri(vscode.Uri.joinPath(this._extensionUri, 'media', 'tanstack-virtual-core.js'));

        panel.webview.html = this._getExtendedViewHtml(panel.webview, styleUri, scriptUri, tanstackTableUri, tanstackVirtualUri);

        // Handle messages from the extended view
        panel.webview.onDidReceiveMessage(async (raw: unknown) => {
            if (!isWebviewTypeMessage<QueryHistoryInboundMessage>(raw)) {
                return;
            }
            const data = raw;
            try {
                switch (data.type) {
                    case 'refresh':
                    case 'getHistory':
                        await this.sendHistoryToExtendedView(panel);
                        break;
                    case 'search':
                        if (typeof data.term !== 'string') return;
                        await this.handleExtendedSearch(panel, data.term);
                        break;
                    case 'filterByStatus':
                        if (data.status !== 'success' && data.status !== 'error' && data.status !== 'cancelled' && data.status !== 'all') {
                            return;
                        }
                        await this.handleExtendedStatusFilter(panel, data.status);
                        break;
                    case 'executeQuery':
                        if (typeof data.queryId === 'string') {
                            await this.executeQuery(data.queryId);
                        } else if ('query' in data && typeof data.query === 'string') {
                            await this.openUntitledQuery(data.query);
                        }
                        break;
                    case 'copyQuery':
                        if (typeof data.query !== 'string') return;
                        await vscode.env.clipboard.writeText(data.query);
                        vscode.window.showInformationMessage('Query copied to clipboard');
                        break;
                    case 'deleteEntry':
                        if (typeof data.id !== 'string') return;
                        await this.deleteEntry(data.id, typeof data.query === 'string' ? data.query : undefined);
                        break;
                    case 'toggleFavorite':
                        if (typeof data.id !== 'string') return;
                        await this.toggleFavorite(data.id);
                        break;
                    case 'parseQueryParameters':
                        if (typeof data.query !== 'string') return;
                        await this.sendQueryParameters(panel.webview, data.query);
                        break;
                    case 'quickRerun':
                        if (typeof data.queryId !== 'string' || !Array.isArray(data.parameters)) return;
                        await this.quickRerun(
                            data.queryId,
                            data.parameters.filter((parameter): parameter is NonNullable<typeof parameter> => isWebviewMessageRecord(parameter)) as typeof data.parameters,
                        );
                        break;
                }
            } catch (error) {
                this.sendErrorState(
                    panel.webview,
                    'history',
                    'Query history action failed',
                    error,
                    'getHistory',
                );
            }
        });

        // Send initial history to extended view
        await this.sendHistoryToExtendedView(panel);
    }

    private async sendHistoryToExtendedView(panel: vscode.WebviewPanel) {
        const webview = panel.webview;
        this._postMessage(webview, {
            type: 'uiState',
            state: {
                kind: 'loading',
                scope: 'history',
                message: 'Loading query history...'
            }
        });

        try {
            const historyManager = QueryHistoryManager.getInstance(this._context);
            const history = await historyManager.getHistory();
            const stats = await historyManager.getStats();
            const sanitized = toQueryHistoryEntryDtos(history);

            if (sanitized.length === 0) {
                this._postMessage(webview, {
                    type: 'uiState',
                    state: {
                        kind: 'empty',
                        scope: 'history',
                        title: 'No query history yet',
                        detail: 'Run a query to populate history.',
                        stats,
                        action: { label: 'Refresh', messageType: 'getHistory' }
                    }
                });
                return;
            }

            this._postMessage(webview, {
                type: 'historyData',
                history: sanitized,
                stats
            });
        } catch (error) {
            this.sendErrorState(webview, 'history', 'Unable to load query history', error, 'getHistory');
        }
    }

    private async handleExtendedStatusFilter(panel: vscode.WebviewPanel, status: 'success' | 'error' | 'cancelled' | 'all') {
        const webview = panel.webview;
        try {
            const historyManager = QueryHistoryManager.getInstance(this._context);
            let history: QueryHistoryEntry[];
            if (status === 'all') {
                history = await historyManager.getHistory();
            } else {
                const all = await historyManager.getHistory();
                history = all.filter(e => e.status === status);
            }
            const stats = await historyManager.getStats();
            const sanitized = toQueryHistoryEntryDtos(history);
            this._postMessage(webview, {
                type: 'historyData',
                history: sanitized,
                stats,
                filter: status === 'all' ? undefined : `Status: ${status}`
            });
        } catch (error) {
            this.sendErrorState(webview, 'history', 'Unable to filter by status', error, 'getHistory');
        }
    }

    private async handleExtendedSearch(panel: vscode.WebviewPanel, term: string) {
        const webview = panel.webview;
        this._postMessage(webview, {
            type: 'uiState',
            state: {
                kind: 'loading',
                scope: 'search',
                message: `Searching query history for "${term}"...`
            }
        });

        try {
            const historyManager = QueryHistoryManager.getInstance(this._context);

            const results = await historyManager.searchAll(term);
            const stats = await historyManager.getStats();
            const sanitized = toQueryHistoryEntryDtos(results);

            if (results.length < 50) {
                const archiveResults = await historyManager.searchArchive(term);
                const archiveSanitized = toQueryHistoryEntryDtos(archiveResults);
                const existingIds = new Set(sanitized.map(entry => entry.id));
                const newFromArchive = archiveSanitized.filter(entry => !existingIds.has(entry.id));
                sanitized.push(...newFromArchive);
            }

            if (sanitized.length === 0) {
                this._postMessage(webview, {
                    type: 'uiState',
                    state: {
                        kind: 'empty',
                        scope: 'search',
                        title: 'No search results',
                        detail: `No query history matched "${term}".`,
                        stats,
                        action: { label: 'Show All', messageType: 'getHistory' }
                    }
                });
                return;
            }

            this._postMessage(webview, {
                type: 'searchResults',
                history: sanitized,
                stats,
                term,
                source: results.length < 50 ? 'active+archive' : 'active'
            });
        } catch (error) {
            this.sendErrorState(webview, 'search', 'Search failed', error, 'getHistory');
        }
    }

    private _getWebviewCsp(webview: vscode.Webview): string {
        return `default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src ${webview.cspSource};`;
    }

    private _getExtendedViewHtml(webview: vscode.Webview, styleUri: vscode.Uri, scriptUri: vscode.Uri, tanstackTableUri: vscode.Uri, tanstackVirtualUri: vscode.Uri): string {
        return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta http-equiv="Content-Security-Policy" content="${this._getWebviewCsp(webview)}">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Query History - Extended View</title>
    <link href="${styleUri}" rel="stylesheet">
</head>
<body>
    <div class="extended-container">
        <div class="toolbar">
            <div class="toolbar-left">
                <input type="search" id="searchInput" placeholder="Search queries..." />
                <select id="statusFilter" class="status-filter">
                    <option value="all">All Status</option>
                    <option value="success">Success</option>
                    <option value="error">Error</option>
                    <option value="cancelled">Cancelled</option>
                </select>
                <span class="stats" id="stats">Loading...</span>
            </div>
            <div class="toolbar-right">
                <button id="refreshBtn" class="toolbar-btn">Refresh</button>
            </div>
        </div>
        <div class="main-content">
            <div class="entries-list" id="entriesList">
                <div class="list-header">
                    <h3>History Entries</h3>
                </div>
                <div id="entriesContainer" class="entries-container"></div>
            </div>
            <div class="resize-divider" id="resizeDivider"></div>
            <div class="entry-details">
                <div class="details-header">
                    <h3>Entry Details</h3>
                    <div class="details-actions">
                        <button id="copyQueryBtn" class="toolbar-btn" disabled>Copy</button>
                        <button id="executeQueryBtn" class="toolbar-btn primary" disabled>Run</button>
                        <button id="quickRerunBtn" class="toolbar-btn" disabled>Quick Run</button>
                        <button id="deleteEntryBtn" class="toolbar-btn delete" disabled>Delete</button>
                        <button id="toggleFavoriteBtn" class="toolbar-btn" disabled>Favorite</button>
                    </div>
                </div>
                <div id="detailsContent" class="details-content">
                    <div class="empty-details">
                        <div class="empty-details-icon">—</div>
                        <div>Select an entry to view details</div>
                    </div>
                </div>
            </div>
        </div>
    </div>

    <script src="${tanstackTableUri}"></script>
    <script src="${tanstackVirtualUri}"></script>
    <script type="module" src="${scriptUri}"></script>
</body>
</html>`;
    }

    private _getHtmlForWebview(webview: vscode.Webview): string {
        const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(this._extensionUri, 'media', 'queryHistory.css'));
        const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(this._extensionUri, 'dist', 'media', 'queryHistory.js'));

        return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta http-equiv="Content-Security-Policy" content="${this._getWebviewCsp(webview)}">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Query History</title>
    <link href="${styleUri}" rel="stylesheet">
</head>
<body>
    <div class="toolbar">
        <div class="toolbar-top">
            <input type="search" id="searchInput" placeholder="Search queries..." />
            <span class="stats" id="stats">Loading...</span>
        </div>
        <div class="toolbar-buttons">
            <button class="secondary" id="showAllBtn">All</button>
            <button class="secondary" id="showFavoritesBtn">Favorites</button>
            <button class="secondary" id="showExtendedViewBtn">Extended</button>
            <button class="secondary" id="exportBtn">Export</button>
            <button class="secondary" id="refreshBtn">Refresh</button>
            <button class="secondary" id="clearAllBtn">Clear</button>
        </div>
    </div>
    <div class="history-container" id="historyContainer">
        <div class="empty-state">
            <div>No query history yet</div>
        </div>
    </div>
    <div id="loadingIndicator" class="loading-indicator" style="display:none;">Loading more...</div>

    <script type="module" src="${scriptUri}"></script>
</body>
</html>`;
    }

    // ====================
    // Saved Filter Views
    // ====================

    private async sendSavedViewsToWebview(): Promise<void> {
        if (!this._view) return;

        const webview = this._view.webview;

        try {
            const historyManager = QueryHistoryManager.getInstance(this._context);
            const views = await historyManager.getSavedViews();

            this._postMessage(webview, {
                type: 'savedViewsData',
                views
            });
        } catch (error) {
            this.sendErrorState(webview, 'savedViews', 'Unable to load saved views', error, 'getSavedViews');
        }
    }

    private async saveView(name: string, filter: HistoryFilter, description?: string): Promise<void> {
        if (!this._view) return;

        const historyManager = QueryHistoryManager.getInstance(this._context);
        const view = await historyManager.saveView(name, filter, description);

        if (view) {
            this._postMessage(this._view.webview, {
                type: 'viewSaved',
                view
            });
            // Refresh the saved views list
            await this.sendSavedViewsToWebview();
        }
    }

    private async deleteView(viewId: string): Promise<void> {
        const historyManager = QueryHistoryManager.getInstance(this._context);
        const success = await historyManager.deleteView(viewId);

        if (success && this._view) {
            this._postMessage(this._view.webview, {
                type: 'viewDeleted',
                viewId
            });
            await this.sendSavedViewsToWebview();
        }
    }

    private async applyView(viewId: string): Promise<void> {
        if (!this._view) return;

        const historyManager = QueryHistoryManager.getInstance(this._context);
        const { view, entries } = await historyManager.applyView(viewId);

        if (view) {
            const sanitized = toQueryHistoryEntryDtos(entries);
            const stats = await historyManager.getStats();

            this._postMessage(this._view.webview, {
                type: 'historyData',
                history: sanitized,
                stats,
                filter: view.name,
                reset: true
            });
        }
    }

    // ====================
    // Quick Rerun with Parameters
    // ====================

    private async parseQueryParameters(query: string): Promise<void> {
        if (!this._view) return;
        await this.sendQueryParameters(this._view.webview, query);
    }

    private _postMessage(webview: vscode.Webview, message: QueryHistoryOutboundMessage): void {
        void webview.postMessage(message);
    }

    private async sendQueryParameters(webview: vscode.Webview, query: string): Promise<void> {
        try {
            const historyManager = QueryHistoryManager.getInstance(this._context);
            const parameters = historyManager.parseQueryParameters(query);

            this._postMessage(webview, {
                type: 'queryParameters',
                parameters
            });
        } catch (error) {
            this.sendErrorState(webview, 'quickRerun', 'Unable to parse query parameters', error, 'getHistory');
        }
    }

    private sendErrorState(
        webview: vscode.Webview,
        scope: QueryHistoryUiState['scope'],
        title: string,
        error: unknown,
        actionType: 'refresh' | 'getHistory' | 'getSavedViews'
    ): void {
        this._postMessage(webview, {
            type: 'uiState',
            state: {
                kind: 'error',
                scope,
                title,
                detail: this.toErrorDetail(error),
                action: {
                    label: actionType === 'getSavedViews' ? 'Reload Saved Views' : 'Retry',
                    messageType: actionType
                }
            }
        });
    }

    private toErrorDetail(error: unknown): string {
        if (error instanceof Error && error.message) {
            return error.message;
        }

        return String(error);
    }

    private async quickRerun(queryId: string, parameters: QueryParameter[]): Promise<void> {
        const historyManager = QueryHistoryManager.getInstance(this._context);
        const entry = await this.findHistoryEntry(historyManager, queryId);

        if (!entry) {
            vscode.window.showErrorMessage('Query not found');
            return;
        }

        // Substitute parameters in the query
        const finalQuery = historyManager.substituteParameters(entry.query, parameters);

        await this.openHistoryQuery(entry, finalQuery);

        // Save the quick rerun config for future use
        await historyManager.saveQuickRerunConfig(queryId, {
            originalQuery: entry.query,
            parameters: parameters,
            timestamp: Date.now()
        });

        vscode.window.showInformationMessage('Query opened with parameters substituted. Press F5 to execute.');
    }
}
