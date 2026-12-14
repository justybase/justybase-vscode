/**
 * Metadata Cache - Main Facade
 * Orchestrates layer access, indexes, invalidation, disk lifecycle, and prefetch.
 */

import * as vscode from 'vscode';
import { NZ_QUERIES } from '../systemQueries';
import { queryResultToRows } from '../prefetchMapping';
import { normalizeForeignKeyRelationshipRows, isForeignKeyCatalogUnavailable } from '../foreignKeyRelationships';
import { createNetezzaCatalogIdentifier } from '../../dialects/netezza/metadata/identifierUtils';
import { runWithMetadataQueryConcurrencyLimit } from '../metadataQueryLimiter';
import { CachePrefetcher, DisposableQueryRunnerRawFn, QueryRunnerRawFn, PREFETCH_RETRY_BACKOFF_MS } from '../prefetch';
import type {
  MetadataPrefetchProgress,
  MetadataPrefetchRefreshDetails,
  MetadataPrefetchSkipReason,
} from '../prefetch';
import type { MetadataConnectionManager } from '../../core/connectionManagerPorts';
import { searchMetadataIndex, type SearchIndexOptions } from '../searchIndex';
import {
  PerKeyEntry,
  SearchResult,
  CachedObjectInfo,
  ObjectWithSchema,
  DatabaseMetadata,
  DatabaseSnapshotDiskState,
  DatabaseSnapshotScope,
  ObjectDetails,
  SchemaMetadata,
  TableMetadata,
  ProcedureMetadata,
  ColumnMetadata,
} from '../types';
import { normalizeCompletionDescription } from '../../utils/completionDescriptionUtils';
import { getExtensionConfiguration } from '../../compatibility/configuration';
import { Logger } from '../../utils/logger';
import { CacheStatsTracker } from '../cacheStats';
import { buildColumnCacheKey } from '../columnRowMapping';
import {
  buildDbSchemaCacheKey,
  buildNetezzaCacheDatabasePart,
  buildNetezzaDatabaseCacheKey,
  buildIdLookupKey,
  decodeNetezzaCacheDatabasePart,
  extractLabel,
  isNetezzaExactCachePart,
  parseDbSchemaCacheKey,
  inferCachedTableLikeType,
} from '../helpers';
import { createNetezzaUserIdentifier } from '../../dialects/netezza/metadata/identifierUtils';
import type { CacheStatsSnapshot, CacheLayer } from '../cacheStats';
import {
  MetadataDiskStorage,
  MetadataDiskIndexWatcher,
} from '../diskStorage';
import {
  supportsLegacyMetadataPrefetchForConnection,
} from '../prefetchSupport';
import type {
  ConnectionPrefetchOptions,
  DatabasePrefetchOptions,
  MetadataPrefetchTarget,
  MetadataSnapshotCompletenessReport,
} from './MetadataPrefetchTarget';
import { DEFAULT_CACHE_TTL_HOURS, MetadataStore } from './MetadataStore';
import { MetadataLayerAccess } from './layerAccess';
import {
  rebuildTableIndexesForConnection,
  ensureTableIndexesBuilt,
} from './tableIndexes';
import { invalidateSchema as invalidateSchemaCore } from './invalidation';
import {
  type ColumnLoaderDeps,
  type ColumnLoaderState,
  ensureColumnsLoaded,
  ensureColumnsLoadedForTableKey,
  preloadColumnsForConnection,
  whenEagerPreloadComplete,
  hasColumnLayerOnDisk,
  hasColumnsOnDisk,
  isColumnsLoaded,
  eagerPreloadColumnsIfEnabled,
} from './columnLoader';
import {
  type DiskLifecycleDeps,
  type DiskLifecycleState,
  initializeDiskCache,
  onExternalCacheUpdate,
  startDiskWatcherAfterInit,
} from './diskLifecycle';
import * as prefetchDelegation from './prefetchDelegation';
import { evaluateCompleteness } from '@justybase/metadata-core';
import type { DatabaseForeignKeyColumnReference } from '../../contracts/database';
import type { ForeignKeyRelationshipCacheSlice } from '../foreignKeyRelationships';

import type { DefinitionCatalogSnapshot } from '../definitionCatalog';

export type { CacheStatsSnapshot, CacheLayer } from '../cacheStats';
export type { PerKeyEntry, CacheType, DatabaseMetadata } from '../types';

export class MetadataCache implements MetadataPrefetchTarget {
  private readonly _store: MetadataStore;
  /** Ephemeral catalog definitions: never persisted to disk or restored on startup. */
  private readonly definitionCatalogs = new Map<string, { connection: string; at: number; snapshot: DefinitionCatalogSnapshot }>();

  getDefinitionCatalog(connection: string, database: string): DefinitionCatalogSnapshot | undefined {
    const entry = this.definitionCatalogs.get(JSON.stringify([connection, database]));
    return entry && Date.now() - entry.at < 5 * 60_000 ? entry.snapshot : undefined;
  }

  setDefinitionCatalog(connection: string, database: string, snapshot: DefinitionCatalogSnapshot): void {
    const key = JSON.stringify([connection, database]);
    this.definitionCatalogs.delete(key);
    if (this.definitionCatalogs.size >= 4) { this.definitionCatalogs.delete(this.definitionCatalogs.keys().next().value!); }
    this.definitionCatalogs.set(key, { connection, at: Date.now(), snapshot });
  }

  clearDefinitionCatalogs(connection?: string): void {
    for (const [key, entry] of this.definitionCatalogs) {
      if (!connection || entry.connection === connection) { this.definitionCatalogs.delete(key); }
    }
  }

  private readonly _stats = new CacheStatsTracker();
  private readonly _layers: MetadataLayerAccess;

  private readonly _columnLoaderState: ColumnLoaderState = {
    columnsOnDisk: new Map(),
    columnLayerKeysOnDisk: new Map(),
    columnsLoadedDatabases: new Map(),
    columnLoadPromises: new Map(),
    columnLayerLoadPromises: new Map(),
    parsedColumnFileCache: new Map(),
    eagerPreloadPromise: undefined,
    cacheGeneration: 0,
  };

  private readonly _diskLifecycleState: DiskLifecycleState = {
    cacheGeneration: 0,
    columnsOnDisk: this._columnLoaderState.columnsOnDisk,
    deferredIndexConnections: new Set(),
    diskInitPromise: undefined,
    metadataHydratingConnections: new Set(),
    metadataHydratePromises: new Map(),
  };

  private readonly _viewsCatalogLoaded = new Set<string>();
  private readonly _objectsCatalogLoaded = new Set<string>();
  private readonly _invalidatedColumnLayerKeys = new Set<string>();
  private prefetcher: CachePrefetcher;
  private readonly relationshipRetries = new Map<string, { attempts: number; at: number }>();
  private readonly relationshipRefreshes = new Set<string>();
  private readonly _diskPersistenceEnabled: boolean;
  private readonly _crossWindowSyncEnabled: boolean;
  private _diskStorage: MetadataDiskStorage | undefined;
  private _diskWatcher: MetadataDiskIndexWatcher | undefined;

  private _onDidPrefetchProgress =
    new vscode.EventEmitter<MetadataPrefetchProgress>();
  readonly onDidPrefetchProgress: vscode.Event<MetadataPrefetchProgress> =
    this._onDidPrefetchProgress.event;
  private _onDidPrefetchRefreshDetails =
    new vscode.EventEmitter<MetadataPrefetchRefreshDetails>();
  readonly onDidPrefetchRefreshDetails: vscode.Event<MetadataPrefetchRefreshDetails> =
    this._onDidPrefetchRefreshDetails.event;
  private _onDidInvalidate = new vscode.EventEmitter<string | undefined>();
  readonly onDidInvalidate: vscode.Event<string | undefined> = this._onDidInvalidate.event;
  private _onDidNeedColumnRecovery = new vscode.EventEmitter<string>();
  readonly onDidNeedColumnRecovery: vscode.Event<string> =
    this._onDidNeedColumnRecovery.event;
  private _onDidExternalRefresh = new vscode.EventEmitter<string>();
  readonly onDidExternalRefresh: vscode.Event<string> =
    this._onDidExternalRefresh.event;

  constructor(
    context: vscode.ExtensionContext,
    private readonly _connectionManager?: MetadataConnectionManager,
  ) {
    const config = getExtensionConfiguration();
    const ttlHours =
      config.get<number>('cacheTTL', DEFAULT_CACHE_TTL_HOURS) ??
      DEFAULT_CACHE_TTL_HOURS;
    this._store = new MetadataStore(ttlHours);

    this._diskPersistenceEnabled =
      config.get<boolean>('metadataCache.diskPersistence', true) ?? true;
    this._crossWindowSyncEnabled =
      config.get<boolean>('metadataCache.crossWindowSync', true) ?? true;

    if (this._diskPersistenceEnabled && context.globalStorageUri) {
      this._diskStorage = new MetadataDiskStorage(
        context.globalStorageUri.fsPath,
        _connectionManager,
      );

      if (this._crossWindowSyncEnabled) {
        this._diskWatcher = new MetadataDiskIndexWatcher(
          context.globalStorageUri.fsPath,
          (changedConnections) =>
            void this.onExternalCacheUpdate(changedConnections),
          (error) => {
            Logger.getInstance().warn(
              `[MetadataDisk] Watcher error: ${error.message}`,
            );
          },
          () => this.resetLocalCacheAfterExternalGeneration(),
        );
      }
    }

    this._layers = new MetadataLayerAccess({
      store: this._store,
      stats: this._stats,
      viewsCatalogLoaded: this._viewsCatalogLoaded,
      objectsCatalogLoaded: this._objectsCatalogLoaded,
      deferredIndexConnections: this._diskLifecycleState.deferredIndexConnections,
      connectionManager: this._connectionManager,
      isEntryValid: (timestamp) => this._store.isEntryValid(timestamp),
    });

    this.prefetcher = new CachePrefetcher(
      this,
      (progress) => {
        this._onDidPrefetchProgress.fire(progress);
      },
      (details) => {
        this._onDidPrefetchRefreshDetails.fire(details);
      },
    );
  }

  isNetezzaConnection(connectionName: string): boolean {
    return this._connectionManager?.getConnectionDatabaseKind(connectionName) === 'netezza';
  }

  /**
   * True for dialects whose catalog identifiers are case-sensitive
   * (currently PostgreSQL): quoted objects differing only by case are
   * distinct entries and cache identities must preserve catalog spelling.
   */
  isCaseSensitiveCatalogConnection(connectionName: string): boolean {
    return this._connectionManager?.getConnectionDatabaseKind(connectionName) === 'postgresql';
  }

