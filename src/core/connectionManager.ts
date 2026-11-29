import * as path from 'path';
import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import {
    DatabaseCapabilities,
    DatabaseKind,
    NamedConnectionDetails,
    NzConnection,
    type ConnectionDetails as SharedConnectionDetails
} from '../types';
import {
    createConnectedDatabaseConnectionFromDetails,
    getDatabaseCapabilities,
    resolveConnectionDatabaseKind
} from './connectionFactory';
import { isBusyConnectionError, probeConnectionLiveness } from './connectionProbe';
import {
    databaseTunnelSecretChangeMessage,
    describeDatabaseTunnelSecret,
    isDatabaseTunnelRelayChanged,
    normalizeDatabaseTunnelConfig,
    sameDatabaseTunnelConfig,
    type DatabaseTunnelRuntime,
} from './databaseTunnel';
import {
    compatibilitySecretKeys,
    compatibilityStateKeys,
    deleteSecretValues,
    getMementoValue,
    getSecretValue,
    storeSecretValue,
    updateMementoValue
} from '../compatibility/state';
import { normalizeConnectionAccentColor } from '../utils/connectionAccent';
import { tryNormalizeDatabaseKind } from '../contracts/database';
import { formatIdentifierForSql } from '../utils/identifierUtils';
import { logWithFallback } from '../utils/logger';
import { normalizeUriKey } from './uriUtils';
import type { ConnectionManagerMetadataCache } from './connectionManagerPorts';

export type ConnectionDetails = NamedConnectionDetails;

/** Workspace-scoped state used to restore an explicit connection context for saved SQL files. */
export const DOCUMENT_CONNECTION_CONTEXTS_STATE_KEY = 'justybase.documentConnectionContexts.v1';
const DOCUMENT_CONNECTION_CONTEXTS_STATE_VERSION = 1;

interface PersistedDocumentConnectionContext {
    connectionName: string;
    databaseOverride?: string;
}

interface PersistedDocumentConnectionContextsState {
    version: number;
    documents: Record<string, PersistedDocumentConnectionContext>;
}

/**
 * Reusing a cached Netezza tab socket after at least this much idle time runs a
 * cheap `SELECT CURRENT_SID` liveness probe first. An actively used tab never
 * probes, while a tab that sat idle past the server/network idle limit is
 * checked before the user's SQL is sent.
 *
 * The stale-session symptom is specific to the Netezza driver, which has no
 * socket keepalive and reports the server's empty ErrorResponse as a database
 * error. Other dialects keep their own recovery behaviour.
 */
const PERSISTENT_CONNECTION_IDLE_VALIDATION_MS = 60_000;
const PERSISTENT_CONNECTION_PROBE_TIMEOUT_SECONDS = 5;

/**
 * Only persisted files get a durable tab context. Untitled documents and
 * notebook cells are intentionally ephemeral, just like SQL Console tabs.
 */
export function isPersistableDocumentUri(documentUri: string): boolean {
    try {
        const scheme = vscode.Uri.parse(documentUri).scheme.toLowerCase();
        return scheme === 'file' || scheme === 'vscode-remote';
    } catch {
        return false;
    }
}

const LEGACY_DB2_OPTION_KEYS = new Set([
    'clientCodepage',
    'security',
    'sslServerCertificate'
]);

const LEGACY_SQLITE_OPTION_KEYS = new Set([
    'mode'
]);

/** Data-file extensions handled by the File SQL dialect (DuckDB). */
const FILE_SQL_EXTENSION_PATTERN = /\.(xlsx|xlsb|csv|tsv|parquet|avro)$/i;

function isLikelyFileSqlDatabaseName(database: string | undefined): boolean {
    return Boolean(database && FILE_SQL_EXTENSION_PATTERN.test(database.trim()));
}

const LEGACY_MSSQL_OPTION_KEYS = new Set([
    'domain',
    'encrypt',
    'trustServerCertificate',
    'requestTimeout'
]);

const LEGACY_ORACLE_OPTION_KEYS = new Set([
    'connectString',
    'configDir'
]);

const LEGACY_POSTGRESQL_OPTION_KEYS = new Set([
    'searchPath',
    'sslMode',
    'statementTimeout'
]);

const LEGACY_PORT_KIND_MAP = new Map<number, DatabaseKind>([
    [5480, 'netezza'],
    [50000, 'db2'],
    [1433, 'mssql'],
    [1521, 'oracle'],
    [5432, 'postgresql'],
    [5433, 'vertica'],
    [3306, 'mysql']
]);

const LOCAL_FILE_DIALECT_KINDS = new Set<DatabaseKind>(['sqlite', 'duckdb', 'file', 'access']);

function isLocalFileDialect(kind: DatabaseKind | undefined): boolean {
    return kind ? LOCAL_FILE_DIALECT_KINDS.has(kind) : false;
}

function isLikelyDuckDbDatabaseName(database: string | undefined): boolean {
    const normalizedDatabase = database?.trim();
    if (!normalizedDatabase) {
        return false;
    }

    return /\.(duckdb|ddb)$/i.test(normalizedDatabase);
}

function getDuckDbCatalogHint(details: SharedConnectionDetails): string {
    const mode = typeof details.options?.mode === 'string' ? details.options.mode.trim().toLowerCase() : undefined;
    const normalizedDatabase = details.database?.trim() ?? '';
    if (mode === 'memory' || normalizedDatabase === ':memory:') {
        return 'memory';
    }

    const parsed = path.win32.parse(normalizedDatabase);
    return parsed.name || parsed.base || normalizedDatabase || 'memory';
}

function formatCatalogTarget(database: string, kind: DatabaseKind): string {
    return database
        .split('.')
        .map(part => formatIdentifierForSql(part.trim(), kind))
        .join('.');
}

function isLikelySqliteDatabaseName(database: string | undefined): boolean {
    const normalizedDatabase = database?.trim();
    if (!normalizedDatabase) {
        return false;
    }

    if (normalizedDatabase === ':memory:') {
        return true;
    }

    return normalizedDatabase.startsWith('file:')
        || /^[a-z]:[\\/]/i.test(normalizedDatabase)
        || normalizedDatabase.includes('\\')
        || normalizedDatabase.includes('/')
        || /\.(db|db3|sqlite|sqlite3)$/i.test(normalizedDatabase);
}

function inferLegacyLoadedDatabaseKind(details: SharedConnectionDetails): DatabaseKind | undefined {
    const optionKeys = Object.keys(details.options ?? {});
    // Data files (xlsx/csv/tsv/parquet/avro) must resolve to the File SQL
    // dialect — path heuristics below would otherwise classify them as SQLite.
    if (isLikelyFileSqlDatabaseName(details.database)) {
        return 'file';
    }
    if (isLikelyDuckDbDatabaseName(details.database)) {
        return 'duckdb';
    }

    if (optionKeys.some(key => LEGACY_SQLITE_OPTION_KEYS.has(key)) || isLikelySqliteDatabaseName(details.database)) {
        return 'sqlite';
    }

    if (optionKeys.some(key => LEGACY_DB2_OPTION_KEYS.has(key))) {
        return 'db2';
    }

    if (optionKeys.some(key => LEGACY_MSSQL_OPTION_KEYS.has(key))) {
        return 'mssql';
    }

    if (optionKeys.some(key => LEGACY_ORACLE_OPTION_KEYS.has(key))) {
        return 'oracle';
    }

    if (optionKeys.some(key => LEGACY_POSTGRESQL_OPTION_KEYS.has(key))) {
        return 'postgresql';
    }

    if (typeof details.port === 'number') {
        return LEGACY_PORT_KIND_MAP.get(details.port);
    }

    return undefined;
}

function resolveStoredDatabaseKind(details: SharedConnectionDetails | undefined): DatabaseKind | undefined {
    if (!details) {
        return undefined;
    }

    // Data-file paths (xlsx/csv/tsv/parquet/avro) can never be valid SQLite
    // or DuckDB database files — correct profiles saved before the 'file'
    // dialect existed (or created against the wrong dialect) to 'file'.
    if (isLikelyFileSqlDatabaseName(details.database)) {
        const explicitKind = tryNormalizeDatabaseKind(details.dbType);
        if (explicitKind !== 'file' && explicitKind !== undefined) {
            return 'file';
        }
    }

    const explicitKind = tryNormalizeDatabaseKind(details.dbType);
    if (explicitKind && explicitKind !== 'netezza') {
        return explicitKind;
    }

    return inferLegacyLoadedDatabaseKind(details) ?? explicitKind;
}

