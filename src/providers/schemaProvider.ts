import * as vscode from 'vscode';
import * as path from 'path';
import { DatabaseKind } from '../contracts/database';
import type { DatabaseForeignKeyColumnReference } from '../contracts/database';
import type { DatabaseTableDetailKind } from '@justybase/contracts';
import { getDatabaseMetadataProvider } from '../core/connectionFactory';
import { tryNormalizeDatabaseKind } from '../contracts/database';
import { runQueryRaw, queryResultToRows } from '../core/queryRunner';
import { ConnectionManager } from '../core/connectionManager';
import type { DocumentParseSession } from '../sqlParser/documentParseSession';
import { MetadataCache } from '../metadataCache';
import {
    fetchTableColumnsWithFallback,
} from './tableMetadataProvider';
import {
    buildNetezzaCacheDatabasePart,
    buildNetezzaDbSchemaCacheKey,
    decodeNetezzaCacheDatabasePart,
    extractLabel,
    isNetezzaExactCachePart,
} from '../metadata/helpers';
import { getTablesForScope, refreshTableLikeTypeForSchema, hasTreeReadyColumnCache, normalizeColumnCacheEntry, isTableCacheObjectType, buildSchemaCacheKey } from '../metadata/cache/schemaTreeDataSource';
import { buildColumnCacheKey } from '../metadata/columnRowMapping';
import { DatabaseMetadata, TableMetadata, ColumnMetadata, ProcedureMetadata } from '../metadata/types';
import {
    getForeignKeyReferencesForTable,
    getForeignKeyReferencingTable,
    isForeignKeyCatalogUnavailable,
    normalizeForeignKeyRelationshipRows,
} from '../metadata/foreignKeyRelationships';
import type { ForeignKeyTableIdentity } from '../metadata/foreignKeyRelationships';
import type { LocalDefinition } from './types';
import { buildMetadataLookupTargets } from '../server/completionPathUtils';
import { findLocalDefinition, dedupeColumnNames, normalizeColumnNames, getWildcardResolutionLocalDefinitions } from '../server/completionLocalDefinitionUtils';
import { CompletionWildcardResolver } from '../server/completionWildcardResolver';
import type { WildcardTableSource } from '../server/completionQualifierUtils';
import { FavoritesManager } from '../core/favoritesManager';
import { formatIdentifierForSql, unquoteIdentifier, stripIdentifierQuoting } from '../utils/identifierUtils';
import { getConnectionAccentResourceUri } from '../utils/connectionAccent';
import { getDialectIconUri } from '../utils/dialectIcons';
import { supportsLegacyMetadataPrefetch } from '../metadata/prefetchSupport';
import { allowsLiveMetadataFetchForSource } from '../metadata/liveFallbackPolicy';
import { createConnectionScopedMetadataQueryRunner } from '../metadata/connectionScopedMetadataQueryRunner';
import {
    METADATA_QUERY_TIMEOUT_SECONDS,
    runWithMetadataQueryConcurrencyLimit,
} from '../metadata/metadataQueryLimiter';
import { logWithFallback } from '../utils/logger';
import { isSqlAuthoringLanguageId } from '../utils/sqlLanguage';
import { isLargeScriptDocument } from '../sqlParser/validationConfig';
import { normalizeCompletionDescription } from '../utils/completionDescriptionUtils';
import {
    buildSchemaFilterRegex,
    columnVisibleInSchemaFilter,
    matchesSchemaQuickFilter,
    tableMatchesSchemaFilter,
} from './schemaFilterUtils';
import { buildNetezzaSynonymTargetQuery } from '../metadata/synonymColumns';
import { formatEstimatedRowCount, normalizeEstimatedRowCount } from '../metadata/estimatedRowCount';
import {
    isNetezzaQuotedIdentifier,
    unquoteNetezzaIdentifier,
} from '../dialects/netezza/metadata/identifierUtils';
import { buildFileConnectionDetails, detectFileDataFormat, getFilePaths, normalizeFilePath, saveFileConnectionDetails } from '../services/fileConnectionProfileService';
import type { MetadataQueryKind } from '../metadata/metadataQueryDiagnostics';
import { getObjectNotesStore, objectNoteRefForItem } from '../core/objectNotesStore';
import {
    buildInlineTreeDescription,
    buildInsertText,
    buildSchemaTableIdMap,
    buildTypeGroupsQueryForKind,
    clickHouseTableDefinitionFromRow,
    formatNetezzaCatalogIdentifier,
    generateAutoTableNameFromDbInfo,
    getSchemaObjectContextValue,
    getTypeGroupContextValue,
    getTypeGroupInlineDescription,
    isExpandableType,
    runQueryWithTimeout,
    SchemaQueryTimeoutError,
} from './schemaProviderSupport';

export {
    buildInlineTreeDescription,
    buildInsertText,
    buildObjectTypeQuery,
    buildTypeGroupsQuery,
    filterObjectsByType,
    generateAutoTableNameFromDbInfo,
    getColumnTypeIndicator,
    getSchemaObjectContextValue,
    getTypeGroupContextValue,
    getTypeGroupInlineDescription,
    isExpandableType,
    normalizeInlineTreeMetadata,
    SchemaQueryTimeoutError,
} from './schemaProviderSupport';

/**
 * Default timeout for schema queries (300 seconds)
 */
const SCHEMA_QUERY_TIMEOUT = METADATA_QUERY_TIMEOUT_SECONDS * 1000;
const CTE_TREE_REFRESH_DEBOUNCE_MS = 400;

type ForeignKeyRelationshipDirection = 'references' | 'referencedBy';

interface ForeignKeyRelationshipSnapshot {
    references: DatabaseForeignKeyColumnReference[];
    errors: string[];
}

interface ActiveCteDefinition {
    name: string;
    type: string;
    columns: string[];
}

interface ActiveSqlDocumentContext {
    document: vscode.TextDocument;
    documentUri: string;
    connectionName?: string;
    databaseKind?: DatabaseKind;
    effectiveDb?: string;
    effectiveSchema?: string;
}

/**
 * Error thrown when schema query times out
 */