  private databaseIdentity(connectionName: string, dbName: string): string {
    if (this.isNetezzaConnection(connectionName) && isNetezzaExactCachePart(dbName)) {
      return decodeNetezzaCacheDatabasePart(dbName);
    }
    if (this.isCaseSensitiveCatalogConnection(connectionName)) {
      return dbName;
    }
    return this.isNetezzaConnection(connectionName)
      ? createNetezzaUserIdentifier(dbName).value
      : dbName.toUpperCase();
  }

  private get columnLoaderDeps(): ColumnLoaderDeps {
    return {
      state: this._columnLoaderState,
      diskStorage: this._diskStorage,
      prefetcher: this.prefetcher,
      cache: this,
      isCacheGenerationCurrent: (generation) =>
        this.isCacheGenerationCurrent(generation),
      onNeedColumnRecovery: (connectionName) =>
        this._onDidNeedColumnRecovery.fire(connectionName),
    };
  }

  private get diskLifecycleDeps(): DiskLifecycleDeps {
    return {
      state: this._diskLifecycleState,
      columnLoaderState: this._columnLoaderState,
      store: this._store,
      diskStorage: this._diskStorage,
      diskWatcher: this._diskWatcher,
      prefetcher: this.prefetcher,
      cache: this,
      connectionManager: this._connectionManager,
      columnLoaderDeps: this.columnLoaderDeps,
      isDiskPersistenceEnabled: () => this.isDiskPersistenceEnabled(),
      isCacheGenerationCurrent: (generation) =>
        this.isCacheGenerationCurrent(generation),
      onExternalRefresh: (connectionName) =>
        this._onDidExternalRefresh.fire(connectionName),
      hasConnectionPrefetchInProgress: (connectionName) =>
        this.hasConnectionPrefetchInProgress(connectionName),
      loadColumnsForDatabase: (connectionName, databaseName) =>
        ensureColumnsLoaded(this.columnLoaderDeps, connectionName, databaseName),
      columnsLoadedDatabases: this._columnLoaderState.columnsLoadedDatabases,
    };
  }

  private get prefetchDeps(): prefetchDelegation.PrefetchDelegationDeps {
    return {
      prefetcher: this.prefetcher,
      store: this._store,
      diskStorage: this._diskStorage,
      isDiskPersistenceEnabled: () => this.isDiskPersistenceEnabled(),
    };
  }

  getCacheTTL(): number {
    return this._store.cacheTtl;
  }

  markDatabaseDead(connectionName: string, dbName: string): void {
    const normalized = this.databaseIdentity(connectionName, dbName);
    let set = this._store.deadDatabases.get(connectionName);
    if (!set) {
      set = new Set();
      this._store.deadDatabases.set(connectionName, set);
    }
    if (!set.has(normalized)) {
      set.add(normalized);
      Logger.getInstance().info(
        `[MetadataCache] Database marked as non-existent: ${dbName} (connection: ${connectionName})`,
      );
    }
  }

  isDatabaseDead(connectionName: string, dbName: string | undefined): boolean {
    if (!dbName) return false;
    return (
      this._store.deadDatabases.get(connectionName)?.has(this.databaseIdentity(connectionName, dbName)) ??
      false
    );
  }

  private getTotalEntryCount(): number {
    return this._store.getTotalEntryCount();
  }

  isCacheGenerationCurrent(expectedGeneration: number): boolean {
    return this._diskLifecycleState.cacheGeneration === expectedGeneration;
  }

  isDiskPersistenceEnabled(): boolean {
    return (
      this._diskPersistenceEnabled
      && this._diskStorage !== undefined
      && !this._diskStorage.isSessionDisabled()
    );
  }

  isCrossWindowSyncEnabled(): boolean {
    return this._crossWindowSyncEnabled;
  }

  supportsLegacyMetadataPrefetch(connectionName: string): boolean {
    return supportsLegacyMetadataPrefetchForConnection(
      this._connectionManager,
      connectionName,
    );
  }

  async initialize(): Promise<void> {
    if (!this._diskLifecycleState.diskInitPromise) {
      this._diskLifecycleState.diskInitPromise = initializeDiskCache(
        this.diskLifecycleDeps,
      );
    }
    startDiskWatcherAfterInit(
      this._diskWatcher,
      this._diskLifecycleState.diskInitPromise,
    );
    return this._diskLifecycleState.diskInitPromise;
  }

  whenDiskReady(): Promise<void> {
    return this.initialize();
  }

  isConnectionMetadataHydrating(connectionName: string): boolean {
    return this._diskLifecycleState.metadataHydratingConnections.has(connectionName);
  }

  async whenConnectionMetadataHydrated(connectionName: string): Promise<void> {
    // The hydrate promise is registered during disk initialization. Waiting
    // for initialization first prevents an early caller from observing an
    // absent promise and incorrectly proceeding with a live-cache miss.
    await this.whenDiskReady();
    await this._diskLifecycleState.metadataHydratePromises.get(connectionName);
  }

  /**
   * Wait until the disk cache has discovered all connection hydrations and
   * the requested connection has finished hydrating. Callers must use this
   * barrier before deciding that a metadata layer is missing and querying the
   * live database.
   *
   * Disk initialization failures are intentionally non-fatal here. In that
   * case the caller may still use the existing live-database fallback, but it
   * must not race disk initialization and make a false cache-miss decision.
   */
  async whenConnectionMetadataReady(connectionName: string): Promise<void> {
    try {
      await this.whenDiskReady();
    } catch (error: unknown) {
      Logger.tryGetInstance()?.warn(
        `[MetadataCache] Disk cache initialization failed before metadata read for ${connectionName}; allowing live fallback`,
        error,
      );
      return;
    }

    await this.whenConnectionMetadataHydrated(connectionName);
  }

  hasColumnsOnDisk(connectionName: string, databaseName: string): boolean {
    return hasColumnsOnDisk(
      this._columnLoaderState,
      connectionName,
      databaseName,
      this.isNetezzaConnection(connectionName),
    );
  }

  /**
   * Exact column layers present in the persisted column files.
   *
   * The in-memory column cache is intentionally partial: large catalogs and
   * untouched databases are hydrated lazily. Persisting a snapshot must
   * therefore treat these keys as live data, otherwise the next save would
   * prune the files and drop the layers from the manifest. Keys invalidated by
   * this session are excluded so a dropped table cannot be resurrected.
   */
  getColumnLayerKeysOnDisk(connectionName: string): readonly string[] {
    const keys = this._columnLoaderState.columnLayerKeysOnDisk.get(connectionName);
    if (!keys || keys.size === 0) {
      return [];
    }
    return [...keys].filter(
      (layerKey) => !this._invalidatedColumnLayerKeys.has(`${connectionName}|${layerKey}`),
    );
  }

  /** True when this session explicitly dropped a column layer (DDL/refresh). */
  isColumnLayerInvalidated(connectionName: string, layerKey: string): boolean {
    return this._invalidatedColumnLayerKeys.has(`${connectionName}|${layerKey}`);
  }

  hasColumnLayerOnDisk(connectionName: string, columnKey: string): boolean {
    if (!this.isNetezzaConnection(connectionName)) {
      return hasColumnLayerOnDisk(this._columnLoaderState, connectionName, columnKey);
    }
    const parts = columnKey.split('.');
    if (parts.length < 3) {
      return hasColumnLayerOnDisk(this._columnLoaderState, connectionName, columnKey);
    }
    const normalizedKey = isNetezzaExactCachePart(parts[0])
      ? buildColumnCacheKey(
        parts[0],
        parts[1],
        parts.slice(2).join('.'),
        { preserveCase: true },
      )
      : buildColumnCacheKey(
        buildNetezzaDatabaseCacheKey(parts[0]),
        createNetezzaUserIdentifier(parts[1]).value,
        createNetezzaUserIdentifier(parts.slice(2).join('.')).value,
        { preserveCase: true },
      );
    return hasColumnLayerOnDisk(this._columnLoaderState, connectionName, normalizedKey);
  }

  isColumnsLoaded(connectionName: string, databaseName: string): boolean {
    return isColumnsLoaded(
      this._columnLoaderState,
      connectionName,
      databaseName,
      this.isNetezzaConnection(connectionName),
    );
  }

  async ensureColumnsLoaded(
    connectionName: string,
    databaseName: string,
  ): Promise<void> {
    return ensureColumnsLoaded(
      this.columnLoaderDeps,
      connectionName,
      databaseName,
    );
  }

  isLargeTableCatalog(connectionName: string, dbName: string): boolean {
    return this._layers.isLargeTableCatalog(connectionName, dbName);
  }

  async ensureColumnsLoadedForTableKey(
    connectionName: string,
    layerKey: string,
  ): Promise<void> {
    if (this._invalidatedColumnLayerKeys.has(`${connectionName}|${layerKey}`)) {
      return;
    }
    return ensureColumnsLoadedForTableKey(
      this.columnLoaderDeps,
      connectionName,
      layerKey,
    );
  }

  async preloadColumnsForConnection(
    connectionName: string,
    options?: { concurrency?: number },
  ): Promise<void> {
    if (!this.supportsLegacyMetadataPrefetch(connectionName)) {
      return;
    }
    return preloadColumnsForConnection(
      this.columnLoaderDeps,
      connectionName,
      options,
    );
  }

  async eagerPreloadColumnsIfEnabled(): Promise<void> {
    return eagerPreloadColumnsIfEnabled(this.columnLoaderDeps);
  }

  async whenEagerPreloadComplete(): Promise<void> {
    return whenEagerPreloadComplete(this._columnLoaderState);
  }

  rebuildTableIndexesForConnection(connectionName: string): void {
    rebuildTableIndexesForConnection(
      this._store,
      this._diskLifecycleState.deferredIndexConnections,
      connectionName,
    );
  }

  hasTableCacheForConnection(connectionName: string): boolean {
    const prefix = `${connectionName}|`;
    for (const [key, entry] of this._store.tableCache) {
      if (key.startsWith(prefix) && entry.data.length > 0) {
        return true;
      }
    }
    return false;
  }