function normalizeConnectionDetails(details: SharedConnectionDetails, inferLegacyKind = false): SharedConnectionDetails {
    const options = details.options && Object.keys(details.options).length > 0
        ? { ...details.options }
        : undefined;
    const tunnel = details.tunnel ? normalizeDatabaseTunnelConfig(details.tunnel) : undefined;
    const normalizedKind = inferLegacyKind
        ? resolveStoredDatabaseKind({ ...details, options })
        : resolveConnectionDatabaseKind(details.dbType);

    return {
        ...details,
        options,
        ...(tunnel ? { tunnel } : {}),
        // The database login belongs to the service in this mode. Dropping the
        // password here also clears one left by an earlier direct connection.
        ...(tunnel?.auth === 'service-login' ? { password: undefined } : {}),
        dbType: normalizedKind,
        accentColor: normalizeConnectionAccentColor(details.accentColor)
    };
}

function normalizeConnectionMap(
    connections: Record<string, SharedConnectionDetails>
): Record<string, ConnectionDetails> {
    const normalizedConnections: Record<string, ConnectionDetails> = {};
    for (const [name, details] of Object.entries(connections)) {
        if (!details || typeof details !== 'object') {
            logWithFallback('warn', `[ConnectionManager] Ignoring invalid connection profile '${name}'.`);
            continue;
        }

        const storedName = typeof details.name === 'string' && details.name.trim().length > 0
            ? details.name
            : name;
        try {
            const normalizedDetails = normalizeConnectionDetails({
                ...details,
                name: storedName
            }, true);
            normalizedConnections[storedName] = { ...normalizedDetails, name: storedName };
        } catch (error: unknown) {
            if (!details.tunnel) {
                logWithFallback('warn', `[ConnectionManager] Ignoring invalid connection profile '${storedName}'.`, error);
                continue;
            }

            // A malformed tunnel must not prevent the rest of the saved
            // connection store from loading. Keep the profile usable as a
            // direct connection and let the user configure the tunnel again.
            const withoutTunnel = { ...details };
            delete withoutTunnel.tunnel;
            try {
                const normalizedDetails = normalizeConnectionDetails({
                    ...withoutTunnel,
                    name: storedName
                }, true);
                normalizedConnections[storedName] = { ...normalizedDetails, name: storedName };
                logWithFallback(
                    'warn',
                    `[ConnectionManager] Ignoring malformed tunnel configuration for '${storedName}'.`,
                    error,
                );
            } catch (profileError: unknown) {
                logWithFallback('warn', `[ConnectionManager] Ignoring invalid connection profile '${storedName}'.`, profileError);
            }
        }
    }
    return normalizedConnections;
}

function createDatabaseTunnelId(): string {
    return `tunnel-${randomUUID()}`;
}

function validateConnectionDetails(
    details: SharedConnectionDetails,
    options: { requireName?: boolean } = {}
): void {
    const normalizedKind = resolveConnectionDatabaseKind(details.dbType);

    if (options.requireName && (!details.name || details.name.trim().length === 0)) {
        throw new Error('Connection name is required');
    }
    if (!details.database || details.database.trim().length === 0) {
        throw new Error('Connection database is required');
    }
    if (!isLocalFileDialect(normalizedKind) && (!details.host || details.host.trim().length === 0)) {
        throw new Error('Connection host is required');
    }
    if (!isLocalFileDialect(normalizedKind) && (!details.user || details.user.trim().length === 0)) {
        throw new Error('Connection user is required');
    }
}

function getLogicalDefaultDatabase(details: SharedConnectionDetails | undefined): string | null {
    if (!details) {
        return null;
    }

    const resolvedKind = resolveStoredDatabaseKind(details);
    if (resolvedKind === 'sqlite') {
        return 'main';
    }
    if (resolvedKind === 'access') {
        return 'default';
    }
    if (resolvedKind === 'duckdb') {
        return getDuckDbCatalogHint(details);
    }
    if (resolvedKind === 'file') {
        // File SQL opens an in-memory DuckDB whose catalog is always 'memory'.
        return 'memory';
    }

    return details.database;
}

export class ConnectionManager {
    // Cache of connection details: { [name]: details }
    private _connections: Record<string, ConnectionDetails> = {};
    private _connectionOrder: string[] = [];

    // Active connection name
    private _activeConnectionName: string | null = null;

    // Per-document connection selection: Map<documentUri, connectionName>
    private _documentConnections: Map<string, string> = new Map();

    // Map of active promises establishing persistent connections to prevent concurrent sockets to the same URI.
    // The target is part of the entry so a promise for a previous tab connection
    // can never be reused after the tab switches to another connection.
    private _documentConnectionPromises: Map<string, {
        connectionName: string;
        database: string;
        generation: number;
        promise: Promise<NzConnection>;
    }> = new Map();

    // Incremented whenever a tab connection is changed or explicitly reset.
    // In-flight connections from an older generation are never published.
    private _documentConnectionGenerations: Map<string, number> = new Map();

    // Deduplicate concurrent close requests for the same tab.
    private _documentConnectionClosePromises: Map<string, Promise<void>> = new Map();

    // Per-document persistent connections: Map<documentUri, NzConnection>
    private _documentPersistentConnections: Map<string, NzConnection> = new Map();

    // Per-document persistent connection metadata: Map<documentUri, { connectionName: string; database: string; lastSessionId?: string }>
    private _documentPersistentConnectionMeta: Map<string, { connectionName: string; database: string; lastSessionId?: string }> = new Map();

    // Last time a cached tab socket was handed out (or freshly opened).
    private _documentConnectionLastUsedAt: Map<string, number> = new Map();

    // Deduplicate concurrent idle liveness probes for the same tab.
    private _documentConnectionValidationPromises: Map<string, Promise<boolean>> = new Map();

    // Per-document keep connection open setting: Map<documentUri, boolean>
    // Default is true for new documents
    private _documentKeepConnectionOpen: Map<string, boolean> = new Map();

    // Per-document database override: Map<documentUri, databaseName>
    // When set, overrides the default database from connection details
    private _documentDatabaseOverride: Map<string, string> = new Map();

    // Workspace-scoped context restored for saved files. This deliberately
    // excludes keepConnectionOpen and all connection credentials.
    private _persistedDocumentContexts: Record<string, PersistedDocumentConnectionContext> = {};
    private _documentContextWritePromise: Promise<void> = Promise.resolve();

    // Used to avoid warning about a missing profile before Secrets API loading
    // has completed, and to avoid showing the same warning repeatedly.
    private _connectionsFullyLoaded = false;
    private _missingDocumentConnectionWarnings = new Set<string>();

    private _metadataCache?: ConnectionManagerMetadataCache;

    // Promise that resolves when connections are loaded from Secrets API
    private _loadingPromise: Promise<void>;

    // Whether initial fast-load from globalState cache has fired
    private _fastLoaded = false;

    // Event emitter for connection changes
    private _onDidChangeConnections = new vscode.EventEmitter<void>();
    readonly onDidChangeConnections = this._onDidChangeConnections.event;

    private _onDidChangeActiveConnection = new vscode.EventEmitter<string | null>();
    readonly onDidChangeActiveConnection = this._onDidChangeActiveConnection.event;

    private _onDidChangeDocumentConnection = new vscode.EventEmitter<string>();
    readonly onDidChangeDocumentConnection = this._onDidChangeDocumentConnection.event;

    private _onDidChangeDocumentDatabase = new vscode.EventEmitter<string>();
    readonly onDidChangeDocumentDatabase = this._onDidChangeDocumentDatabase.event;

    constructor(
        private context: vscode.ExtensionContext,
        private readonly databaseTunnelRuntime?: DatabaseTunnelRuntime,
    ) {
        this.restorePersistedDocumentContexts();

        // Fast-load: restore connection list from globalState cache (synchronous, <1ms)
        this._activeConnectionName = getMementoValue<string | null>(
            this.context.globalState,
            compatibilityStateKeys.activeConnection,
            null
        ) || null;
        const cached = getMementoValue<Record<string, SharedConnectionDetails>>(
            this.context.globalState,
            compatibilityStateKeys.connectionsCache
        );
        if (cached && Object.keys(cached).length > 0) {
            this._connections = normalizeConnectionMap(cached);
            this._connectionOrder = this.reconcileConnectionOrder(
                getMementoValue<unknown>(this.context.globalState, compatibilityStateKeys.connectionOrder),
            );
            this._fastLoaded = true;
            logWithFallback('debug', `[perf] ConnectionManager: fast-loaded ${Object.keys(cached).length} connection(s) from cache`);
        } else {
            logWithFallback('debug', '[perf] ConnectionManager: no cache found, waiting for Secrets API');
        }
        // Full load: read passwords from Secrets API (start immediately)
        this._loadingPromise = this.loadConnections().finally(() => {
            this._connectionsFullyLoaded = true;
        });
    }

