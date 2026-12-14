/**
 * Shared metadata cache read/write helpers for schema explorer and completion.
 */

import { buildColumnCacheKey } from '../columnRowMapping';
import {
  buildDbSchemaCacheKey,
  buildNetezzaDbSchemaCacheKey,
  isNetezzaExactCachePart,
} from '../helpers';
import type { ColumnMetadata, TableMetadata } from '../types';
import type { MetadataCachePort } from './metadataCachePort';
import { mergeAndSetTables } from './tableLikeMerge';

/** Above this count, skip loading entire per-DB column files from disk (use per-table fetch). */
export const LARGE_DB_TABLE_LIKE_OBJECT_THRESHOLD = 500;

/** Object types stored in tableCache and eligible for schema-tree cache-first reads. */
export const TABLE_CACHE_OBJECT_TYPES = new Set<string>([
  'TABLE',
  'VIEW',
  'NICKNAME',
  'ALIAS',
  'SYNONYM',
  'EXTERNAL TABLE',
  'FOREIGN TABLE',
  'DYNAMIC TABLE',
  'SEQUENCE',
  'MATERIALIZED VIEW',
  'MATERIALIZED QUERY TABLE',
  'SYSTEM VIEW',
  'SYSTEM TABLE',
  'GLOBAL TEMP TABLE',
]);

export function isTableCacheObjectType(objType: string | undefined): boolean {
  return objType ? TABLE_CACHE_OBJECT_TYPES.has(objType.toUpperCase()) : false;
}

export function buildObjectsCatalogLoadedKey(
  connectionName: string,
  layerKey: string,
  objType: string,
): string {
  return `${connectionName}|${layerKey}|${objType.toUpperCase()}`;
}

export function buildProcedureCatalogLoadedKey(
  connectionName: string,
  dbName: string,
): string {
  const normalizedDb = isNetezzaExactCachePart(dbName)
    ? dbName
    : dbName.toUpperCase();
  return `${connectionName}|${normalizedDb}|PROCEDURE`;
}

export function buildSchemaCacheKey(
    dbName: string,
    schemaName?: string,
    options?: { preserveCase?: boolean; exactNetezza?: boolean },
): string {
  return buildDbSchemaCacheKey(dbName, schemaName, options);
}

/**
 * Read table-like objects for a schema-specific or all-schemas (DB..) scope.
 */
export function getTablesForScope(
  cache: MetadataCachePort,
  connectionName: string,
  dbName: string,
  schemaName?: string,
): TableMetadata[] | undefined {
  const isNetezza =
    typeof cache.isNetezzaConnection === 'function' &&
    cache.isNetezzaConnection(connectionName);
  const caseSensitive =
    typeof cache.isCaseSensitiveCatalogConnection === 'function' &&
    cache.isCaseSensitiveCatalogConnection(connectionName);
  const cacheKey = isNetezza
    ? buildNetezzaDbSchemaCacheKey(dbName, schemaName)
    : buildSchemaCacheKey(dbName, schemaName, caseSensitive ? { preserveCase: true } : undefined);
  if (schemaName) {
    const direct = cache.getTables(connectionName, cacheKey);
    if (direct !== undefined) {
      return direct;
    }
    // Older snapshots and database-level type-group refreshes may only have
    // the DB.. aggregate. Recover the requested schema from it instead of
    // reporting a cache miss (DB.. completion resolves to DEFSCHEMA).
    const aggregate = cache.getTablesAllSchemas(connectionName, dbName);
    if (aggregate && aggregate.length > 0) {
      const requestedSchema = caseSensitive ? schemaName : schemaName.toUpperCase();
      const matching = aggregate.filter((item) =>
        typeof item.SCHEMA === 'string'
        && (caseSensitive
          ? item.SCHEMA === requestedSchema
          : item.SCHEMA.trim().toUpperCase() === requestedSchema),
      );
      if (matching.length > 0) {
        return matching;
      }
    }
    return direct;
  }

  const direct = cache.getTables(connectionName, cacheKey);
  if (direct !== undefined && direct.length > 0) {
    return direct;
  }
  const allSchemas = cache.getTablesAllSchemas(connectionName, dbName);
  if (allSchemas !== undefined) {
    return allSchemas;
  }
  // A complete snapshot may legitimately contain zero objects. The catalog
  // flag turns that negative result into an authoritative cache hit instead
  // of a repeated live query.
  if (cache.isObjectsCatalogLoaded?.(connectionName, cacheKey, 'TABLE') === true) {
    return [];
  }
  return direct;
}

