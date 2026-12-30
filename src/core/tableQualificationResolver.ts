import type { ConnectionManager } from "./connectionManager";
import type { MetadataCache } from "../metadataCache";
import type { ObjectWithSchema } from "../metadata/types";
import { extractLabel } from "../metadata/helpers";
import {
  formatQualifiedObjectName,
  quoteIdentifierForKind,
  stripIdentifierQuoting,
} from "../utils/identifierUtils";
import type { DatabaseKind } from "../contracts/database";

export interface TableQualificationRequest {
  database?: string;
  schema?: string;
  name: string;
  documentUri?: string;
  databaseKind?: DatabaseKind;
}

export interface QualificationProposal {
  database: string;
  schema: string;
  name: string;
  qualifiedText: string;
  isPreferred?: boolean;
}

export interface TableQualificationResolverDeps {
  metadataCache: MetadataCache;
  connectionManager: ConnectionManager;
  defaultConnectionName?: string;
}

const MAX_PROPOSALS = 6;

export function proposeTableQualification(
  deps: TableQualificationResolverDeps,
  request: TableQualificationRequest,
): QualificationProposal[] {
  const connectionName = resolveConnectionName(deps, request.documentUri);
  if (!connectionName) {
    return [];
  }

  const databaseKind = resolveDatabaseKind(deps, connectionName, request.databaseKind);
  const tableName = normalizeLookupIdentifier(request.name, databaseKind);
  if (!tableName || (request.database && request.schema)) {
    return [];
  }

  const database = normalizeLookupIdentifier(request.database, databaseKind);
  const schema = normalizeLookupIdentifier(request.schema, databaseKind);

  // MySQL uses DATABASE.TABLE as its complete two-part object name. It must
  // never be treated as a partially qualified schema.table reference.
  if (databaseKind === "mysql" && database && !schema) {
    return [];
  }
  const effectiveDb = resolveEffectiveDatabase(
    deps,
    connectionName,
    request.documentUri,
  );

  if (database) {
    return buildSchemaProposals(
      deps,
      connectionName,
      database,
      request.name,
      tableName,
      request.database ?? database,
      databaseKind,
    );
  }

  if (schema) {
    if (databaseKind === "mysql") {
      return buildMysqlProposals(
        deps,
        connectionName,
        schema,
        request.name,
        tableName,
        effectiveDb,
      );
    }
    return buildDatabaseProposals(
      deps,
      connectionName,
      schema,
      request.name,
      tableName,
      effectiveDb,
      request.schema ?? schema,
      databaseKind,
    );
  }

  if (!effectiveDb) {
    return [];
  }

  if (databaseKind === "mysql") {
    return buildMysqlProposals(
      deps,
      connectionName,
      effectiveDb,
      request.name,
      tableName,
      effectiveDb,
    );
  }

  return buildSchemaProposals(
    deps,
    connectionName,
    effectiveDb,
    request.name,
    tableName,
    effectiveDb,
    databaseKind,
  );
}

/** One edit, including adjacent transposition, without a catalog-wide distance matrix. */
function isNearName(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length !== b.length) {
    return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
  }
  return a.slice(i + 1) === b.slice(i + 1)
    || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
}

/** Explicit-only SQL006 suggestions from the document's cached catalog. */
export function suggestCachedTableNames(
  deps: TableQualificationResolverDeps,
  request: TableQualificationRequest,
): string[] {
  const connection = resolveConnectionName(deps, request.documentUri);
  if (!connection || request.name.length < 3) return [];
  const kind = resolveDatabaseKind(deps, connection, request.databaseKind);
  const database = request.database || resolveEffectiveDatabase(deps, connection, request.documentUri);
  if (!database) return [];
  const preferredSchema = request.schema || resolvePreferredSchema(deps, connection, database);
  // Without a known active schema, a bare replacement name could point at an
  // object from a different schema and still fail SQL006. MySQL uses the
  // database as its schema, so its resolved database is the safe fallback.
  const schema = preferredSchema || (kind === "mysql" ? request.database || database : undefined);
  if (!schema) return [];
  const target = request.name.toUpperCase();
  const matches = new Set<string>();
  for (const object of deps.metadataCache.getObjectsWithSchema(connection, database)) {
    if (!equalName(schema, object.schema)) continue;
    const type = object.item.objType ?? object.item.TYPE;
    if (type && !/^(?:TABLE|VIEW|MATERIALIZED VIEW)$/i.test(type)) continue;
    const name = getObjectName(object);
    if (!name || !isNearName(target, name.toUpperCase())) continue;
    const quoted = quoteIdentifierForKind(name, kind);
    if (target === name.toUpperCase()) return [quoted];
    matches.add(quoted);
    if (matches.size > MAX_PROPOSALS) return [];
  }
  return [...matches].sort();
}