    private restorePersistedDocumentContexts(): void {
        const stored = this.context.workspaceState?.get<unknown>(DOCUMENT_CONNECTION_CONTEXTS_STATE_KEY);
        if (!stored || typeof stored !== 'object') {
            return;
        }

        const state = stored as Partial<PersistedDocumentConnectionContextsState>;
        if (state.version !== DOCUMENT_CONNECTION_CONTEXTS_STATE_VERSION || !state.documents || typeof state.documents !== 'object') {
            return;
        }

        for (const [documentUri, value] of Object.entries(state.documents)) {
            if (
                !isPersistableDocumentUri(documentUri)
                || !value
                || typeof value !== 'object'
                || typeof value.connectionName !== 'string'
                || value.connectionName.trim().length === 0
            ) {
                continue;
            }

            const normalizedUri = normalizeUriKey(documentUri);
            const restored: PersistedDocumentConnectionContext = {
                connectionName: value.connectionName,
                ...(typeof value.databaseOverride === 'string' && value.databaseOverride.length > 0
                    ? { databaseOverride: value.databaseOverride }
                    : {}),
            };
            this._persistedDocumentContexts[normalizedUri] = restored;
            this._documentConnections.set(normalizedUri, restored.connectionName);
            if (restored.databaseOverride) {
                this._documentDatabaseOverride.set(normalizedUri, restored.databaseOverride);
            }
        }
    }

    private persistDocumentContext(documentUri: string): Promise<void> {
        const normalizedUri = normalizeUriKey(documentUri);
        if (!isPersistableDocumentUri(normalizedUri)) {
            return Promise.resolve();
        }

        const connectionName = this._documentConnections.get(normalizedUri);
        const databaseOverride = this._documentDatabaseOverride.get(normalizedUri);
        if (connectionName) {
            this._persistedDocumentContexts[normalizedUri] = {
                connectionName,
                ...(databaseOverride ? { databaseOverride } : {}),
            };
        } else {
            delete this._persistedDocumentContexts[normalizedUri];
        }

        const snapshot: PersistedDocumentConnectionContextsState = {
            version: DOCUMENT_CONNECTION_CONTEXTS_STATE_VERSION,
            documents: { ...this._persistedDocumentContexts },
        };
        const write = this._documentContextWritePromise.then(async () => {
            await this.context.workspaceState?.update(DOCUMENT_CONNECTION_CONTEXTS_STATE_KEY, snapshot);
        });
        this._documentContextWritePromise = write.catch(error => {
            logWithFallback('warn', '[ConnectionManager] Failed to persist document connection context:', error);
        });
        return this._documentContextWritePromise;
    }

    private warnIfMissingDocumentConnection(documentUri: string, connectionName: string): void {
        if (!this._connectionsFullyLoaded || this._connections[connectionName]) {
            return;
        }

        const normalizedUri = normalizeUriKey(documentUri);
        if (this._missingDocumentConnectionWarnings.has(normalizedUri)) {
            return;
        }

        this._missingDocumentConnectionWarnings.add(normalizedUri);
        void vscode.window.showWarningMessage(
            `Saved connection '${connectionName}' for this SQL file is no longer available. Select a connection for this tab before running a query.`,
        );
    }

    setMetadataCache(metadataCache: ConnectionManagerMetadataCache): void {
        this._metadataCache = metadataCache;
    }

    getMetadataCache(): ConnectionManagerMetadataCache | undefined {
        return this._metadataCache;
    }

    getSchemaForConnection(connectionName: string): string | null {
        const details = this._connections[connectionName];
        return this.resolveEffectiveSchemaFromDetails(
            connectionName,
            details?.database,
            details,
        );
    }

    private async loadConnections() {
        // Active connection name already loaded in constructor from globalState

        // Load connections from secrets (may be slow — VS Code Secrets API uses OS credential store)
        const json = await getSecretValue(this.context.secrets, compatibilitySecretKeys.connections);
        if (json) {
            try {
                this._connections = normalizeConnectionMap(JSON.parse(json) as Record<string, SharedConnectionDetails>);
            } catch (e: unknown) {
                logWithFallback('error', '[ConnectionManager] Failed to parse connections:', e);
                this._connections = {};
                // Clear the corrupted secret to prevent future errors
                await deleteSecretValues(this.context.secrets, compatibilitySecretKeys.connections);
            }
        } else if (!this._fastLoaded) {
            // Migration check: check for old single connection style
            const oldJson = await this.context.secrets.get('netezza-vscode');
            if (oldJson) {
                try {
                    const oldDetails = JSON.parse(oldJson);
                    if (oldDetails && oldDetails.host) {
                        const name = `Default (${oldDetails.host})`;
                        const normalizedDetails = normalizeConnectionDetails({ ...oldDetails, name });
                        this._connections = {
                            [name]: { ...normalizedDetails, name }
                        };
                        this._activeConnectionName = name;
                        await this.saveConnectionsToStorage();
                    }
                } catch (migrationErr: unknown) {
                    logWithFallback('warn', '[ConnectionManager] Failed parsing legacy connection.', migrationErr);
                }
            }
        }
        this._connectionOrder = this.reconcileConnectionOrder(
            getMementoValue<unknown>(this.context.globalState, compatibilityStateKeys.connectionOrder),
        );
        // Update globalState cache for next fast-load
        await this._updateConnectionsCache();
        await updateMementoValue(this.context.globalState, compatibilityStateKeys.connectionOrder, this._connectionOrder);
        this._connectionsFullyLoaded = true;
        this._onDidChangeConnections.fire();
    }

    private async ensureLoaded() {
        await this._loadingPromise;
    }

    /**
     * Whether connection list was instantly restored from globalState cache.
     */
    isFastLoaded(): boolean {
        return this._fastLoaded;
    }

    /**
     * Wait for full load from Secrets API (credentials).
     */
    async ensureFullyLoaded(): Promise<void> {
        await this._loadingPromise;
    }

    private async saveConnectionsToStorage() {
        this._connectionOrder = this.reconcileConnectionOrder(this._connectionOrder);
        await storeSecretValue(this.context.secrets, compatibilitySecretKeys.connections, JSON.stringify(this._connections));
        await this._updateConnectionsCache();
        await updateMementoValue(this.context.globalState, compatibilityStateKeys.connectionOrder, this._connectionOrder);
        await updateMementoValue(
            this.context.globalState,
            compatibilityStateKeys.activeConnection,
            this._activeConnectionName ?? undefined
        );
    }

    /**
     * Persist connection metadata (without passwords) to globalState for fast startup.
     */
    private async _updateConnectionsCache() {
        const cache: Record<string, ConnectionDetails> = {};
        for (const [name, details] of Object.entries(this._connections)) {
            cache[name] = { ...details, password: undefined };
        }
        await updateMementoValue(this.context.globalState, compatibilityStateKeys.connectionsCache, cache);
    }

    private reconcileConnectionOrder(preferredOrder: unknown): string[] {
        const names = Object.keys(this._connections);
        const validNames = new Set(names);
        const ordered = Array.isArray(preferredOrder)
            ? preferredOrder.filter((name): name is string => typeof name === 'string' && validNames.has(name))
            : [];
        const seen = new Set(ordered);
        return [...new Set(ordered), ...names.filter(name => !seen.has(name))];
    }

    private hasTunnelReference(tunnelId: string): boolean {
        return Object.values(this._connections).some(connection => connection.tunnel?.id === tunnelId);
    }