  async dispose(): Promise<void> {
    this.clearDefinitionCatalogs();
    this._diskLifecycleState.cacheGeneration++;
    this.relationshipRetries.clear();
    try {
      this._diskWatcher?.stop();

      if (this.isDiskPersistenceEnabled() && this._diskStorage) {
        try {
          const prefetchTimestamps =
            this.prefetcher.getConnectionPrefetchTimestamps();
          await this._diskStorage.saveAll(this, prefetchTimestamps);
        } catch (error: unknown) {
          Logger.getInstance().warn(
            '[MetadataCache] Failed to save cache on dispose',
            error,
          );
        } finally {
          try {
            await this._diskStorage.lock.releaseAllOwned();
          } catch (error: unknown) {
            Logger.getInstance().warn(
              '[MetadataCache] Failed to release cache locks on dispose',
              error,
            );
          }
        }
      }
    } finally {
      this._onDidPrefetchProgress.dispose();
      this._onDidPrefetchRefreshDetails.dispose();
      this._onDidInvalidate.dispose();
      this._onDidNeedColumnRecovery.dispose();
      this._onDidExternalRefresh.dispose();
      this._stats.clearAll();
    }
  }

  async clearCache(): Promise<void> {
    this._diskLifecycleState.cacheGeneration++;
    this._columnLoaderState.cacheGeneration =
      this._diskLifecycleState.cacheGeneration;
    const entryCount = this.getTotalEntryCount();
    Logger.getInstance().info(
      `[MetadataCache] Clearing all caches (${entryCount} entries across all maps)`,
    );
    this.clearLocalMetadataState();
    if (this.isDiskPersistenceEnabled() && this._diskStorage) {
      await this._diskStorage.resetGeneration();
    }
  }

  /**
   * Drop in-memory metadata for one connection so the schema tree can reload it.
   * Does not wipe other connections (unlike clearCache).
   */
  clearConnectionMetadata(connectionName: string): void {
    const prefix = `${connectionName}|`;
    const deletePrefixed = <T>(map: Map<string, T>): void => {
      for (const key of Array.from(map.keys())) {
        if (key === connectionName || key.startsWith(prefix)) {
          map.delete(key);
        }
      }
    };

    this._store.dbCache.delete(connectionName);
    deletePrefixed(this._store.schemaCache);
    deletePrefixed(this._store.currentSchemaCache);
    deletePrefixed(this._store.defaultSchemaCache);
    this._store.netezzaSchemasEnabledCache.delete(connectionName);
    deletePrefixed(this._store.databaseSnapshotCache);
    deletePrefixed(this._store.objectDetailsCache);
    deletePrefixed(this._store.tableCache);
    deletePrefixed(this._store.procedureCache);
    deletePrefixed(this._store.columnCache);
    this._store.foreignKeyRelationships.delete(connectionName);
    for (const key of this.relationshipRetries.keys()) {
      if ((JSON.parse(key) as string[])[0] === connectionName) this.relationshipRetries.delete(key);
    }
    deletePrefixed(this._store.tableIdMap);
    deletePrefixed(this._store.typeGroupCache);
    deletePrefixed(this._store.objectsByTypeCache);
    deletePrefixed(this._store.objectLookupIndex);
    deletePrefixed(this._store.tableNameOnlyIndex);
    this._store.deadDatabases.delete(connectionName);

    for (const key of Array.from(this._viewsCatalogLoaded)) {
      if (key.startsWith(prefix)) {
        this._viewsCatalogLoaded.delete(key);
      }
    }
    for (const key of Array.from(this._objectsCatalogLoaded)) {
      if (key.startsWith(prefix)) {
        this._objectsCatalogLoaded.delete(key);
      }
    }
    for (const key of Array.from(this._invalidatedColumnLayerKeys)) {
      if (key.startsWith(prefix)) {
        this._invalidatedColumnLayerKeys.delete(key);
      }
    }

    this._diskLifecycleState.deferredIndexConnections.delete(connectionName);
    this._diskLifecycleState.metadataHydratingConnections.delete(connectionName);
    this._diskLifecycleState.metadataHydratePromises.delete(connectionName);
    this._columnLoaderState.columnsOnDisk.delete(connectionName);
    this._columnLoaderState.columnLayerKeysOnDisk.delete(connectionName);
    this._columnLoaderState.columnsLoadedDatabases.delete(connectionName);
    for (const key of Array.from(this._columnLoaderState.columnLoadPromises.keys())) {
      if (key.startsWith(prefix)) {
        this._columnLoaderState.columnLoadPromises.delete(key);
      }
    }
    for (const key of Array.from(this._columnLoaderState.columnLayerLoadPromises.keys())) {
      if (key.startsWith(prefix)) {
        this._columnLoaderState.columnLayerLoadPromises.delete(key);
      }
    }
    for (const key of Array.from(this._columnLoaderState.parsedColumnFileCache.keys())) {
      if (key.startsWith(prefix)) {
        this._columnLoaderState.parsedColumnFileCache.delete(key);
      }
    }

    this.prefetcher.clearConnectionPrefetchState(connectionName);
    this._stats.clearConnection(connectionName);
    Logger.getInstance().info(
      `[MetadataCache] Cleared in-memory metadata for connection '${connectionName}'`,
    );
    this._onDidInvalidate.fire(connectionName);
  }

  /**
   * Drop an expired connection snapshot from memory and disk before rebuilding
   * it. This prevents stale table layers from surviving a failed refresh and
   * being hydrated again after the next restart.
   */
  async discardExpiredConnectionMetadata(
    connectionName: string,
    lease?: import('../diskStorage/metadataDiskStorage').PrefetchLease,
    expectedPrefetchCompletedAt?: number,
  ): Promise<void> {
    this._diskLifecycleState.cacheGeneration++;
    this._columnLoaderState.cacheGeneration = this._diskLifecycleState.cacheGeneration;
    this.clearConnectionMetadata(connectionName);
    if (!this.isDiskPersistenceEnabled() || !this._diskStorage) {
      return;
    }
    try {
      await this._diskStorage.removeConnection(connectionName, {
        lease,
        expectedPrefetchCompletedAt,
      });
    } catch (error: unknown) {
      Logger.getInstance().warn(
        `[MetadataCache] Failed to remove expired disk metadata for '${connectionName}'`,
        error,
      );
    }
  }

  private resetLocalCacheAfterExternalGeneration(): void {
    this._diskLifecycleState.cacheGeneration++;
    this._columnLoaderState.cacheGeneration = this._diskLifecycleState.cacheGeneration;
    this.clearLocalMetadataState();
  }

  private clearLocalMetadataState(): void {
    this.relationshipRetries.clear();
    this._store.clearLayerMaps();
    this._columnLoaderState.columnsOnDisk.clear();
    this._columnLoaderState.columnLayerKeysOnDisk.clear();
    this._columnLoaderState.columnsLoadedDatabases.clear();
    this._columnLoaderState.columnLoadPromises.clear();
    this._columnLoaderState.columnLayerLoadPromises.clear();
    this._columnLoaderState.parsedColumnFileCache.clear();
    this._diskLifecycleState.deferredIndexConnections.clear();
    this._diskLifecycleState.metadataHydratingConnections.clear();
    this._diskLifecycleState.metadataHydratePromises.clear();
    this._viewsCatalogLoaded.clear();
    this._objectsCatalogLoaded.clear();
    this._invalidatedColumnLayerKeys.clear();
    this.prefetcher.reset();
    this._stats.clearAll();
    this._onDidInvalidate.fire(undefined);
  }

  getDatabases(connectionName: string): DatabaseMetadata[] | undefined {
    return this._layers.getDatabases(connectionName);
  }

  setDatabases(connectionName: string, data: DatabaseMetadata[]): void {
    this._layers.setDatabases(connectionName, data);
    if (this.isNetezzaConnection(connectionName)) {
      const byDatabase = this._store.foreignKeyRelationships.get(connectionName);
      if (byDatabase) {
        const activeDatabases = new Set(
          data
            .map(database => String(database.DATABASE || database.label || ''))
            .filter(Boolean)
            .map(database => this.foreignKeyDatabaseIdentity(connectionName, database)),
        );
        for (const databaseKey of byDatabase.keys()) {
          if (!activeDatabases.has(databaseKey)) {
            byDatabase.delete(databaseKey);
          }
        }
      }
    }
  }

  private foreignKeyDatabaseIdentity(connectionName: string, database: string): string {
    return this.isNetezzaConnection(connectionName)
      ? buildNetezzaCacheDatabasePart(database)
      : database.toUpperCase();
  }

  getForeignKeyRelationshipsForDatabase(
    connectionName: string,
    database: string,
  ): ForeignKeyRelationshipCacheSlice | undefined {
    const slice = this._store.foreignKeyRelationships
      .get(connectionName)
      ?.get(this.foreignKeyDatabaseIdentity(connectionName, database));
    return slice ? {
      database: slice.database,
      references: slice.references.map(reference => ({ ...reference })),
      complete: slice.complete,
      status: slice.status ?? (slice.complete ? 'complete' : 'failed'),
    } : undefined;
  }

  getForeignKeyRelationshipSlices(
    connectionName: string,
  ): ForeignKeyRelationshipCacheSlice[] {
    return [...(this._store.foreignKeyRelationships.get(connectionName)?.values() ?? [])]
      .map(slice => ({
        database: slice.database,
        references: slice.references.map(reference => ({ ...reference })),
        complete: slice.complete,
        status: slice.status ?? (slice.complete ? 'complete' : 'failed'),
      }));
  }

  setForeignKeyRelationshipsForDatabase(
    connectionName: string,
    database: string,
    references: DatabaseForeignKeyColumnReference[],
    complete: boolean,
    status?: import('../foreignKeyRelationships').ForeignKeyRelationshipStatus,
  ): void {
    let byDatabase = this._store.foreignKeyRelationships.get(connectionName);
    if (!byDatabase) {
      byDatabase = new Map();
      this._store.foreignKeyRelationships.set(connectionName, byDatabase);
    }
    const databaseIdentity = this.foreignKeyDatabaseIdentity(connectionName, database);
    const existing = byDatabase.get(databaseIdentity);
    byDatabase.set(databaseIdentity, {
      database,
      // A failed refresh cannot prove that old relationships disappeared.
      // Keep the last known rows but mark the slice incomplete so consumers
      // display its partial state instead of treating it as authoritative.
      references: complete
        ? references.map(reference => ({ ...reference }))
        : (existing?.references ?? references).map(reference => ({ ...reference })),
      complete,
      status: complete ? 'complete' : status ?? 'failed',
    });
  }

  invalidateForeignKeyRelationships(connectionName: string): void {
    this._store.foreignKeyRelationships.delete(connectionName);
    for (const key of this.relationshipRetries.keys()) {
      if ((JSON.parse(key) as string[])[0] === connectionName) this.relationshipRetries.delete(key);
    }
  }