function buildSchemaProposals(
  deps: TableQualificationResolverDeps,
  connectionName: string,
  database: string,
  originalTableName: string,
  tableLookupName: string,
  displayDatabase: string,
  databaseKind: DatabaseKind | undefined,
): QualificationProposal[] {
  const preferredSchema = resolvePreferredSchema(deps, connectionName, database);
  const objects = deps.metadataCache.getObjectsWithSchema(connectionName, database);
  const schemaCandidates = findSchemaCandidates(objects, tableLookupName);
  const canonicalTableName = findCanonicalTableName(objects, tableLookupName);
  const resolvedPreferredSchema = preferredSchema
    ?? schemaCandidates.find((schema) => equalName(schema, "ADMIN"));
  const schemas = schemaCandidates.length > 0
    ? schemaCandidates
    : resolvedPreferredSchema
      ? [resolvedPreferredSchema]
      : [];

  return toSchemaProposals(
    displayDatabase,
    schemas,
    canonicalTableName ?? originalTableName,
    resolvedPreferredSchema,
    databaseKind,
  );
}

function buildDatabaseProposals(
  deps: TableQualificationResolverDeps,
  connectionName: string,
  schema: string,
  originalTableName: string,
  tableLookupName: string,
  effectiveDb: string | undefined,
  displaySchema: string,
  databaseKind: DatabaseKind | undefined,
): QualificationProposal[] {
  const dbCandidates = findDatabaseCandidates(
    deps,
    connectionName,
    schema,
    tableLookupName,
  );
  const databases = dbCandidates.length > 0
    ? dbCandidates
    : effectiveDb
      ? [effectiveDb]
      : [];
  const canonicalTableName = databases
    .map((database) => findCanonicalTableName(
      deps.metadataCache.getObjectsWithSchema(connectionName, database),
      tableLookupName,
      schema,
    ))
    .find((name): name is string => !!name);

  return dedupeProposals(
    databases.map((database) => {
      const isPreferred = !!effectiveDb && equalName(database, effectiveDb);
      return {
        database,
        schema: displaySchema,
        name: canonicalTableName ?? originalTableName,
        qualifiedText: formatQualifiedObjectName(
          database,
          displaySchema,
          canonicalTableName ?? originalTableName,
          databaseKind,
        ),
        isPreferred,
      };
    }),
  ).slice(0, MAX_PROPOSALS);
}

function toSchemaProposals(
  database: string,
  schemas: readonly string[],
  tableName: string,
  preferredSchema: string | undefined,
  databaseKind: DatabaseKind | undefined,
): QualificationProposal[] {
  return dedupeProposals(
    schemas.map((schema) => {
      const isPreferred = !!preferredSchema && equalName(schema, preferredSchema);
      return {
        database,
        schema,
        name: tableName,
        qualifiedText: formatQualifiedObjectName(
          database,
          schema,
          tableName,
          databaseKind,
        ),
        isPreferred,
      };
    }),
  )
    .sort((left, right) => Number(!!right.isPreferred) - Number(!!left.isPreferred))
    .slice(0, MAX_PROPOSALS);
}

function buildMysqlProposals(
  deps: TableQualificationResolverDeps,
  connectionName: string,
  database: string,
  originalTableName: string,
  tableLookupName: string,
  effectiveDatabase: string | undefined,
): QualificationProposal[] {
  const objects = deps.metadataCache.getObjectsWithSchema(connectionName, database);
  const matchingObjects = objects.filter((objectInfo) =>
    equalName(getObjectName(objectInfo), tableLookupName),
  );
  const metadataSchema = matchingObjects[0]?.schema;
  const metadataTableName = matchingObjects[0]
    ? getObjectName(matchingObjects[0])
    : undefined;
  const databaseName = matchingObjects.length > 0
    ? database
    : effectiveDatabase && equalName(effectiveDatabase, database)
      ? effectiveDatabase
      : database;

  if (matchingObjects.length === 0 && !databaseName) {
    return [];
  }

  return [{
    database: databaseName,
    schema: metadataSchema ?? "",
    name: metadataTableName ?? originalTableName,
    qualifiedText: formatQualifiedObjectName(
      databaseName,
      metadataSchema,
      metadataTableName ?? originalTableName,
      "mysql",
    ),
    isPreferred: !!effectiveDatabase && equalName(databaseName, effectiveDatabase),
  }];
}

function findSchemaCandidates(
  objects: ObjectWithSchema[],
  tableLookupName: string,
): string[] {
  const schemas: string[] = [];
  const seen = new Set<string>();
  for (const objectInfo of objects) {
    const objectName = getObjectName(objectInfo);
    if (!objectName || !equalName(objectName, tableLookupName)) {
      continue;
    }
    const schema = objectInfo.schema;
    const key = schema.toUpperCase();
    if (!seen.has(key)) {
      seen.add(key);
      schemas.push(schema);
    }
  }
  return schemas;
}