    async saveConnection(
        details: SharedConnectionDetails,
        tunnelToken?: string,
        clearTunnelToken = false,
        originalName?: string,
    ) {
        await this.ensureLoaded();
        const normalizedDetails = normalizeConnectionDetails(details);
        validateConnectionDetails(normalizedDetails, { requireName: true });
        const storedName = normalizedDetails.name as string;
        const sourceName = originalName?.trim();
        const renamedDetails = sourceName && sourceName !== storedName
            ? this._connections[sourceName]
            : undefined;
        if (sourceName && sourceName !== storedName && !renamedDetails) {
            throw new Error(`Connection '${sourceName}' no longer exists.`);
        }
        if (renamedDetails && this._connections[storedName]) {
            throw new Error(`Connection '${storedName}' already exists.`);
        }

        let storedDetails: ConnectionDetails = {
            ...normalizedDetails,
            name: storedName
        };
        const previousDetails = this._connections[storedName];
        const sourceTunnel = renamedDetails?.tunnel ?? previousDetails?.tunnel;

        // A renamed profile must own a separate token/listener. The webview
        // already creates a fresh id for this case, but enforce the invariant
        // here too for API and other non-webview callers.
        if (
            renamedDetails?.tunnel
            && storedDetails.tunnel
            && renamedDetails.tunnel.id === storedDetails.tunnel.id
        ) {
            storedDetails = {
                ...storedDetails,
                tunnel: { ...storedDetails.tunnel, id: createDatabaseTunnelId() },
            };
        }

        const relayUrlChanged = isDatabaseTunnelRelayChanged(sourceTunnel, storedDetails.tunnel);

        if (storedDetails.tunnel) {
            if (!this.databaseTunnelRuntime) {
                throw new Error('Database tunnel support is not initialized. Reload the VS Code window and try again.');
            }
            const existingToken = await this.databaseTunnelRuntime.getToken(storedDetails.tunnel.id);
            const nextToken = tunnelToken?.trim();
            const sourceToken = renamedDetails?.tunnel && !relayUrlChanged
                ? await this.databaseTunnelRuntime.getToken(renamedDetails.tunnel.id)
                : undefined;
            if (relayUrlChanged && !nextToken) {
                throw new Error(databaseTunnelSecretChangeMessage(sourceTunnel, storedDetails.tunnel));
            }
            if (nextToken) {
                await this.databaseTunnelRuntime.storeToken(storedDetails.tunnel.id, nextToken);
            } else if (clearTunnelToken || relayUrlChanged) {
                await this.databaseTunnelRuntime.deleteToken(storedDetails.tunnel.id);
            } else if (existingToken) {
                // Keep the existing token when the password-style field is blank.
            } else if (sourceToken) {
                await this.databaseTunnelRuntime.storeToken(storedDetails.tunnel.id, sourceToken);
            } else {
                throw new Error(`A ${describeDatabaseTunnelSecret(storedDetails.tunnel)} is required when a database tunnel is enabled.`);
            }
        }

        const currentOrder = this.reconcileConnectionOrder(this._connectionOrder);
        const renamedPosition = renamedDetails && sourceName ? currentOrder.indexOf(sourceName) : -1;
        this._connections[storedDetails.name] = storedDetails;
        if (renamedDetails && sourceName) {
            delete this._connections[sourceName];
            const nextOrder = currentOrder.filter(name => name !== sourceName && name !== storedName);
            nextOrder.splice(renamedPosition < 0 ? nextOrder.length : renamedPosition, 0, storedName);
            this._connectionOrder = nextOrder;
        } else if (!currentOrder.includes(storedName)) {
            this._connectionOrder = [...currentOrder, storedName];
        }

        if (this.databaseTunnelRuntime) {
            const replacedTunnels = [previousDetails?.tunnel, renamedDetails?.tunnel]
                .filter((tunnel): tunnel is NonNullable<typeof tunnel> => Boolean(tunnel));
            const stoppedIds = new Set<string>();
            for (const replacedTunnel of replacedTunnels) {
                const stillSameTunnel = storedDetails.tunnel
                    && sameDatabaseTunnelConfig(replacedTunnel, storedDetails.tunnel);
                if (stillSameTunnel || stoppedIds.has(replacedTunnel.id)) {
                    continue;
                }
                stoppedIds.add(replacedTunnel.id);
                await this.databaseTunnelRuntime.stop(replacedTunnel.id);
                if (!this.hasTunnelReference(replacedTunnel.id)) {
                    await this.databaseTunnelRuntime.deleteToken(replacedTunnel.id);
                }
            }
        }

        // If it's the first connection, make it active
        if (!this._activeConnectionName) {
            await this.setActiveConnection(storedDetails.name);
        } else if (renamedDetails && sourceName && this._activeConnectionName === sourceName) {
            await this.setActiveConnection(storedDetails.name);
        }

        await this.saveConnectionsToStorage();
        this._onDidChangeConnections.fire();
    }

    async testConnection(
        details: SharedConnectionDetails,
        tunnelToken?: string,
        clearTunnelToken = false,
    ): Promise<void> {
        await this.ensureLoaded();
        const normalizedDetails = normalizeConnectionDetails(details);
        validateConnectionDetails(normalizedDetails);
        const previousDetails = normalizedDetails.name
            ? this._connections[normalizedDetails.name]
            : undefined;
        const relayUrlChanged = isDatabaseTunnelRelayChanged(previousDetails?.tunnel, normalizedDetails.tunnel);
        const tunnel = normalizedDetails.tunnel;
        const tunnelRuntime = this.databaseTunnelRuntime;
        const testToken = tunnel && tunnelRuntime
            ? (tunnelToken?.trim() || (!clearTunnelToken ? await tunnelRuntime.getToken(tunnel.id) : undefined))
            : undefined;
        const reusedTunnel = Boolean(
            tunnel
            && tunnelRuntime
            && testToken
            && tunnelRuntime.isActive(tunnel, testToken),
        );
        let connection: NzConnection | undefined;
        try {
            connection = await createConnectedDatabaseConnectionFromDetails(
                normalizedDetails,
                undefined,
                { tunnelToken, clearTunnelToken: clearTunnelToken || relayUrlChanged },
            ) as NzConnection;
            await connection.close();
        } catch (closeErr: unknown) {
            if (connection) {
                logWithFallback('warn', '[ConnectionManager] Ignored error during connection.close() in testConnection:', closeErr);
            } else {
                throw closeErr;
            }
        } finally {
            const tunnelStartedForTest = Boolean(
                tunnel
                && tunnelRuntime
                && testToken
                && tunnelRuntime.isActive(tunnel, testToken),
            );
            if (tunnel && tunnelRuntime && !reusedTunnel && (connection || tunnelStartedForTest)) {
                await tunnelRuntime.stop(tunnel.id);
            }
        }
    }

    async deleteConnection(name: string) {
        await this.ensureLoaded();
        if (this._connections[name]) {
            // Close any document persistent connections using this connection
            // (documents will need to reconnect with different connection)

            const removedDetails = this._connections[name];
            delete this._connections[name];
            this._connectionOrder = this._connectionOrder.filter(connectionName => connectionName !== name);

            if (removedDetails.tunnel && this.databaseTunnelRuntime && !this.hasTunnelReference(removedDetails.tunnel.id)) {
                await this.databaseTunnelRuntime.stop(removedDetails.tunnel.id);
                await this.databaseTunnelRuntime.deleteToken(removedDetails.tunnel.id);
            }

            // If active connection was deleted, reset active
            if (this._activeConnectionName === name) {
                const nextConnection = this.reconcileConnectionOrder(this._connectionOrder)[0] ?? null;
                await this.setActiveConnection(nextConnection);
            }

            await this.saveConnectionsToStorage();
            this._onDidChangeConnections.fire();
        }
    }

    async getConnections(): Promise<ConnectionDetails[]> {
        // If fast-loaded from globalState cache, return immediately without waiting for Secrets API
        if (this._fastLoaded) {
            return this.getOrderedConnections();
        }
        await this.ensureLoaded();
        return this.getOrderedConnections();
    }

    private getOrderedConnections(): ConnectionDetails[] {
        this._connectionOrder = this.reconcileConnectionOrder(this._connectionOrder);
        return this._connectionOrder
            .map(name => this._connections[name])
            .filter((connection): connection is ConnectionDetails => Boolean(connection));
    }

