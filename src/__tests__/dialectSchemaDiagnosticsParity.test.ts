import { jest } from '@jest/globals';
import { describe, expect, it } from '@jest/globals';

jest.unmock('chevrotain');

import type { DatabaseKind } from '../contracts/database';
import { getDatabaseSqlAuthoring } from '../core/sqlAuthoringRegistry';
import type { ConnectionManager } from '../core/connectionManager';
import type { MetadataTableInfoResponse } from '../lsp/protocol';
import type { MetadataCache } from '../metadataCache';
import type { ColumnMetadata } from '../metadata/types';
import {
  LspSchemaProvider,
  type LspSchemaProviderBridge,
} from '../server/lspSchemaProvider';
import { MetadataCacheSchemaProvider } from '../sqlParser/metadataCacheAdapter';
import type { SchemaProvider } from '../sqlParser/schemaProvider';
import { SqlValidator } from '../sqlParser/validator';

/**
 * TQ09 diagnostics parity: SQL003 (unknown qualifier/alias) and SQL004
 * (unknown column) behave the same when validation reads metadata through
 * either production schema-provider path: the extension host's
 * MetadataCacheSchemaProvider or the LSP server's LspSchemaProvider.
 */
const DOC_URI = 'file:///dialect-diagnostics-parity.sql';
const CONNECTION = 'CONN_1';

interface DialectFixture {
  kind: DatabaseKind;
  database: string;
  schema?: string;
  table: string;
  tableSql: string;
  columns: Array<{ name: string; dataType: string }>;
  knownColumn: string;
  unknownColumn: string;
  cleanSql: string;
}

const DIALECTS: DialectFixture[] = [
  {
    kind: 'postgresql',
    database: 'APPDB',
    schema: 'public',
    table: 'orders',
    tableSql: 'public.orders',
    columns: [
      { name: 'id', dataType: 'INTEGER' },
      { name: 'total', dataType: 'NUMERIC(10,2)' },
      { name: 'status', dataType: 'VARCHAR(20)' },
    ],
    knownColumn: 'id',
    unknownColumn: 'missing_col',
    cleanSql: 'SELECT id, total FROM public.orders',
  },
  {
    kind: 'oracle',
    database: 'ORCL',
    schema: 'HR',
    table: 'ORDERS',
    tableSql: 'HR.ORDERS',
    columns: [
      { name: 'ID', dataType: 'NUMBER(10)' },
      { name: 'TOTAL', dataType: 'NUMBER(10,2)' },
      { name: 'STATUS', dataType: 'VARCHAR2(20)' },
    ],
    knownColumn: 'ID',
    unknownColumn: 'MISSING_COL',
    cleanSql: 'SELECT ID, TOTAL FROM HR.ORDERS',
  },
  {
    kind: 'db2',
    database: 'TESTDB',
    schema: 'DB2INST1',
    table: 'EMPLOYEES',
    tableSql: 'DB2INST1.EMPLOYEES',
    columns: [
      { name: 'ID', dataType: 'INTEGER' },
      { name: 'TOTAL', dataType: 'DECIMAL(10,2)' },
      { name: 'STATUS', dataType: 'VARCHAR(20)' },
    ],
    knownColumn: 'ID',
    unknownColumn: 'MISSING_COL',
    cleanSql: 'SELECT ID, TOTAL FROM DB2INST1.EMPLOYEES',
  },
  {
    kind: 'mysql',
    database: 'appdb',
    table: 'orders',
    tableSql: 'appdb.orders',
    columns: [
      { name: 'id', dataType: 'INT' },
      { name: 'total', dataType: 'DECIMAL(10,2)' },
      { name: 'status', dataType: 'VARCHAR(20)' },
    ],
    knownColumn: 'id',
    unknownColumn: 'missing_col',
    cleanSql: 'SELECT id, total FROM appdb.orders',
  },
  {
    kind: 'mssql',
    database: 'AppDb',
    schema: 'dbo',
    table: 'Orders',
    tableSql: 'dbo.Orders',
    columns: [
      { name: 'Id', dataType: 'INT' },
      { name: 'Total', dataType: 'DECIMAL(10,2)' },
      { name: 'Status', dataType: 'NVARCHAR(20)' },
    ],
    knownColumn: 'Id',
    unknownColumn: 'MissingCol',
    cleanSql: 'SELECT Id, Total FROM dbo.Orders',
  },
];

function createLspProvider(fixture: DialectFixture): SchemaProvider {
  const tableInfo: MetadataTableInfoResponse = {
    exists: true,
    table: fixture.table,
    database: fixture.database,
    schema: fixture.schema,
    columns: fixture.columns.map((column) => ({
      name: column.name,
      type: column.dataType,
    })),
  };

  const bridge: LspSchemaProviderBridge = {
    findCachedTableInfo: (documentUri, table, database, schema) => {
      if (documentUri !== DOC_URI) return undefined;
      if (table.toUpperCase() !== fixture.table.toUpperCase()) return undefined;
      if (database && database.toUpperCase() !== fixture.database.toUpperCase()) {
        return undefined;
      }
      if (
        schema &&
        (fixture.schema ?? '').toUpperCase() !== schema.toUpperCase()
      ) {
        return undefined;
      }
      return tableInfo;
    },
    hasAnyTableInfo: (documentUri) => documentUri === DOC_URI,
    hasCachedTableListForDatabase: (documentUri, database) =>
      documentUri === DOC_URI &&
      database.toUpperCase() === fixture.database.toUpperCase(),
    getCachedQualificationProposals: () => [],
  };

  return new LspSchemaProvider(bridge, DOC_URI, fixture.database, fixture.kind);
}