export class SchemaProvider
    implements vscode.TreeDataProvider<SchemaItem>, vscode.TreeDragAndDropController<SchemaItem>
{
    private _onDidChangeTreeData: vscode.EventEmitter<SchemaItem | undefined | null | void> = new vscode.EventEmitter<
        SchemaItem | undefined | null | void
    >();
    readonly onDidChangeTreeData: vscode.Event<SchemaItem | undefined | null | void> = this._onDidChangeTreeData.event;

    // Error state tracking per connection
    private _connectionErrors: Map<string, { message: string; timestamp: Date }> = new Map();

    // Filter state
    private _filterString?: string;
    private _filterRegex?: RegExp;
    private _quickFilterString?: string;
    private _useQuickFilterSnapshots = false;
    /**
     * Candidate object lists already materialized for expanded type groups.
     * The quick filter must be able to redraw these lists without rerunning
     * catalog queries when the user changes the toolbar input.
     */
    private _quickFilterChildren: Map<string, {
        children: SchemaItem[];
        metadataSource?: readonly unknown[];
    }> = new Map();
    private _cteRootItem?: SchemaItem;
    private _cteRefreshTimer?: NodeJS.Timeout;
    private _cteDefinitionsSnapshot?: ActiveCteDefinition[];
    private readonly _cteWildcardResolver: CompletionWildcardResolver;

    // Drag and Drop support
    readonly dragMimeTypes = ['application/vnd.code.tree.netezza', 'text/plain'];
    readonly dropMimeTypes = ['application/vnd.code.tree.netezza', 'text/uri-list'];

    constructor(
        private context: vscode.ExtensionContext,
        private connectionManager: ConnectionManager,
        private metadataCache: MetadataCache,
        private readonly parseSession?: DocumentParseSession,
    ) {
        this._cteWildcardResolver = new CompletionWildcardResolver(parseSession);

        // Listen for connection changes to refresh tree and clear errors
        this.connectionManager.onDidChangeConnections(() => {
            this._connectionErrors.clear();
            this.refresh();
        });

        // Listen for favorite changes
        const favoritesManager = FavoritesManager.getInstance(context);
        favoritesManager.onDidChangeFavorites(() => {
            this.refresh();
        });

        // Listen for external cache updates from another VS Code window
        metadataCache.onDidExternalRefresh(() => {
            this.refresh();
        });

        context.subscriptions.push(
            vscode.window.onDidChangeActiveTextEditor(() => {
                this.clearPendingCteRefresh();
                this._cteRootItem = undefined;
                this._cteDefinitionsSnapshot = undefined;
                this.refresh();
            }),
            vscode.workspace.onDidChangeTextDocument((event) => {
                const activeEditor = vscode.window.activeTextEditor;
                if (
                    activeEditor?.document === event.document &&
                    isSqlAuthoringLanguageId(activeEditor.document.languageId)
                ) {
                    // Avoid full re-parse of CTE trees on every keystroke in large scripts.
                    // Snapshot is refreshed on editor switch / explicit tree refresh.
                    if (
                        isLargeScriptDocument(
                            event.document.lineCount,
                            event.document.getText().length,
                        )
                    ) {
                        return;
                    }
                    this.scheduleCteTreeRefresh();
                }
            }),
            {
                dispose: () => this.clearPendingCteRefresh(),
            },
        );
    }

    private getConnectionDatabaseKind(connectionName?: string): DatabaseKind | undefined {
        return this.connectionManager.getConnectionDatabaseKind(connectionName);
    }

    private requireConnectionDatabaseKind(connectionName: string | undefined, operation: string): DatabaseKind {
        if (!connectionName) {
            throw new Error(`Connection name is required to ${operation}.`);
        }

        const databaseKind = this.getConnectionDatabaseKind(connectionName);
        if (!databaseKind) {
            throw new Error(
                `Connection '${connectionName}' is missing a database type. Open the connection settings and save it again.`,
            );
        }

        return databaseKind;
    }

    private getMetadataProvider(connectionName: string) {
        return getDatabaseMetadataProvider(this.requireConnectionDatabaseKind(connectionName, 'load schema metadata'));
    }

    private getActiveSqlDocumentContext(): ActiveSqlDocumentContext | undefined {
        const editor = vscode.window.activeTextEditor;
        if (!editor || !isSqlAuthoringLanguageId(editor.document.languageId)) {
            return undefined;
        }

        const documentUri = editor.document.uri.toString();
        const connectionName =
            this.connectionManager.getConnectionForExecution(documentUri) ||
            this.connectionManager.getActiveConnectionName?.();
        const databaseKind = connectionName ? this.getConnectionDatabaseKind(connectionName) : undefined;
        const connectionMetadata = connectionName ? this.connectionManager.getConnectionMetadata(connectionName) : undefined;
        const effectiveDb = this.connectionManager.getDocumentDatabase(documentUri) || connectionMetadata?.database;
        const effectiveSchema = connectionName
            ? this.connectionManager.getEffectiveSchemaSync(documentUri, effectiveDb)
            : undefined;

        return {
            document: editor.document,
            documentUri,
            connectionName: connectionName || undefined,
            databaseKind,
            effectiveDb,
            effectiveSchema,
        };
    }

    private createCteRootItem(): SchemaItem | undefined {
        if (!this.getActiveSqlDocumentContext()) {
            this._cteRootItem = undefined;
            return undefined;
        }

        const item = new SchemaItem('CTEs / Temp Tables', vscode.TreeItemCollapsibleState.Collapsed, 'cteRoot');
        item.iconPath = new vscode.ThemeIcon('symbol-namespace');
        item.description = 'active SQL';
        this._cteRootItem = item;
        return item;
    }

    private getActiveCteDefinitions(): ActiveCteDefinition[] {
        if (this._cteRefreshTimer !== undefined && this._cteDefinitionsSnapshot !== undefined) {
            return this._cteDefinitionsSnapshot;
        }

        const fresh = this.buildActiveCteDefinitions();
        this._cteDefinitionsSnapshot = fresh;
        return fresh;
    }

    private buildActiveCteDefinitions(): ActiveCteDefinition[] {
        const activeContext = this.getActiveSqlDocumentContext();
        if (!activeContext || !this.parseSession) {
            return [];
        }

        const localDefinitions = this.getActiveLocalDefinitions(activeContext);
        if (!localDefinitions) {
            return [];
        }

        const ctes = new Map<string, ActiveCteDefinition>();
        for (const definition of localDefinitions) {
            const definitionType = definition.type.toUpperCase();
            if (
                definitionType !== 'CTE' &&
                definitionType !== 'TEMP TABLE' &&
                definitionType !== 'GLOBAL TEMP TABLE' &&
                definitionType !== 'TABLE'
            ) {
                continue;
            }

            const name = definition.name.trim();
            if (!name) {
                continue;
            }

            const normalizedName = name.toUpperCase();
            if (ctes.has(normalizedName)) {
                continue;
            }

            ctes.set(normalizedName, {
                name,
                type: definition.type,
                columns: definition.columns,
            });
        }

        return Array.from(ctes.values()).sort((left, right) =>
            left.name.localeCompare(right.name, undefined, { sensitivity: 'base' }),
        );
    }

    private createEmptyCteItem(label: string): SchemaItem {
        const item = new SchemaItem(label, vscode.TreeItemCollapsibleState.None, 'emptyCtes');
        item.iconPath = new vscode.ThemeIcon('info');
        return item;
    }

    private getActiveLocalDefinitions(activeContext: ActiveSqlDocumentContext): LocalDefinition[] | undefined {
        if (!this.parseSession) {
            return undefined;
        }

        try {
            return this.parseSession.getSemanticScope({
                documentUri: activeContext.documentUri,
                documentVersion: activeContext.document.version,
                sql: activeContext.document.getText(),
                databaseKind: activeContext.databaseKind,
            }).localDefinitions;
        } catch (error: unknown) {
            const message = error instanceof Error ? error.message : String(error);
            logWithFallback('debug', `[SchemaProvider] Failed to parse active SQL CTEs: ${message}`);
            return undefined;
        }
    }

    private resolveCteColumnsForTreeItem(element: SchemaItem): string[] {
        const existingColumns = this.normalizeResolvedColumnNames(element.cteColumns ?? []);

        const activeContext = this.getActiveSqlDocumentContext();
        if (!activeContext) {
            return existingColumns;
        }

        const localDefinitions = this.getActiveLocalDefinitions(activeContext);
        if (!localDefinitions) {
            return existingColumns;
        }

        const definition = findLocalDefinition(localDefinitions, element.rawLabel || element.label);
        if (!definition) {
            return existingColumns;
        }

        const resolvedColumns = this.resolveLocalDefinitionColumnsForSchemaTree(
            definition,
            activeContext,
            new Set<string>(),
        );
        return resolvedColumns.length > 0 ? resolvedColumns : existingColumns;
    }

    private resolveLocalDefinitionColumnsForSchemaTree(
        definition: LocalDefinition,
        activeContext: ActiveSqlDocumentContext,
        resolving: Set<string>,
    ): string[] {
        const definitionKey = definition.name.toUpperCase();
        if (resolving.has(definitionKey)) {
            return this.normalizeResolvedColumnNames(definition.columns);
        }

        const nextResolving = new Set(resolving);
        nextResolving.add(definitionKey);

        const explicitColumns = this.normalizeResolvedColumnNames(definition.columns);
        const fullSql = activeContext.document.getText();

        if (
            this._cteWildcardResolver.definitionHasExplicitColumnList(
                fullSql,
                definition.name,
                activeContext.databaseKind,
                activeContext.documentUri,
                activeContext.document.version,
            )
        ) {
            return explicitColumns;
        }

        const wildcardSources = this._cteWildcardResolver.extractWildcardTableSources(
            fullSql,
            definition.name,
            activeContext.databaseKind,
            activeContext.documentUri,
            activeContext.document.version,
        );
        if (wildcardSources.length === 0) {
            return explicitColumns;
        }

        const resolutionLocalDefinitions = getWildcardResolutionLocalDefinitions(
            this.parseSession,
            this._cteWildcardResolver,
            {
                documentUri: activeContext.documentUri,
                documentVersion: activeContext.document.version,
                sql: fullSql,
                databaseKind: activeContext.databaseKind,
            },
            definition,
        );
        const wildcardColumns: string[] = [];
        for (const source of wildcardSources) {
            const localSourceDefinition = findLocalDefinition(
                resolutionLocalDefinitions,
                source.table,
            );
            if (localSourceDefinition) {
                wildcardColumns.push(
                    ...this.resolveLocalDefinitionColumnsForSchemaTree(
                        localSourceDefinition,
                        activeContext,
                        nextResolving,
                    ),
                );
                continue;
            }

            wildcardColumns.push(
                ...this.getCachedColumnsForWildcardSource(activeContext, source)
                    .map((column) => column.label || column.ATTNAME),
            );
        }

        return dedupeColumnNames([...explicitColumns, ...wildcardColumns]);
    }

    private normalizeResolvedColumnNames(columns: string[]): string[] {
        return dedupeColumnNames(
            normalizeColumnNames(columns).filter((column) => column !== '*' && !column.endsWith('.*')),
        );
    }

    private mapCteTreeObjectType(type: string): string {
        const upperType = type.toUpperCase();
        if (upperType === 'GLOBAL TEMP TABLE') {
            return 'GLOBAL TEMP TABLE';
        }
        if (upperType === 'TEMP TABLE') {
            return 'TEMP TABLE';
        }
        if (upperType === 'TABLE') {
            return 'TABLE';
        }
        return 'CTE';
    }

    private formatCteTreeTypeLabel(objectType: string): string {
        switch (objectType) {
            case 'GLOBAL TEMP TABLE':
                return 'Global Temp Table';
            case 'TEMP TABLE':
                return 'Temp Table';
            case 'TABLE':
                return 'Table';
            default:
                return 'CTE';
        }
    }

    private getCachedColumnsForWildcardSource(
        activeContext: ActiveSqlDocumentContext,
        source: WildcardTableSource,
    ): ColumnMetadata[] {
        if (!activeContext.connectionName) {
            return [];
        }

        const lookupTargets = buildMetadataLookupTargets(
            source,
            activeContext.effectiveDb,
            activeContext.effectiveSchema,
            activeContext.databaseKind,
        );

        for (const target of lookupTargets) {
            if (!target.database) {
                continue;
            }

            let columns = target.schema
                ? this.metadataCache.getColumns(
                    activeContext.connectionName,
                    this.buildSchemaColumnCacheKey(
                        activeContext.connectionName,
                        target.database,
                        target.schema,
                        target.table,
                    ),
                )
                : this.metadataCache.getColumnsAnySchema(
                    activeContext.connectionName,
                    target.database,
                    target.table,
                );
            if ((!columns || columns.length === 0) && target.schema) {
                columns = this.metadataCache.getColumnsAnySchema(
                    activeContext.connectionName,
                    target.database,
                    target.table,
                );
            }
            if (columns && columns.length > 0) {
                return columns;
            }
        }

        const databases = this.metadataCache.getDatabases(activeContext.connectionName) ?? [];
        for (const database of databases) {
            const dbName = database.DATABASE || database.label;
            if (!dbName) {
                continue;
            }
            const columns = this.metadataCache.getColumnsAnySchema(
                activeContext.connectionName,
                dbName,
                source.table,
            );
            if (columns && columns.length > 0) {
                return columns;
            }
        }

        return [];
    }

    refresh(): void {
        this._quickFilterChildren.clear();
        this._useQuickFilterSnapshots = false;
        this._onDidChangeTreeData.fire();
    }

    /** Re-renders the visible nodes (e.g. after a note changed) without resetting the quick filter. */
    refreshItemDecorations(): void {
        this._onDidChangeTreeData.fire();
    }

    private scheduleCteTreeRefresh(): void {
        this.clearPendingCteRefresh();
        this._cteRefreshTimer = setTimeout(() => {
            this._cteRefreshTimer = undefined;
            this._cteDefinitionsSnapshot = this.buildActiveCteDefinitions();
            if (this._cteRootItem) {
                this._onDidChangeTreeData.fire(this._cteRootItem);
            } else {
                this.refresh();
            }
        }, CTE_TREE_REFRESH_DEBOUNCE_MS);
    }

    private clearPendingCteRefresh(): void {
        if (this._cteRefreshTimer) {
            clearTimeout(this._cteRefreshTimer);
            this._cteRefreshTimer = undefined;
        }
    }

    /**
     * Clear all connection errors (called on refresh)
     */
    clearAllErrors(): void {
        this._connectionErrors.clear();
    }

    /**
     * Set error state for a connection
     */
    setConnectionError(connectionName: string, errorMessage: string): void {
        const existing = this._connectionErrors.get(connectionName);
        if (existing && existing.message === errorMessage) {
            return;
        }
        this._connectionErrors.set(connectionName, {
            message: errorMessage,
            timestamp: new Date(),
        });
        this._onDidChangeTreeData.fire();
    }

    /**
     * Clear error state for a connection
     */
    clearConnectionError(connectionName: string): void {
        this._connectionErrors.delete(connectionName);
    }

    /**
     * Get error for a specific connection
     */
    getConnectionError(connectionName: string): { message: string; timestamp: Date } | undefined {
        return this._connectionErrors.get(connectionName);
    }

    /**
     * Set filter for the schema tree
     */
    setFilter(filter: string | undefined): void {
        if (this._filterString !== filter) {
            this._filterString = filter;
            this._filterRegex = filter ? buildSchemaFilterRegex(filter) : undefined;
            if (filter && !this._filterRegex) {
                logWithFallback('warn', `[SchemaProvider] Invalid filter regex generated: ${filter}`);
            }

            this.refresh();
        }
    }

    /**
     * Set the lightweight name-only filter used by the schema tree toolbar.
     * This redraws the tree from the lists already loaded for expanded groups;
     * it intentionally does not invalidate those lists or start a query.
     */
    setQuickFilter(filter: string | undefined): void {
        const normalizedFilter = filter?.trim() || undefined;
        if (this._quickFilterString === normalizedFilter) {
            return;
        }

        this._quickFilterString = normalizedFilter;
        this._useQuickFilterSnapshots = true;
        this._onDidChangeTreeData.fire();
    }

    private getCachedColumnsForTable(
        connectionName: string,
        dbName: string,
        schemaName: string | undefined,
        tableName: string,
    ): ColumnMetadata[] | undefined {
        const columnKey = this.buildSchemaColumnCacheKey(
            connectionName,
            dbName,
            schemaName,
            tableName,
        );
        const direct = this.metadataCache.getColumns(connectionName, columnKey);
        if (direct && direct.length > 0) {
            return direct;
        }
        if (!schemaName) {
            return this.metadataCache.getColumnsAnySchema(connectionName, dbName, tableName);
        }
        return undefined;
    }

    private buildSchemaColumnCacheKey(
        connectionName: string,
        database: string,
        schema: string | undefined,
        table: string,
    ): string {
        if (this.getConnectionDatabaseKind(connectionName) !== 'netezza') {
            return buildColumnCacheKey(database, schema, table);
        }

        const catalogPart = (value: string): string =>
            isNetezzaQuotedIdentifier(value) ? unquoteNetezzaIdentifier(value) : value;
        const databaseValue = isNetezzaExactCachePart(database)
            ? decodeNetezzaCacheDatabasePart(database)
            : catalogPart(database);

        return buildColumnCacheKey(
            buildNetezzaCacheDatabasePart(databaseValue),
            schema === undefined ? undefined : catalogPart(schema),
            catalogPart(table),
            { preserveCase: true },
        );
    }

    private tableMatchesFilter(
        connectionName: string | undefined,
        dbName: string | undefined,
        schemaName: string | undefined,
        tableName: string,
        tableDescription?: string,
    ): boolean {
        const columns =
            connectionName && dbName
                ? this.getCachedColumnsForTable(connectionName, dbName, schemaName, tableName)
                : undefined;
        return tableMatchesSchemaFilter({
            regex: this._filterRegex,
            tableName,
            tableDescription,
            columns,
        });
    }

    private filterVisibleColumns(
        tableName: string,
        tableDescription: string | undefined,
        columns: ColumnMetadata[],
    ): ColumnMetadata[] {
        if (!this._filterRegex) {
            return columns;
        }
        return columns.filter((column) =>
            columnVisibleInSchemaFilter({
                regex: this._filterRegex,
                tableName,
                tableDescription,
                column,
            }),
        );
    }

    /**
     * Get the current filter string
     */
    getFilter(): string | undefined {
        return this._filterString;
    }

    /** Get the current lightweight tree filter. */
    getQuickFilter(): string | undefined {
        return this._quickFilterString;
    }

    /**
     * Generate auto table name from current database and schema
     * Uses the extracted pure function for testability
     */
    private async generateAutoTableName(
        connectionName: string | undefined,
        connectionManager: ConnectionManager,
        documentUri?: string,
    ): Promise<string | null> {
        if (!connectionName) return null;

        try {
            const currentDbQuery = 'SELECT CURRENT_CATALOG, CURRENT_SCHEMA';
            const currentDbResult = await runQueryRaw(
                this.context,
                currentDbQuery,
                true,
                connectionManager,
                connectionName,
                documentUri,
                undefined,
                undefined,
                SCHEMA_QUERY_TIMEOUT,
                false,
            );

            if (currentDbResult && currentDbResult.data) {
                const dbInfo = queryResultToRows<{
                    CURRENT_CATALOG?: string;
                    CURRENT_SCHEMA?: string;
                }>(currentDbResult);
                // Use the extracted pure function
                return generateAutoTableNameFromDbInfo(
                    dbInfo?.[0],
                    connectionManager.getConnectionDatabaseKind(connectionName),
                );
            }
        } catch (err: unknown) {
            vscode.window.showErrorMessage(
                `Error getting current database/schema: ${err instanceof Error ? err.message : String(err)}`,
            );
        }
        return null;
    }

    /**
     * Handle drag events - enable dragging for schema items
     */
    handleDrag(source: SchemaItem[], dataTransfer: vscode.DataTransfer, _token: vscode.CancellationToken): void {
        if (source.length === 0) return;

        const item = source[0];

        // Enable drag for favorites items
        if (item.contextValue === 'serverInstance' && item.connectionName) {
            const dragUri = vscode.Uri.parse(`netezza-connection-order:///${encodeURIComponent(item.connectionName)}`);
            dataTransfer.set('application/vnd.code.tree.netezza', new vscode.DataTransferItem(dragUri.toString()));
        } else if (item.contextValue?.startsWith('favorites') && item.id) {
            const dragUri = vscode.Uri.parse(`netezza-favorite://${item.id}`);
            dataTransfer.set('application/vnd.code.tree.netezza', new vscode.DataTransferItem(dragUri.toString()));

            const favoritesManager = FavoritesManager.getInstance(this.context);
            const favorite = favoritesManager.getFavoriteById(item.id);
            if (favorite) {
                if (favorite.type === 'sql' && favorite.sqlContent) {
                    dataTransfer.set('text/plain', new vscode.DataTransferItem(favorite.sqlContent));
                } else if (favorite.type === 'object' && favorite.label) {
                    const insertText = buildInsertText(
                        favorite.label,
                        favorite.schema,
                        favorite.dbName,
                        favorite.connectionName
                            ? this.connectionManager.getConnectionDatabaseKind(favorite.connectionName)
                            : undefined,
                    );
                    dataTransfer.set('text/plain', new vscode.DataTransferItem(insertText));
                }
            }
        }
        // Enable drag for regular table/view items
        else if (item.contextValue?.startsWith('netezza:')) {
            const itemName = item.rawLabel || item.label;
            const dragUri = vscode.Uri.parse(
                `netezza-drag://${item.connectionName}/${item.dbName}/${item.schema || ''}/${itemName}`,
            );
            dataTransfer.set('application/vnd.code.tree.netezza', new vscode.DataTransferItem(dragUri.toString()));

            const insertText = buildInsertText(
                itemName,
                item.schema,
                item.dbName,
                item.connectionName ? this.connectionManager.getConnectionDatabaseKind(item.connectionName) : undefined,
            );
            dataTransfer.set('text/plain', new vscode.DataTransferItem(insertText));
        }
        // Enable drag for active SQL local definitions (CTEs and temp tables)
        else if (item.contextValue === 'cteObject' || item.contextValue === 'cteColumn') {
            const itemName = item.rawLabel || item.label;
            const activeContext = this.getActiveSqlDocumentContext();
            const dragUri = vscode.Uri.parse(`netezza-local-sql://${item.contextValue}/${encodeURIComponent(itemName)}`);
            dataTransfer.set('application/vnd.code.tree.netezza', new vscode.DataTransferItem(dragUri.toString()));
            const insertText =
                item.contextValue === 'cteColumn'
                    ? formatIdentifierForSql(itemName, activeContext?.databaseKind)
                    : itemName;
            dataTransfer.set(
                'text/plain',
                new vscode.DataTransferItem(insertText),
            );
        }
    }

    /**
     * Handle drop events - import xlsx/xlsb files
     */
    async handleDrop(
        target: SchemaItem | undefined,
        sources: vscode.DataTransfer,
        token: vscode.CancellationToken,
    ): Promise<void> {
        // First check for internal drag (connection order or favorites reordering)
        const internalDrop = sources.get('application/vnd.code.tree.netezza');
        if (internalDrop) {
            let uriString: string;
            try {
                uriString = typeof internalDrop.value === 'string' ? internalDrop.value : await internalDrop.asString();
                const uri = vscode.Uri.parse(uriString);

                if (uri.scheme === 'netezza-connection-order') {
                    const encodedName = uriString.slice('netezza-connection-order:///'.length);
                    const sourceName = decodeURIComponent(encodedName);
                    if (target === undefined) {
                        await this.connectionManager.moveConnection(sourceName);
                    } else if (target.contextValue === 'serverInstance' && target.connectionName) {
                        await this.connectionManager.moveConnection(sourceName, target.connectionName);
                    }
                } else if (uri.scheme === 'netezza-favorite') {
                    const sourceId = uri.authority;
                    let targetId: string | undefined = undefined;

                    if (target === undefined || target?.contextValue === 'favoritesRoot') {
                        // Dropped on empty space or the 'Favorites' root node
                        targetId = undefined;
                    } else if (target?.contextValue === 'favoritesFolder') {
                        // Dropped on a specific folder
                        targetId = target.id;
                    } else if (target?.contextValue?.startsWith('favorites')) {
                        return;
                    } else {
                        return;
                    }

                    if (sourceId) {
                        const favoritesManager = FavoritesManager.getInstance(this.context);
                        await favoritesManager.moveItem(sourceId, targetId);
                    }
                }
            } catch (e) {
                logWithFallback('warn', 'Could not parse internal drop uri', e);
            }
            return;
        }

        // Then check for file drop (text/uri-list) for xlsx/xlsb import
        const dataTransferItem = sources.get('text/uri-list');
        if (!dataTransferItem) return;

        let uriList: string;
        try {
            uriList =
                typeof dataTransferItem.value === 'string' ? dataTransferItem.value : await dataTransferItem.asString();
        } catch (e) {
            logWithFallback('warn', 'Could not read drop dataTransfer', e);
            return;
        }

        const uris: vscode.Uri[] = uriList
            .split('\r\n')
            .filter((u) => u.trim())
            .map((u) => {
                try {
                    return vscode.Uri.parse(u);
                } catch {
                    return null;
                }
            })
            .filter((u) => u !== null) as vscode.Uri[];

        // Dropping files onto a File SQL connection attaches them to the profile.
        if (target && target.contextValue === 'serverInstance' && target.connectionName) {
            const targetDetails = this.connectionManager.getConnectionMetadata(target.connectionName);
            if (tryNormalizeDatabaseKind(targetDetails?.dbType) === 'file') {
                const droppedPaths = uris
                    .filter((uri) => uri.scheme === 'file')
                    .map((uri) => uri.fsPath);
                const filePaths = droppedPaths.filter(
                    (filePath) => detectFileDataFormat(filePath) !== undefined,
                );
                if (filePaths.length > 0) {
                    await attachFilesToFileConnection(this.connectionManager, target.connectionName, filePaths);
                } else if (droppedPaths.length > 0) {
                    vscode.window.showWarningMessage(
                        'No supported data files were dropped. Supported formats: xlsx, xlsb, mdb, accdb, csv, tsv, parquet, avro.',
                    );
                }
                return;
            }
        }

        for (const uri of uris) {
            if (token.isCancellationRequested) return;

            // Check if it's a file drop
            if (uri.scheme === 'file') {
                const filePath = uri.fsPath;
                const ext = path.extname(filePath).toLowerCase();

                // Check if it's an xlsx or xlsb file
                if (ext === '.xlsx' || ext === '.xlsb') {
                    await this.importFileToNetezza(filePath, target);
                }
            }
        }
    }

    /**
     * Import xlsx/xlsb file to Netezza
     */
    private async importFileToNetezza(filePath: string, targetItem?: SchemaItem): Promise<void> {
        // Get active connection
        const editor = vscode.window.activeTextEditor;
        const documentUri = editor?.document?.uri?.toString();
        let connectionName = this.connectionManager.getConnectionForExecution(documentUri);

        if (!connectionName) {
            // Try to get any active connection
            const connections = await this.connectionManager.getConnections();
            if (connections.length === 0) {
                vscode.window.showErrorMessage('No Netezza connection available. Please connect first.');
                return;
            }
            // Use first available connection
            connectionName = connections[0].name;
        }

        const connectionDetails = await this.connectionManager.getConnectionDetailsForImport(
            documentUri,
            connectionName,
            targetItem?.dbName,
        );
        if (!connectionDetails) {
            vscode.window.showErrorMessage('Connection not configured. Please connect via Netezza: Connect...');
            return;
        }

        // Ask for target table name
        const targetTable = await vscode.window.showInputBox({
            prompt: 'Enter target table name (leave empty for auto-generated name)',
            placeHolder: 'e.g. my_schema.my_table or leave empty',
            validateInput: (value) => {
                if (!value || value.trim().length === 0) {
                    return null; // Allow empty for auto-generated name
                }
                if (
                    !/^[a-zA-Z_][a-zA-Z0-9_]*(\.[a-zA-Z_][a-zA-Z0-9_]*)?(\.[a-zA-Z_][a-zA-Z0-9_]*)?$/.test(value.trim())
                ) {
                    return 'Invalid table name format. Use: [database.]schema.table';
                }
                return null;
            },
        });

        let finalTableName: string;
        if (!targetTable || targetTable.trim().length === 0) {
            const autoName = await this.generateAutoTableName(connectionName, this.connectionManager, documentUri);
            if (!autoName) return;
            finalTableName = autoName;
            vscode.window.showInformationMessage(`Auto-generated table name: ${finalTableName}`);
        } else {
            finalTableName = targetTable.trim();
        }

        const fileName = path.basename(filePath);
        const { getImportDialectLabel, importDataForConnection } = await import('../import/importDispatcher');

        // Show progress notification
        await vscode.window.withProgress(
            {
                location: vscode.ProgressLocation.Window,
                title: `Importing ${fileName} to ${getImportDialectLabel(connectionDetails.dbType)}...`,
                cancellable: false,
            },
            async (progress) => {
                try {
                    const result = await importDataForConnection(
                        filePath,
                        finalTableName,
                        connectionDetails,
                        (message: string, increment?: number) => {
                            progress.report({ message, increment });
                        },
                    );

                    const workflowMarkdown = result.details?.snowflakeWorkflow?.workflowMarkdown;
                    if (workflowMarkdown && connectionName) {
                        const document = await vscode.workspace.openTextDocument({
                            content: workflowMarkdown,
                            language: 'markdown',
                        });
                        this.connectionManager.setDocumentConnection(document.uri.toString(), connectionName);
                        await vscode.window.showTextDocument(document, { preview: false });
                        vscode.window.showInformationMessage(
                            'Snowflake staged load workflow generated. Upload the file to a stage and execute the generated SQL when ready.',
                        );
                        return;
                    }

                    if (!result.success) {
                        throw new Error(result.message);
                    }

                    // Success!
                    const msg = result.details
                        ? `Imported ${result.details.rowsProcessed} rows, ${result.details.columns} columns to ${finalTableName}`
                        : `Successfully imported ${fileName} to ${finalTableName}`;

                    vscode.window.showInformationMessage(msg, 'Copy Table Name').then((action) => {
                        if (action === 'Copy Table Name') {
                            vscode.env.clipboard.writeText(finalTableName);
                            vscode.window.showInformationMessage('Table name copied to clipboard');
                        }
                    });

                    // Refresh schema to show new table
                    void vscode.commands.executeCommand('netezza.refreshSchema');
                } catch (err: unknown) {
                    const errorMsg = err instanceof Error ? err.message : String(err);
                    vscode.window.showErrorMessage(`Import failed: ${errorMsg}`);
                }
            },
        );
    }

    /**
     * Trigger background prefetch for a connection when database is expanded.
     * This warms up the cache shared with autocomplete and revealInSchema.
     */
    private triggerDatabasePrefetch(connectionName: string, dbName: string): void {
        const databaseKind = this.getConnectionDatabaseKind(connectionName);
        if (!supportsLegacyMetadataPrefetch(databaseKind)) {
            return;
        }

        // Don't block UI - run prefetch in background
        if (this.metadataCache.isDatabaseSnapshotFresh(connectionName, dbName)) {
            // A fresh database runs no catalog SQL here, but it still has to
            // appear in the Schema Refresh Details panel alongside any other
            // Netezza connection in the tree.
            this.metadataCache.recordConnectionPrefetchSkipped(connectionName, 'fresh');
            return;
        }
        logWithFallback('debug', `[SchemaProvider] Triggering database prefetch for: ${connectionName}/${dbName}`);
        void this.metadataCache.whenDiskReady().then(async () => {
            if (this.metadataCache.isDatabaseSnapshotFresh(connectionName, dbName)) {
                this.metadataCache.recordConnectionPrefetchSkipped(connectionName, 'fresh');
                return;
            }
            await this.metadataCache.triggerDatabasePrefetch(
                connectionName,
                dbName,
                createConnectionScopedMetadataQueryRunner({
                    context: this.context,
                    connectionManager: this.connectionManager,
                    connectionName,
                    maxRows: 1000000,
                    timeoutSeconds: Math.max(1, Math.ceil(SCHEMA_QUERY_TIMEOUT / 1000)),
                }),
            );
            // The snapshot changed under any expanded type group; repaint once
            // instead of waiting for the user to collapse/expand it again.
            this.refresh();
        });
    }

    /**
     * Track which typeGroups refreshes are in progress to avoid duplicate queries.
     */
    private typeGroupsRefreshInProgress: Set<string> = new Set();

    /**
     * Trigger background refresh of typeGroups for a database.
     * This updates the cache with real data from the database.
     * Does not block UI - runs in background.
     */
    private triggerTypeGroupsRefresh(connectionName: string, dbName: string): void {
        const key = `${connectionName}|${dbName}`;
        if (this.typeGroupsRefreshInProgress.has(key)) {
            return;
        }
        this.typeGroupsRefreshInProgress.add(key);

        void this.reloadTypeGroups(connectionName, dbName)
            .catch((e) => logWithFallback('error', '[SchemaProvider] typeGroups refresh error:', e))
            .finally(() => {
                this.typeGroupsRefreshInProgress.delete(key);
            });
    }

    /**
     * Reload object-type groups for a database and refresh the schema tree.
     * Used by Refresh Selected Metadata for database nodes across dialects.
     */
    async reloadTypeGroups(connectionName: string, dbName: string): Promise<void> {
        try {
            const databaseKind = this.requireConnectionDatabaseKind(connectionName, 'refresh schema object groups');
            const query = buildTypeGroupsQueryForKind(dbName, databaseKind);
            const result = await runQueryWithTimeout(
                this.context,
                query,
                this.connectionManager,
                connectionName,
                SCHEMA_QUERY_TIMEOUT,
            );
            const types = result ? queryResultToRows<{ OBJTYPE: string }>(result) : [];
            const typeList = types.map((t: { OBJTYPE: string }) => t.OBJTYPE);
            this.metadataCache.setTypeGroups(connectionName, dbName, typeList);
            logWithFallback('debug', `[SchemaProvider] Refreshed typeGroups for ${dbName}: ${typeList.join(', ')}`);
            this.refresh();
        } catch (e: unknown) {
            if (e instanceof SchemaQueryTimeoutError) {
                logWithFallback('warn', `[SchemaProvider] Timeout refreshing typeGroups for ${dbName}:`, e.message);
            } else {
                logWithFallback('error', `[SchemaProvider] Failed to refresh typeGroups for ${dbName}:`, e);
            }
            throw e;
        }
    }

    private getTypeGroupChildrenKey(element: SchemaItem): string {
        return element.id || [
            element.connectionName || '',
            element.dbName || '',
            element.objType || '',
        ].join('|');
    }

    private isMetadataBackedTypeGroup(element: SchemaItem): boolean {
        return element.objType === 'PROCEDURE' || isTableCacheObjectType(element.objType);
    }

    private getMetadataSourceForTypeGroup(element: SchemaItem): readonly unknown[] | undefined {
        if (!element.connectionName || !element.dbName || !element.objType) {
            return undefined;
        }

        const databaseKind = this.getConnectionDatabaseKind(element.connectionName);
        const cacheDbName = databaseKind === 'netezza'
            ? formatNetezzaCatalogIdentifier(element.dbName)
            : element.dbName;

        if (element.objType === 'PROCEDURE') {
            return this.metadataCache.getProceduresForDatabase(
                element.connectionName,
                cacheDbName,
            );
        }

        if (isTableCacheObjectType(element.objType)) {
            return this.metadataCache.getObjectsByType(
                element.connectionName,
                cacheDbName,
                element.objType,
            );
        }

        return undefined;
    }

    private getCachedQuickFilterChildren(element: SchemaItem): SchemaItem[] | undefined {
        if (!this._useQuickFilterSnapshots) {
            return undefined;
        }

        const key = this.getTypeGroupChildrenKey(element);
        const snapshot = this._quickFilterChildren.get(key);
        if (!snapshot) {
            return undefined;
        }

        // Cache-backed groups must re-enter MetadataCache before reusing a
        // snapshot. This lets TTL eviction and background cache writes replace
        // the source list instead of leaving the tree on stale SchemaItems.
        if (this.isMetadataBackedTypeGroup(element)) {
            const metadataSource = this.getMetadataSourceForTypeGroup(element);
            if (!metadataSource || metadataSource !== snapshot.metadataSource) {
                return undefined;
            }
        }

        return this.applyQuickFilter(snapshot.children);
    }

    private cacheTypeGroupChildren(
        element: SchemaItem,
        children: SchemaItem[],
        metadataSource?: readonly unknown[],
    ): SchemaItem[] {
        this._quickFilterChildren.set(this.getTypeGroupChildrenKey(element), {
            children,
            metadataSource,
        });
        return this.applyQuickFilter(children);
    }

    private applyQuickFilter(children: SchemaItem[]): SchemaItem[] {
        if (!this._quickFilterString) {
            return children;
        }

        return children.filter((child) =>
            matchesSchemaQuickFilter(this._quickFilterString, child.rawLabel),
        );
    }

    private mapCachedTableObjectsToSchemaItems(
        cachedObjects: {
            item: { label?: string | { label: string }; rowCount?: number };
            schema?: string;
            objId?: number;
            description?: string;
            owner?: string;
        }[],
        dbName: string,
        objType: string,
        connectionName: string,
        databaseKind: string | DatabaseKind | undefined,
    ): SchemaItem[] {
        let finalCachedObjects = cachedObjects;
        if (this._filterRegex) {
            finalCachedObjects = cachedObjects.filter((obj) => {
                const it = obj.item;
                const rawObjectName =
                    typeof it.label === 'string' ? it.label : it.label?.label || 'unknown';
                return this.tableMatchesFilter(
                    connectionName,
                    dbName,
                    obj.schema,
                    rawObjectName,
                    obj.description,
                );
            });
        }

        return finalCachedObjects.map((obj) => {
            const it = obj.item;
            const rawObjectName =
                typeof it.label === 'string' ? it.label : it.label?.label || 'unknown';
            const item = new SchemaItem(
                rawObjectName,
                isExpandableType(objType)
                    ? vscode.TreeItemCollapsibleState.Collapsed
                    : vscode.TreeItemCollapsibleState.None,
                getSchemaObjectContextValue(objType, databaseKind),
                dbName,
                objType,
                obj.schema,
                obj.objId,
                obj.description,
                connectionName,
                undefined,
                undefined,
                undefined,
                undefined,
                obj.owner,
                rawObjectName,
            );
            item.applyRowCount(normalizeEstimatedRowCount(it.rowCount));
            return item;
        });
    }

    private mapCachedProceduresToSchemaItems(
        cachedProcedures: ProcedureMetadata[],
        dbName: string,
        connectionName: string,
        databaseKind: string | DatabaseKind | undefined,
    ): SchemaItem[] {
        const filtered = this._filterRegex
            ? cachedProcedures.filter((item) => {
                const label = typeof item.label === 'string'
                    ? item.label
                    : item.PROCEDURESIGNATURE || item.PROCEDURE || '';
                return this.tableMatchesFilter(
                    connectionName,
                    dbName,
                    item.SCHEMA,
                    label,
                    item.detail,
                );
            })
            : cachedProcedures;

        return filtered.map((item) => {
            const label = typeof item.label === 'string'
                ? item.label
                : item.PROCEDURESIGNATURE || item.PROCEDURE || 'unknown';
            return new SchemaItem(
                label,
                vscode.TreeItemCollapsibleState.None,
                getSchemaObjectContextValue('PROCEDURE', databaseKind),
                dbName,
                'PROCEDURE',
                item.SCHEMA,
                undefined,
                item.detail,
                connectionName,
                undefined,
                undefined,
                undefined,
                undefined,
                item.OWNER,
                label,
            );
        });
    }

    private writeBackProceduresToCache(
        connectionName: string,
        dbName: string,
        objects: {
            OBJNAME: string;
            SCHEMA?: string;
            OWNER?: string;
            DESCRIPTION?: string;
        }[],
    ): void {
        const dbCacheKey = `${dbName}..`;
        const proceduresByKey = new Map<string, ProcedureMetadata[]>();
        const allProcedures: ProcedureMetadata[] = [];

        for (const row of objects) {
            const signature = row.OBJNAME?.trim();
            if (!signature) {
                continue;
            }
            const normalizedSchema = row.SCHEMA?.trim() || '';
            const procedureName = signature.split('(')[0]?.trim() || signature;
            const key = normalizedSchema ? `${dbName}.${normalizedSchema}` : dbCacheKey;
            const item: ProcedureMetadata = {
                PROCEDURE: procedureName,
                PROCEDURESIGNATURE: signature,
                SCHEMA: normalizedSchema || undefined,
                OWNER: row.OWNER || undefined,
                DATABASE: dbName,
                label: signature,
                kind: vscode.CompletionItemKind.Function,
                detail: normalizedSchema ? `Procedure (${normalizedSchema})` : 'Procedure',
                sortText: signature,
            };
            if (!proceduresByKey.has(key)) {
                proceduresByKey.set(key, []);
            }
            proceduresByKey.get(key)!.push(item);
            allProcedures.push(item);
        }

        for (const [key, items] of proceduresByKey) {
            if (key !== dbCacheKey) {
                this.metadataCache.setProcedures(connectionName, key, items);
            }
        }
        // Aggregate last so per-schema writes do not leave tree without DB.. layer.
        this.metadataCache.setProcedures(connectionName, dbCacheKey, allProcedures);
    }

    private async resolveNetezzaSynonymTarget(
        connectionName: string,
        dbName: string,
        schemaName: string | undefined,
        objectName: string
    ): Promise<{ database: string; schema?: string; table: string } | undefined> {
        const catalogDatabase = formatNetezzaCatalogIdentifier(dbName);
        const catalogSchema = schemaName
            ? formatNetezzaCatalogIdentifier(schemaName)
            : undefined;
        const catalogObject = formatNetezzaCatalogIdentifier(objectName);
        const cachedObject = this.metadataCache.findObjectWithType(
            connectionName,
            catalogDatabase,
            catalogSchema,
            catalogObject,
        );
        if (cachedObject && cachedObject.objType.toUpperCase() !== 'SYNONYM') {
            return undefined;
        }

        const cachedTables = getTablesForScope(
            this.metadataCache,
            connectionName,
            catalogDatabase,
            catalogSchema,
        );

        const lookupName = objectName;
        const cachedSynonym = cachedTables?.find(item => {
            const candidateName = extractLabel(item);
            const candidateSchema = typeof item.SCHEMA === 'string' ? item.SCHEMA : '';
            if (candidateName !== lookupName) return false;
            if (!schemaName) return true;
            return candidateSchema === schemaName;
        });

        let refObjName: string | undefined;
        if (typeof cachedSynonym?.REFOBJNAME === 'string' && cachedSynonym.REFOBJNAME.trim().length > 0) {
            refObjName = cachedSynonym.REFOBJNAME;
        }

        if (refObjName) {
            return this.parseNetezzaSynonymReference(dbName, cachedObject?.schema || schemaName, refObjName);
        }

        const query = buildNetezzaSynonymTargetQuery(
            formatNetezzaCatalogIdentifier(dbName),
            formatNetezzaCatalogIdentifier(objectName),
            schemaName ? formatNetezzaCatalogIdentifier(schemaName) : undefined,
        );
        const result = await runQueryRaw(this.context, query, true, this.connectionManager, connectionName, undefined, undefined, undefined, undefined, false);
        if (!result) return undefined;
        const rows = queryResultToRows<{ REFOBJNAME: string }>(result);
        const matchedRow = rows[0];
        if (!matchedRow?.REFOBJNAME) return undefined;

        return this.parseNetezzaSynonymReference(dbName, schemaName, matchedRow.REFOBJNAME);
    }

    private parseNetezzaSynonymReference(
        database: string,
        schema: string | undefined,
        referenceName: string
    ): { database: string; schema?: string; table: string } | undefined {
        const trimmedReference = referenceName.trim();
        if (!trimmedReference) {
            return undefined;
        }

        const strip = (value: string): string => stripIdentifierQuoting(value, 'netezza');
        const doubleDotIndex = trimmedReference.indexOf('..');
        if (doubleDotIndex > 0) {
            const refDatabase = strip(trimmedReference.slice(0, doubleDotIndex));
            const refTable = strip(trimmedReference.slice(doubleDotIndex + 2));
            if (!refDatabase || !refTable) {
                return undefined;
            }
            return {
                database: refDatabase,
                table: refTable
            };
        }

        const parts = trimmedReference.split('.').map(part => strip(part)).filter(part => part.length > 0);
        if (parts.length === 1) {
            return {
                database,
                schema,
                table: parts[0]
            };
        }

        if (parts.length === 2) {
            return {
                database,
                schema: parts[0],
                table: parts[1]
            };
        }

        return {
            database: parts[0],
            schema: parts[1],
            table: parts.slice(2).join('.')
        };
    }

    getTreeItem(element: SchemaItem): vscode.TreeItem {
        const ref = objectNoteRefForItem(element);
        element.applyObjectNote(ref ? getObjectNotesStore()?.get(ref)?.note : undefined);
        return element;
    }

    private createNetezzaTableItem(
        connectionName: string,
        database: string,
        schema: string | undefined,
        tableName: string,
        tableType: string,
        objectId?: number,
    ): SchemaItem {
        return new SchemaItem(
            tableName,
            vscode.TreeItemCollapsibleState.Collapsed,
            `netezza:${tableType}`,
            database,
            tableType,
            schema,
            objectId,
            undefined,
            connectionName,
        );
    }

    private createRelationshipGroupItem(
        table: ForeignKeyTableIdentity & {
            connectionName: string;
            tableType: string;
            objectId?: number;
        },
        direction: ForeignKeyRelationshipDirection,
    ): SchemaItem {
        const label = direction === 'references' ? 'References' : 'Referenced by';
        const item = new SchemaItem(
            label,
            vscode.TreeItemCollapsibleState.Collapsed,
            'netezzaRelationshipGroup',
            table.database,
            table.tableType,
            table.schema,
            table.objectId,
            undefined,
            table.connectionName,
            table.table,
            undefined,
            undefined,
            undefined,
            undefined,
            label,
            undefined,
            undefined,
            undefined,
            direction,
        );
        item.iconPath = new vscode.ThemeIcon('references');
        return item;
    }

    /** Keys / Indexes / Triggers folders followed by the FK relationship groups. */
    private createTableChildGroupItems(tableItem: SchemaItem): SchemaItem[] {
        return [...this.createTableDetailGroupItems(tableItem), ...this.createRelationshipGroupItems(tableItem)];
    }

    private createTableDetailGroupItems(tableItem: SchemaItem): SchemaItem[] {
        const connectionName = tableItem.connectionName;
        const tableType = tableItem.objType?.toUpperCase();
        if (!connectionName || !tableItem.dbName || !tableItem.schema || tableType !== 'TABLE') {
            return [];
        }
        let provider;
        try {
            provider = this.getMetadataProvider(connectionName);
        } catch {
            return [];
        }
        if (typeof provider.buildTableDetailQuery !== 'function') {
            return [];
        }
        const tableName = tableItem.rawLabel || tableItem.label;
        const folders: ReadonlyArray<[DatabaseTableDetailKind, string, string]> = [
            ['keys', 'Keys', 'key'],
            ['indexes', 'Indexes', 'list-ordered'],
            ['triggers', 'Triggers', 'zap'],
        ];
        return folders.map(([detail, label, icon]) => {
            const item = new SchemaItem(
                label,
                vscode.TreeItemCollapsibleState.Collapsed,
                `tableDetailGroup:${detail}`,
                tableItem.dbName,
                tableItem.objType,
                tableItem.schema,
                tableItem.objId,
                undefined,
                connectionName,
                tableName,
            );
            item.iconPath = new vscode.ThemeIcon(icon);
            item.description = undefined;
            return item;
        });
    }

    private async getTableDetailGroupChildren(group: SchemaItem): Promise<SchemaItem[]> {
        const detail = group.contextValue.slice('tableDetailGroup:'.length) as DatabaseTableDetailKind;
        const connectionName = group.connectionName;
        const tableName = group.parentName;
        if (!connectionName || !group.dbName || !group.schema || !tableName) {
            return [];
        }
        const status = (label: string, icon: string, tooltip?: string) => {
            const item = new SchemaItem(label, vscode.TreeItemCollapsibleState.None, 'schemaRelationshipStatus', group.dbName, undefined, group.schema, undefined, undefined, connectionName, tableName);
            item.id = `${group.id}|status`;
            item.iconPath = new vscode.ThemeIcon(icon);
            item.tooltip = tooltip ?? label;
            return [item];
        };
        try {
            const query = this.getMetadataProvider(connectionName).buildTableDetailQuery?.(group.dbName, group.schema, tableName, detail);
            if (!query) return [];
            const result = await runQueryRaw(this.context, query, true, this.connectionManager, connectionName, undefined, undefined, undefined, undefined, false);
            const rows = result ? queryResultToRows<Record<string, unknown>>(result) : [];
            if (rows.length === 0) {
                return status(detail === 'keys' ? '(No keys or constraints)' : detail === 'indexes' ? '(No indexes)' : '(No triggers)', 'info');
            }
            return rows.map(row => this.createTableDetailItem(group, detail, row));
        } catch (error: unknown) {
            const message = error instanceof Error ? error.message : String(error);
            return status(`Could not load ${detail}`, 'warning', message);
        }
    }

    private createTableDetailItem(group: SchemaItem, detail: DatabaseTableDetailKind, row: Record<string, unknown>): SchemaItem {
        const text = (key: string) => {
            const value = row[key] ?? row[key.toLowerCase()];
            return value === null || value === undefined ? '' : String(value).trim();
        };
        const name = text('NAME');
        const kind = text('KIND').toUpperCase();
        const summary = text('DETAIL');
        // Plain indexes and triggers reuse the regular object context so Drop/DDL menus apply;
        // indexes backing a PRIMARY KEY/UNIQUE constraint are managed through the constraint.
        const contextValue = detail === 'keys'
            ? 'tableConstraint'
            : detail === 'triggers'
                ? 'netezza:TRIGGER'
                : kind === 'INDEX' ? 'netezza:INDEX' : 'tableConstraintIndex';
        const objType = detail === 'keys' ? kind : detail === 'triggers' ? 'TRIGGER' : 'INDEX';
        const item = new SchemaItem(
            name,
            vscode.TreeItemCollapsibleState.None,
            contextValue,
            group.dbName,
            objType,
            group.schema,
            undefined,
            undefined,
            group.connectionName,
            group.parentName,
        );
        item.id = `${group.id}|${detail}|${name}`;
        const label = kind === 'TRIGGER' || kind === 'INDEX' ? '' : kind;
        item.description = [label, summary].filter(Boolean).join(' · ');
        item.tooltip = [`${name}`, kind, summary, `Table: ${group.schema}.${group.parentName}`].filter(Boolean).join('\n');
        const icon = detail === 'triggers'
            ? new vscode.ThemeIcon(kind === 'TRIGGER' ? 'zap' : 'circle-slash')
            : kind === 'PRIMARY KEY'
                ? new vscode.ThemeIcon('key', new vscode.ThemeColor('charts.yellow'))
                : kind === 'FOREIGN KEY'
                    ? new vscode.ThemeIcon('link', new vscode.ThemeColor('charts.blue'))
                    : kind === 'UNIQUE'
                        ? new vscode.ThemeIcon('symbol-key')
                        : detail === 'indexes'
                            ? new vscode.ThemeIcon('list-ordered')
                            : new vscode.ThemeIcon('check');
        item.iconPath = icon;
        return item;
    }

    private createRelationshipGroupItems(tableItem: SchemaItem): SchemaItem[] {
        const connectionName = tableItem.connectionName;
        const database = tableItem.dbName;
        const tableName = tableItem.rawLabel || tableItem.label;
        const tableType = tableItem.objType?.toUpperCase();
        if (
            !connectionName
            || !database
            || !this.supportsTreeForeignKeys(connectionName)
            || (tableType !== 'TABLE' && tableType !== 'GLOBAL TEMP TABLE')
        ) {
            return [];
        }

        const table = {
            database,
            schema: tableItem.schema || '',
            table: tableName,
            tableType,
            objectId: tableItem.objId,
            connectionName,
        };
        return [
            this.createRelationshipGroupItem(table, 'references'),
            this.createRelationshipGroupItem(table, 'referencedBy'),
        ];
    }

    private createSchemaColumnItems(tableItem: SchemaItem, columns: readonly ColumnMetadata[]): SchemaItem[] {
        const tableName = tableItem.rawLabel || tableItem.label;
        return columns.map(column => {
            const item = new SchemaItem(
                column.label || column.ATTNAME,
                vscode.TreeItemCollapsibleState.None,
                'column',
                tableItem.dbName,
                tableItem.objType,
                tableItem.schema,
                undefined,
                column.documentation || '',
                tableItem.connectionName,
                tableName,
                undefined,
                column.isPk,
                column.isFk,
                undefined,
                undefined,
                column.detail || column.FORMAT_TYPE,
                column.isDistributionKey,
                undefined,
                undefined,
                undefined,
                tableItem.objId,
            );
            item.sourceContext = 'schema';
            item.id = `${item.id}|schema`;
            return item;
        });
    }

    /**
     * Netezza fills FK slices during schema prefetch; other dialects with an FK
     * catalog query load the current database slice when a relationship group opens.
     */
    private supportsTreeForeignKeys(connectionName: string): boolean {
        const kind = this.getConnectionDatabaseKind(connectionName);
        if (kind === 'netezza') return true;
        if (!kind) return false;
        try {
            return typeof this.getMetadataProvider(connectionName).buildForeignKeyRelationshipsQuery === 'function';
        } catch {
            return false;
        }
    }

    private async ensureOnDemandForeignKeySlice(connectionName: string, database: string): Promise<void> {
        if (this.getConnectionDatabaseKind(connectionName) === 'netezza') return;
        if (this.metadataCache.getForeignKeyRelationshipsForDatabase?.(connectionName, database)?.complete) return;
        const query = this.getMetadataProvider(connectionName).buildForeignKeyRelationshipsQuery?.(database);
        if (!query) return;
        try {
            const result = await runQueryRaw(this.context, query, true, this.connectionManager, connectionName, undefined, undefined, undefined, undefined, false);
            const rows = result ? queryResultToRows<Record<string, unknown>>(result) : [];
            this.metadataCache.setForeignKeyRelationshipsForDatabase?.(
                connectionName,
                database,
                normalizeForeignKeyRelationshipRows(rows, database),
                Boolean(result),
                result ? 'complete' : 'failed',
            );
        } catch (error: unknown) {
            this.metadataCache.setForeignKeyRelationshipsForDatabase?.(
                connectionName,
                database,
                [],
                false,
                isForeignKeyCatalogUnavailable(error) ? 'unavailable' : 'failed',
            );
        }
    }

    private async getForeignKeyRelationshipSnapshot(
        connectionName: string,
        currentDatabase: string,
        direction: ForeignKeyRelationshipDirection,
    ): Promise<ForeignKeyRelationshipSnapshot> {
        const references: DatabaseForeignKeyColumnReference[] = [];
        const errors: string[] = [];
        // Only Netezza resolves FKs across databases; other dialects keep FKs inside one catalog.
        const crossDatabase = this.getConnectionDatabaseKind(connectionName) === 'netezza';
        if (direction === 'references' || !crossDatabase) {
            const slice = this.metadataCache.getForeignKeyRelationshipsForDatabase?.(
                connectionName,
                currentDatabase,
            );
            if (slice) references.push(...slice.references);
            if (!slice?.complete) {
                errors.push(
                    `${currentDatabase}: ${slice?.status === 'unavailable' ? 'FK metadata unavailable (catalogue access or missing database).' : 'FK metadata read failed or is not cached. Refresh schema metadata.'}`,
                );
            }
        } else {
            const cachedDatabases = this.metadataCache.getDatabases(connectionName);
            if (!Array.isArray(cachedDatabases) || cachedDatabases.length === 0) {
                errors.push('Database list: metadata is not cached. Refresh schema metadata.');
            } else {
                const databaseNames = Array.from(new Set(
                    cachedDatabases
                        .map(database => String(database.DATABASE || database.label || '').trimEnd())
                        .filter(Boolean),
                ));
                if (!databaseNames.some(database => database === currentDatabase.trimEnd())) {
                    databaseNames.push(currentDatabase.trimEnd());
                }
                databaseNames.sort((left, right) => left.localeCompare(right));

                for (const database of databaseNames) {
                    const slice = this.metadataCache.getForeignKeyRelationshipsForDatabase?.(
                        connectionName,
                        database,
                    );
                    if (slice) references.push(...slice.references);
                    if (!slice?.complete) {
                        errors.push(
                            `${database}: ${slice?.status === 'unavailable' ? 'FK metadata unavailable (catalogue access or missing database).' : 'FK metadata read failed or is not cached. Refresh schema metadata.'}`,
                        );
                    }
                }
            }
        }

        return {
            references,
            errors,
        };
    }

    private createRelationshipStatusItem(
        group: SchemaItem,
        label: string,
        icon: string,
        tooltip?: string,
    ): SchemaItem {
        const item = new SchemaItem(
            label,
            vscode.TreeItemCollapsibleState.None,
            'schemaRelationshipStatus',
            group.dbName,
            group.objType,
            group.schema,
            group.objId,
            tooltip,
            group.connectionName,
            group.parentName,
            undefined,
            undefined,
            undefined,
            undefined,
            label,
            undefined,
            undefined,
            undefined,
            group.relationshipDirection,
        );
        item.iconPath = new vscode.ThemeIcon(icon);
        item.id = `${item.id}|${group.relationshipDirection || 'relationship'}|status`;
        return item;
    }

    private createForeignKeyRelationshipItem(
        group: SchemaItem,
        reference: DatabaseForeignKeyColumnReference,
    ): SchemaItem {
        const direction = group.relationshipDirection;
        const isOutgoing = direction === 'references';
        const relatedDatabase = isOutgoing
            ? reference.toDatabase || reference.fromDatabase || group.dbName || ''
            : reference.fromDatabase || group.dbName || '';
        const relatedSchema = isOutgoing ? reference.toSchema : reference.fromSchema;
        const relatedTable = isOutgoing ? reference.toTable : reference.fromTable;
        const relatedColumn = isOutgoing ? reference.toColumn : reference.fromColumn;
        const ownerTable = group.parentName || '';
        const localColumn = isOutgoing ? reference.fromColumn : reference.toColumn;
        const qualifiedRelatedColumn = `${relatedDatabase}.${relatedSchema}.${relatedTable}.${relatedColumn}`;
        const label = isOutgoing
            ? `${localColumn}  →  ${qualifiedRelatedColumn}`
            : `${qualifiedRelatedColumn}  →  ${localColumn}`;
        const item = new SchemaItem(
            label,
            vscode.TreeItemCollapsibleState.None,
            'netezzaRelationship',
            group.dbName,
            group.objType,
            group.schema,
            group.objId,
            undefined,
            group.connectionName,
            ownerTable,
            undefined,
            undefined,
            undefined,
            undefined,
            label,
            undefined,
            undefined,
            undefined,
            direction,
            reference,
        );
        item.iconPath = new vscode.ThemeIcon(isOutgoing ? 'arrow-right' : 'arrow-left');
        item.tooltip = [
            reference.constraintName ? `Foreign key: ${reference.constraintName}` : 'Foreign key',
            `From: ${reference.fromDatabase}.${reference.fromSchema}.${reference.fromTable}.${reference.fromColumn}`,
            `To: ${reference.toDatabase || reference.fromDatabase}.${reference.toSchema}.${reference.toTable}.${reference.toColumn}`,
        ].join('\n');
        const relationIdentity = [
            reference.fromDatabase,
            reference.fromSchema,
            reference.fromTable,
            reference.fromColumn,
            reference.toDatabase || reference.fromDatabase,
            reference.toSchema,
            reference.toTable,
            reference.toColumn,
            reference.constraintName,
            reference.ordinalPosition,
        ].map(part => encodeURIComponent(String(part ?? ''))).join('|');
        item.id = `${item.id}|fk:${relationIdentity}`;
        item.command = {
            command: 'netezza.revealSchemaColumn',
            title: isOutgoing ? 'Reveal Referenced Column' : 'Reveal Referencing Column',
            arguments: [{
                connectionName: group.connectionName,
                database: relatedDatabase,
                schema: relatedSchema,
                table: relatedTable,
                column: relatedColumn,
            }],
        };
        const targetSlice = this.metadataCache.getForeignKeyRelationshipsForDatabase?.(group.connectionName || '', relatedDatabase);
        const targetKey = buildNetezzaDbSchemaCacheKey(formatNetezzaCatalogIdentifier(relatedDatabase), formatNetezzaCatalogIdentifier(relatedSchema));
        const catalogLoaded = this.metadataCache.isObjectsCatalogLoaded?.(group.connectionName || '', targetKey, 'TABLE') === true;
        const tables = catalogLoaded ? this.metadataCache.getTables(group.connectionName || '', targetKey) : undefined;
        // The cached-catalogue heuristics below use Netezza cache keys and prefetch state.
        const targetDatabaseMissing = this.getConnectionDatabaseKind(group.connectionName || '') === 'netezza'
            && !targetSlice
            && this.metadataCache.isConnectionPrefetchFresh?.(group.connectionName || '') === true
            && this.metadataCache.getDatabases(group.connectionName || '')?.some(database =>
                String(database.DATABASE || database.label || '').trimEnd() === relatedDatabase) === false;
        const targetMissing = targetDatabaseMissing || targetSlice?.status === 'unavailable'
            || (catalogLoaded && tables !== undefined
                && !tables.some(table => extractLabel(table) === relatedTable && table.SCHEMA === relatedSchema));
        if (targetMissing) {
            item.description = 'Target unavailable';
            item.tooltip += '\nTarget not visible in the cached catalogue (missing object or insufficient access).';
            item.iconPath = new vscode.ThemeIcon('warning');
            item.command = undefined;
        }
        return item;
    }

    private async getRelationshipGroupChildren(group: SchemaItem): Promise<SchemaItem[]> {
        const connectionName = group.connectionName;
        const database = group.dbName;
        const tableName = group.parentName;
        if (!connectionName || !database || !tableName || !group.relationshipDirection) {
            return [this.createRelationshipStatusItem(group, '(Relationship target unavailable)', 'warning')];
        }

        try {
            await this.ensureOnDemandForeignKeySlice(connectionName, database);
            const snapshot = await this.getForeignKeyRelationshipSnapshot(
                connectionName,
                database,
                group.relationshipDirection,
            );
            const table = { database, schema: group.schema || '', table: tableName };
            const matches = group.relationshipDirection === 'references'
                ? getForeignKeyReferencesForTable(snapshot.references, table)
                : getForeignKeyReferencingTable(snapshot.references, table);
            const children = matches.map(reference => this.createForeignKeyRelationshipItem(group, reference));
            if (snapshot.errors.length > 0) {
                children.push(this.createRelationshipStatusItem(
                    group,
                    `FK metadata is not completely cached (${snapshot.errors.length} database${snapshot.errors.length === 1 ? '' : 's'})`,
                    'warning',
                    snapshot.errors.join('\n'),
                ));
            }
            if (children.length === 0 && snapshot.errors.length === 0) {
                return [this.createRelationshipStatusItem(
                    group,
                    group.relationshipDirection === 'references' ? '(No references)' : '(No tables reference this table)',
                    'info',
                )];
            }
            return children;
        } catch (error: unknown) {
            const message = error instanceof Error ? error.message : String(error);
            return [this.createRelationshipStatusItem(group, 'Could not load FK metadata', 'warning', message)];
        }
    }

    getParent(element: SchemaItem): SchemaItem | undefined {
        // Return parent based on context value
        if (element.contextValue === 'serverInstance') {
            return undefined; // Root
        } else if (element.contextValue === 'database') {
            return new SchemaItem(
                element.connectionName!,
                vscode.TreeItemCollapsibleState.Collapsed,
                'serverInstance',
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                element.connectionName,
                undefined, // customIconPath - we can't easily resolve it here without context, potentially issue?
            );
        } else if (element.contextValue.startsWith('typeGroup')) {
            // Parent is database
            return new SchemaItem(
                element.dbName!,
                vscode.TreeItemCollapsibleState.Collapsed,
                'database',
                element.dbName,
                undefined,
                undefined,
                undefined,
                undefined,
                element.connectionName,
            );
        } else if (
            element.contextValue === 'column'
            && element.sourceContext === 'schema'
            && element.connectionName
            && element.dbName
            && element.parentName
        ) {
            return this.createNetezzaTableItem(
                element.connectionName,
                element.dbName,
                element.schema,
                element.parentName,
                element.objType || 'TABLE',
                element.parentObjId,
            );
        } else if (
            (element.contextValue === 'netezzaRelationshipGroup' || element.contextValue.startsWith('tableDetailGroup:'))
            && element.connectionName
            && element.dbName
            && element.parentName
        ) {
            return this.createNetezzaTableItem(
                element.connectionName,
                element.dbName,
                element.schema,
                element.parentName,
                element.objType || 'TABLE',
                element.objId,
            );
        } else if (
            element.contextValue === 'netezzaRelationship'
            && element.connectionName
            && element.dbName
            && element.parentName
            && element.relationshipDirection
        ) {
            return this.createRelationshipGroupItem({
                database: element.dbName,
                schema: element.schema || '',
                table: element.parentName,
                tableType: element.objType || 'TABLE',
                objectId: element.objId,
                connectionName: element.connectionName,
            }, element.relationshipDirection);
        } else if (element.contextValue.startsWith('netezza:')) {
            // Parent is typeGroup
            return new SchemaItem(
                element.objType!,
                vscode.TreeItemCollapsibleState.Collapsed,
                getTypeGroupContextValue(
                    element.objType,
                    this.getConnectionDatabaseKind(element.connectionName),
                ),
                element.dbName,
                element.objType,
                undefined,
                undefined,
                undefined,
                element.connectionName,
            );
        }
        return undefined;
    }

    async getChildren(element?: SchemaItem): Promise<SchemaItem[]> {
        await this.connectionManager.ensureFullyLoaded();

        if (element?.connectionName) {
            const cacheWithReadiness = this.metadataCache as MetadataCache & {
                whenConnectionMetadataReady?: (name: string) => Promise<void>;
            };
            if (typeof cacheWithReadiness.whenConnectionMetadataReady === 'function') {
                await cacheWithReadiness.whenConnectionMetadataReady(element.connectionName);
            } else {
                // Keep lightweight test doubles and older embedders compatible
                // while the concrete MetadataCache uses the startup barrier.
                await this.metadataCache.whenConnectionMetadataHydrated?.(element.connectionName);
            }
        }

        if (!element) {
            // Root: Filter item + Server Instances
            const t0 = performance.now();
            const connections = await this.connectionManager.getConnections();
            logWithFallback('debug', `[perf] SchemaProvider.getChildren(root): getConnections took ${(performance.now() - t0).toFixed(1)}ms, ${connections.length} connections`);
            const items: SchemaItem[] = [];

            // Add connection items
            connections.forEach((conn) => {
                items.push(
                    new SchemaItem(
                        conn.name,
                        vscode.TreeItemCollapsibleState.Collapsed,
                        'serverInstance',
                        undefined,
                        undefined,
                        undefined,
                        undefined,
                        undefined,
                        conn.name,
                        undefined, // parentName
                        getDialectIconUri(this.context.extensionUri, conn.dbType), // Pass custom icon
                    ),
                );
            });

            // Add error indicators for connections with errors
            for (const conn of connections) {
                const error = this._connectionErrors.get(conn.name);
                if (error) {
                    items.push(this.createErrorItem(conn.name, error.message, 'root'));
                }
            }

            const cteRootItem = this.createCteRootItem();
            if (cteRootItem) {
                items.push(cteRootItem);
            }

            // Add Favorites node at the end
            const favoritesItem = new SchemaItem(
                'Favorites',
                vscode.TreeItemCollapsibleState.Collapsed,
                'favoritesRoot',
            );
            items.push(favoritesItem);

            return items;
        } else if (element.contextValue === 'cteRoot') {
            const ctes = this.getActiveCteDefinitions();
            if (ctes.length === 0) {
                return [this.createEmptyCteItem('(No CTEs in active SQL)')];
            }

            return ctes.map((cte) => {
                const objectType = this.mapCteTreeObjectType(cte.type);
                const item = new SchemaItem(
                    cte.name,
                    vscode.TreeItemCollapsibleState.Collapsed,
                    'cteObject',
                    undefined,
                    objectType,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    cte.name,
                    undefined,
                    undefined,
                    cte.columns,
                );
                const typeLabel = this.formatCteTreeTypeLabel(objectType);
                item.tooltip = new vscode.MarkdownString(`**${typeLabel}:** ${cte.name}`);
                return item;
            });
        } else if (element.contextValue === 'cteObject') {
            const columns = this.resolveCteColumnsForTreeItem(element);
            if (columns.length > 0) {
                element.cteColumns = columns;
            }
            if (columns.length === 0) {
                return [this.createEmptyCteItem('(Columns not inferred)')];
            }

            return columns.map((columnName) => {
                const item = new SchemaItem(
                    columnName,
                    vscode.TreeItemCollapsibleState.None,
                    'cteColumn',
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    element.rawLabel || element.label,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    columnName,
                );
                item.sourceContext = 'cte';
                item.id = `${item.id}|cte`;
                return item;
            });
        } else if (element.contextValue === 'favoritesRoot' || element.contextValue === 'favoritesFolder') {
            const favoritesManager = FavoritesManager.getInstance(this.context);
            // Provide undefined when it's the root node, else provide the element's id
            const parentId = element.contextValue === 'favoritesRoot' ? undefined : element.id;
            const favs = await favoritesManager.getFavoritesByParent(parentId);

            if (favs.length === 0) {
                const emptyMsg = element.contextValue === 'favoritesRoot' ? '(No favorites yet)' : '(Empty folder)';
                const emptyItem = new SchemaItem(emptyMsg, vscode.TreeItemCollapsibleState.None, 'emptyFavorites');
                return [emptyItem];
            }

            return favs.map((f) => {
                if (f.type === 'folder') {
                    const item = new SchemaItem(
                        f.label,
                        vscode.TreeItemCollapsibleState.Collapsed,
                        'favoritesFolder',
                        undefined,
                        undefined,
                        undefined,
                        undefined,
                        f.customNote || undefined,
                    );
                    item.id = f.id;
                    item.iconPath = new vscode.ThemeIcon('folder');
                    if (f.customNote) {
                        item.tooltip = new vscode.MarkdownString(`**Folder:** ${f.label}\n\n*Note:* ${f.customNote}`);
                    }
                    return item;
                } else if (f.type === 'sql') {
                    const item = new SchemaItem(
                        f.label,
                        vscode.TreeItemCollapsibleState.None,
                        'favoritesSql',
                        undefined,
                        undefined,
                        undefined,
                        undefined,
                        f.customNote || undefined,
                    );
                    item.id = f.id;
                    item.iconPath = new vscode.ThemeIcon('code');
                    item.command = {
                        command: 'netezza.favorites.openSql',
                        title: 'Open SQL Snippet',
                        arguments: [f, { fromTreeClick: true }],
                    };

                    let tooltip = `**SQL Snippet:** ${f.label}\n\n`;
                    if (f.customNote) {
                        tooltip += `*Note:* ${f.customNote}\n\n`;
                    }
                    if (f.sqlContent) {
                        const preview =
                            f.sqlContent.length > 500 ? f.sqlContent.substring(0, 500) + '...' : f.sqlContent;
                        tooltip += `\`\`\`sql\n${preview}\n\`\`\``;
                    }
                    item.tooltip = new vscode.MarkdownString(tooltip);
                    return item;
                } else {
                    const isExpandable = ['TABLE', 'VIEW', 'SYNONYM', 'EXTERNAL TABLE'].includes(f.objType || '');
                    const isCopilotEnabled = f.enabled !== false;
                    const isAutoInclude = f.autoInclude !== false;
                    const isTableOrView = ['TABLE', 'VIEW', 'SYNONYM', 'EXTERNAL TABLE'].includes(f.objType || '');
                    const rawLabel = unquoteIdentifier(f.label);

                    // Build description with Copilot status
                    let description = f.schema ? `(${f.schema})` : '';
                    if (isTableOrView) {
                        const copilotBadge = isCopilotEnabled
                            ? isAutoInclude
                                ? ' 🤖 auto'
                                : ' 🤖 manual'
                            : ' 🤖 disabled';
                        description += copilotBadge;
                    }

                    const item = new SchemaItem(
                        rawLabel,
                        isExpandable ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None,
                        `favoritesObject:${f.objType}`, // allows standard interactions + favorite specific menus
                        f.dbName,
                        f.objType,
                        f.schema,
                        undefined,
                        f.customNote || f.description,
                        f.connectionName,
                        undefined,
                        undefined,
                        undefined,
                        undefined,
                        f.owner,
                        rawLabel,
                    );
                    item.id = f.id;
                    item.description = description;

                    // Build tooltip with Copilot info
                    let tooltip = `**Favorite:** ${rawLabel} (${f.objType})\n\nDB: ${f.dbName}.${f.schema}`;
                    if (f.customNote) {
                        tooltip += `\n\n*Note:* ${f.customNote}`;
                    }
                    if (isTableOrView) {
                        tooltip += `\n\n---\n\n**Copilot Context:**`;
                        tooltip += `\n- Status: ${isCopilotEnabled ? '✅ Enabled' : '❌ Disabled'}`;
                        tooltip += `\n- Auto-include: ${isAutoInclude ? '✅ Yes' : '❌ No'}`;
                    }
                    item.tooltip = new vscode.MarkdownString(tooltip);

                    return item;
                }
            });
        } else if (element.contextValue.startsWith('favoritesObject:')) {
            // Children: Columns for TABLE/VIEW/SYNONYM/EXTERNAL TABLE favorites
            const tableName = element.rawLabel || element.label;
            const schemaName = element.schema;
            const dbName = element.dbName;

            // Try cache first
            if (element.connectionName && dbName) {
                const columnKey = this.buildSchemaColumnCacheKey(
                    element.connectionName,
                    dbName,
                    schemaName,
                    tableName as string,
                );
                await this.metadataCache.ensureColumnsLoadedForTableKey(element.connectionName, columnKey);
                const cachedCols = this.metadataCache.getColumns(element.connectionName, columnKey);

                if (hasTreeReadyColumnCache(cachedCols)) {
                    const visibleColumns = this.filterVisibleColumns(
                        tableName as string,
                        element.objectDescription,
                        cachedCols,
                    );
                    return visibleColumns.map((col: ColumnMetadata) => {
                        const item = new SchemaItem(
                            col.label || col.ATTNAME,
                            vscode.TreeItemCollapsibleState.None,
                            'column',
                            element.dbName,
                            undefined,
                            undefined,
                            undefined,
                            col.documentation || '',
                            element.connectionName,
                            tableName as string,
                            undefined,
                            col.isPk,
                            col.isFk,
                            undefined,
                            undefined,
                            col.detail || col.FORMAT_TYPE,
                            col.isDistributionKey,
                        );
                        // Mark as favorites source to differentiate from regular schema columns
                        item.sourceContext = 'favorites';
                        item.id = `${item.id}|favorites`;
                        return item;
                    });
                }
            }

            // If no cached columns, try to query
            if (!element.connectionName || !dbName) {
                return [];
            }

            try {
                const databaseKind = this.requireConnectionDatabaseKind(element.connectionName, 'load column metadata');

                let effectiveDbName = dbName;
                let effectiveSchemaName = schemaName || '';
                let effectiveTableName = tableName as string;
                if (element.objType === 'SYNONYM') {
                    const synonymTarget = await this.resolveNetezzaSynonymTarget(
                        element.connectionName!,
                        dbName,
                        schemaName || undefined,
                        tableName as string
                    );
                    if (synonymTarget) {
                        effectiveDbName = synonymTarget.database;
                        effectiveSchemaName = synonymTarget.schema || '';
                        effectiveTableName = synonymTarget.table;
                    }
                }

                const queryDatabaseName = databaseKind === 'netezza'
                    ? formatNetezzaCatalogIdentifier(effectiveDbName)
                    : effectiveDbName;
                const querySchemaName = databaseKind === 'netezza' && effectiveSchemaName
                    ? formatNetezzaCatalogIdentifier(effectiveSchemaName)
                    : effectiveSchemaName;
                const queryTableName = databaseKind === 'netezza'
                    ? formatNetezzaCatalogIdentifier(effectiveTableName)
                    : effectiveTableName;

                const parsedColumns = await fetchTableColumnsWithFallback(
                    (columnQuery, queryKind: MetadataQueryKind = 'table-columns') =>
                        runWithMetadataQueryConcurrencyLimit(element.connectionName!, (queueWaitMs) =>
                            runQueryWithTimeout(
                                this.context,
                                columnQuery,
                                this.connectionManager,
                                element.connectionName,
                                SCHEMA_QUERY_TIMEOUT,
                                {
                                    source: 'schema-tree',
                                    kind: queryKind,
                                    connectionName: element.connectionName,
                                    database: effectiveDbName,
                                    schema: effectiveSchemaName,
                                    table: effectiveTableName,
                                    reason: 'explicit-schema-tree-expand',
                                    queueWaitMs,
                                },
                            ),
                        ),
                    queryDatabaseName,
                    querySchemaName,
                    queryTableName,
                    databaseKind,
                    { objectType: element.objType },
                );
                const mergedColumns = parsedColumns;

                // Cache the results
                const columnKey = this.buildSchemaColumnCacheKey(
                    element.connectionName,
                    dbName,
                    schemaName,
                    tableName as string,
                );
                const cacheItems = mergedColumns.map((col) =>
                    normalizeColumnCacheEntry({
                        ATTNAME: col.attname,
                        FORMAT_TYPE: col.formatType,
                        label: col.attname,
                        kind: 5,
                        detail: col.formatType,
                        documentation: col.description,
                        isPk: col.isPk,
                        isFk: col.isFk,
                        isDistributionKey: col.isDistributionKey,
                        isNotNull: col.isNotNull,
                        colDefault: col.colDefault,
                    }),
                );
                this.metadataCache.setColumns(element.connectionName, columnKey, cacheItems);

                const visibleParsedColumns = mergedColumns.filter((col) =>
                    columnVisibleInSchemaFilter({
                        regex: this._filterRegex,
                        tableName: tableName as string,
                        tableDescription: element.objectDescription,
                        column: {
                            ATTNAME: col.attname,
                            label: col.attname,
                            documentation: col.description,
                            FORMAT_TYPE: col.formatType,
                            detail: col.formatType,
                        },
                    }),
                );

                return visibleParsedColumns.map((col) => {
                    const item = new SchemaItem(
                        col.attname,
                        vscode.TreeItemCollapsibleState.None,
                        'column',
                        element.dbName,
                        undefined,
                        undefined,
                        undefined,
                        col.description,
                        element.connectionName,
                        tableName as string,
                        undefined,
                        col.isPk,
                        col.isFk,
                        undefined,
                        undefined,
                        col.formatType,
                        col.isDistributionKey,
                    );
                    // Mark as favorites source to differentiate from regular schema columns
                    item.sourceContext = 'favorites';
                    item.id = `${item.id}|favorites`;
                    return item;
                });
            } catch (e: unknown) {
                const errorMsg = e instanceof Error ? e.message : String(e);
                if (e instanceof SchemaQueryTimeoutError) {
                    vscode.window.showWarningMessage(`Schema load timeout: ${errorMsg}`);
                } else {
                    vscode.window.showErrorMessage('Failed to load columns: ' + errorMsg);
                }
                if (element.connectionName) {
                    this.setConnectionError(element.connectionName, errorMsg);
                }
                return [this.createErrorItem(element.connectionName, errorMsg, 'favoritesObject')];
            }
        } else if (element.contextValue === 'serverInstance') {
            // Children: Databases for this connection
            // Check cache first
            if (!element.connectionName) return [];

            const cachedDbs = this.metadataCache.getDatabases(element.connectionName);
            if (cachedDbs) {
                return cachedDbs.map(
                    (db: DatabaseMetadata) =>
                        new SchemaItem(
                            db.label || db.DATABASE, // simplified, dependent on what's stored
                            vscode.TreeItemCollapsibleState.Collapsed,
                            'database',
                            db.label || db.DATABASE,
                            undefined,
                            undefined,
                            undefined,
                            undefined,
                            element.connectionName,
                        ),
                );
            }

            try {
                const metadataProvider = this.getMetadataProvider(element.connectionName);
                const result = await runQueryWithTimeout(
                    this.context,
                    metadataProvider.buildListDatabasesQuery(),
                    this.connectionManager,
                    element.connectionName,
                    SCHEMA_QUERY_TIMEOUT,
                );
                if (!result) {
                    return [];
                }
                const databases = queryResultToRows<{ DATABASE: string; DEFSCHEMA?: string | null }>(result);

                // Update Cache
                const cacheItems: DatabaseMetadata[] = databases.map(
                    (row: { DATABASE: string; DEFSCHEMA?: string | null }) => {
                        const defaultSchema = typeof row.DEFSCHEMA === 'string' ? row.DEFSCHEMA.trim() : '';
                        return {
                            DATABASE: row.DATABASE,
                            label: row.DATABASE,
                            kind: 9, // Module
                            detail: 'Database',
                            ...(defaultSchema ? { DEFSCHEMA: defaultSchema } : {}),
                        };
                    },
                );
                this.metadataCache.setDatabases(element.connectionName, cacheItems);

                return databases.map(
                    (db: { DATABASE: string }) =>
                        new SchemaItem(
                            db.DATABASE,
                            vscode.TreeItemCollapsibleState.Collapsed,
                            'database',
                            db.DATABASE,
                            undefined,
                            undefined,
                            undefined,
                            undefined,
                            element.connectionName,
                        ),
                );
            } catch (e: unknown) {
                const errorMsg = e instanceof Error ? e.message : String(e);
                if (e instanceof SchemaQueryTimeoutError) {
                    vscode.window.showWarningMessage(`Schema load timeout: ${errorMsg}`);
                } else {
                    vscode.window.showErrorMessage(
                        `Failed to load databases for ${element.connectionName}: ${errorMsg}`,
                    );
                }
                if (element.connectionName) {
                    this.setConnectionError(element.connectionName, errorMsg);
                }
                return [this.createErrorItem(element.connectionName, errorMsg, 'serverInstance')];
            }
        } else if (element.contextValue === 'database') {
            // Children: Object Types (Groups)
            const databaseKind = this.getConnectionDatabaseKind(element.connectionName);
            // Trigger background prefetch for this connection to warm up cache
            if (element.connectionName && element.dbName) {
                this.triggerDatabasePrefetch(element.connectionName, element.dbName);
            }
            // Get typeGroups - returns defaults if not cached (instant revealInSchema)
            if (element.connectionName && element.dbName) {
                const cacheDatabaseName = databaseKind === 'netezza'
                    ? formatNetezzaCatalogIdentifier(element.dbName)
                    : element.dbName;
                const cachedTypes = this.metadataCache.getTypeGroups(element.connectionName, cacheDatabaseName);
                if (cachedTypes && cachedTypes.length > 0) {
                    // If using defaults (not real cached data), trigger background refresh
                    if (!this.metadataCache.hasCachedTypeGroups(element.connectionName, cacheDatabaseName)) {
                        this.triggerTypeGroupsRefresh(element.connectionName, element.dbName);
                    }
                    return cachedTypes.map(
                        (t: string) =>
                            new SchemaItem(
                                t,
                                vscode.TreeItemCollapsibleState.Collapsed,
                                getTypeGroupContextValue(t, databaseKind),
                                element.dbName,
                                t,
                                undefined,
                                undefined,
                                getTypeGroupInlineDescription(t, databaseKind),
                                element.connectionName,
                            ),
                    );
                }
            }

            // Fallback: query database (should rarely happen with defaults)
            try {
                const requiredDatabaseKind = this.requireConnectionDatabaseKind(
                    element.connectionName,
                    'load schema object groups',
                );
                const metadataProvider = this.getMetadataProvider(element.connectionName!);
                const query = metadataProvider.buildTypeGroupsQuery(
                    databaseKind === 'netezza'
                        ? formatNetezzaCatalogIdentifier(element.dbName!)
                        : element.dbName!,
                );
                const result = await runQueryWithTimeout(
                    this.context,
                    query,
                    this.connectionManager,
                    element.connectionName,
                    SCHEMA_QUERY_TIMEOUT,
                );
                const types = result ? queryResultToRows<{ OBJTYPE: string }>(result) : [];

                // Cache the type groups
                if (element.connectionName && element.dbName) {
                    const typeList = types.map((t: { OBJTYPE: string }) => t.OBJTYPE);
                    this.metadataCache.setTypeGroups(
                        element.connectionName,
                        databaseKind === 'netezza'
                            ? formatNetezzaCatalogIdentifier(element.dbName)
                            : element.dbName,
                        typeList,
                    );
                }

                return types.map(
                    (t: { OBJTYPE: string }) =>
                        new SchemaItem(
                            t.OBJTYPE,
                            vscode.TreeItemCollapsibleState.Collapsed,
                            getTypeGroupContextValue(t.OBJTYPE, requiredDatabaseKind),
                            element.dbName,
                            t.OBJTYPE,
                            undefined,
                            undefined,
                            getTypeGroupInlineDescription(t.OBJTYPE, requiredDatabaseKind),
                            element.connectionName,
                        ),
                );
            } catch (e: unknown) {
                const errorMsg = e instanceof Error ? e.message : String(e);
                if (e instanceof SchemaQueryTimeoutError) {
                    vscode.window.showWarningMessage(`Schema load timeout: ${errorMsg}`);
                } else {
                    vscode.window.showErrorMessage('Failed to load object types: ' + errorMsg);
                }
                if (element.connectionName) {
                    this.setConnectionError(element.connectionName, errorMsg);
                }
                return [this.createErrorItem(element.connectionName, errorMsg, 'database')];
            }
        } else if (element.contextValue.startsWith('typeGroup')) {
            // Children: Objects of specific type
            const databaseKind = this.getConnectionDatabaseKind(element.connectionName);
            const connectionName = element.connectionName;
            const dbName = element.dbName;
            const objType = element.objType;
            const cacheDbName = databaseKind === 'netezza' && dbName
                ? formatNetezzaCatalogIdentifier(dbName)
                : dbName;

            const cachedQuickFilterChildren = this.getCachedQuickFilterChildren(element);
            if (cachedQuickFilterChildren !== undefined) {
                return cachedQuickFilterChildren;
            }

            if (connectionName && dbName && objType) {
                if (objType === 'PROCEDURE') {
                    const cachedProcedures = this.metadataCache.getProceduresForDatabase(
                        connectionName,
                        cacheDbName!,
                    );
                    if (cachedProcedures !== undefined) {
                        return this.cacheTypeGroupChildren(
                            element,
                            this.mapCachedProceduresToSchemaItems(
                                cachedProcedures,
                                dbName,
                                connectionName,
                                databaseKind,
                            ),
                            cachedProcedures,
                        );
                    }
                    if (this.metadataCache.isProcedureCatalogLoaded(connectionName, cacheDbName!)) {
                        return this.cacheTypeGroupChildren(element, []);
                    }
                } else if (isTableCacheObjectType(objType)) {
                    const cachedObjectsByType = this.metadataCache.getObjectsByType(
                        connectionName,
                        cacheDbName!,
                        objType,
                    );
                    if (cachedObjectsByType !== undefined) {
                        if (cachedObjectsByType.length === 0) {
                            if (
                                this.metadataCache.areObjectsCatalogLoadedForDatabase(
                                    connectionName,
                                    cacheDbName!,
                                    objType,
                                )
                            ) {
                                return this.cacheTypeGroupChildren(element, [], cachedObjectsByType);
                            }
                        } else {
                            return this.cacheTypeGroupChildren(
                                element,
                                this.mapCachedTableObjectsToSchemaItems(
                                    cachedObjectsByType,
                                    dbName,
                                    objType,
                                    connectionName,
                                    databaseKind,
                                ),
                                cachedObjectsByType,
                            );
                        }
                    }
                }
            }

            try {
                const requiredDatabaseKind = this.requireConnectionDatabaseKind(
                    element.connectionName,
                    'load schema objects',
                );
                if (
                    connectionName
                    && supportsLegacyMetadataPrefetch(requiredDatabaseKind)
                    && !allowsLiveMetadataFetchForSource('schema-tree')
                ) {
                    return [this.createMetadataCachePlaceholder(element)];
                }
                const query = this.getMetadataProvider(element.connectionName!).buildObjectTypeQuery(
                    databaseKind === 'netezza'
                        ? formatNetezzaCatalogIdentifier(element.dbName!)
                        : element.dbName!,
                    element.objType!,
                );
                const result = await runQueryWithTimeout(
                    this.context,
                    query,
                    this.connectionManager,
                    element.connectionName,
                    SCHEMA_QUERY_TIMEOUT,
                );
                const objects = result
                    ? queryResultToRows<Record<string, unknown> & {
                          OBJNAME: string;
                          TABLENAME?: string;
                          SCHEMA?: string;
                          OBJID?: number;
                          DESCRIPTION?: string;
                          detail?: string;
                          OWNER?: string;
                          label?: string | { label: string };
                          RELTUPLES?: unknown;
                    }>(result)
                    : [];

                // Write-back to cache to warm it up
                if (connectionName && dbName && objType === 'PROCEDURE') {
                    this.writeBackProceduresToCache(connectionName, cacheDbName!, objects);
                    this.metadataCache.markProcedureCatalogLoaded(connectionName, cacheDbName!);
                } else if (connectionName && dbName && objType && isTableCacheObjectType(objType)) {
                    const objectsBySchema = new Map<string, { tables: TableMetadata[] }>();

                    for (const obj of objects) {
                        const schemaKey = obj.SCHEMA ? `${element.dbName}.${obj.SCHEMA}` : `${element.dbName}..`;
                        if (!objectsBySchema.has(schemaKey)) {
                            objectsBySchema.set(schemaKey, { tables: [] });
                        }
                        const entry = objectsBySchema.get(schemaKey)!;
                        const rowCount = normalizeEstimatedRowCount(obj.RELTUPLES);

                        entry.tables.push({
                            OBJNAME: obj.OBJNAME,
                            OBJID: obj.OBJID,
                            SCHEMA: obj.SCHEMA,
                            OWNER: obj.OWNER,
                            DESCRIPTION: obj.DESCRIPTION,
                            label: obj.OBJNAME,
                            kind:
                                objType === 'VIEW'
                                || objType === 'MATERIALIZED VIEW'
                                || objType === 'SYSTEM VIEW'
                                    ? vscode.CompletionItemKind.Interface
                                    : vscode.CompletionItemKind.Class,
                            objType,
                            detail: obj.SCHEMA ? `${objType} (${obj.SCHEMA})` : objType,
                            sortText: obj.OBJNAME,
                            tableDefinition: clickHouseTableDefinitionFromRow(obj),
                            ...(rowCount !== undefined ? { rowCount } : {}),
                        });
                    }

                    // Save to cache for autocomplete
                    for (const [, entry] of objectsBySchema) {
                        const schemaName = entry.tables[0]?.SCHEMA as string | undefined;
                        const dbName = element.dbName;
                        const connectionName = element.connectionName;
                        if (!dbName || !connectionName) {
                            continue;
                        }
                        const cacheDatabaseName = databaseKind === 'netezza'
                            ? formatNetezzaCatalogIdentifier(dbName)
                            : dbName;
                        refreshTableLikeTypeForSchema(
                            this.metadataCache,
                            connectionName,
                            cacheDatabaseName,
                            schemaName,
                            objType,
                            entry.tables,
                            (mergedTables) =>
                                buildSchemaTableIdMap(
                                    dbName,
                                    schemaName,
                                    mergedTables,
                                ),
                        );
                        this.metadataCache.markObjectsCatalogLoaded(
                            connectionName,
                            databaseKind === 'netezza'
                                ? buildNetezzaDbSchemaCacheKey(cacheDatabaseName, schemaName)
                                : buildSchemaCacheKey(cacheDatabaseName, schemaName),
                            objType,
                        );
                    }
                }

                let finalObjects = objects;
                if (this._filterRegex) {
                    finalObjects = objects.filter((obj) =>
                        this.tableMatchesFilter(
                            element.connectionName,
                            element.dbName,
                            obj.SCHEMA,
                            obj.OBJNAME,
                            normalizeCompletionDescription(obj.DESCRIPTION) || obj.detail,
                        ),
                    );
                }

                const children = finalObjects.map(
                    (obj: {
                        OBJNAME: string;
                        TABLENAME?: string;
                        SCHEMA?: string;
                        OBJID?: number;
                        DESCRIPTION?: string;
                        detail?: string;
                        OWNER?: string;
                        label?: string | { label: string };
                        rowCount?: number;
                        RELTUPLES?: unknown;
                    }) => {
                        const expandableTypes = [
                            'TABLE',
                            'GLOBAL TEMP TABLE',
                            'VIEW',
                            'MATERIALIZED VIEW',
                            'MATERIALIZED QUERY TABLE',
                            'FOREIGN TABLE',
                            'NICKNAME',
                            'ALIAS',
                            'SYNONYM',
                            'EXTERNAL TABLE',
                            'DYNAMIC TABLE',
                            'SYSTEM VIEW',
                            'SYSTEM TABLE',
                        ];
                        const isExpandable = expandableTypes.includes(element.objType || '');
                        const rawObjectName =
                            obj.OBJNAME ||
                            obj.TABLENAME ||
                            (typeof obj.label === 'string' ? obj.label : obj.label?.label || '');
                        const item = new SchemaItem(
                            rawObjectName,
                            isExpandable
                                ? vscode.TreeItemCollapsibleState.Collapsed
                                : vscode.TreeItemCollapsibleState.None,
                            getSchemaObjectContextValue(element.objType, requiredDatabaseKind),
                            element.dbName,
                            element.objType,
                            obj.SCHEMA,
                            obj.OBJID,
                            normalizeCompletionDescription(obj.DESCRIPTION) || obj.detail,
                            element.connectionName,
                            undefined, // parentName
                            undefined, // customIconPath
                            undefined, // isPk
                            undefined, // isFk
                            obj.OWNER, // owner
                            rawObjectName,
                        );
                        item.applyRowCount(
                            normalizeEstimatedRowCount(obj.rowCount ?? obj.RELTUPLES),
                        );
                        return item;
                    },
                );
                return this.cacheTypeGroupChildren(element, children);
            } catch (e: unknown) {
                const errorMsg = e instanceof Error ? e.message : String(e);
                if (e instanceof SchemaQueryTimeoutError) {
                    vscode.window.showWarningMessage(`Schema load timeout: ${errorMsg}`);
                } else {
                    vscode.window.showErrorMessage('Failed to load objects: ' + errorMsg);
                }
                if (element.connectionName) {
                    this.setConnectionError(element.connectionName, errorMsg);
                }
                return [this.createErrorItem(element.connectionName, errorMsg, 'typeGroup')];
            }
        } else if (element.contextValue === 'netezzaRelationshipGroup') {
            return this.getRelationshipGroupChildren(element);
        } else if (element.contextValue.startsWith('tableDetailGroup:')) {
            return this.getTableDetailGroupChildren(element);
        } else if (element.contextValue.startsWith('netezza:')) {
            // Children: Columns
            const tableName = element.rawLabel || element.label;
            const schemaName = element.schema;
            const dbName = element.dbName;

            // Try cache first (works even without objId)
            if (element.connectionName && dbName) {
                const columnKey = this.buildSchemaColumnCacheKey(
                    element.connectionName,
                    dbName,
                    schemaName,
                    tableName as string,
                );
                await this.metadataCache.ensureColumnsLoadedForTableKey(element.connectionName, columnKey);
                const cachedCols = this.metadataCache.getColumns(element.connectionName, columnKey);

                // Check if cache has isPk — if not, refetch for PK/FK tree badges
                if (hasTreeReadyColumnCache(cachedCols)) {
                    const visibleColumns = this.filterVisibleColumns(
                        tableName as string,
                        element.objectDescription,
                        cachedCols,
                    );
                    return [
                        ...this.createSchemaColumnItems(element, visibleColumns),
                        ...this.createTableChildGroupItems(element),
                    ];
                }
                // If cache is stale (no isPk), fall through to refetch
            }

            // If no cached columns, try to query (need connection)
            if (!element.connectionName || !dbName) {
                return [];
            }

            try {
                const databaseKind = this.requireConnectionDatabaseKind(element.connectionName, 'load column metadata');

                let effectiveDbName = dbName;
                let effectiveSchemaName = schemaName || '';
                let effectiveTableName = tableName as string;
                if (element.objType === 'SYNONYM') {
                    const synonymTarget = await this.resolveNetezzaSynonymTarget(
                        element.connectionName!,
                        dbName,
                        schemaName || undefined,
                        tableName as string
                    );
                    if (synonymTarget) {
                        effectiveDbName = synonymTarget.database;
                        effectiveSchemaName = synonymTarget.schema || '';
                        effectiveTableName = synonymTarget.table;
                    }
                }

                const queryDatabaseName = databaseKind === 'netezza'
                    ? formatNetezzaCatalogIdentifier(effectiveDbName)
                    : effectiveDbName;
                const querySchemaName = databaseKind === 'netezza' && effectiveSchemaName
                    ? formatNetezzaCatalogIdentifier(effectiveSchemaName)
                    : effectiveSchemaName;
                const queryTableName = databaseKind === 'netezza'
                    ? formatNetezzaCatalogIdentifier(effectiveTableName)
                    : effectiveTableName;

                const parsedColumns = await fetchTableColumnsWithFallback(
                    (columnQuery, queryKind: MetadataQueryKind = 'table-columns') =>
                        runWithMetadataQueryConcurrencyLimit(element.connectionName!, (queueWaitMs) =>
                            runQueryWithTimeout(
                                this.context,
                                columnQuery,
                                this.connectionManager,
                                element.connectionName,
                                SCHEMA_QUERY_TIMEOUT,
                                {
                                    source: 'schema-tree',
                                    kind: queryKind,
                                    connectionName: element.connectionName,
                                    database: effectiveDbName,
                                    schema: effectiveSchemaName,
                                    table: effectiveTableName,
                                    reason: 'explicit-schema-tree-expand',
                                    queueWaitMs,
                                },
                            ),
                        ),
                    queryDatabaseName,
                    querySchemaName,
                    queryTableName,
                    databaseKind,
                    { objectType: element.objType },
                );
                const mergedColumns = parsedColumns;

                // Cache the results under the synonym's own key
                const columnKey = this.buildSchemaColumnCacheKey(
                    element.connectionName,
                    dbName,
                    schemaName,
                    tableName as string,
                );
                const cacheItems = mergedColumns.map((col) =>
                    normalizeColumnCacheEntry({
                        ATTNAME: col.attname,
                        FORMAT_TYPE: col.formatType,
                        label: col.attname,
                        kind: 5,
                        detail: col.formatType,
                        documentation: col.description,
                        isPk: col.isPk,
                        isFk: col.isFk,
                        isDistributionKey: col.isDistributionKey,
                        isNotNull: col.isNotNull,
                        colDefault: col.colDefault,
                    }),
                );
                this.metadataCache.setColumns(element.connectionName, columnKey, cacheItems);

                const visibleParsedColumns = mergedColumns.filter((col) =>
                    columnVisibleInSchemaFilter({
                        regex: this._filterRegex,
                        tableName: tableName as string,
                        tableDescription: element.objectDescription,
                        column: {
                            ATTNAME: col.attname,
                            label: col.attname,
                            documentation: col.description,
                            FORMAT_TYPE: col.formatType,
                            detail: col.formatType,
                        },
                    }),
                );

                return [...visibleParsedColumns.map((col) => {
                    const item = new SchemaItem(
                        col.attname,
                        vscode.TreeItemCollapsibleState.None,
                        'column',
                        element.dbName,
                        element.objType,
                        element.schema,
                        undefined,
                        col.description,
                        element.connectionName,
                        tableName as string, // Parent (Table) Name
                        undefined,
                        col.isPk,
                        col.isFk,
                        undefined,
                        undefined,
                        col.formatType,
                        col.isDistributionKey,
                        undefined,
                        undefined,
                        undefined,
                        element.objId,
                    );
                    // Mark as schema source to differentiate from favorites columns
                    item.sourceContext = 'schema';
                    item.id = `${item.id}|schema`;
                    return item;
                }), ...this.createTableChildGroupItems(element)];
            } catch (e: unknown) {
                const errorMsg = e instanceof Error ? e.message : String(e);
                if (e instanceof SchemaQueryTimeoutError) {
                    vscode.window.showWarningMessage(`Schema load timeout: ${errorMsg}`);
                } else {
                    vscode.window.showErrorMessage('Failed to load columns: ' + errorMsg);
                }
                if (element.connectionName) {
                    this.setConnectionError(element.connectionName, errorMsg);
                }
                return [
                    this.createErrorItem(element.connectionName, errorMsg, 'netezza'),
                    ...this.createTableChildGroupItems(element),
                ];
            }
        }

        return [];
    }

    /**
     * Cache-only mode: an authoritative empty scope or a not-yet-warmed scope
     * must not issue a blocking catalog query. The background snapshot started
     * by the database node will populate the cache.
     */
    private createMetadataCachePlaceholder(element: SchemaItem): SchemaItem {
        const item = new SchemaItem(
            'Metadata not cached',
            vscode.TreeItemCollapsibleState.None,
            'metadataPlaceholder',
            element.dbName,
            element.objType,
            undefined,
            undefined,
            'Refresh database metadata to load this object group',
            element.connectionName,
        );
        item.iconPath = new vscode.ThemeIcon('database');
        item.command = {
            command: 'netezza.refreshSchemaSelection',
            title: 'Refresh Database Metadata',
            arguments: [
                new SchemaItem(
                    element.dbName ?? 'database',
                    vscode.TreeItemCollapsibleState.None,
                    'database',
                    element.dbName,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    element.connectionName,
                ),
            ],
        };
        return item;
    }

    /**
     * Create an error item to display in the tree
     */
    private createErrorItem(
        connectionName: string | undefined,
        errorMessage: string,
        parentContext?: string,
    ): SchemaItem {
        const item = new SchemaItem(
            `Error: ${errorMessage}`,
            vscode.TreeItemCollapsibleState.None,
            'schemaError',
            parentContext === 'database' ? undefined : parentContext === 'typeGroup' ? undefined : undefined,
            undefined,
            undefined,
            undefined,
            errorMessage,
            connectionName,
        );
        item.iconPath = new vscode.ThemeIcon('error', new vscode.ThemeColor('errorForeground'));
        return item;
    }
}