    /** Move a connection before another connection, or to the end when targetName is omitted. */
    async moveConnection(sourceName: string, targetName?: string): Promise<void> {
        await this.ensureLoaded();
        if (!this._connections[sourceName] || (targetName !== undefined && !this._connections[targetName])) return;
        if (sourceName === targetName) return;

        const order = this.reconcileConnectionOrder(this._connectionOrder);
        const sourceIndex = order.indexOf(sourceName);
        if (sourceIndex < 0) return;
        order.splice(sourceIndex, 1);
        const targetIndex = targetName === undefined ? order.length : order.indexOf(targetName);
        if (targetIndex < 0) return;
        order.splice(targetIndex, 0, sourceName);
        if (order.every((name, index) => name === this._connectionOrder[index])) return;

        this._connectionOrder = order;
        await updateMementoValue(this.context.globalState, compatibilityStateKeys.connectionOrder, order);
        this._onDidChangeConnections.fire();
    }

    async getConnection(name: string): Promise<ConnectionDetails | undefined> {
        // If fast-loaded but no password yet, wait for full load to get credentials
        if (this._fastLoaded && this._connections[name] && !this._connections[name].password) {
            await this.ensureLoaded();
        } else if (!this._fastLoaded) {
            await this.ensureLoaded();
        }
        return this._connections[name];
    }

    getConnectionMetadata(name: string): ConnectionDetails | undefined {
        return this._connections[name];
    }

    /**
     * Return whether a profile is currently available without forcing a
     * Secrets API load. `undefined` means the full profile load is still in
     * progress and the status bar should avoid calling it missing yet.
     */
    isConnectionAvailable(name: string): boolean | undefined {
        if (this._connections[name]) {
            return true;
        }
        return this._connectionsFullyLoaded ? false : undefined;
    }

    getConnectionNames(): string[] {
        return this.reconcileConnectionOrder(this._connectionOrder);
    }

    getConnectionDatabaseKind(name?: string): DatabaseKind | undefined {
        const targetName = name || this._activeConnectionName || undefined;
        if (!targetName) {
            return undefined;
        }
        return resolveStoredDatabaseKind(this._connections[targetName]);
    }

    getConnectionCapabilities(name?: string): DatabaseCapabilities | undefined {
        const kind = this.getConnectionDatabaseKind(name);
        if (!kind) {
            return undefined;
        }
        return getDatabaseCapabilities(kind);
    }

    resolveConnectionName(documentUri?: string, name?: string): string | undefined {
        return name || this.getConnectionForExecution(documentUri) || this._activeConnectionName || undefined;
    }

    getExecutionDatabaseKind(documentUri?: string, name?: string): DatabaseKind | undefined {
        return this.getConnectionDatabaseKind(this.resolveConnectionName(documentUri, name));
    }

    supportsCapability(
        capability: keyof DatabaseCapabilities,
        documentUri?: string,
        name?: string
    ): boolean {
        const capabilities = this.getConnectionCapabilities(this.resolveConnectionName(documentUri, name));
        return capabilities?.[capability] === true;
    }

    async setActiveConnection(name: string | null) {
        await this.ensureLoaded();
        this._activeConnectionName = name;
        await updateMementoValue(
            this.context.globalState,
            compatibilityStateKeys.activeConnection,
            name ?? undefined
        );
        this._onDidChangeActiveConnection.fire(name);
    }

    getActiveConnectionName(): string | null {
        return this._activeConnectionName;
    }


    async getCurrentDatabase(name?: string): Promise<string | null> {
        await this.ensureLoaded();
        const targetName = name || this._activeConnectionName;
        if (!targetName) return null;
        return getLogicalDefaultDatabase(this._connections[targetName]);
    }

    // ========== Per-Document Keep Connection Open ==========

    /**
     * Set keep connection open for a specific document (tab)
     */
    setDocumentKeepConnectionOpen(documentUri: string, keepOpen: boolean): void {
        const normalizedUri = normalizeUriKey(documentUri);
        this._documentKeepConnectionOpen.set(normalizedUri, keepOpen);
        if (!keepOpen) {
            // Close persistent connection for this document
            this.closeDocumentPersistentConnection(normalizedUri);
        }
    }

    /**
     * Get keep connection open setting for a specific document (tab)
     * Default is true for new documents
     */
    getDocumentKeepConnectionOpen(documentUri: string): boolean {
        const normalizedUri = normalizeUriKey(documentUri);
        const perDoc = this._documentKeepConnectionOpen.get(normalizedUri);
        if (perDoc !== undefined) {
            return perDoc;
        }
        // Default: keep connection open for new documents
        return true;
    }

    /**
     * Check if document has explicit keep connection setting
     */
    hasDocumentKeepConnectionOpen(documentUri: string): boolean {
        const normalizedUri = normalizeUriKey(documentUri);
        return this._documentKeepConnectionOpen.has(normalizedUri);
    }

    /**
     * Toggle keep connection open for a specific document
     */
    toggleDocumentKeepConnectionOpen(documentUri: string): boolean {
        const current = this.getDocumentKeepConnectionOpen(documentUri);
        const newValue = !current;
        this.setDocumentKeepConnectionOpen(documentUri, newValue);
        return newValue;
    }

    /**
     * Create a connected, non-persistent connection for a document.
     *
     * The document connection and database contexts are consulted before the
     * global active connection.  Notebook cells intentionally use this path
     * so their ephemeral context is never stored as a persistent connection.
     */
    async createTransientConnectionForDocument(
        documentUri: string,
        connectionName?: string,
    ): Promise<NzConnection> {
        const targetName = connectionName || this.getConnectionForExecution(documentUri);
        if (!targetName) {
            throw new Error('No connection selected for this document');
        }

        return this.createConnectedConnectionForDocument(documentUri, targetName, 'transient');
    }

    /**
     * Create and initialize a connection using a document's effective
     * database. Local-file dialects keep the configured physical path and,
     * when needed, switch the logical DuckDB/Access catalog afterwards.
     */
    private async createConnectedConnectionForDocument(
        documentUri: string,
        targetName: string,
        connectionKind: 'persistent' | 'transient',
    ): Promise<NzConnection> {
        const details = await this.getConnection(targetName);
        if (!details) {
            throw new Error(`Connection '${targetName}' not found or invalid`);
        }

        const normalizedUri = normalizeUriKey(documentUri);
        const resolvedKind = resolveStoredDatabaseKind(details) ?? resolveConnectionDatabaseKind(details.dbType);
        const defaultLogicalDatabase = getLogicalDefaultDatabase(details) ?? details.database;
        const databaseOverride = this._documentDatabaseOverride.get(normalizedUri);
        const effectiveDatabase =
            (await this.getEffectiveDatabase(documentUri, targetName))
            ?? defaultLogicalDatabase
            ?? details.database;
        const connectionDatabase = isLocalFileDialect(resolvedKind) ? details.database : effectiveDatabase;
        const shouldApplyCatalogOverride =
            isLocalFileDialect(resolvedKind)
            && typeof databaseOverride === 'string'
            && databaseOverride.length > 0
            && !isLikelySqliteDatabaseName(databaseOverride)
            && databaseOverride !== defaultLogicalDatabase;

        let conn: NzConnection | undefined;
        try {
            conn = await createConnectedDatabaseConnectionFromDetails({
                ...details,
                database: connectionDatabase,
            }) as NzConnection;
            const connectionLabel = connectionKind === 'persistent'
                ? `persistent Netezza tab connection for ${normalizedUri}`
                : `transient document connection for ${normalizedUri}`;
            logWithFallback('info', `[ConnectionManager] Connecting ${connectionLabel}`);
            logWithFallback('info', `[ConnectionManager] ${connectionLabel} established`);

            if (shouldApplyCatalogOverride && databaseOverride) {
                const setCatalogCommand = conn.createCommand(
                    `SET CATALOG ${formatCatalogTarget(databaseOverride, resolvedKind)}`
                );
                await setCatalogCommand.execute();
            }

            return conn;
        } catch (error: unknown) {
            if (conn) {
                try {
                    await conn.close();
                } catch (closeError: unknown) {
                    logWithFallback('warn', `[ConnectionManager] Failed to close ${connectionKind} document connection:`, closeError);
                }
            }
            throw error;
        }
    }