  getSchemas(
    connectionName: string,
    dbName: string,
  ): SchemaMetadata[] | undefined {
    return this._layers.getSchemas(connectionName, dbName);
  }

  setSchemas(
    connectionName: string,
    dbName: string,
    data: SchemaMetadata[],
  ): void {
    this._layers.setSchemas(connectionName, dbName, data);
  }

  getCurrentSchema(
    connectionName: string,
    dbName: string,
  ): string | undefined {
    const key = `${connectionName}|${this.databaseIdentity(connectionName, dbName)}`;
    const entry = this._store.currentSchemaCache.get(key);
    if (!entry) {
      this._stats.recordMiss(connectionName, "schema");
      return undefined;
    }
    if (!this._store.isEntryValid(entry.timestamp)) {
      this._store.currentSchemaCache.delete(key);
      this._stats.recordTtlEviction(connectionName, "schema");
      return undefined;
    }
    this._stats.recordHit(connectionName, "schema");
    return entry.data;
  }

  setCurrentSchema(
    connectionName: string,
    dbName: string,
    schemaName: string,
  ): void {
    const normalizedSchema = schemaName.trim();
    if (!normalizedSchema) {
      return;
    }
    this._store.currentSchemaCache.set(
      `${connectionName}|${this.databaseIdentity(connectionName, dbName)}`,
      { data: normalizedSchema, timestamp: Date.now() },
    );
  }

  invalidateCurrentSchema(connectionName: string, dbName?: string): void {
    if (dbName) {
      this._store.currentSchemaCache.delete(
        `${connectionName}|${this.databaseIdentity(connectionName, dbName)}`,
      );
      return;
    }

    const prefix = `${connectionName}|`;
    for (const key of Array.from(this._store.currentSchemaCache.keys())) {
      if (key.startsWith(prefix)) {
        this._store.currentSchemaCache.delete(key);
      }
    }
  }

  getDefaultSchema(
    connectionName: string,
    dbName: string,
  ): string | undefined {
    const key = `${connectionName}|${this.databaseIdentity(connectionName, dbName)}`;
    const entry = this._store.defaultSchemaCache.get(key);

    // Netezza: DEFSCHEMA is captured with the database layer during prefetch
    // and persisted with it. Prefer that catalog value over any older cached
    // fallback (notably the former `ADMIN` fallback written after a failed
    // live query), so DB.. completion stops re-querying the server.
    if (this.isNetezzaConnection(connectionName)) {
      const databaseEntry = this._store.dbCache.get(connectionName);
      // An exact cache part already carries the catalog spelling, so it must
      // not be folded like unquoted user input.
      const exactPart = isNetezzaExactCachePart(dbName);
      const lookupName = exactPart ? decodeNetezzaCacheDatabasePart(dbName) : dbName;
      const requested = exactPart
        ? createNetezzaCatalogIdentifier(lookupName)
        : createNetezzaUserIdentifier(lookupName);
      const catalogRow = databaseEntry?.data.find((database) => {
        const catalogName = String(database.DATABASE || database.label || '').trim();
        if (!catalogName) {
          return false;
        }
        // `requested.value` is already folded for unquoted input and exact
        // for quoted input, so comparing the raw catalog spelling keeps
        // `baza` -> BAZA and `"MixedCase"` -> MixedCase distinct.
        return catalogName === requested.value;
      });
      const catalogDefaultSchema = typeof catalogRow?.DEFSCHEMA === 'string'
        ? catalogRow.DEFSCHEMA.trim()
        : '';
      if (catalogDefaultSchema) {
        if (!entry || entry.data !== catalogDefaultSchema) {
          this._store.defaultSchemaCache.set(key, {
            data: catalogDefaultSchema,
            timestamp: databaseEntry?.timestamp ?? Date.now(),
          });
        }
        this._stats.recordHit(connectionName, "schema");
        return catalogDefaultSchema;
      }
    }

    if (!entry) {
      this._stats.recordMiss(connectionName, "schema");
      return undefined;
    }
    if (!this._store.isEntryValid(entry.timestamp)) {
      this._store.defaultSchemaCache.delete(key);
      this._stats.recordTtlEviction(connectionName, "schema");
      return undefined;
    }
    this._stats.recordHit(connectionName, "schema");
    return entry.data;
  }

  setDefaultSchema(
    connectionName: string,
    dbName: string,
    schemaName: string,
  ): void {
    const normalizedSchema = schemaName.trim();
    if (!normalizedSchema) {
      return;
    }
    this._store.defaultSchemaCache.set(
      `${connectionName}|${this.databaseIdentity(connectionName, dbName)}`,
      { data: normalizedSchema, timestamp: Date.now() },
    );
  }

  getNetezzaSchemasEnabled(connectionName: string): boolean | undefined {
    const entry = this._store.netezzaSchemasEnabledCache.get(connectionName);
    if (!entry) {
      this._stats.recordMiss(connectionName, "schema");
      return undefined;
    }
    if (!this._store.isEntryValid(entry.timestamp)) {
      this._store.netezzaSchemasEnabledCache.delete(connectionName);
      this._stats.recordTtlEviction(connectionName, "schema");
      return undefined;
    }
    this._stats.recordHit(connectionName, "schema");
    return entry.data;
  }

  setNetezzaSchemasEnabled(connectionName: string, enabled: boolean): void {
    this._store.netezzaSchemasEnabledCache.set(connectionName, {
      data: enabled,
      timestamp: Date.now(),
    });
  }

  invalidateNetezzaSchemasEnabled(connectionName: string): void {
    this._store.netezzaSchemasEnabledCache.delete(connectionName);
  }

  // ========== Per-database snapshot state ==========

  /**
   * Record that every metadata stage for one database completed successfully.
   * This is the authoritative freshness unit for scoped prefetch: a connection
   * may hold a mix of fresh and missing database snapshots.
   */
  markDatabaseSnapshotComplete(
    connectionName: string,
    dbName: string,
    timestamp = Date.now(),
    scope: DatabaseSnapshotScope = 'core',
  ): void {
    this._store.databaseSnapshotCache.set(
      `${connectionName}|${this.databaseIdentity(connectionName, dbName)}`,
      { data: { scope }, timestamp },
    );
  }

  getDatabaseSnapshotState(
    connectionName: string,
    dbName: string,
  ): { timestamp: number; scope: DatabaseSnapshotScope } | undefined {
    const entry = this._store.databaseSnapshotCache.get(
      `${connectionName}|${this.databaseIdentity(connectionName, dbName)}`,
    );
    if (!entry) {
      return undefined;
    }
    return { timestamp: entry.timestamp, scope: entry.data.scope };
  }

  /** Fresh database snapshot according to the configured cache TTL. */
  isDatabaseSnapshotFresh(connectionName: string, dbName: string): boolean {
    const entry = this._store.databaseSnapshotCache.get(
      `${connectionName}|${this.databaseIdentity(connectionName, dbName)}`,
    );
    return entry !== undefined && this._store.isEntryFresh(entry.timestamp);
  }

  /**
   * True only when every reachable database known to the catalog has a fresh
   * per-database snapshot.
   *
   * A scoped refresh (`activeAndPopular`) deliberately warms a subset of the
   * databases, so layer completeness alone must never advertise connection-wide
   * freshness: that would make the eager `connection` scope skip the databases
   * it exists to warm.
   */
  hasCompleteDatabaseCoverage(connectionName: string): boolean {
    const databases = this.getDatabases(connectionName);
    if (!databases || databases.length === 0) {
      return false;
    }
    let liveDatabases = 0;
    for (const database of databases) {
      const dbName = String(database.DATABASE || database.label || '').trim();
      if (!dbName || this.isDatabaseDead(connectionName, dbName)) {
        continue;
      }
      liveDatabases += 1;
      if (!this.isDatabaseSnapshotFresh(connectionName, dbName)) {
        return false;
      }
    }
    return liveDatabases > 0;
  }

  invalidateDatabaseSnapshot(connectionName: string, dbName?: string): void {
    if (dbName !== undefined) {
      this._store.databaseSnapshotCache.delete(
        `${connectionName}|${this.databaseIdentity(connectionName, dbName)}`,
      );
      return;
    }
    const prefix = `${connectionName}|`;
    for (const key of Array.from(this._store.databaseSnapshotCache.keys())) {
      if (key.startsWith(prefix)) {
        this._store.databaseSnapshotCache.delete(key);
      }
    }
  }

  /** Snapshot states persisted in the disk manifest/index. */
  getDatabaseSnapshotStates(
    connectionName?: string,
  ): Record<string, DatabaseSnapshotDiskState> {
    const states: Record<string, DatabaseSnapshotDiskState> = {};
    const prefix = connectionName !== undefined ? `${connectionName}|` : undefined;
    for (const [key, entry] of this._store.databaseSnapshotCache) {
      if (prefix && !key.startsWith(prefix)) {
        continue;
      }
      const database = key.slice(key.indexOf('|') + 1);
      if (!database) {
        continue;
      }
      states[database] = {
        prefetchCompletedAt: entry.timestamp,
        scope: entry.data.scope,
      };
    }
    return states;
  }

  restoreDatabaseSnapshotStates(
    connectionName: string,
    states: Record<string, DatabaseSnapshotDiskState> | undefined,
  ): void {
    if (!states) {
      return;
    }
    for (const [database, state] of Object.entries(states)) {
      if (!database || typeof state?.prefetchCompletedAt !== 'number') {
        continue;
      }
      this._store.databaseSnapshotCache.set(
        `${connectionName}|${this.databaseIdentity(connectionName, database)}`,
        {
          data: { scope: state.scope === 'full' ? 'full' : 'core' },
          timestamp: state.prefetchCompletedAt,
        },
      );
    }
  }

  // ========== Optional object details ==========

  setObjectDetails(
    connectionName: string,
    key: string,
    details: ObjectDetails,
  ): void {
    const normalizedKey = this.normalizeObjectDetailsKey(connectionName, key);
    if (!normalizedKey) {
      return;
    }
    this._store.objectDetailsCache.set(
      `${connectionName}|${normalizedKey}`,
      { data: { ...details }, timestamp: Date.now() },
    );
  }

  getObjectDetails(
    connectionName: string,
    key: string,
  ): ObjectDetails | undefined {
    const normalizedKey = this.normalizeObjectDetailsKey(connectionName, key);
    if (!normalizedKey) {
      return undefined;
    }
    const entry = this._store.objectDetailsCache.get(`${connectionName}|${normalizedKey}`);
    if (!entry) {
      return undefined;
    }
    if (!this._store.isEntryValid(entry.timestamp)) {
      this._store.objectDetailsCache.delete(`${connectionName}|${normalizedKey}`);
      return undefined;
    }
    return entry.data;
  }