export class SchemaItem extends vscode.TreeItem {
    /**
     * Source context for the item - used to differentiate between Favorites and regular schema items
     * to prevent duplicate ID errors when the same table is expanded in both views.
     */
    public sourceContext?: string;
    /** Optimizer row-count estimate from `_V_TABLE.RELTUPLES`, when available. */
    public rowCount?: number;
    public readonly rawLabel: string;
    public readonly objectDescription?: string;
    /** Tooltip and description as built by the constructor, before a user note is applied. */
    private noteFreePresentation?: { tooltip: SchemaItem['tooltip']; description: SchemaItem['description'] };

    constructor(
        public readonly label: string,
        public readonly collapsibleState: vscode.TreeItemCollapsibleState,
        public readonly contextValue: string,
        public readonly dbName?: string,
        public readonly objType?: string,
        public readonly schema?: string,
        public readonly objId?: number,
        objectDescription?: unknown,
        public readonly connectionName?: string,
        public readonly parentName?: string, // Add parent (Table) name for stable ID
        customIconPath?: vscode.Uri,
        public readonly isPk?: boolean,
        public readonly isFk?: boolean,
        public readonly owner?: string,
        rawLabel?: string,
        public readonly dataType?: string,
        public readonly isDistributionKey?: boolean,
        public cteColumns?: string[],
        public readonly relationshipDirection?: ForeignKeyRelationshipDirection,
        public readonly foreignKeyReference?: DatabaseForeignKeyColumnReference,
        public readonly parentObjId?: number,
    ) {
        super(label, collapsibleState);
        this.rawLabel = rawLabel ?? label;
        this.objectDescription = normalizeCompletionDescription(objectDescription);

        // Build tooltip with Description if available
        let tooltipText = this.label;
        if (connectionName) {
            tooltipText += `\n[Server: ${connectionName}]`;
        }
        if (contextValue === 'column' && dataType) {
            tooltipText += `\nType: ${dataType}`;
        }
        if (schema && contextValue.startsWith('netezza:')) {
            tooltipText += `\nSchema: ${schema}`;
        }
        if (owner && contextValue.startsWith('netezza:')) {
            tooltipText += `\nOwner: ${owner}`;
        }

        if (this.isPk) tooltipText += `\n🔑 Primary Key`;
        if (this.isFk) tooltipText += `\n🔗 Foreign Key`;
        if (this.isDistributionKey) tooltipText += `\n📊 Distribution Key`;
        if (this.objectDescription) {
            tooltipText += `\n\n${this.objectDescription}`;
        }

        this.tooltip = tooltipText;

        this.description = buildInlineTreeDescription(contextValue, schema, this.objectDescription, dataType);

        if (contextValue === 'serverInstance') {
            this.resourceUri = getConnectionAccentResourceUri(connectionName || this.rawLabel);
        }

        // Generate a stable ID for the tree item to support reveal()
        // Format: connection|context|database|schema|objType|parentName|label|objId
        // Include sourceContext if available to differentiate Favorites from regular schema items
        const parts = [
            connectionName || 'global',
            contextValue,
            dbName || '',
            schema || '',
            objType || '',
            parentName || '',
            this.rawLabel,
            objId ? objId.toString() : '',
        ];
        // Note: sourceContext is appended after construction for Favorites items
        this.id = parts.join('|');

        if (customIconPath) {
            this.iconPath = customIconPath;
        } else if (contextValue === 'serverInstance') {
            this.iconPath = new vscode.ThemeIcon('server');
        } else if (contextValue === 'database') {
            this.iconPath = new vscode.ThemeIcon('database');
        } else if (contextValue.startsWith('typeGroup')) {
            this.iconPath = new vscode.ThemeIcon('folder');
        } else if (contextValue === 'favoritesRoot') {
            this.iconPath = new vscode.ThemeIcon('star-full', new vscode.ThemeColor('charts.yellow'));
        } else if (contextValue === 'cteRoot') {
            this.iconPath = new vscode.ThemeIcon('symbol-namespace');
        } else if (contextValue === 'cteObject') {
            this.iconPath = objType === 'TEMP TABLE' ? new vscode.ThemeIcon('table') : new vscode.ThemeIcon('symbol-struct');
        } else if (contextValue === 'cteColumn') {
            this.iconPath = new vscode.ThemeIcon('symbol-field');
        } else if (contextValue === 'emptyCtes') {
            this.iconPath = new vscode.ThemeIcon('info');
        } else if (contextValue.startsWith('netezza:') || contextValue.startsWith('favoritesObject:')) {
            this.iconPath = this.getIconForType(objType);
        } else if (contextValue === 'column') {
            this.iconPath = this.isPk
                ? new vscode.ThemeIcon('key', new vscode.ThemeColor('charts.yellow'))
                : this.isDistributionKey
                  ? new vscode.ThemeIcon('symbol-structure', new vscode.ThemeColor('charts.green'))
                  : this.isFk
                    ? new vscode.ThemeIcon('link', new vscode.ThemeColor('charts.blue'))
                    : new vscode.ThemeIcon('symbol-field');
        }

        // Add command for insert to editor
        const insertableContexts = [
            'netezza:TABLE',
            'netezza:GLOBAL TEMP TABLE',
            'netezza:VIEW',
            'netezza:NICKNAME',
            'netezza:ALIAS',
            'netezza:SYNONYM',
            'netezza:EXTERNAL TABLE',
            'netezza:SYSTEM TABLE',
            'netezza:SYSTEM VIEW',
            'netezza:PROCEDURE',
            'netezza:FUNCTION',
            'column',
            'favoritesObject:TABLE',
            'favoritesObject:VIEW',
            'favoritesObject:NICKNAME',
            'favoritesObject:ALIAS',
            'favoritesObject:SYNONYM',
            'favoritesObject:EXTERNAL TABLE',
            'favoritesObject:PROCEDURE',
            'favoritesObject:FUNCTION',
            'cteObject',
            'cteColumn',
        ];
        if (insertableContexts.includes(contextValue)) {
            this.command = {
                command: 'netezza.insertToEditor',
                title: 'Insert to Editor',
                arguments: [this, { fromTreeClick: true }],
            };
        }
    }