    /**
     * Get persistent connection for a specific document (tab)
     * Uses document-specific database override if set
     */
    async getDocumentPersistentConnection(documentUri: string, connectionName?: string): Promise<NzConnection> {
        const normalizedUri = normalizeUriKey(documentUri);
        const targetName = connectionName || this.getConnectionForExecution(documentUri);
        if (!targetName) {
            throw new Error('No connection selected for this document');
        }

        const pendingClose = this._documentConnectionClosePromises.get(normalizedUri);
        if (pendingClose) {
            await pendingClose;
        }

        const details = await this.getConnection(targetName);
        if (!details) {
            throw new Error(`Connection '${targetName}' not found or invalid`);
        }

        const defaultLogicalDatabase = getLogicalDefaultDatabase(details) ?? details.database;
        const effectiveDatabase =
            (await this.getEffectiveDatabase(documentUri, targetName))
            ?? defaultLogicalDatabase
            ?? details.database;

        const existing = this._documentPersistentConnections.get(normalizedUri);
        const existingMeta = this._documentPersistentConnectionMeta.get(normalizedUri);
        const connectionKind = resolveConnectionDatabaseKind(
            resolveStoredDatabaseKind(details) ?? details.dbType,
        );

        // If existing connection does not match current connection/database, close it
        if (existing && existingMeta) {
            const metaMatches =
                existingMeta.connectionName === targetName && existingMeta.database === effectiveDatabase;

            if (metaMatches) {
                const usable = await this.isCachedDocumentConnectionUsable(
                    normalizedUri,
                    existing,
                    connectionKind,
                );
                if (usable) {
                    // A concurrent close or reopen can land while the probe is
                    // in flight. Never hand back a socket that is no longer the
                    // cached one; prefer the replacement when it is compatible.
                    const cached = this._documentPersistentConnections.get(normalizedUri);
                    if (cached === existing) {
                        return existing;
                    }
                    const cachedMeta = this._documentPersistentConnectionMeta.get(normalizedUri);
                    if (
                        cached
                        && cachedMeta
                        && cachedMeta.connectionName === targetName
                        && cachedMeta.database === effectiveDatabase
                    ) {
                        return cached;
                    }
                }
                // The idle probe found a dead session and dropped it; fall
                // through so the caller receives a freshly opened connection.
            } else {
                await this.closeDocumentPersistentConnection(normalizedUri);
            }
        } else if (existing && !existingMeta) {
            // No metadata means we cannot safely verify; close and recreate
            await this.closeDocumentPersistentConnection(normalizedUri);
        }

        const generation = this._documentConnectionGenerations.get(normalizedUri) ?? 0;

        // Check if there is an in-flight connection promise for this document.
        // Do not reuse a promise opened for a different connection/database.
        const inFlight = this._documentConnectionPromises.get(normalizedUri);
        if (inFlight) {
            if (
                inFlight.connectionName === targetName
                && inFlight.database === effectiveDatabase
                && inFlight.generation === generation
            ) {
                return inFlight.promise;
            }

            this._documentConnectionPromises.delete(normalizedUri);
            this.bumpDocumentConnectionGeneration(normalizedUri);
        }

        const connectionGeneration = this._documentConnectionGenerations.get(normalizedUri) ?? 0;

        // Create new connection for this document with effective database
        const connectPromise = (async () => {
            let conn: NzConnection | undefined;
            try {
                conn = await this.createConnectedConnectionForDocument(documentUri, targetName, 'persistent');

                const currentGeneration = this._documentConnectionGenerations.get(normalizedUri) ?? 0;
                const currentConnectionName = this.getConnectionForExecution(documentUri);
                if (
                    currentGeneration !== connectionGeneration
                    || currentConnectionName !== targetName
                ) {
                    throw new Error(`Connection selection changed while opening tab connection for ${normalizedUri}`);
                }

                this._documentPersistentConnections.set(normalizedUri, conn);
                this._documentPersistentConnectionMeta.set(normalizedUri, {
                    connectionName: targetName,
                    database: effectiveDatabase
                });
                this._documentConnectionLastUsedAt.set(normalizedUri, Date.now());
                return conn;
            } catch (error: unknown) {
                const message = error instanceof Error ? error.message : String(error);
                logWithFallback('warn', `[ConnectionManager] Persistent connection failed for ${normalizedUri}: ${message}`);
                if (conn) {
                    try {
                        await conn.close();
                    } catch (closeError: unknown) {
                        logWithFallback('warn', `[ConnectionManager] Failed to reset failed connection for ${normalizedUri}:`, closeError);
                    }
                }
                throw error;
            } finally {
                // Clear the promise once resolution is complete
                const currentPromise = this._documentConnectionPromises.get(normalizedUri);
                if (
                    currentPromise?.generation === connectionGeneration
                    && currentPromise.connectionName === targetName
                    && currentPromise.database === effectiveDatabase
                ) {
                    this._documentConnectionPromises.delete(normalizedUri);
                }
            }
        })();

        // Cache the promise immediately so parallel callers wait on the same setup
        this._documentConnectionPromises.set(normalizedUri, {
            connectionName: targetName,
            database: effectiveDatabase,
            generation: connectionGeneration,
            promise: connectPromise,
        });
        return connectPromise;
    }

    /**
     * Probe a cached tab socket before reuse when it has not been checked for
     * a while. An idle Netezza session can stay registered client-side while the
     * server/network already dropped it; the next query then fails with the
     * driver's empty ErrorResponse. Checking first turns that user-visible
     * failure into a transparent reconnect.
     *
     * A failed probe closes the dead socket. A busy socket is treated as alive:
     * the probe can race a command that is already running on the same tab.
     */
    private async isCachedDocumentConnectionUsable(
        normalizedUri: string,
        connection: NzConnection,
        kind: DatabaseKind,
    ): Promise<boolean> {
        if (kind !== 'netezza') {
            return true;
        }

        // A probe in flight decides for every concurrent caller, including one
        // that would otherwise see the just-updated last-used timestamp.
        const pending = this._documentConnectionValidationPromises.get(normalizedUri);
        if (pending) {
            return pending;
        }

        const now = Date.now();
        const lastUsedAt = this._documentConnectionLastUsedAt.get(normalizedUri);
        this._documentConnectionLastUsedAt.set(normalizedUri, now);
        if (
            lastUsedAt !== undefined
            && now - lastUsedAt < PERSISTENT_CONNECTION_IDLE_VALIDATION_MS
        ) {
            return true;
        }

        const validation = (async (): Promise<boolean> => {
            try {
                await probeConnectionLiveness(connection, {
                    timeoutSeconds: PERSISTENT_CONNECTION_PROBE_TIMEOUT_SECONDS,
                });
                return true;
            } catch (error: unknown) {
                if (isBusyConnectionError(error)) {
                    return true;
                }
                const message = error instanceof Error ? error.message : String(error);
                logWithFallback(
                    'warn',
                    `[ConnectionManager] Idle tab connection for ${normalizedUri} failed its liveness probe: ${message}`,
                );
                // Drop the dead session inside the shared probe promise so every
                // concurrent caller observes the closed socket and a bumped
                // generation before it starts opening a replacement.
                try {
                    await this.closeDocumentPersistentConnection(normalizedUri);
                } catch (closeError: unknown) {
                    logWithFallback(
                        'warn',
                        `[ConnectionManager] Failed to close dead tab connection for ${normalizedUri}:`,
                        closeError,
                    );
                }
                return false;
            }
        })();

        this._documentConnectionValidationPromises.set(normalizedUri, validation);
        try {
            return await validation;
        } finally {
            if (this._documentConnectionValidationPromises.get(normalizedUri) === validation) {
                this._documentConnectionValidationPromises.delete(normalizedUri);
            }
        }
    }

    private bumpDocumentConnectionGeneration(normalizedUri: string): number {
        const nextGeneration = (this._documentConnectionGenerations.get(normalizedUri) ?? 0) + 1;
        this._documentConnectionGenerations.set(normalizedUri, nextGeneration);
        return nextGeneration;
    }