  getObjectDetailsForDatabase(
    connectionName: string,
    dbName: string,
  ): Array<{ key: string; details: ObjectDetails }> {
    const database = this.databaseIdentity(connectionName, dbName).toUpperCase();
    const prefix = `${connectionName}|`;
    const result: Array<{ key: string; details: ObjectDetails }> = [];
    for (const [fullKey, entry] of this._store.objectDetailsCache) {
      if (!fullKey.startsWith(prefix)) {
        continue;
      }
      const key = fullKey.slice(prefix.length);
      const layerDatabase = key.includes('..')
        ? key.slice(0, key.indexOf('..'))
        : key.split('.')[0];
      if (layerDatabase.toUpperCase() !== database) {
        continue;
      }
      if (!this._store.isEntryValid(entry.timestamp)) {
        continue;
      }
      result.push({ key, details: entry.data });
    }
    return result;
  }

  invalidateObjectDetails(connectionName: string, keyPrefix?: string): void {
    const prefix = `${connectionName}|`;
    const normalizedPrefix = keyPrefix
      ? this.normalizeObjectDetailsKey(connectionName, keyPrefix)
      : undefined;
    for (const key of Array.from(this._store.objectDetailsCache.keys())) {
      if (!key.startsWith(prefix)) {
        continue;
      }
      if (normalizedPrefix && !key.slice(prefix.length).startsWith(normalizedPrefix)) {
        continue;
      }
      this._store.objectDetailsCache.delete(key);
    }
  }

  private normalizeObjectDetailsKey(
    connectionName: string,
    key: string,
  ): string | undefined {
    const trimmed = key.trim();
    if (!trimmed) {
      return undefined;
    }
    if (!this.isNetezzaConnection(connectionName)) {
      return trimmed.toUpperCase();
    }
    const parts = trimmed.split('.');
    if (parts.length < 3) {
      return trimmed.toUpperCase();
    }
    const database = isNetezzaExactCachePart(parts[0])
      ? decodeNetezzaCacheDatabasePart(parts[0])
      : parts[0];
    const schema = parts.length === 3 ? parts[1] : '';
    const table = parts[parts.length - 1];
    return [
      createNetezzaUserIdentifier(database).value,
      schema,
      createNetezzaUserIdentifier(table).value,
    ].join('.');
  }

  // ========== Comment patches after COMMENT ON ==========

  /**
   * Patch an object comment without a catalog round-trip.
   * Returns false when the object is not cached (the caller should not force a
   * refresh on behalf of a comment statement).
   */
  updateObjectComment(
    connectionName: string,
    dbName: string,
    schemaName: string | undefined,
    objectName: string,
    comment: string,
  ): boolean {
    const normalizedComment = normalizeCompletionDescription(comment);
    const normalizedObject = objectName.trim().toUpperCase();
    if (!normalizedObject) {
      return false;
    }
    const database = this.databaseIdentity(connectionName, dbName).toUpperCase();
    const prefix = `${connectionName}|`;
    let changed = false;

    for (const [fullKey, entry] of this._store.tableCache) {
      if (!fullKey.startsWith(prefix)) {
        continue;
      }
      const layerKey = fullKey.slice(prefix.length);
      const layerDatabase = isNetezzaExactCachePart(layerKey.split('.')[0])
        ? decodeNetezzaCacheDatabasePart(layerKey.split('.')[0])
        : layerKey.split('.')[0];
      if (layerDatabase.toUpperCase() !== database) {
        continue;
      }
      const layerSchema = parseDbSchemaCacheKey(layerKey).schemaName || '';
      for (const item of entry.data) {
        const itemName = (extractLabel(item) || item.OBJNAME || item.TABLENAME || '').toUpperCase();
        if (itemName !== normalizedObject) {
          continue;
        }
        const itemSchema = (item.SCHEMA || layerSchema || '').trim();
        if (schemaName && itemSchema.toUpperCase() !== schemaName.trim().toUpperCase()) {
          continue;
        }
        item.DESCRIPTION = normalizedComment;
        changed = true;
      }
    }

    return changed;
  }

  /** Patch one column comment without a catalog round-trip. */
  updateColumnComment(
    connectionName: string,
    dbName: string,
    schemaName: string | undefined,
    tableName: string,
    columnName: string,
    comment: string,
  ): boolean {
    const normalizedComment = normalizeCompletionDescription(comment);
    const normalizedTable = tableName.trim().toUpperCase();
    const normalizedColumn = columnName.trim().toUpperCase();
    if (!normalizedTable || !normalizedColumn) {
      return false;
    }
    const database = this.databaseIdentity(connectionName, dbName).toUpperCase();
    const prefix = `${connectionName}|`;
    let changed = false;

    for (const [fullKey, entry] of this._store.columnCache) {
      if (!fullKey.startsWith(prefix)) {
        continue;
      }
      const layerKey = fullKey.slice(prefix.length);
      const doubleDot = layerKey.indexOf('..');
      const layerDatabase = doubleDot > 0 ? layerKey.slice(0, doubleDot) : layerKey.split('.')[0];
      if ((isNetezzaExactCachePart(layerDatabase)
        ? decodeNetezzaCacheDatabasePart(layerDatabase)
        : layerDatabase
      ).toUpperCase() !== database) {
        continue;
      }
      const remainder = doubleDot > 0 ? layerKey.slice(doubleDot + 2) : layerKey.split('.').slice(2).join('.');
      if (remainder.toUpperCase() !== normalizedTable) {
        continue;
      }
      if (schemaName) {
        const layerSchema = doubleDot > 0 ? '' : layerKey.split('.')[1] || '';
        if (layerSchema.toUpperCase() !== schemaName.trim().toUpperCase()) {
          continue;
        }
      }
      for (const column of entry.data) {
        if ((column.ATTNAME || '').toUpperCase() !== normalizedColumn) {
          continue;
        }
        column.documentation = normalizedComment;
        changed = true;
      }
    }

    return changed;
  }

  /** Patch one procedure comment without a catalog round-trip. */
  updateProcedureComment(
    connectionName: string,
    dbName: string,
    schemaName: string | undefined,
    procedureName: string,
    comment: string,
  ): boolean {
    const normalizedComment = normalizeCompletionDescription(comment);
    const normalizedProcedure = procedureName.trim().toUpperCase();
    if (!normalizedProcedure) {
      return false;
    }
    const database = this.databaseIdentity(connectionName, dbName).toUpperCase();
    const prefix = `${connectionName}|`;
    let changed = false;

    for (const [fullKey, entry] of this._store.procedureCache) {
      if (!fullKey.startsWith(prefix)) {
        continue;
      }
      const layerKey = fullKey.slice(prefix.length);
      const layerDatabase = layerKey.split('.')[0];
      if ((isNetezzaExactCachePart(layerDatabase)
        ? decodeNetezzaCacheDatabasePart(layerDatabase)
        : layerDatabase
      ).toUpperCase() !== database) {
        continue;
      }
      const layerSchema = parseDbSchemaCacheKey(layerKey).schemaName || '';
      for (const procedure of entry.data) {
        if (procedure.PROCEDURE.trim().toUpperCase() !== normalizedProcedure) {
          continue;
        }
        if (schemaName
          && (procedure.SCHEMA || layerSchema || '').toUpperCase() !== schemaName.trim().toUpperCase()) {
          continue;
        }
        procedure.DESCRIPTION = normalizedComment;
        changed = true;
      }
    }

    return changed;
  }


  getProcedures(
    connectionName: string,
    key: string,
  ): ProcedureMetadata[] | undefined {
    return this._layers.getProcedures(connectionName, key);
  }

  getProceduresAllSchemas(
    connectionName: string,
    dbName: string,
  ): ProcedureMetadata[] | undefined {
    return this._layers.getProceduresAllSchemas(connectionName, dbName);
  }

  getProceduresForDatabase(
    connectionName: string,
    dbName: string,
  ): ProcedureMetadata[] | undefined {
    return this._layers.getProceduresForDatabase(connectionName, dbName);
  }

  setProcedures(
    connectionName: string,
    key: string,
    data: ProcedureMetadata[],
  ): void {
    this._layers.setProcedures(connectionName, key, data);
  }

  getTables(connectionName: string, key: string): TableMetadata[] | undefined {
    return this._layers.getTables(connectionName, key);
  }

  isViewsCatalogLoaded(connectionName: string, cacheKey: string): boolean {
    return this._layers.isViewsCatalogLoaded(connectionName, cacheKey);
  }

  markViewsCatalogLoaded(connectionName: string, cacheKey: string): void {
    this._layers.markViewsCatalogLoaded(connectionName, cacheKey);
  }

  areViewsCatalogLoadedForDatabase(
    connectionName: string,
    dbName: string,
  ): boolean {
    return this._layers.areViewsCatalogLoadedForDatabase(
      connectionName,
      dbName,
    );
  }

  isObjectsCatalogLoaded(
    connectionName: string,
    layerKey: string,
    objType: string,
  ): boolean {
    return this._layers.isObjectsCatalogLoaded(connectionName, layerKey, objType);
  }

  markObjectsCatalogLoaded(
    connectionName: string,
    layerKey: string,
    objType: string,
  ): void {
    this._layers.markObjectsCatalogLoaded(connectionName, layerKey, objType);
  }

  markPrefetchObjectTypesCatalogLoaded(
    connectionName: string,
    layerKey: string,
  ): void {
    this._layers.markPrefetchObjectTypesCatalogLoaded(connectionName, layerKey);
  }

  isProcedureCatalogLoaded(
    connectionName: string,
    dbName: string,
  ): boolean {
    return this._layers.isProcedureCatalogLoaded(connectionName, dbName);
  }

  markProcedureCatalogLoaded(
    connectionName: string,
    dbName: string,
  ): void {
    this._layers.markProcedureCatalogLoaded(connectionName, dbName);
  }

  areObjectsCatalogLoadedForDatabase(
    connectionName: string,
    dbName: string,
    objType: string,
  ): boolean {
    return this._layers.areObjectsCatalogLoadedForDatabase(
      connectionName,
      dbName,
      objType,
    );
  }

  deriveTypeGroupsFromCache(
    connectionName: string,
    dbName: string,
  ): string[] | undefined {
    return this._layers.deriveTypeGroupsFromCache(connectionName, dbName);
  }