function findCanonicalTableName(
  objects: ObjectWithSchema[],
  tableLookupName: string,
  schema?: string,
): string | undefined {
  const matchingObject = objects.find((objectInfo) =>
    (!schema || equalName(objectInfo.schema, schema))
    && equalName(getObjectName(objectInfo), tableLookupName),
  );
  return matchingObject ? getObjectName(matchingObject) : undefined;
}

function findDatabaseCandidates(
  deps: TableQualificationResolverDeps,
  connectionName: string,
  schema: string,
  tableLookupName: string,
): string[] {
  const dbNames = getCachedDatabaseNames(deps.metadataCache, connectionName);
  const matches: string[] = [];
  for (const dbName of dbNames) {
    const objects = deps.metadataCache.getObjectsWithSchema(connectionName, dbName);
    if (
      objects.some(
        (objectInfo) =>
          equalName(objectInfo.schema, schema) &&
          equalName(getObjectName(objectInfo), tableLookupName),
      )
    ) {
      matches.push(dbName);
    }
  }
  return matches;
}

function getObjectName(objectInfo: ObjectWithSchema): string | undefined {
  return (
    objectInfo.item.OBJNAME ||
    objectInfo.item.TABLENAME ||
    extractLabel(objectInfo.item)
  );
}

function resolvePreferredSchema(
  deps: TableQualificationResolverDeps,
  connectionName: string,
  database: string,
): string | undefined {
  return (
    deps.metadataCache.getCurrentSchema(connectionName, database) ||
    getConfiguredSchema(deps.connectionManager.getConnectionMetadata(connectionName))
  );
}

function getConfiguredSchema(
  details: ReturnType<ConnectionManager["getConnectionMetadata"]>,
): string | undefined {
  if (!details) {
    return undefined;
  }
  const detailRecord = details as unknown as Record<string, unknown>;
  const schema = detailRecord.schema;
  if (typeof schema === "string" && schema.trim()) {
    return schema.trim();
  }
  const searchPath = details.options?.searchPath;
  if (typeof searchPath === "string") {
    return searchPath.split(",")[0]?.trim() || undefined;
  }
  return undefined;
}

function resolveEffectiveDatabase(
  deps: TableQualificationResolverDeps,
  connectionName: string,
  documentUri: string | undefined,
): string | undefined {
  const documentDb = documentUri
    ? deps.connectionManager.getDocumentDatabase(documentUri)
    : undefined;
  if (documentDb?.trim()) {
    return documentDb.trim();
  }

  const details = deps.connectionManager.getConnectionMetadata(connectionName);
  if (details?.database?.trim()) {
    return details.database.trim();
  }

  const cachedDbNames = getCachedDatabaseNames(deps.metadataCache, connectionName);
  return cachedDbNames.length === 1 ? cachedDbNames[0] : undefined;
}

function resolveConnectionName(
  deps: TableQualificationResolverDeps,
  documentUri: string | undefined,
): string | undefined {
  return (
    deps.defaultConnectionName ||
    deps.connectionManager.resolveConnectionName?.(documentUri) ||
    deps.connectionManager.getActiveConnectionName() ||
    undefined
  );
}

function resolveDatabaseKind(
  deps: TableQualificationResolverDeps,
  connectionName: string,
  requestedKind: DatabaseKind | undefined,
): DatabaseKind | undefined {
  return requestedKind ?? deps.connectionManager.getConnectionDatabaseKind?.(connectionName);
}

function getCachedDatabaseNames(
  metadataCache: MetadataCache,
  connectionName: string,
): string[] {
  const dbs = metadataCache.getDatabases(connectionName);
  if (!dbs) {
    return [];
  }
  return dbs
    .map((db) => db.DATABASE || (typeof db.label === "string" ? db.label : undefined))
    .filter((dbName): dbName is string => !!dbName)
    .map((dbName) => dbName.toUpperCase());
}

function normalizeLookupIdentifier(
  value: string | undefined,
  databaseKind?: DatabaseKind,
): string | undefined {
  if (!value) {
    return undefined;
  }
  const normalized = stripIdentifierQuoting(value, databaseKind);
  return normalized.trim() || undefined;
}

function equalName(
  left: string | undefined,
  right: string | undefined,
): boolean {
  return !!left && !!right && left.toUpperCase() === right.toUpperCase();
}

function dedupeProposals(
  proposals: QualificationProposal[],
): QualificationProposal[] {
  const seen = new Set<string>();
  const unique: QualificationProposal[] = [];
  for (const proposal of proposals) {
    const key = proposal.qualifiedText.toUpperCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    unique.push(proposal);
  }
  return unique;
}