    /**
     * Close persistent connection for a specific document
     */
    async closeDocumentPersistentConnection(documentUri: string, strict = false): Promise<void> {
        const normalizedUri = normalizeUriKey(documentUri);
        this.bumpDocumentConnectionGeneration(normalizedUri);

        const existingClose = this._documentConnectionClosePromises.get(normalizedUri);
        if (existingClose) {
            try { await existingClose; } catch (error: unknown) { if (strict) throw error; }
            return;
        }

        const conn = this._documentPersistentConnections.get(normalizedUri);
        const pendingOpen = this._documentConnectionPromises.get(normalizedUri)?.promise;
        if (!conn && !pendingOpen) {
            this._documentConnectionLastUsedAt.delete(normalizedUri);
            return;
        }

        const closePromise = (async () => {
            try {
                await conn?.close();
            } catch (e: unknown) {
                logWithFallback('error', `[ConnectionManager] Error closing document connection for ${documentUri}:`, e);
                throw e;
            }

            // Generation invalidation makes a pending open close itself rather
            // than publish a new session. Wait for that cleanup before reporting
            // a successful disconnect (and before allowing another open).
            if (pendingOpen) await pendingOpen.catch(() => undefined);

            // A new connection may have been created while the old one was
            // closing. Only remove the entry that this call actually closed.
            if (this._documentPersistentConnections.get(normalizedUri) === conn) {
                this._documentPersistentConnections.delete(normalizedUri);
                this._documentPersistentConnectionMeta.delete(normalizedUri);
                this._documentConnectionLastUsedAt.delete(normalizedUri);
            }
        })();

        this._documentConnectionClosePromises.set(normalizedUri, closePromise);
        try {
            await closePromise;
        } catch (error: unknown) {
            if (strict) throw error;
        } finally {
            if (this._documentConnectionClosePromises.get(normalizedUri) === closePromise) {
                this._documentConnectionClosePromises.delete(normalizedUri);
            }
        }
    }

    /**
     * Detach a stuck document connection and immediately establish a replacement.
     *
     * This is an explicit recovery escape hatch: the old connection may still be
     * running server-side, so callers must warn the user before invoking it.
     */
    async abandonAndRecreateDocumentPersistentConnection(
        documentUri: string,
        connectionName?: string,
    ): Promise<void> {
        const normalizedUri = normalizeUriKey(documentUri);
        this.bumpDocumentConnectionGeneration(normalizedUri);

        const existing = this._documentPersistentConnections.get(normalizedUri);
        const pendingClose = this._documentConnectionClosePromises.get(normalizedUri);

        // Do not let a hung close of the abandoned connection block creation of
        // the replacement. Completion of that close is identity-checked below.
        this._documentPersistentConnections.delete(normalizedUri);
        this._documentPersistentConnectionMeta.delete(normalizedUri);
        this._documentConnectionLastUsedAt.delete(normalizedUri);
        this._documentConnectionPromises.delete(normalizedUri);
        if (pendingClose) {
            this._documentConnectionClosePromises.delete(normalizedUri);
        } else if (existing) {
            void existing.close().catch((error: unknown) => {
                logWithFallback(
                    'warn',
                    `[ConnectionManager] Failed to close abandoned document connection for ${documentUri}:`,
                    error,
                );
            });
        }

        await this.getDocumentPersistentConnection(documentUri, connectionName);
    }

    /**
     * Close all document persistent connections
     */
    async closeAllDocumentPersistentConnections(): Promise<void> {
        const documentUris = new Set([
            ...this._documentPersistentConnections.keys(),
            ...this._documentConnectionPromises.keys(),
            ...this._documentConnectionClosePromises.keys(),
        ]);
        for (const uri of documentUris) {
            await this.closeDocumentPersistentConnection(uri);
        }
    }

    /** Close all tab sessions for a saved profile while preserving tab assignments. */
    async disconnectConnection(connectionName: string): Promise<void> {
        const documentUris = new Set<string>();
        for (const [uri, metadata] of this._documentPersistentConnectionMeta) {
            if (metadata.connectionName === connectionName) documentUris.add(uri);
        }
        for (const [uri, pending] of this._documentConnectionPromises) {
            if (pending.connectionName === connectionName) documentUris.add(uri);
        }
        const results = await Promise.allSettled(
            [...documentUris].map(uri => this.closeDocumentPersistentConnection(uri, true)),
        );
        const failures = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
        if (failures.length) {
            throw new AggregateError(failures.map(result => result.reason as unknown), `Failed to disconnect ${connectionName}`);
        }
    }

    /**
     * Read-only check whether a live persistent session exists for a document.
     * Used by the connection capsule to render Connected / Not connected
     * without opening a connection as a side effect.
     */
    /** Read existing session metadata without opening a database connection. */
    async getDocumentSqlAuthoringContext(documentUri: string): Promise<{ serverVersionNum?: number; searchPath?: readonly string[] } | undefined> {
        return this._documentPersistentConnections.get(normalizeUriKey(documentUri))?.getSqlAuthoringContext?.();
    }

    hasDocumentPersistentConnection(documentUri: string): boolean {
        return this._documentPersistentConnections.has(normalizeUriKey(documentUri));
    }

    /**
     * Recreate File SQL sessions after the profile's physical file list changes.
     * File SQL registers its configured files when the DuckDB connection opens.
     */
    async refreshFileConnection(connectionName: string): Promise<void> {
        await this.refreshConnectionSessions(connectionName);
    }

    /**
     * Recreate document sessions after a local persistent DuckDB workspace is
     * changed outside the active SQL editor.  Kept separate from File SQL so
     * callers do not accidentally imply that durable workspaces are read-only
     * file views.
     */
    async refreshDataWorkspaceConnection(connectionName: string): Promise<void> {
        await this.refreshConnectionSessions(connectionName);
    }

    private async refreshConnectionSessions(connectionName: string): Promise<void> {
        const documentUris = Array.from(this._documentConnections.entries())
            .filter(([, selectedConnectionName]) => selectedConnectionName === connectionName)
            .map(([documentUri]) => documentUri);

        await Promise.all(documentUris.map(async (documentUri) => {
            const normalizedUri = normalizeUriKey(documentUri);
            this._documentConnectionPromises.delete(normalizedUri);
            this.bumpDocumentConnectionGeneration(normalizedUri);
            await this.closeDocumentPersistentConnection(normalizedUri);
        }));

        this._metadataCache?.clearConnectionMetadata(connectionName);
    }

    async dispose(): Promise<void> {
        await this.closeAllDocumentPersistentConnections();
        this._onDidChangeConnections.dispose();
        this._onDidChangeActiveConnection.dispose();
        this._onDidChangeDocumentConnection.dispose();
        this._onDidChangeDocumentDatabase.dispose();
    }

    // ========== Per-Document Database Override ==========

    /**
     * Get database override for a specific document (tab)
     * Returns undefined if no override set (use connection's default database)
     */
    getDocumentDatabase(documentUri: string): string | undefined {
        const normalizedUri = normalizeUriKey(documentUri);
        return this._documentDatabaseOverride.get(normalizedUri);
    }

    /**
     * Set database override for a specific document (tab)
     * This will close the existing persistent connection to force reconnect with new database
     */
    async setDocumentDatabase(documentUri: string, database: string): Promise<void> {
        const normalizedUri = normalizeUriKey(documentUri);

        // A database selected for a saved file is also a durable execution
        // context. If the tab was still using the global connection, capture
        // that connection now so a later global switch cannot change the file.
        const shouldBindConnection =
            isPersistableDocumentUri(normalizedUri)
            && !this._documentConnections.has(normalizedUri)
            && Boolean(this._activeConnectionName);
        if (shouldBindConnection && this._activeConnectionName) {
            this._documentConnections.set(normalizedUri, this._activeConnectionName);
            this._missingDocumentConnectionWarnings.delete(normalizedUri);
            this._onDidChangeDocumentConnection.fire(documentUri);
        }

        this._documentDatabaseOverride.set(normalizedUri, database);
        // Close persistent connection to force reconnect with new database
        await this.closeDocumentPersistentConnection(normalizedUri);
        await this.persistDocumentContext(documentUri);
        this._onDidChangeDocumentDatabase.fire(documentUri);
    }

    /**
     * Clear database override for a specific document (revert to connection's default)
     */
    clearDocumentDatabase(documentUri: string): void {
        const normalizedUri = normalizeUriKey(documentUri);
        this._documentDatabaseOverride.delete(normalizedUri);
        this.closeDocumentPersistentConnection(normalizedUri);
        void this.persistDocumentContext(documentUri);
        this._onDidChangeDocumentDatabase.fire(documentUri);
    }

    /**
     * Get the effective database for a document
     * Returns override if set, otherwise falls back to the executed connection's
     * default database. The optional connection name is important for callers
     * that explicitly execute against a profile different from the tab default.
     */
    async getEffectiveDatabase(documentUri: string, connectionNameOverride?: string): Promise<string | null> {
      const normalizedUri = normalizeUriKey(documentUri);
      const override = this._documentDatabaseOverride.get(normalizedUri);
      if (override) {
        return override;
      }
      const connectionName = connectionNameOverride || this.getConnectionForExecution(documentUri);
      if (!connectionName) return null;
      const details = await this.getConnection(connectionName);
      return getLogicalDefaultDatabase(details);
    }
  