  getTablesAllSchemas(
    connectionName: string,
    dbName: string,
  ): TableMetadata[] | undefined {
    return this._layers.getTablesAllSchemas(connectionName, dbName);
  }

  setTables(
    connectionName: string,
    key: string,
    data: TableMetadata[],
    idMap: Map<string, number>,
    options?: { deferIndexes?: boolean },
  ): void {
    this._layers.setTables(connectionName, key, data, idMap, options);
  }

  getObjectsWithSchema(
    connectionName: string,
    dbName: string,
  ): ObjectWithSchema[] {
    return this._layers.getObjectsWithSchema(connectionName, dbName);
  }

  getObjectsByType(
    connectionName: string,
    dbName: string,
    objType: string,
  ): ObjectWithSchema[] | undefined {
    return this._layers.getObjectsByType(connectionName, dbName, objType);
  }

  getColumns(
    connectionName: string,
    key: string,
  ): ColumnMetadata[] | undefined {
    return this._layers.getColumns(connectionName, key);
  }

  setColumns(
    connectionName: string,
    key: string,
    data: ColumnMetadata[],
  ): void {
    this._invalidatedColumnLayerKeys.delete(`${connectionName}|${key}`);
    this._layers.setColumns(connectionName, key, data);
  }

  invalidateTableColumns(
    connectionName: string,
    database: string,
    schema: string | undefined,
    tableName: string,
  ): void {
    const exactNetezza = this.isNetezzaConnection(connectionName);
    if (exactNetezza) {
      // Table DDL can change outgoing constraints and incoming constraints
      // whose source lives in another database. Invalidate the connection
      // index so the next ordinary metadata refresh rebuilds all DB slices.
      this.invalidateForeignKeyRelationships(connectionName);
    }
    const cacheDatabase = exactNetezza
      ? buildNetezzaCacheDatabasePart(database)
      : database;
    const cacheOptions = exactNetezza ? { preserveCase: true } : undefined;
    const directKey = buildColumnCacheKey(
      cacheDatabase,
      schema,
      tableName,
      cacheOptions,
    );
    const aggregateKey = buildColumnCacheKey(
      cacheDatabase,
      undefined,
      tableName,
      cacheOptions,
    );
    this._store.columnCache.delete(`${connectionName}|${directKey}`);
    this._store.columnCache.delete(`${connectionName}|${aggregateKey}`);
    this._invalidatedColumnLayerKeys.add(`${connectionName}|${directKey}`);
    this._invalidatedColumnLayerKeys.add(`${connectionName}|${aggregateKey}`);
    this.invalidateObjectDetails(
      connectionName,
      `${database}.${schema ?? ''}.${tableName}`,
    );
  }

  /** Notify tree/LSP subscribers after a precise cache mutation. */
  notifyMetadataChanged(connectionName?: string): void {
    this._onDidInvalidate.fire(connectionName);
  }

  getColumnsAnySchema(
    connectionName: string,
    dbName: string,
    tableName: string,
  ): ColumnMetadata[] | undefined {
    return this._layers.getColumnsAnySchema(connectionName, dbName, tableName);
  }

  findTableId(connectionName: string, lookupKey: string): number | undefined {
    ensureTableIndexesBuilt(
      this._store,
      this._diskLifecycleState.deferredIndexConnections,
      connectionName,
    );
    return this._layers.findTableId(connectionName, lookupKey);
  }

  getTypeGroups(connectionName: string, dbName: string): string[] | undefined {
    return this._layers.getTypeGroups(connectionName, dbName);
  }

  hasCachedTypeGroups(connectionName: string, dbName: string): boolean {
    return this._layers.hasCachedTypeGroups(connectionName, dbName);
  }

  setTypeGroups(connectionName: string, dbName: string, types: string[]): void {
    this._layers.setTypeGroups(connectionName, dbName, types);
  }

  findObjectWithType(
    connectionName: string,
    dbName: string,
    schemaName: string | undefined,
    objectName: string,
  ): CachedObjectInfo | undefined {
    ensureTableIndexesBuilt(
      this._store,
      this._diskLifecycleState.deferredIndexConnections,
      connectionName,
    );
    return this._layers.findObjectWithType(
      connectionName,
      dbName,
      schemaName,
      objectName,
    );
  }

  invalidateSchema(
    connectionName: string,
    dbName: string,
    schemaName?: string,
  ): void {
    const exactNetezza = this.isNetezzaConnection(connectionName);
    if (exactNetezza) {
      this.invalidateForeignKeyRelationships(connectionName);
    }
    const databaseKey = exactNetezza
      ? buildNetezzaCacheDatabasePart(dbName)
      : dbName;
    const normalizedSchema = exactNetezza && schemaName !== undefined
      ? schemaName
      : schemaName;
    this.invalidateDatabaseSnapshot(connectionName, dbName);
    this.invalidateObjectDetails(
      connectionName,
      schemaName !== undefined ? `${dbName}.${schemaName}` : dbName,
    );
    invalidateSchemaCore(
      {
        store: this._store,
        stats: this._stats,
        viewsCatalogLoaded: this._viewsCatalogLoaded,
        objectsCatalogLoaded: this._objectsCatalogLoaded,
        isEntryValid: (timestamp) => this._store.isEntryValid(timestamp),
        onInvalidated: () => this._onDidInvalidate.fire(connectionName),
      },
      connectionName,
      databaseKey,
      normalizedSchema,
      exactNetezza
        ? {
            layerKey: buildDbSchemaCacheKey(databaseKey, normalizedSchema),
            allSchemasKey: buildDbSchemaCacheKey(databaseKey),
            databaseKey,
          }
        : undefined,
    );
    this.invalidateCurrentSchema(connectionName, dbName);
  }

  search(term: string, connectionName?: string, options?: SearchIndexOptions): SearchResult[] {
    return searchMetadataIndex(this, term, { ...options, connectionName: connectionName ?? options?.connectionName });
  }

  private getEntriesByLayer(): Record<CacheLayer, number> {
    return {
      database: this._store.dbCache.size,
      schema: this._store.schemaCache.size,
      table: this._store.tableCache.size,
      column: this._store.columnCache.size,
      procedure: this._store.procedureCache.size,
      typeGroup: this._store.typeGroupCache.size,
      objectsByType: this._store.objectsByTypeCache.size,
      objectLookup: this._store.objectLookupIndex.size,
    };
  }

  recordLiveMetadataQuery(connectionName: string, source: string): void {
    this._stats.recordLiveQuery(connectionName, source);
  }

  getStatsSnapshot(connectionName: string): CacheStatsSnapshot | undefined {
    const entriesByLayer = this.getEntriesByLayer();
    for (const [layer, count] of Object.entries(entriesByLayer)) {
      this._stats.recordEntriesByLayer(connectionName, layer as CacheLayer, count);
    }
    const snapshot = this._stats.getSnapshot(connectionName, this.getTotalEntryCount());
    if (!snapshot) {
      return snapshot;
    }

    const config = getExtensionConfiguration();
    const memoryBudget =
      config.get<number>('metadataCache.memoryWarningBytes', 268_435_456) ??
      268_435_456;
    if (
      memoryBudget > 0 &&
      snapshot.estimatedMemoryBytes > memoryBudget
    ) {
      Logger.getInstance().warn(
        `[MetadataCache] Estimated memory ${snapshot.estimatedMemoryBytes} bytes exceeds budget ${memoryBudget} for ${connectionName}`,
      );
    }
    return snapshot;
  }

  logStats(connectionName: string): void {
    const entriesByLayer = this.getEntriesByLayer();
    for (const [layer, count] of Object.entries(entriesByLayer)) {
      this._stats.recordEntriesByLayer(connectionName, layer as CacheLayer, count);
    }
    this._stats.logSummary(connectionName, this.getTotalEntryCount());
  }

  async prefetchColumnsForSchema(
    connectionName: string,
    dbName: string,
    schemaName: string | undefined,
    runQueryFn: QueryRunnerRawFn,
  ): Promise<void> {
    if (!this.supportsLegacyMetadataPrefetch(connectionName)) {
      return;
    }
    return prefetchDelegation.prefetchColumnsForSchema(
      this.prefetchDeps,
      connectionName,
      dbName,
      schemaName,
      runQueryFn,
    );
  }

  async prefetchAllObjects(
    connectionName: string,
    runQueryFn: QueryRunnerRawFn,
    databases?: string[],
  ): Promise<void> {
    if (!this.supportsLegacyMetadataPrefetch(connectionName)) {
      return;
    }
    return prefetchDelegation.prefetchAllObjects(
      this.prefetchDeps,
      connectionName,
      runQueryFn,
      databases,
    );
  }

  hasAllObjectsPrefetchTriggered(connectionName: string): boolean {
    return prefetchDelegation.hasAllObjectsPrefetchTriggered(
      this.prefetchDeps,
      connectionName,
    );
  }

  hasConnectionPrefetchTriggered(connectionName: string): boolean {
    return prefetchDelegation.hasConnectionPrefetchTriggered(
      this.prefetchDeps,
      connectionName,
    );
  }

  isConnectionPrefetchFresh(connectionName: string): boolean {
    const freshByTimestamp = prefetchDelegation.isConnectionPrefetchFresh(
      this.prefetchDeps,
      connectionName,
    );
    // A complete disk snapshot exposes its database layer immediately, while
    // the remaining metadata layers are hydrated in the background. The
    // manifest's complete/fresh marker is authoritative during that window;
    // verify the in-memory snapshot once hydration has finished.
    if (freshByTimestamp && this.isConnectionMetadataHydrating(connectionName)) {
      return true;
    }
    const complete = this.verifyCompleteSnapshot(connectionName, false);
    // "Cached layers are usable and fresh" is what authoring paths (linter,
    // completion, FK recovery) need. Connection-wide *coverage* is a separate
    // question owned by the prefetch gate (`hasCompleteDatabaseCoverage`),
    // because a scoped warm-up legitimately leaves unused databases lazy.
    const fresh = freshByTimestamp && complete;
    if (!fresh) {
      Logger.getInstance().debug(
        `[MetadataCache] Freshness: connection=${connectionName} timestamp=${this.prefetcher.getConnectionPrefetchTimestamp(connectionName) ?? 'absent'} ttlMs=${this._store.cacheTtl} coreComplete=${complete} timestampFresh=${freshByTimestamp}`,
      );
    }
    return fresh;
  }

  getLastPrefetchAttemptTime(connectionName: string): number | undefined {
    return prefetchDelegation.getLastPrefetchAttemptTime(
      this.prefetchDeps,
      connectionName,
    );
  }