/**
 * Explorer refresh: merge one object type into the schema cache key.
 */
export function refreshTableLikeTypeForSchema(
  cache: MetadataCachePort,
  connectionName: string,
  dbName: string,
  schemaName: string | undefined,
  objType: string,
  tables: readonly TableMetadata[],
  buildIdMap: (merged: TableMetadata[]) => Map<string, number>,
): TableMetadata[] {
  const isNetezza =
    typeof cache.isNetezzaConnection === 'function' &&
    cache.isNetezzaConnection(connectionName);
  const preserveCase =
    typeof cache.isCaseSensitiveCatalogConnection === 'function' &&
    cache.isCaseSensitiveCatalogConnection(connectionName);
  const schemaKey = isNetezza
    ? buildNetezzaDbSchemaCacheKey(dbName, schemaName)
    : buildSchemaCacheKey(dbName, schemaName, preserveCase ? { preserveCase: true } : undefined);
  return mergeAndSetTables(
    cache,
    connectionName,
    schemaKey,
    tables,
    objType,
    buildIdMap,
    { preserveCase },
  );
}

/**
 * Column cache is usable in the schema tree when it is either an explicit
 * negative layer or contains the PK flags required for tree badges.
 *
 * An empty array is different from `undefined`: it records a completed
 * catalog lookup that found no columns. Treating it as a miss would make each
 * tree expansion repeat the same catalog query indefinitely.
 */
export function hasTreeReadyColumnCache(
  columns: ColumnMetadata[] | undefined,
): columns is ColumnMetadata[] {
  return Boolean(
    columns
    && (columns.length === 0 || columns[0].isPk !== undefined),
  );
}

/** Normalize column rows before writing to cache (avoids stale-cache refetch loops). */
export function normalizeColumnCacheEntry(
  col: Pick<
    ColumnMetadata,
    | 'ATTNAME'
    | 'FORMAT_TYPE'
    | 'label'
    | 'kind'
    | 'detail'
    | 'documentation'
    | 'isPk'
    | 'isFk'
    | 'isDistributionKey'
    | 'isNotNull'
    | 'colDefault'
  >,
): ColumnMetadata {
  return {
    ATTNAME: col.ATTNAME,
    FORMAT_TYPE: col.FORMAT_TYPE,
    label: col.label,
    kind: col.kind,
    detail: col.detail,
    documentation: col.documentation,
    isPk: col.isPk ?? false,
    isFk: col.isFk ?? false,
    isDistributionKey: col.isDistributionKey ?? false,
    // `undefined` stays undefined: it marks a layer that never read the flag,
    // while a nullable column is an explicit `false`.
    ...(col.isNotNull === undefined ? {} : { isNotNull: col.isNotNull }),
    ...(col.colDefault === undefined ? {} : { colDefault: col.colDefault ?? null }),
  };
}

/** Ensure column layers are loaded from disk (when enabled) and return cached columns. */
export async function getColumnsForTableObject(
  cache: MetadataCachePort,
  connectionName: string,
  dbName: string,
  schemaName: string | undefined,
  tableName: string,
): Promise<ColumnMetadata[] | undefined> {
  const columnKey = buildColumnCacheKey(dbName, schemaName, tableName);
  await cache.ensureColumnsLoadedForTableKey(connectionName, columnKey);
  return cache.getColumns(connectionName, columnKey);
}

/**
 * Write column metadata for a table object into the cache.
 */
export function setColumnsForTableObject(
  cache: MetadataCachePort,
  connectionName: string,
  dbName: string,
  schemaName: string | undefined,
  tableName: string,
  columns: ColumnMetadata[],
): void {
  const columnKey = buildColumnCacheKey(dbName, schemaName, tableName);
  cache.setColumns(connectionName, columnKey, columns);
}
