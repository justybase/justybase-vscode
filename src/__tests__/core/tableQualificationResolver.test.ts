import * as vscode from "vscode";
import { MetadataCache } from "../../metadataCache";
import { proposeTableQualification, suggestCachedTableNames } from "../../core/tableQualificationResolver";
import type { ConnectionManager } from "../../core/connectionManager";

jest.mock("vscode");

function createConnectionManager(overrides: Partial<ConnectionManager> = {}): ConnectionManager {
  return {
    resolveConnectionName: jest.fn(() => "conn1"),
    getActiveConnectionName: jest.fn(() => "conn1"),
    getDocumentDatabase: jest.fn(() => undefined),
    getConnectionMetadata: jest.fn(() => ({
      name: "conn1",
      host: "host",
      database: "DB1",
      user: "user",
    })),
    ...overrides,
  } as unknown as ConnectionManager;
}

function createCache(): MetadataCache {
  return new MetadataCache({} as vscode.ExtensionContext);
}

describe("tableQualificationResolver", () => {
  it.each(["netezza", "postgresql", "oracle", "db2", "mysql", "mssql"] as const)(
    "offers cached table typos with dialect quoting and schema isolation for %s", databaseKind => {
      const cache = createCache();
      cache.setTables("conn1", "DB1.PUBLIC", [
        { OBJNAME: "ORDERS", SCHEMA: "PUBLIC", label: "ORDERS", objType: "TABLE" },
        { OBJNAME: "ORDRES", SCHEMA: "PUBLIC", label: "ORDRES", objType: "PROCEDURE" },
      ], new Map([["DB1.PUBLIC.ORDERS", 1]]));
      const deps = { metadataCache: cache, connectionManager: createConnectionManager() };
      const request = { name: "ORDRES", schema: "PUBLIC", databaseKind };
      expect(suggestCachedTableNames(deps, request)).toEqual([databaseKind === "mysql" ? "`ORDERS`" : '"ORDERS"']);
      expect(suggestCachedTableNames(deps, { ...request, schema: "OTHER" })).toEqual([]);
      expect(suggestCachedTableNames(deps, { ...request, name: "UNRELATED" })).toEqual([]);
    },
  );

  it("does not offer cross-schema SQL006 suggestions when the active schema is unknown", () => {
    const cache = createCache();
    cache.setTables("conn1", "DB1.PUBLIC", [
      { OBJNAME: "ORDERS", SCHEMA: "PUBLIC", label: "ORDERS", objType: "TABLE" },
    ], new Map([["DB1.PUBLIC.ORDERS", 1]]));
    const deps = { metadataCache: cache, connectionManager: createConnectionManager() };
    expect(suggestCachedTableNames(deps, { name: "ORDRES", databaseKind: "postgresql" })).toEqual([]);

    cache.setTables("conn1", "DB1.DB1", [
      { OBJNAME: "orders", SCHEMA: "DB1", label: "orders", objType: "TABLE" },
    ], new Map([["DB1.DB1.orders", 1]]));
    expect(suggestCachedTableNames(deps, { name: "ordres", databaseKind: "mysql" })).toEqual(["`orders`"]);
  });

  it("qualifies unqualified table names with the cached schema", () => {
    const cache = createCache();
    cache.setDatabases("conn1", [{ DATABASE: "DB1" }]);
    cache.setTables(
      "conn1",
      "DB1.PUBLIC",
      [{ OBJNAME: "EMPLOYEES", SCHEMA: "PUBLIC", label: "EMPLOYEES", objType: "TABLE" }],
      new Map([["DB1.PUBLIC.EMPLOYEES", 1]]),
    );

    const proposals = proposeTableQualification(
      {
        metadataCache: cache,
        connectionManager: createConnectionManager(),
      },
      { name: "EMPLOYEES", documentUri: "file:///test.sql" },
    );

    expect(proposals.map((proposal) => proposal.qualifiedText)).toEqual([
      "DB1.PUBLIC.EMPLOYEES",
    ]);
  });

  it("keeps lower-case Netezza table references unquoted in SQL048 proposals", () => {
    const cache = createCache();
    cache.setDatabases("conn1", [{ DATABASE: "JUST_DATA" }]);
    cache.setTables(
      "conn1",
      "JUST_DATA.ADMIN",
      [{ OBJNAME: "DIMDATE", SCHEMA: "ADMIN", label: "DIMDATE", objType: "TABLE" }],
      new Map([["JUST_DATA.ADMIN.DIMDATE", 1]]),
    );

    const proposals = proposeTableQualification(
      {
        metadataCache: cache,
        connectionManager: createConnectionManager({
          getConnectionMetadata: jest.fn(() => ({
            name: "conn1",
            host: "host",
            database: "JUST_DATA",
            user: "user",
          })),
        } as Partial<ConnectionManager>),
      },
      { name: "dimdate" },
    );

    expect(proposals.map((proposal) => proposal.qualifiedText)).toEqual([
      "JUST_DATA.ADMIN.DIMDATE",
    ]);
    expect(proposals[0]?.qualifiedText).not.toContain('"dimdate"');
  });

  it("qualifies DB..TABLE using current schema as preferred among cached schemas", () => {
    const cache = createCache();
    cache.setDatabases("conn1", [{ DATABASE: "DB1" }]);
    cache.setCurrentSchema("conn1", "DB1", "SALES");
    cache.setTables(
      "conn1",
      "DB1.ADMIN",
      [{ OBJNAME: "ORDERS", SCHEMA: "ADMIN", label: "ORDERS", objType: "TABLE" }],
      new Map([["DB1.ADMIN.ORDERS", 1]]),
    );
    cache.setTables(
      "conn1",
      "DB1.SALES",
      [{ OBJNAME: "ORDERS", SCHEMA: "SALES", label: "ORDERS", objType: "TABLE" }],
      new Map([["DB1.SALES.ORDERS", 2]]),
    );

    const proposals = proposeTableQualification(
      {
        metadataCache: cache,
        connectionManager: createConnectionManager(),
      },
      { database: "DB1", name: "ORDERS" },
    );

    expect(proposals[0]).toMatchObject({
      qualifiedText: "DB1.SALES.ORDERS",
      isPreferred: true,
    });
    expect(proposals.map((proposal) => proposal.qualifiedText)).toContain(
      "DB1.ADMIN.ORDERS",
    );
  });

  it("returns no proposal without a connection or effective database", () => {
    const cache = createCache();
    const proposals = proposeTableQualification(
      {
        metadataCache: cache,
        connectionManager: createConnectionManager({
          resolveConnectionName: jest.fn(() => undefined),
          getActiveConnectionName: jest.fn(() => null),
        } as Partial<ConnectionManager>),
      },
      { name: "EMPLOYEES" },
    );

    expect(proposals).toEqual([]);
  });

  it("qualifies SCHEMA.TABLE using the effective database", () => {
    const cache = createCache();
    cache.setDatabases("conn1", [{ DATABASE: "DB1" }, { DATABASE: "DB2" }]);
    cache.setTables(
      "conn1",
      "DB1.PUBLIC",
      [{ OBJNAME: "EMPLOYEES", SCHEMA: "PUBLIC", label: "EMPLOYEES", objType: "TABLE" }],
      new Map([["DB1.PUBLIC.EMPLOYEES", 1]]),
    );

    const proposals = proposeTableQualification(
      {
        metadataCache: cache,
        connectionManager: createConnectionManager({
          getDocumentDatabase: jest.fn(() => "DB1"),
        }),
      },
      { schema: "PUBLIC", name: "EMPLOYEES", documentUri: "file:///test.sql" },
    );

    expect(proposals.map((proposal) => proposal.qualifiedText)).toEqual([
      "DB1.PUBLIC.EMPLOYEES",
    ]);
  });

  it("treats MySQL DATABASE.TABLE as complete and never duplicates the database", () => {
    const cache = createCache();
    cache.setDatabases("conn1", [{ DATABASE: "TESTDB" }]);
    cache.setTables(
      "conn1",
      "TESTDB.TESTDB",
      [{ OBJNAME: "departments", SCHEMA: "TESTDB", label: "departments", objType: "TABLE" }],
      new Map([["TESTDB.TESTDB.departments", 1]]),
    );

    const deps = {
      metadataCache: cache,
      connectionManager: createConnectionManager({
        getConnectionDatabaseKind: jest.fn(() => "mysql"),
        getConnectionMetadata: jest.fn(() => ({
          name: "conn1",
          host: "host",
          database: "TESTDB",
          user: "user",
        })),
      } as Partial<ConnectionManager>),
    };

    expect(proposeTableQualification(deps, {
      database: "TESTDB",
      name: "departments",
    })).toEqual([]);

    const proposals = proposeTableQualification(deps, {
      name: "departments",
    });
    expect(proposals.map((proposal) => proposal.qualifiedText)).toEqual([
      "TESTDB.departments",
    ]);
    expect(proposals.every((proposal) => !proposal.qualifiedText.includes("TESTDB.TESTDB"))).toBe(true);
  });
});