  async tryAcquirePrefetchLock(connectionName: string): Promise<import('../diskStorage/metadataDiskStorage').PrefetchLease | undefined> {
    return prefetchDelegation.tryAcquirePrefetchLock(
      this.prefetchDeps,
      connectionName,
    );
  }

  hasConnectionPrefetchInProgress(connectionName: string): boolean {
    return prefetchDelegation.hasConnectionPrefetchInProgress(
      this.prefetchDeps,
      connectionName,
    );
  }

  async releasePrefetchLock(lease: import('../diskStorage/metadataDiskStorage').PrefetchLease | undefined): Promise<void> {
    return prefetchDelegation.releasePrefetchLock(
      this.prefetchDeps,
      lease,
    );
  }

  private async onExternalCacheUpdate(
    connectionNames: string[],
  ): Promise<void> {
    return onExternalCacheUpdate(this.diskLifecycleDeps, connectionNames);
  }

  private getSnapshotMissingStages(connectionName: string): string[] {
    const missingStages: string[] = [];
    const dbEntry = this._store.dbCache.get(connectionName);
    if (!dbEntry || dbEntry.data.length === 0) {
      missingStages.push('databases');
    }

    const prefix = `${connectionName}|`;
    const hasLayer = (
      cache: Map<string, PerKeyEntry<readonly unknown[]>>,
    ): boolean => {
      for (const [key, entry] of cache) {
        if (key.startsWith(prefix) && entry.data.length > 0) {
          return true;
        }
      }
      return false;
    };

    const hasProcedureLayer = (): boolean => {
      for (const [key] of this._store.procedureCache) {
        if (key.startsWith(prefix)) {
          return true;
        }
      }
      return false;
    };

    if (!hasLayer(this._store.schemaCache)) {
      missingStages.push('schemas');
    }
    if (!hasLayer(this._store.tableCache)) {
      missingStages.push('objects');
    }
    if (!hasProcedureLayer()) {
      missingStages.push('procedures');
    }
    return missingStages;
  }

  verifyStagesComplete(connectionName: string): boolean {
    return this.getSnapshotMissingStages(connectionName).length === 0;
  }

  getSnapshotCompletenessReport(
    connectionName: string,
  ): MetadataSnapshotCompletenessReport {
    const metadataMissingStages = this.getSnapshotMissingStages(connectionName);
    const maxReportedMissingColumnKeys = 100;
    const columnLayers = this.getColumnLayerCompleteness(connectionName);
    const report = evaluateCompleteness({
      databaseLoaded: !metadataMissingStages.includes('databases'),
      schemaLoaded: !metadataMissingStages.includes('schemas'),
      objectsLoaded: !metadataMissingStages.includes('objects'),
      proceduresLoaded: !metadataMissingStages.includes('procedures'),
      // Type groups are optional for the historical full-snapshot contract.
      typeGroupsLoaded: true,
      expectedColumnKeys: columnLayers.expectedColumnKeys,
      loadedColumnKeys: columnLayers.loadedColumnKeys,
    });
    const stageNames: Record<string, string> = {
      database: 'databases',
      schema: 'schemas',
      objects: 'objects',
      procedures: 'procedures',
    };
    const allMissingColumnKeys = report.missingColumnKeys;

    const missingStages = report.missingStages.map(stage => stageNames[stage] ?? stage);

    return {
      complete: report.complete,
      missingStages,
      missingColumnKeys: allMissingColumnKeys.slice(0, maxReportedMissingColumnKeys),
      missingColumnCount: allMissingColumnKeys.length,
    };
  }

  getMissingColumnLayerKeys(connectionName: string): string[] {
    return this.getColumnLayerCompleteness(connectionName).missingColumnKeys;
  }

  /**
   * Every column layer the cached table catalog implies for this connection.
   * Persistence uses it to tell a fully materialized database (safe to rewrite)
   * from one that was only partially hydrated into RAM.
   */
  getExpectedColumnLayerKeys(connectionName: string): string[] {
    return this.getColumnLayerCompleteness(connectionName).expectedColumnKeys;
  }

  private getColumnLayerCompleteness(connectionName: string): {
    expectedColumnKeys: string[];
    loadedColumnKeys: ReadonlySet<string>;
    missingColumnKeys: string[];
  } {
    const expectedColumnKeys = new Set<string>();
    const loadedColumnKeys = new Set<string>();
    const missingColumnKeys = new Set<string>();
    const prefix = `${connectionName}|`;
    for (const [fullKey, entry] of this._store.tableCache) {
      if (!fullKey.startsWith(prefix)) {
        continue;
      }
      const layerKey = fullKey.slice(prefix.length);
      const parsedLayer = parseDbSchemaCacheKey(layerKey);
      const dbName = layerKey.split('.')[0];
      const schemaName = parsedLayer.schemaName ?? '';
      if (!dbName) {
        continue;
      }

      for (const table of entry.data) {
        const objType = String(
          table.objType
            ?? table.TYPE
            ?? inferCachedTableLikeType(table),
        ).toUpperCase();
        if (
          objType !== 'TABLE'
          && objType !== 'VIEW'
          && objType !== 'EXTERNAL TABLE'
        ) {
          continue;
        }
        const tableName = extractLabel(table);
        if (!tableName) {
          continue;
        }
        const schema = typeof table.SCHEMA === 'string' && table.SCHEMA.trim().length > 0
          ? table.SCHEMA
          : schemaName;
        const columnKey = buildColumnCacheKey(
          dbName,
          schema || undefined,
          tableName,
          this.isNetezzaConnection(connectionName)
            ? { preserveCase: true }
            : undefined,
        );
        expectedColumnKeys.add(columnKey);
        const columnsLoadedInMemory = this._store.columnCache.has(`${connectionName}|${columnKey}`);
        // Column files are intentionally hydrated lazily after the metadata
        // manifest. A database-level file alone is not enough, though: it may
        // predate a newly discovered table. Require the exact persisted layer.
        const columnsAvailableOnDisk = this.hasColumnLayerOnDisk(connectionName, columnKey);
        if (columnsLoadedInMemory || columnsAvailableOnDisk) {
          loadedColumnKeys.add(columnKey);
        } else {
          missingColumnKeys.add(columnKey);
        }
      }
    }
    return {
      expectedColumnKeys: [...expectedColumnKeys],
      loadedColumnKeys,
      missingColumnKeys: [...missingColumnKeys],
    };
  }

  removeTableObjectByColumnKey(connectionName: string, columnKey: string): boolean {
    const prefix = `${connectionName}|`;
    let removed = false;

    for (const [fullKey, entry] of [...this._store.tableCache.entries()]) {
      if (!fullKey.startsWith(prefix)) {
        continue;
      }
      const layerKey = fullKey.slice(prefix.length);
      const parsedLayer = parseDbSchemaCacheKey(layerKey);
      const dbName = layerKey.split('.')[0];
      const schemaName = parsedLayer.schemaName;
      const remaining = entry.data.filter((table) => {
        const tableName = extractLabel(table);
        if (!tableName) {
          return true;
        }
        const schema = typeof table.SCHEMA === 'string' && table.SCHEMA.trim().length > 0
          ? table.SCHEMA
          : schemaName;
        const candidateKey = buildColumnCacheKey(
          dbName,
          schema,
          tableName,
          this.isNetezzaConnection(connectionName) ? { preserveCase: true } : undefined,
        );
        if (candidateKey !== columnKey) {
          return true;
        }
        removed = true;
        return false;
      });
      if (remaining.length === entry.data.length) {
        continue;
      }

      const idMap = new Map<string, number>();
      for (const table of remaining) {
        const tableName = extractLabel(table);
        if (!tableName || typeof table.OBJID !== 'number') {
          continue;
        }
        const schema = typeof table.SCHEMA === 'string' && table.SCHEMA.trim().length > 0
          ? table.SCHEMA
          : schemaName;
        idMap.set(
          buildIdLookupKey(parsedLayer.dbName, schema, tableName),
          table.OBJID,
        );
      }
      this.setTables(connectionName, layerKey, remaining, idMap);
    }

    return removed;
  }

  verifyCompleteSnapshot(connectionName: string, logMissing = true): boolean {
    const report = this.getSnapshotCompletenessReport(connectionName);
    if (report.complete) {
      return true;
    }

    if (logMissing && report.missingColumnCount > 0) {
      Logger.getInstance().warn(
        `[MetadataCache] Snapshot incomplete for ${connectionName}: missing columns for `
        + `${report.missingColumnKeys[0] ?? '<unreported>'} `
        + `(${report.missingColumnCount} missing column layer(s) total)`,
      );
    }
    if (logMissing && report.missingStages.length > 0) {
      Logger.getInstance().warn(
        `[MetadataCache] Snapshot incomplete for ${connectionName}: missing stage(s) `
        + report.missingStages.join(', '),
      );
    }
    return false;
  }

  async checkpointSave(connectionName: string, lease?: import('../diskStorage/metadataDiskStorage').PrefetchLease): Promise<void> {
    if (
      !this.isDiskPersistenceEnabled()
      || !this._diskStorage
      || !this.supportsLegacyMetadataPrefetch(connectionName)
    ) {
      return;
    }

    const prefetchCompletedAt = Date.now();
    this._diskWatcher?.markConnection(connectionName, prefetchCompletedAt);
    await this._diskStorage.saveConnection(
      this,
      connectionName,
      prefetchCompletedAt,
      { isComplete: false, lease },
    );
    Logger.getInstance().debug(
      `[MetadataCache] Checkpoint saved for ${connectionName}`,
    );
  }

  async saveConnectionToDiskAfterPrefetch(
    connectionName: string,
    hadError: boolean,
    lease: import('../diskStorage/metadataDiskStorage').PrefetchLease,
  ): Promise<void> {
    if (
      hadError
      || !this.isDiskPersistenceEnabled()
      || !this._diskStorage
      || !this.supportsLegacyMetadataPrefetch(connectionName)
    ) {
      return;
    }

    if (!this.verifyCompleteSnapshot(connectionName)) {
      return;
    }

    const prefetchCompletedAt =
      this.prefetcher.getConnectionPrefetchTimestamp(connectionName) ??
      Date.now();
    this._diskWatcher?.markConnection(connectionName, prefetchCompletedAt);
    await this._diskStorage.saveConnection(
      this,
      connectionName,
      prefetchCompletedAt,
      { isComplete: true, lease },
    );
  }