    /**
     * Show the optimizer's estimated row count on table-like items. The value
     * comes from `_V_TABLE.RELTUPLES`, so it is explicitly marked with `~` and
     * never replaced with an exact `COUNT(*)`.
     */
    applyRowCount(rowCount: number | undefined): void {
        if (rowCount === undefined || !Number.isFinite(rowCount) || rowCount < 0) {
            return;
        }
        this.rowCount = rowCount;
        const formatted = formatEstimatedRowCount(rowCount);
        this.description = typeof this.description === 'string' && this.description
            ? `${this.description} · ${formatted}`
            : formatted;
        const tooltipText = this.tooltip instanceof vscode.MarkdownString
            ? this.tooltip.value
            : typeof this.tooltip === 'string'
                ? this.tooltip
                : this.label;
        this.tooltip = `${tooltipText}\n\nEstimated rows: ${formatted} (reltuples)`;
    }

    /** Shows a local user note at the top of the tooltip and marks the node with 📝. */
    applyObjectNote(note: string | undefined): void {
        this.noteFreePresentation ??= { tooltip: this.tooltip, description: this.description };
        const { tooltip, description } = this.noteFreePresentation;
        if (!note) {
            this.tooltip = tooltip;
            this.description = description;
            return;
        }
        if (tooltip instanceof vscode.MarkdownString) {
            const escapedNote = note.replace(/[\\`*_{}[\]()#+\-.!|<>]/g, '\\$&');
            this.tooltip = new vscode.MarkdownString(`📝 ${escapedNote}\n\n${tooltip.value}`);
        } else {
            this.tooltip = `📝 ${note}\n\n${tooltip ?? this.label}`;
        }
        this.description = typeof description === 'string' && description ? `📝 ${description}` : '📝';
    }

    private getIconForType(type?: string): vscode.ThemeIcon {
        switch (type) {
            case 'TABLE':
            case 'GLOBAL TEMP TABLE':
                return new vscode.ThemeIcon('table');
            case 'VIEW':
                return new vscode.ThemeIcon('eye');
            case 'MATERIALIZED VIEW':
                return new vscode.ThemeIcon('eye');
            case 'FOREIGN TABLE':
                return new vscode.ThemeIcon('server-environment');
            case 'TRIGGER':
                return new vscode.ThemeIcon('zap');
            case 'INDEX':
                return new vscode.ThemeIcon('list-tree');
            case 'MATERIALIZED QUERY TABLE':
                return new vscode.ThemeIcon('eye');
            case 'SEQUENCE':
                return new vscode.ThemeIcon('symbol-numeric');
            case 'TABLESPACE':
                return new vscode.ThemeIcon('database');
            case 'NICKNAME':
                return new vscode.ThemeIcon('references');
            case 'ALIAS':
                return new vscode.ThemeIcon('symbol-namespace');
            case 'SYNONYM':
                return new vscode.ThemeIcon('references');
            case 'PROCEDURE':
                return new vscode.ThemeIcon('gear');
            case 'FUNCTION':
                return new vscode.ThemeIcon('symbol-function');
            case 'FLUID':
                return new vscode.ThemeIcon('symbol-function');
            case 'AGGREGATE':
                return new vscode.ThemeIcon('symbol-operator');
            case 'EXTERNAL TABLE':
                return new vscode.ThemeIcon('server');
            case 'SERVER':
                return new vscode.ThemeIcon('server');
            case 'WRAPPER':
                return new vscode.ThemeIcon('package');
            case 'SERVER OPTION':
            case 'WRAPPER OPTION':
                return new vscode.ThemeIcon('gear');
            case 'USER MAPPING':
                return new vscode.ThemeIcon('account');
            case 'PASSTHRU AUTH':
                return new vscode.ThemeIcon('shield');
            default:
                return new vscode.ThemeIcon('file');
        }
    }
}

async function attachFilesToFileConnection(
    connectionManager: ConnectionManager,
    connectionName: string,
    filePaths: readonly string[],
): Promise<void> {
    const current = await connectionManager.getConnection(connectionName);
    if (!current) {
        return;
    }
    const merged = Array.from(
        new Set([...getFilePaths(current), ...filePaths.map(normalizeFilePath)]),
    );
    const { details, editableCleared } = buildFileConnectionDetails(connectionName, merged, current);
    await saveFileConnectionDetails(connectionManager, details);
    // saveFileConnectionDetails reconnects the File SQL session and clears
    // its metadata cache. ConnectionManager emits its profile-change event
    // while saving, before that reconnect has completed, so the schema tree
    // may otherwise refill the cache from the old session and keep hiding
    // objects from the newly attached file (notably Access table views).
    await vscode.commands.executeCommand('netezza.refreshSchema', connectionName);
    const addedCount = merged.length - getFilePaths(current).length;
    const message = editableCleared
        ? `Added ${addedCount} file(s) to '${connectionName}'. The connection is now a read-only multi-file workspace; the editable copy was disabled.`
        : `Added ${addedCount} file(s) to '${connectionName}'.`;
    await vscode.window.showInformationMessage(message);
}