function createMetadataProvider(fixture: DialectFixture): SchemaProvider {
  const columns = fixture.columns.map(
    (column) =>
      ({
        ATTNAME: column.name,
        FORMAT_TYPE: column.dataType,
      }) as ColumnMetadata,
  );
  const tableList = [{ OBJNAME: fixture.table }];
  const expectedKey = `${fixture.database}.${fixture.schema ?? ''}.${fixture.table}`.toUpperCase();

  const cache = {
    getDatabases: jest.fn(() => [{ DATABASE: fixture.database }]),
    getTables: jest.fn((_connectionName: string, key: string) => {
      const normalized = key
        .replace(/\.$/, '')
        .toUpperCase();
      return normalized === `${fixture.database}.${fixture.schema ?? ''}`.toUpperCase()
        ? tableList
        : undefined;
    }),
    getTablesAllSchemas: jest.fn((_connectionName: string, database: string) =>
      database.toUpperCase() === fixture.database.toUpperCase()
        ? tableList
        : undefined,
    ),
    getColumns: jest.fn((_connectionName: string, key: string) =>
      key.toUpperCase() === expectedKey ? columns : undefined,
    ),
    getColumnsAnySchema: jest.fn(
      (_connectionName: string, database: string, table: string) =>
        database.toUpperCase() === fixture.database.toUpperCase() &&
        table.toUpperCase() === fixture.table.toUpperCase()
          ? columns
          : undefined,
    ),
    getObjectsWithSchema: jest.fn(() => []),
  } as unknown as MetadataCache;

  const connectionManager = {
    getActiveConnectionName: jest.fn(() => CONNECTION),
    getConnectionForExecution: jest.fn(() => CONNECTION),
    getDocumentDatabase: jest.fn(() => fixture.database),
    getConnectionMetadata: jest.fn(() => ({
      name: CONNECTION,
      host: 'host',
      database: fixture.database,
      user: 'user',
    })),
  } as unknown as ConnectionManager;

  return new MetadataCacheSchemaProvider(cache, connectionManager);
}

function diagnosticSummary(
  provider: SchemaProvider,
  fixture: DialectFixture,
  sql: string,
): Array<{ code: string; message: string }> {
  const validator = new SqlValidator(
    provider,
    getDatabaseSqlAuthoring(fixture.kind).validation,
  );
  const result = validator.validate(sql);
  return [...result.errors, ...result.warnings]
    .filter((issue) => issue.code === 'SQL003' || issue.code === 'SQL004')
    .map((issue) => ({ code: issue.code, message: issue.message }));
}

describe('dialect SQL003/SQL004 schema-provider parity', () => {
  it.each(DIALECTS)(
    '$kind reports the same SQL004 on unknown columns through both schema providers',
    (fixture) => {
      const lsp = createLspProvider(fixture);
      const metadata = createMetadataProvider(fixture);

      const unknownSql = `SELECT ${fixture.unknownColumn} FROM ${fixture.tableSql}`;
      const lspDiagnostics = diagnosticSummary(lsp, fixture, unknownSql);
      const metadataDiagnostics = diagnosticSummary(metadata, fixture, unknownSql);

      expect(lspDiagnostics.length).toBeGreaterThan(0);
      expect(lspDiagnostics.every((diagnostic) => diagnostic.code === 'SQL004')).toBe(true);
      expect(metadataDiagnostics).toEqual(lspDiagnostics);
      expect(lspDiagnostics[0].message).toContain(fixture.unknownColumn);

      // Qualified column references resolve through the same metadata path.
      const qualifiedSql = `SELECT o.${fixture.unknownColumn} FROM ${fixture.tableSql} o`;
      const qualifiedLsp = diagnosticSummary(lsp, fixture, qualifiedSql);
      const qualifiedMetadata = diagnosticSummary(metadata, fixture, qualifiedSql);
      expect(qualifiedLsp.some((diagnostic) => diagnostic.code === 'SQL004')).toBe(true);
      expect(qualifiedMetadata).toEqual(qualifiedLsp);

      // Known columns and a clean projection produce no SQL003/SQL004.
      expect(diagnosticSummary(lsp, fixture, fixture.cleanSql)).toEqual([]);
      expect(diagnosticSummary(metadata, fixture, fixture.cleanSql)).toEqual([]);
    },
  );

  it.each(DIALECTS)(
    '$kind reports the same SQL003 on unknown qualifiers through both schema providers',
    (fixture) => {
      const lsp = createLspProvider(fixture);
      const metadata = createMetadataProvider(fixture);

      const unknownQualifierSql = `SELECT nope.${fixture.knownColumn} FROM ${fixture.tableSql} o`;
      const lspDiagnostics = diagnosticSummary(lsp, fixture, unknownQualifierSql);
      const metadataDiagnostics = diagnosticSummary(metadata, fixture, unknownQualifierSql);

      expect(lspDiagnostics.map((diagnostic) => diagnostic.code)).toEqual(['SQL003']);
      expect(metadataDiagnostics).toEqual(lspDiagnostics);
      expect(lspDiagnostics[0].message.toLowerCase()).toContain('nope');

      const starSql = `SELECT nope.* FROM ${fixture.tableSql} o`;
      const lspStar = diagnosticSummary(lsp, fixture, starSql);
      const metadataStar = diagnosticSummary(metadata, fixture, starSql);
      expect(lspStar.some((diagnostic) => diagnostic.code === 'SQL003')).toBe(true);
      expect(metadataStar).toEqual(lspStar);
    },
  );
});