  /** Retry only optional FK reads; preserve the original core snapshot timestamp. */
  async refreshIncompleteForeignKeyRelationships(
    connectionName: string,
    runner: DisposableQueryRunnerRawFn,
  ): Promise<void> {
    let lease: import('../diskStorage/metadataDiskStorage').PrefetchLease | undefined;
    const generation = this._diskLifecycleState.cacheGeneration;
    let ownsRefresh = false;
    try {
      await this.whenConnectionMetadataHydrated(connectionName);
      if (!this.isNetezzaConnection(connectionName)
        || !this.isConnectionPrefetchFresh(connectionName)
        || this.relationshipRefreshes.has(connectionName)) return;
      const needsRecovery = (this.getDatabases(connectionName) ?? []).some(database => {
        const name = String(database.DATABASE || database.label || '');
        const slice = this.getForeignKeyRelationshipsForDatabase(connectionName, name);
        const retry = this.relationshipRetries.get(JSON.stringify([connectionName, name]));
        return !slice?.complete && slice?.status !== 'unavailable'
          && (!retry || (retry.attempts < 2 && Date.now() - retry.at >= PREFETCH_RETRY_BACKOFF_MS));
      });
      if (!needsRecovery) return;
      this.relationshipRefreshes.add(connectionName);
      ownsRefresh = true;
      lease = await this.tryAcquirePrefetchLock(connectionName);
      if (!lease || !this.isCacheGenerationCurrent(generation) || !this.isConnectionPrefetchFresh(connectionName)) return;
      const timestamp = this.prefetcher.getConnectionPrefetchTimestamp(connectionName);
      let changed = false;
      for (const database of this.getDatabases(connectionName) ?? []) {
        const name = String(database.DATABASE || database.label || '');
        const previous = this.getForeignKeyRelationshipsForDatabase(connectionName, name);
        if (previous?.complete || previous?.status === 'unavailable') continue;
        const key = JSON.stringify([connectionName, name]);
        const retry = this.relationshipRetries.get(key);
        if (retry && (retry.attempts >= 2 || Date.now() - retry.at < PREFETCH_RETRY_BACKOFF_MS)) continue;
        this.relationshipRetries.set(key, { attempts: (retry?.attempts ?? 0) + 1, at: Date.now() });
        try {
          const result = await runWithMetadataQueryConcurrencyLimit(connectionName, () => runner(
            NZ_QUERIES.listForeignKeyColumnReferences(createNetezzaCatalogIdentifier(name)),
            { source: 'connection-prefetch', kind: 'column-relations', database: name, reason: 'foreign-key-recovery' },
          ));
          if (!this.isCacheGenerationCurrent(generation) || !this.isConnectionPrefetchFresh(connectionName)
            || this.prefetcher.getConnectionPrefetchTimestamp(connectionName) !== timestamp) return;
          if (!result) throw new Error('FK catalog returned no result');
          const references = normalizeForeignKeyRelationshipRows(queryResultToRows(result), name);
          const databaseKey = buildNetezzaCacheDatabasePart(name);
          await this.ensureColumnsLoaded(connectionName, databaseKey);
          if (!this.isConnectionPrefetchFresh(connectionName) || !this.isCacheGenerationCurrent(generation)
            || this.prefetcher.getConnectionPrefetchTimestamp(connectionName) !== timestamp) return;
          this.setForeignKeyRelationshipsForDatabase(connectionName, name, references, true);
          const referencesByColumn = new Map<string, import('../../contracts/database').DatabaseForeignKeyColumnReference[]>();
          for (const reference of references) {
            const columnKey = buildColumnCacheKey(databaseKey, reference.fromSchema, reference.fromTable, { preserveCase: true });
            const key = JSON.stringify([`${connectionName}|${columnKey}`, reference.fromColumn]);
            const matching = referencesByColumn.get(key) ?? [];
            matching.push(reference);
            referencesByColumn.set(key, matching);
          }
          for (const [columnKey, entry] of this._store.columnCache) {
            if (!columnKey.startsWith(`${connectionName}|${databaseKey}.`)) continue;
            for (const column of entry.data) {
              column.joinReferences = referencesByColumn.get(JSON.stringify([columnKey, column.ATTNAME])) ?? [];
            }
          }
          changed = true;
        } catch (error: unknown) {
          if (!this.isCacheGenerationCurrent(generation) || !this.isConnectionPrefetchFresh(connectionName)
            || this.prefetcher.getConnectionPrefetchTimestamp(connectionName) !== timestamp) return;
          this.setForeignKeyRelationshipsForDatabase(connectionName, name, [], false,
            isForeignKeyCatalogUnavailable(error) ? 'unavailable' : 'failed');
          Logger.getInstance().warn('[MetadataCache] FK recovery failed', error);
          changed = true;
        }
      }
      if (changed && this.isCacheGenerationCurrent(generation)) {
        await this.saveConnectionToDiskAfterPrefetch(connectionName, false, lease);
        this._onDidExternalRefresh.fire(connectionName);
      }
    } finally {
      if (ownsRefresh) this.relationshipRefreshes.delete(connectionName);
      try {
        if (lease) await this.releasePrefetchLock(lease);
      } finally {
        await runner.dispose?.();
      }
    }
  }

  triggerDatabasePrefetch(
    connectionName: string,
    database: string,
    runQueryFn: DisposableQueryRunnerRawFn,
    options?: DatabasePrefetchOptions,
  ): Promise<void> {
    if (!this.supportsLegacyMetadataPrefetch(connectionName)) {
      return Promise.resolve();
    }
    return this.prefetcher.triggerDatabasePrefetch(
      connectionName,
      database,
      runQueryFn,
      options,
    );
  }

  hasDatabasePrefetchInProgress(connectionName: string, database: string): boolean {
    return this.prefetcher.hasDatabasePrefetchInProgress(connectionName, database);
  }

  getDatabasePrefetchTimestamp(connectionName: string, database: string): number | undefined {
    return this.prefetcher.getDatabasePrefetchTimestamp(connectionName, database);
  }

  triggerConnectionPrefetch(
    connectionName: string,
    runQueryFn: DisposableQueryRunnerRawFn,
    options?: ConnectionPrefetchOptions,
  ): void {
    if (!this.supportsLegacyMetadataPrefetch(connectionName)) {
      return;
    }
    prefetchDelegation.triggerConnectionPrefetch(
      this.prefetchDeps,
      connectionName,
      runQueryFn,
      options,
    );
  }

  /**
   * Publish a diagnostics card for a connection that never ran catalog SQL in
   * this session (fresh cache, suppressed circuit, lock held elsewhere).
   *
   * Callers that short-circuit on `isConnectionPrefetchFresh` would otherwise
   * leave the Schema Refresh Details panel with a card for the first
   * connection only.
   */
  recordConnectionPrefetchSkipped(
    connectionName: string,
    reason: MetadataPrefetchSkipReason,
  ): void {
    if (!this.supportsLegacyMetadataPrefetch(connectionName)) {
      return;
    }
    this.prefetcher.recordConnectionPrefetchSkipped(connectionName, reason);
  }

  triggerFullColumnPrefetch(
    connectionName: string,
    runQueryFn: QueryRunnerRawFn,
  ): void {
    if (!this.supportsLegacyMetadataPrefetch(connectionName)) {
      return;
    }
    this.prefetcher.triggerFullColumnPrefetch(connectionName, runQueryFn);
  }

  getRawDatabaseEntry(
    connectionName: string,
  ): { data: DatabaseMetadata[]; timestamp: number } | undefined {
    return this._store.dbCache.get(connectionName);
  }

  getAllCacheKeys(): string[] {
    const keys = new Set<string>();
    for (const key of this._store.dbCache.keys()) {
      keys.add(key);
    }
    for (const key of this._store.schemaCache.keys()) {
      keys.add(key);
    }
    for (const key of this._store.tableCache.keys()) {
      keys.add(key);
    }
    for (const key of this._store.columnCache.keys()) {
      keys.add(key);
    }
    for (const key of this._store.procedureCache.keys()) {
      keys.add(key);
    }
    for (const key of this._store.typeGroupCache.keys()) {
      keys.add(key);
    }
    return [...keys];
  }

  async prefetchColumnsForDatabase(
    connectionName: string,
    dbName: string,
    runQueryFn: QueryRunnerRawFn,
  ): Promise<void> {
    if (!this.supportsLegacyMetadataPrefetch(connectionName)) {
      return;
    }
    return prefetchDelegation.prefetchColumnsForDatabase(
      this.prefetchDeps,
      connectionName,
      dbName,
      runQueryFn,
    );
  }

  public get _typeGroupCache(): Map<string, PerKeyEntry<string[]>> {
    return this._store.typeGroupCache;
  }

  public get _objectsByTypeCache(): Map<
    string,
    PerKeyEntry<ObjectWithSchema[]>
  > {
    return this._store.objectsByTypeCache;
  }

  public get _schemaCache(): Map<string, PerKeyEntry<SchemaMetadata[]>> {
    return this._store.schemaCache;
  }

  public get _tableCache(): Map<string, PerKeyEntry<TableMetadata[]>> {
    return this._store.tableCache;
  }

  public get _columnCache(): Map<string, PerKeyEntry<ColumnMetadata[]>> {
    return this._store.columnCache;
  }

  public get _procedureCache(): Map<string, PerKeyEntry<ProcedureMetadata[]>> {
    return this._store.procedureCache;
  }

  public get _objectDetailsCache(): Map<string, PerKeyEntry<ObjectDetails>> {
    return this._store.objectDetailsCache;
  }

  public get _tableIdMap(): Map<string, PerKeyEntry<Map<string, number>>> {
    return this._store.tableIdMap;
  }

  get dbCache(): Map<string, { data: DatabaseMetadata[]; timestamp: number }> {
    return this._store.dbCache;
  }

  get schemaCache(): Map<string, PerKeyEntry<SchemaMetadata[]>> {
    return this._store.schemaCache;
  }

  get tableCache(): Map<string, PerKeyEntry<TableMetadata[]>> {
    return this._store.tableCache;
  }

  get procedureCache(): Map<string, PerKeyEntry<ProcedureMetadata[]>> {
    return this._store.procedureCache;
  }

  get columnCache(): Map<string, PerKeyEntry<ColumnMetadata[]>> {
    return this._store.columnCache;
  }

  get tableIdMap(): Map<string, PerKeyEntry<Map<string, number>>> {
    return this._store.tableIdMap;
  }

  get typeGroupCache(): Map<string, PerKeyEntry<string[]>> {
    return this._store.typeGroupCache;
  }
}