    /**
     * Get the effective schema for a document
     * Returns the schema from connection details if available, otherwise undefined
     * This allows dialects with schema concepts to use the configured schema
     * rather than hardcoded defaults. An explicit connection name follows the
     * same execution precedence as getEffectiveDatabase.
     */
    async getEffectiveSchema(documentUri: string, connectionNameOverride?: string): Promise<string | null> {
      const connectionName = connectionNameOverride || this.getConnectionForExecution(documentUri);
      if (!connectionName) return null;
      const details = await this.getConnection(connectionName);
      const effectiveDb = await this.getEffectiveDatabase(documentUri, connectionName);
      return this.resolveEffectiveSchemaFromDetails(
        connectionName,
        effectiveDb,
        details,
      );
    }

    /**
     * Synchronous effective schema for UI paths that cannot await connection load.
     * Uses cached connection metadata when available.
     */
    getEffectiveSchemaSync(
      documentUri: string,
      effectiveDb?: string,
    ): string | undefined {
      const connectionName = this.getConnectionForExecution(documentUri);
      if (!connectionName) {
        return undefined;
      }
      const details = this.getConnectionMetadata(connectionName);
      const resolvedDb =
        effectiveDb ??
        this.getDocumentDatabase(documentUri) ??
        getLogicalDefaultDatabase(details) ??
        undefined;
      return (
        this.resolveEffectiveSchemaFromDetails(
          connectionName,
          resolvedDb ?? null,
          details,
        ) ?? undefined
      );
    }

    private resolveEffectiveSchemaFromDetails(
      connectionName: string,
      effectiveDb: string | null | undefined,
      details: ConnectionDetails | undefined,
    ): string | null {
      if (!details) {
        return null;
      }

      const databaseKind = this.getConnectionDatabaseKind(connectionName);
      if (databaseKind === "oracle") {
        // The session value is authoritative after connection/ALTER SESSION;
        // configured currentSchema and the login user are fallbacks used
        // before the first refresh has completed.
        if (effectiveDb) {
          const cachedSchema = this._metadataCache?.getCurrentSchema(
            connectionName,
            effectiveDb,
          );
          if (cachedSchema) {
            return cachedSchema;
          }
        }

        const configuredCurrentSchema = details.options?.currentSchema;
        if (
          typeof configuredCurrentSchema === "string" &&
          configuredCurrentSchema.trim().length > 0
        ) {
          return configuredCurrentSchema.trim();
        }
        if (
          "schema" in details &&
          typeof details.schema === "string" &&
          details.schema.trim().length > 0
        ) {
          return details.schema.trim();
        }
        if (details.user.trim().length > 0) {
          return details.user.trim();
        }
        return null;
      }

      if (
        "schema" in details &&
        typeof details.schema === "string" &&
        details.schema.length > 0
      ) {
        return details.schema;
      }
      if (
        details.options?.searchPath &&
        typeof details.options.searchPath === "string"
      ) {
        const firstSchema = (details.options.searchPath as string)
          .split(",")[0]
          ?.trim();
        if (firstSchema) {
          return firstSchema;
        }
      }
      if (effectiveDb) {
        const cachedSchema = this._metadataCache?.getCurrentSchema(
          connectionName,
          effectiveDb,
        );
        if (cachedSchema) {
          return cachedSchema;
        }
      }
      if (databaseKind === "netezza") {
        return "ADMIN";
      }
      return null;
    }

    // Per-document connection management
    getDocumentConnection(documentUri: string): string | undefined {
        const normalizedUri = normalizeUriKey(documentUri);
        return this._documentConnections.get(normalizedUri);
    }

    setDocumentConnection(documentUri: string, connectionName: string): Promise<void> {
        const normalizedUri = normalizeUriKey(documentUri);
        if (this.getConnectionForExecution(documentUri) !== connectionName) {
            this._documentDatabaseOverride.delete(normalizedUri);
        }
        this._documentConnections.set(normalizedUri, connectionName);
        this._missingDocumentConnectionWarnings.delete(normalizedUri);
        this.bumpDocumentConnectionGeneration(normalizedUri);
        // Invalidate an in-flight connection for the previous selection too.
        this._documentConnectionPromises.delete(normalizedUri);
        // If connection changes, close existing persistent connection for this document.
        // Callers that are about to execute SQL can await this promise so the old
        // Access/file connection is fully released first.
        const closePromise = this.closeDocumentPersistentConnection(normalizedUri);
        const persistPromise = this.persistDocumentContext(documentUri);
        this._onDidChangeDocumentConnection.fire(documentUri);
        return Promise.all([closePromise, persistPromise]).then(() => undefined);
    }

    clearDocumentConnection(documentUri: string): Promise<void> {
        const normalizedUri = normalizeUriKey(documentUri);
        this._documentConnections.delete(normalizedUri);
        this._documentDatabaseOverride.delete(normalizedUri);
        delete this._persistedDocumentContexts[normalizedUri];
        const persistPromise = this.persistDocumentContext(documentUri);
        this._missingDocumentConnectionWarnings.delete(normalizedUri);
        this._documentConnectionPromises.delete(normalizedUri);
        this.bumpDocumentConnectionGeneration(normalizedUri);
        const closePromise = this.closeDocumentPersistentConnection(normalizedUri);
        this._documentKeepConnectionOpen.delete(normalizedUri);
        this._documentPersistentConnectionMeta.delete(normalizedUri);
        this._onDidChangeDocumentConnection.fire(documentUri);
        return Promise.all([closePromise, persistPromise]).then(() => undefined);
    }

    // Per-document session ID tracking
    setDocumentLastSessionId(documentUri: string, sessionId: string) {
        const normalizedUri = normalizeUriKey(documentUri);
        const meta = this._documentPersistentConnectionMeta.get(normalizedUri);
        if (meta) {
            meta.lastSessionId = sessionId;
        } else {
            // Should usually strictly update existing meta since connection must exist
            // but we can be safe if it's missing (though weird flow)
        }
    }

    getDocumentLastSessionId(documentUri: string): string | undefined {
        const normalizedUri = normalizeUriKey(documentUri);
        return this._documentPersistentConnectionMeta.get(normalizedUri)?.lastSessionId;
    }

    /**
     * Gets the connection to use for query execution.
     * If documentUri is provided and has a selected connection, use that.
     * Otherwise fall back to global active connection.
     */
    getConnectionForExecution(documentUri?: string): string | undefined {
        if (documentUri) {
            const normalizedUri = normalizeUriKey(documentUri);
            const docConnection = this._documentConnections.get(normalizedUri);
            if (docConnection) {
                this.warnIfMissingDocumentConnection(documentUri, docConnection);
                return docConnection;
            }
        }
        return this._activeConnectionName || undefined;
    }

    /**
     * Connection details for import flows.
     * Uses the tab's effective database when documentUri is set; droppedDatabase
     * (e.g. schema-tree drop target) takes precedence over the tab override.
     */
    async getConnectionDetailsForImport(
        documentUri?: string,
        connectionName?: string,
        droppedDatabase?: string,
    ): Promise<ConnectionDetails | undefined> {
        await this.ensureLoaded();
        const targetName = connectionName || this.getConnectionForExecution(documentUri);
        if (!targetName) {
            return undefined;
        }

        const details = await this.getConnection(targetName);
        if (!details) {
            return undefined;
        }

        const resolvedKind = resolveStoredDatabaseKind(details);
        let resolvedDetails = details;
        // Local-file dialects use `database` as the physical file path. Their
        // effective database is only a logical catalog name (for example,
        // `default`, `main`, or `memory`) and must never be passed to the
        // connection/import path in place of the configured file.
        if (documentUri && !isLocalFileDialect(resolvedKind)) {
            const effectiveDb = await this.getEffectiveDatabase(documentUri, targetName);
            if (effectiveDb) {
                resolvedDetails = { ...resolvedDetails, database: effectiveDb };
            }
        }

        const normalizedDroppedDatabase = droppedDatabase?.trim();
        if (normalizedDroppedDatabase && !isLocalFileDialect(resolvedKind)) {
            resolvedDetails = { ...resolvedDetails, database: normalizedDroppedDatabase };
        }

        return resolvedDetails;
    }
}
