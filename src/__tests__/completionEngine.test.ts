jest.unmock("chevrotain");

import {
  CompletionItem,
  CompletionItemKind,
  CompletionTriggerKind,
  Position,
  Range,
} from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import { ensureBuiltInDialectsRegistered } from "../dialects";
import {
  __TEST_ONLY_resetDatabaseDialectRegistry,
  registerDatabaseDialect,
} from "../core/factories/databaseDialectRegistry";
import {
  LspCompletionEngine,
  type CompletionMetadataProvider,
} from "../server/completionEngine";
import { DocumentParseSession } from "../sqlParser/documentParseSession";
import * as parsingRuntime from "../sqlParser/parsingRuntime";
import type { DatabaseKind } from "../contracts/database";
import type { MetadataColumnItem, MetadataObjectItem } from "../lsp/protocol";
import type { JoinCompletionSettings } from "../lsp/protocol";
import { DEFAULT_JOIN_COMPLETION_SETTINGS } from "../lsp/joinCompletionSettings";
import {
  __TEST_ONLY_resetJoinKnowledge,
  setJoinKnowledgeOptions,
  setJoinKnowledgeSnapshot,
} from "../server/joinKnowledgeRanking";
import {
  canonicalizeRelation,
  JOIN_PREDICATE_TIERS,
  JOIN_TARGET_TIERS,
  JoinKnowledgeStore,
  objectRefKey,
  type JoinKnowledgeSnapshot,
  type WorkspaceIndexSnapshot,
} from "@justybase/sql-core/joinKnowledge";
import { db2Dialect } from "../../extensions/db2/src/db2Dialect";
import { mssqlDialect } from "../../extensions/mssql/src/mssqlDialect";
import { postgresqlDialect } from "../../extensions/postgresql/src/postgresqlDialect";
import { mysqlDialect } from "../../extensions/mysql/src/mysqlDialect";
import { snowflakeDialect } from "../../extensions/snowflake/src/snowflakeDialect";
import { oracleDialect } from "../../extensions/oracle/src/oracleDialect";
import { duckdbDialect } from "../../extensions/duckdb/src/duckdbDialect";
import { verticaDialect } from "../../extensions/vertica/src/verticaDialect";
import { NETEZZA_CROSS_SCHEMA_FIXTURE } from "./fixtures/netezzaCrossSchemaMetadata";

class MockCompletionMetadataProvider implements CompletionMetadataProvider {
  public effectiveDatabase: string | undefined = "BAZA";
  public effectiveSchema: string | undefined = undefined;
  public netezzaSchemasEnabled: boolean | undefined = undefined;
  public databaseKind: DatabaseKind = "netezza";
  public joinCompletionSettings: JoinCompletionSettings = DEFAULT_JOIN_COMPLETION_SETTINGS;

  private databases = ["BAZA", "JUST_DATA"];
  private readonly schemasByDb = new Map<string, string[]>();
  private readonly tablesByDbSchema = new Map<string, string[]>();
  private readonly viewsByDbSchema = new Map<string, string[]>();
  private readonly proceduresByDbSchema = new Map<string, string[]>();
  private readonly columnsByTable = new Map<string, string[]>();
  private readonly relationColumnsByTable = new Map<string, MetadataColumnItem[]>();
  private readonly rowCountsByTable = new Map<string, number>();
  private joinTargets: MetadataObjectItem[] = [];

  readonly getContext = jest.fn(async (_documentUri: string) => ({
    effectiveDatabase: this.effectiveDatabase,
    effectiveSchema: this.effectiveSchema,
    databaseKind: this.databaseKind,
    netezzaSchemasEnabled: this.netezzaSchemasEnabled,
    joinCompletionSettings: this.joinCompletionSettings,
  }));

  readonly getDatabases = jest.fn(
    async (_documentUri: string): Promise<MetadataObjectItem[]> => {
      return this.databases.map((name) => ({ name, detail: "Database" }));
    },
  );

  readonly getSchemas = jest.fn(
    async (
      _documentUri: string,
      database: string,
    ): Promise<MetadataObjectItem[]> => {
      return this.getNames(this.schemasByDb, database).map((name) => ({
        name,
        database: this.normalize(database),
        detail: "Schema",
      }));
    },
  );

  readonly getTables = jest.fn(
    async (
      _documentUri: string,
      database: string,
      schema?: string,
    ): Promise<MetadataObjectItem[]> => {
      return this.getNames(this.tablesByDbSchema, database, schema).map(
        (name) => ({
          name,
          database: this.normalize(database),
          schema: schema ? this.normalize(schema) : undefined,
          objectType: "table",
          detail: "Table",
          ...(this.getRowCount(database, name, schema) !== undefined
            ? { rowCount: this.getRowCount(database, name, schema) }
            : {}),
        }),
      );
    },
  );

  readonly getViews = jest.fn(
    async (
      _documentUri: string,
      database: string,
      schema?: string,
    ): Promise<MetadataObjectItem[]> => {
      return this.getNames(this.viewsByDbSchema, database, schema).map(
        (name) => ({
          name,
          database: this.normalize(database),
          schema: schema ? this.normalize(schema) : undefined,
          objectType: "view",
          detail: "View",
          ...(this.getRowCount(database, name, schema) !== undefined
            ? { rowCount: this.getRowCount(database, name, schema) }
            : {}),
        }),
      );
    },
  );

  readonly getProcedures = jest.fn(
    async (
      _documentUri: string,
      database: string,
      schema?: string,
    ): Promise<MetadataObjectItem[]> => {
      return this.getNames(this.proceduresByDbSchema, database, schema).map(
        (name) => ({
          name,
          database: this.normalize(database),
          schema: schema ? this.normalize(schema) : undefined,
          objectType: "procedure",
          detail: "Procedure",
        }),
      );
    },
  );

    readonly getColumns = jest.fn(
    async (
      _documentUri: string,
      database: string,
      table: string,
      schema?: string,
    ): Promise<MetadataColumnItem[]> => {
      const relationColumns = this.relationColumnsByTable.get(this.columnKey(database, table, schema));
      if (relationColumns) return relationColumns.map((column) => ({ ...column }));
      const names = this.getColumnsByPath(database, table, schema);
      return names.map((name) => ({ name, type: "VARCHAR" }));
    },
  );

  readonly getCachedJoinTargets = jest.fn(async (): Promise<MetadataObjectItem[]> =>
    this.joinTargets.map((target) => ({
      ...target,
      joinMatches: target.joinMatches?.map((match) => ({ ...match })),
    })),
  );

  readonly getNetezzaDefaultSchema = jest.fn(
    async (_documentUri: string, database: string): Promise<string | undefined> => {
      return this.defaultSchemaByDatabase.get(this.normalize(database));
    },
  );

  private readonly defaultSchemaByDatabase = new Map<string, string>();

  constructor() {
    this.seedDefaultMetadata();
  }

  public setColumns(
    database: string,
    table: string,
    columns: string[],
    schema?: string,
  ): void {
    this.columnsByTable.set(this.columnKey(database, table, schema), [
      ...columns,
    ]);
  }

  public setRelationColumns(
    database: string,
    table: string,
    columns: MetadataColumnItem[],
    schema?: string,
  ): void {
    this.relationColumnsByTable.set(this.columnKey(database, table, schema), columns.map((column) => ({ ...column })));
  }

  public setCachedJoinTargets(targets: MetadataObjectItem[]): void {
    this.joinTargets = targets.map((target) => ({ ...target }));
  }

  public setDefaultSchema(database: string, schema: string): void {
    this.defaultSchemaByDatabase.set(this.normalize(database), schema);
  }

  public setDatabases(databases: string[]): void {
    this.databases = [...databases];
  }

  public setSchemas(database: string, schemas: string[]): void {
    this.schemasByDb.set(this.objectKey(database), [...schemas]);
  }

  public setTables(database: string, tables: string[], schema?: string): void {
    this.tablesByDbSchema.set(this.objectKey(database, schema), [...tables]);
  }

  public setViews(database: string, views: string[], schema?: string): void {
    this.viewsByDbSchema.set(this.objectKey(database, schema), [...views]);
  }

  public setRowCount(
    database: string,
    table: string,
    rowCount: number,
    schema?: string,
  ): void {
    this.rowCountsByTable.set(this.columnKey(database, table, schema), rowCount);
  }

  private seedDefaultMetadata(): void {
    this.schemasByDb.set(this.objectKey("BAZA"), ["PUBLIC", "ADMIN"]);
    this.schemasByDb.set(this.objectKey("JUST_DATA"), ["PUBLIC", "ADMIN"]);

    this.tablesByDbSchema.set(this.objectKey("BAZA"), [
      "USERS",
      "ORDERS",
      "DEPT",
    ]);
    this.tablesByDbSchema.set(this.objectKey("JUST_DATA"), [
      "DIMACCOUNT",
      "DIMDATE",
      "DIMEMPLOYEE",
      "FACTPRODUCTINVENTORY",
      "VASSOCSEQLINEITEMS",
    ]);
    this.tablesByDbSchema.set(this.objectKey("JUST_DATA", "ADMIN"), [
      "DEPARTMENT",
    ]);

    this.viewsByDbSchema.set(this.objectKey("BAZA"), ["EMPLOYEE_V"]);
    this.viewsByDbSchema.set(this.objectKey("JUST_DATA"), [
      "V_SALES",
      "EMPLOYEE_V",
    ]);
    this.viewsByDbSchema.set(this.objectKey("JUST_DATA", "ADMIN"), [
      "V_SALES",
      "EMPLOYEE_V",
    ]);

    this.proceduresByDbSchema.set(this.objectKey("BAZA"), ["MY_PROC"]);
    this.proceduresByDbSchema.set(this.objectKey("JUST_DATA"), [
      "MY_PROC",
      "SP_LOAD",
    ]);
    this.proceduresByDbSchema.set(this.objectKey("JUST_DATA", "ADMIN"), [
      "MY_PROC",
      "SP_LOAD",
    ]);

    this.setColumns("BAZA", "USERS", ["ID", "USER_ID", "USERNAME"]);
    this.setColumns("BAZA", "ORDERS", ["ID", "ORDER_ID", "USER_ID"]);
    this.setColumns("BAZA", "DEPT", ["ID"]);

    this.setColumns("JUST_DATA", "DIMACCOUNT", [
      "ACCOUNTKEY",
      "ACCOUNTCODEALTERNATEKEY",
      "ACCOUNTNAME",
      "OPERATOR",
      "CUSTOMMEMBERS",
    ]);
    this.setColumns("JUST_DATA", "DIMDATE", ["DATEKEY", "CALENDARQUARTER"]);
    this.setColumns("JUST_DATA", "DIMEMPLOYEE", ["EMPLOYEEKEY", "BASERATE"]);
    this.setColumns("JUST_DATA", "FACTPRODUCTINVENTORY", ["PRODUCTKEY"]);
    this.setColumns("JUST_DATA", "VASSOCSEQLINEITEMS", ["LINENUMBER"]);
    this.setColumns(
      "JUST_DATA",
      "DEPARTMENT",
      ["ID", "DEPARTMENT_ID", "NAME"],
      "ADMIN",
    );
  }

  private normalize(value: string): string {
    return value.replace(/^"|"$/g, "").trim().toUpperCase();
  }

  private objectKey(database: string, schema?: string): string {
    return `${this.normalize(database)}|${this.normalize(schema || "")}`;
  }

  private columnKey(database: string, table: string, schema?: string): string {
    return `${this.normalize(database)}|${this.normalize(schema || "")}|${this.normalize(table)}`;
  }

  private getNames(
    source: Map<string, string[]>,
    database: string,
    schema?: string,
  ): string[] {
    const exact = source.get(this.objectKey(database, schema));
    if (exact) {
      return [...exact];
    }
    if (schema) {
      return [];
    }
    const fallback = source.get(this.objectKey(database));
    return fallback ? [...fallback] : [];
  }

  private getColumnsByPath(
    database: string,
    table: string,
    schema?: string,
  ): string[] {
    const exact = this.columnsByTable.get(
      this.columnKey(database, table, schema),
    );
    if (exact) {
      return [...exact];
    }
    if (schema) {
      const fallbackNoSchema = this.columnsByTable.get(
        this.columnKey(database, table),
      );
      if (fallbackNoSchema) {
        return [...fallbackNoSchema];
      }
    }
    if (!schema) {
      const prefix = `${this.normalize(database)}|`;
      const suffix = `|${this.normalize(table)}`;
      for (const [key, columns] of this.columnsByTable.entries()) {
        if (key.startsWith(prefix) && key.endsWith(suffix)) {
          return [...columns];
        }
      }
    }
    return this.columnsByTable.get(this.columnKey(database, table)) ?? [];
  }

  private getRowCount(
    database: string,
    table: string,
    schema?: string,
  ): number | undefined {
    const exact = this.rowCountsByTable.get(
      this.columnKey(database, table, schema),
    );
    if (exact !== undefined) {
      return exact;
    }
    if (schema) {
      return this.rowCountsByTable.get(this.columnKey(database, table));
    }
    const prefix = `${this.normalize(database)}|`;
    const suffix = `|${this.normalize(table)}`;
    for (const [key, rowCount] of this.rowCountsByTable.entries()) {
      if (key.startsWith(prefix) && key.endsWith(suffix)) {
        return rowCount;
      }
    }
    return this.rowCountsByTable.get(this.columnKey(database, table));
  }
}

class StrictCaseMetadataProvider implements CompletionMetadataProvider {
  public effectiveDatabase: string | undefined;
  public effectiveSchema: string | undefined;
  public databaseKind: DatabaseKind;

  private readonly columnsByTable = new Map<string, string[]>();

  readonly getContext = jest.fn(async (_documentUri: string) => ({
    effectiveDatabase: this.effectiveDatabase,
    effectiveSchema: this.effectiveSchema,
    databaseKind: this.databaseKind,
  }));

  readonly getDatabases = jest.fn(
    async (_documentUri: string): Promise<MetadataObjectItem[]> => [],
  );

  readonly getSchemas = jest.fn(
    async (
      _documentUri: string,
      _database: string,
    ): Promise<MetadataObjectItem[]> => [],
  );

  readonly getTables = jest.fn(
    async (
      _documentUri: string,
      _database: string,
      _schema?: string,
    ): Promise<MetadataObjectItem[]> => [],
  );

  readonly getViews = jest.fn(
    async (
      _documentUri: string,
      _database: string,
      _schema?: string,
    ): Promise<MetadataObjectItem[]> => [],
  );

  readonly getProcedures = jest.fn(
    async (
      _documentUri: string,
      _database: string,
      _schema?: string,
    ): Promise<MetadataObjectItem[]> => [],
  );

  readonly getColumns = jest.fn(
    async (
      _documentUri: string,
      database: string,
      table: string,
      schema?: string,
    ): Promise<MetadataColumnItem[]> => {
      const names =
        this.columnsByTable.get(this.columnKey(database, table, schema)) ?? [];
      return names.map((name) => ({ name, type: "VARCHAR" }));
    },
  );

  constructor(
    databaseKind: DatabaseKind,
    effectiveDatabase?: string,
    effectiveSchema?: string,
  ) {
    this.databaseKind = databaseKind;
    this.effectiveDatabase = effectiveDatabase;
    this.effectiveSchema = effectiveSchema;
  }

  public setColumns(
    database: string,
    table: string,
    columns: string[],
    schema?: string,
  ): void {
    this.columnsByTable.set(this.columnKey(database, table, schema), [
      ...columns,
    ]);
  }

  private columnKey(database: string, table: string, schema?: string): string {
    return `${database}|${schema || ""}|${table}`;
  }
}

function createDocumentWithCursor(sqlWithCursor: string): {
  document: TextDocument;
  position: Position;
} {
  const cursorOffset = sqlWithCursor.indexOf("|");
  if (cursorOffset < 0) {
    throw new Error('Missing cursor marker "|"');
  }

  const sql = `${sqlWithCursor.slice(0, cursorOffset)}${sqlWithCursor.slice(cursorOffset + 1)}`;
  const document = TextDocument.create(
    "file:///completion-engine.sql",
    "sql",
    1,
    sql,
  );
  return {
    document,
    position: document.positionAt(cursorOffset),
  };
}

/** Two-digit within-tier JOIN score from `TIER_NN_LABEL` (`0_5_42_X` → 42). */
function scoreOf(item: CompletionItem | undefined): number {
  const match = /^(?:0_\d_|2_)(\d\d)_/.exec(String(item?.sortText ?? ""));
  if (!match) {
    throw new Error(`missing JOIN score in ${String(item?.sortText)}`);
  }
  return Number(match[1]);
}

function labels(items: CompletionItem[]): string[] {
  return items.map((item) => item.label);
}

function labelsWithoutExpand(items: CompletionItem[]): string[] {
  return labels(items).filter((label) => label !== "* (Expand Columns)");
}

async function completeWithEngine(
  engine: LspCompletionEngine,
  sqlWithCursor: string,
  triggerKind: CompletionTriggerKind = CompletionTriggerKind.Invoked,
): Promise<CompletionItem[]> {
  const { document, position } = createDocumentWithCursor(sqlWithCursor);
  return engine.provideCompletionItems(document, position, triggerKind);
}

describe("LspCompletionEngine", () => {
  let metadataProvider: MockCompletionMetadataProvider;
  let engine: LspCompletionEngine;

  async function complete(
    sqlWithCursor: string,
    triggerKind: CompletionTriggerKind = CompletionTriggerKind.Invoked,
  ): Promise<CompletionItem[]> {
    const { document, position } = createDocumentWithCursor(sqlWithCursor);
    return engine.provideCompletionItems(document, position, triggerKind);
  }

  function applyKnowledge(
    store: JoinKnowledgeStore,
    personalizeFromObjects = true,
  ): void {
    setJoinKnowledgeSnapshot(store.buildSnapshot(), { personalizeFromObjects });
  }

  function workspaceRelation(options: {
    left?: string;
    right?: string;
    columns?: Array<[string, string]>;
    files?: number;
    queries?: number;
    belowThreshold?: boolean;
    band?: boolean;
  } = {}): WorkspaceIndexSnapshot {
    const left = options.left ?? "users";
    const right = options.right ?? "orders";
    const columns = options.columns ?? [["owner_id", "id"]];
    const relation = canonicalizeRelation({
      left: { database: "BAZA", schema: "public", table: left },
      right: { database: "BAZA", schema: "public", table: right },
      columns: columns.map(([leftColumn, rightColumn]) => ({
        left: leftColumn,
        right: rightColumn,
      })),
    }, "postgresql");
    if (!relation) {
      throw new Error("invalid workspace relation fixture");
    }
    return {
      version: 1,
      relations: [{
        key: relation.key,
        relation,
        observations: (options.files ?? 2) * (options.queries ?? 1),
        distinctFiles: options.files ?? 2,
        distinctQueries: options.queries ?? 1,
        belowThreshold: options.belowThreshold ?? false,
        firstSeenAt: "2026-10-25T10:00:00.000Z",
        lastSeenAt: "2026-10-25T10:00:00.000Z",
      }],
      objects: options.band === false
        ? []
        : [{
            key: objectRefKey({
              database: "BAZA",
              schema: "public",
              name: right,
            }),
            object: { database: "BAZA", schema: "public", name: right },
            usage: { select: 3, insert: 0, update: 0, delete: 0 },
            distinctFiles: 3,
            distinctQueries: 6,
            belowThreshold: false,
            band: 10,
            firstSeenAt: "2026-10-25T10:00:00.000Z",
            lastSeenAt: "2026-10-25T10:00:00.000Z",
          }],
      truncated: false,
      generatedAt: "2026-10-25T10:00:00.000Z",
    };
  }

  function applyWorkspace(
    workspace: WorkspaceIndexSnapshot,
    personalizeFromObjects = true,
  ): void {
    const snapshot: JoinKnowledgeSnapshot = {
      version: 1,
      relations: [],
      objectPreferences: [],
      workspace,
    };
    setJoinKnowledgeSnapshot(snapshot, { personalizeFromObjects });
  }

  beforeEach(() => {
    __TEST_ONLY_resetJoinKnowledge();
    ensureBuiltInDialectsRegistered();
    registerDatabaseDialect(db2Dialect);
    registerDatabaseDialect(mssqlDialect);
    registerDatabaseDialect(postgresqlDialect);
    registerDatabaseDialect(mysqlDialect);
    registerDatabaseDialect(snowflakeDialect);
    registerDatabaseDialect(oracleDialect);
    registerDatabaseDialect(duckdbDialect);
    registerDatabaseDialect(verticaDialect);
    metadataProvider = new MockCompletionMetadataProvider();
    engine = new LspCompletionEngine(metadataProvider);
  });

  describe("P1 conformance regression", () => {
    it("offers functions after a completed INSERT column list", async () => {
      expect(labels(await complete("INSERT INTO JUST_DATA..DIMACCOUNT (ACCOUNTKEY) VALUES (ABS|)"))).toContain("ABS");
    });
    it("omits unary NOT after a completed predicate", async () => {
      expect(labels(await complete("SELECT ACCOUNTKEY FROM JUST_DATA..DIMACCOUNT WHERE ACCOUNTKEY = 1 |"))).not.toContain("NOT");
    });
    it("offers comparison operators after a WHERE operand", async () => {
      expect(labels(await complete("SELECT ACCOUNTKEY FROM JUST_DATA..DIMACCOUNT WHERE ACCOUNTKEY |"))).toEqual(expect.arrayContaining(["IN", "BETWEEN", "NOT"]));
    });
    it.each(["SELECT /* unfinished |", "SELECT 'unfinished |"])("suppresses SQL completion inside %s", async (sql) => {
      expect(await complete(sql)).toEqual([]);
    });
  });

  describe("NZPLSQL procedure completion", () => {
    const PROC = `CREATE OR REPLACE PROCEDURE ADMIN.MY_PROC(INT)
RETURNS INT4
LANGUAGE NZPLSQL AS
BEGIN_PROC
DECLARE
  V_TOTAL INT;
  V_ARG ALIAS FOR $1;
`;
    const body = (statements: string) => `${PROC}BEGIN\n${statements}\nEND;\nEND_PROC;`;

    async function ranked(sql: string): Promise<string[]> {
      metadataProvider.databaseKind = "netezza";
      metadataProvider.effectiveDatabase = "JUST_DATA";
      const items = await complete(sql);
      return [...items]
        .sort((a, b) => String(a.sortText ?? a.label).localeCompare(String(b.sortText ?? b.label)))
        .map((item) => item.label);
    }

    it("offers block closers and procedural statements where a statement starts", async () => {
      const labels = await ranked(body("  V_TOTAL := 1;\n  |"));
      expect(labels.slice(0, 4)).toEqual(["END;", "EXCEPTION", "IF", "FOR"]);
      expect(labels).toEqual(expect.arrayContaining(["RAISE NOTICE", "EXECUTE IMMEDIATE", "V_TOTAL", "V_ARG"]));
      expect(labels).not.toContain("ALTER");
    });

    it("completes procedural keywords and variables from a typed prefix", async () => {
      expect((await ranked(body("  V_TOTAL := 1;\n  RA|")))[0]).toBe("RAISE NOTICE");
      expect((await ranked(body("  V_TOTAL := 1;\n  LO|")))[0]).toBe("LOOP");
      expect(await ranked(body("  V_TOTAL := 1;\n  V_|"))).toEqual(["V_ARG", "V_TOTAL"]);
    });

    it("closes the innermost IF or loop first", async () => {
      expect((await ranked(body("  IF V_TOTAL > 1 THEN\n    V_TOTAL := 2;\n    |"))).slice(0, 3))
        .toEqual(["ELSIF", "ELSE", "END IF;"]);
      expect((await ranked(body("  LOOP\n    V_TOTAL := 1;\n    |"))).slice(0, 3))
        .toEqual(["END LOOP;", "EXIT WHEN", "EXIT"]);
    });

    it("offers only the RAISE levels and exception handlers Netezza accepts", async () => {
      expect(await ranked(body("  RAISE |"))).toEqual(["NOTICE", "EXCEPTION", "DEBUG"]);
      expect(await ranked(`${PROC}BEGIN\n  V_TOTAL := 1;\nEXCEPTION\n  WHEN |\nEND;\nEND_PROC;`))
        .toEqual(["OTHERS", "TRANSACTION_ABORTED"]);
      expect((await ranked(`${PROC}BEGIN\n  V_TOTAL := 1;\nEXCEPTION\n  WHEN OTHERS THEN\n    V_TOTAL := 0;\n  |\nEND;\nEND_PROC;`)).slice(0, 3))
        .toEqual(["WHEN OTHERS THEN", "WHEN TRANSACTION_ABORTED THEN", "END;"]);
    });

    it("offers variables, FOUND and functions in a condition, and only variables as RAISE arguments", async () => {
      const condition = await ranked(body("  IF |"));
      expect(condition.slice(0, 3)).toEqual(["NOT FOUND", "FOUND", "ROW_COUNT"]);
      expect(condition).toEqual(expect.arrayContaining(["V_TOTAL", "COALESCE"]));
      expect(condition).not.toContain("ALTER");
      expect(await ranked(body("  RAISE NOTICE 'total %', |"))).toEqual(["V_ARG", "V_TOTAL"]);
    });

    it("offers types in DECLARE and the procedure header", async () => {
      const declare = "CREATE OR REPLACE PROCEDURE ADMIN.MY_PROC(INT) RETURNS INT4 LANGUAGE NZPLSQL AS\nBEGIN_PROC\nDECLARE\n  V_X ";
      expect(await ranked(`${declare}VA|\nBEGIN\nEND;\nEND_PROC;`)).toEqual(["VARCHAR", "NVARCHAR", "INTERVAL", "VARRAY"]);
      expect(await ranked(`${declare}|\nBEGIN\nEND;\nEND_PROC;`)).toEqual(expect.arrayContaining(["INTEGER", "RECORD", "ALIAS FOR"]));
      expect((await ranked("CREATE OR REPLACE PROCEDURE ADMIN.MY_PROC(INT) RETURNS |"))[0]).toBe("INT4");
      expect(await ranked("CREATE OR REPLACE PROCEDURE ADMIN.MY_PROC(INT) RETURNS INT4 |"))
        .toEqual(["LANGUAGE NZPLSQL", "EXECUTE AS OWNER", "EXECUTE AS CALLER"]);
    });

    it("completes record fields instead of SQL keywords", async () => {
      const sql = `${PROC}  REC RECORD;\nBEGIN\n  FOR REC IN SELECT ACCOUNTKEY, ACCOUNTNAME AS NAME FROM JUST_DATA..DIMACCOUNT LOOP\n    RAISE NOTICE '%', REC.|\n  END LOOP;\nEND;\nEND_PROC;`;
      expect(await ranked(sql)).toEqual(["ACCOUNTKEY", "NAME"]);
    });

    it("keeps SQL completion inside SQL statements of the body", async () => {
      const labels = await ranked(body("  SELECT ACCOUNTKEY INTO V_TOTAL FROM JUST_DATA..DIMACCOUNT WHERE |"));
      expect(labels).toEqual(expect.arrayContaining(["ACCOUNTKEY", "V_TOTAL"]));
      expect(labels).not.toContain("END IF;");
    });
  });

  describe("operand continuation and position-appropriate suggestions", () => {
    const DIMDATE = "SELECT * FROM JUST_DATA..DIMDATE D";

    it.each([
      [`${DIMDATE}|`, "alias after a FROM target"],
      [`${DIMDATE}\nWHERE D.CALENDARQUARTER > 0\nS|`, "word after a complete predicate"],
      ["SELECT DATEKEY S| FROM JUST_DATA..DIMDATE", "select-list alias"],
      ["SELECT DATEKEY AS |", "name after SELECT ... AS"],
      ["SELECT * FROM JUST_DATA..DIMDATE AS |", "name after FROM ... AS"],
    ])("offers nothing for %s (%s)", async (sql) => {
      expect(await complete(sql, CompletionTriggerKind.TriggerCharacter)).toEqual([]);
      expect(await complete(sql)).toEqual([]);
    });

    it.each([
      [`${DIMDATE} WHERE D.DATEKEY > 0 A|`, ["AND"]],
      [`${DIMDATE} WHERE D.DATEKEY > 0 L|`, ["LIMIT"]],
      [`${DIMDATE} WHERE D.DATEKEY > 0 G|`, ["GROUP"]],
      [`${DIMDATE} WHERE D.DATEKEY LIKE 'A%' E|`, ["ESCAPE", "EXCEPT"]],
      ["SELECT DATEKEY F|", ["FROM"]],
      ["SELECT SUM(DATEKEY) O|", ["OVER"]],
      ["SELECT CASE WHEN DATEKEY > 0 T|", ["THEN"]],
      [`${DIMDATE} ORDER BY D.DATEKEY D|`, ["DESC"]],
      [`${DIMDATE} ORDER BY D.DATEKEY DESC L|`, ["LIMIT"]],
      [`${DIMDATE} ORDER BY D.DATEKEY DESC NULLS |`, ["FIRST", "LAST"]],
      [`${DIMDATE} GROUP BY D.DATEKEY H|`, ["HAVING"]],
      ["UPDATE JUST_DATA..DIMDATE SET DATEKEY = 1 W|", ["WHERE"]],
    ])("offers only continuation keywords for %s", async (sql, expected) => {
      expect(labels(await complete(sql)).sort()).toEqual([...expected].sort());
    });

    it("offers predicate keywords but no columns after an operand on explicit invoke", async () => {
      const result = labels(await complete(`${DIMDATE} WHERE D.DATEKEY |`));
      expect(result).toEqual(expect.arrayContaining(["IN", "BETWEEN", "LIKE", "IS", "AND", "GROUP", "ORDER", "LIMIT"]));
      expect(result).not.toContain("CALENDARQUARTER");
    });

    it.each([
      `${DIMDATE} WHERE C|`,
      `${DIMDATE} WHERE D.DATEKEY = 1 AND C|`,
      `${DIMDATE} WHERE D.DATEKEY + C|`,
    ])("still offers columns where an operand is expected: %s", async (sql) => {
      expect(labels(await complete(sql))).toContain("CALENDARQUARTER");
    });
  });

  describe("whole-phrase completions", () => {
    function textOf(item: CompletionItem | undefined): string | undefined {
      return item?.textEdit?.newText ?? item?.insertText;
    }

    it("offers all non-aggregated SELECT items right after GROUP BY", async () => {
      const items = await complete(
        "SELECT D.CALENDARYEAR, D.DATEKEY AS K, UPPER(D.CALENDARQUARTER) Q, COUNT(*) N, 1 FROM JUST_DATA..DIMDATE D GROUP BY |",
      );
      expect(items[0]?.label).toBe("D.CALENDARYEAR, D.DATEKEY, UPPER(D.CALENDARQUARTER)");
      expect(items[0]?.detail).toBe("Non-aggregated SELECT items");
    });

    it("does not offer the GROUP BY list without an aggregate or after the first item", async () => {
      expect(labels(await complete("SELECT D.DATEKEY FROM JUST_DATA..DIMDATE D GROUP BY |")))
        .not.toContain("D.DATEKEY");
      expect(labels(await complete("SELECT D.DATEKEY, COUNT(*) FROM JUST_DATA..DIMDATE D GROUP BY D.DATEKEY, |")))
        .not.toContain("D.DATEKEY");
    });

    it("offers SELECT output aliases after ORDER BY", async () => {
      expect(labels(await complete("SELECT D.DATEKEY AS DK, COUNT(*) N FROM JUST_DATA..DIMDATE D GROUP BY D.DATEKEY ORDER BY |")))
        .toEqual(expect.arrayContaining(["DK", "N"]));
    });

    it("offers a column list with a VALUES template after INSERT INTO table", async () => {
      const items = await complete("INSERT INTO JUST_DATA..DIMDATE V|");
      expect(items[0]?.label).toBe("(DATEKEY, CALENDARQUARTER) VALUES (…)");
      expect(textOf(items[0])).toBe("(DATEKEY, CALENDARQUARTER) VALUES (${1:DATEKEY}, ${2:CALENDARQUARTER})");
      expect(labels(items)).toContain("VALUES");
    });

    it("offers all columns at once in an empty INSERT column list and skips listed ones", async () => {
      expect(labels(await complete("INSERT INTO JUST_DATA..DIMDATE (|"))[0]).toBe("DATEKEY, CALENDARQUARTER");
      const afterFirst = labels(await complete("INSERT INTO JUST_DATA..DIMDATE (DATEKEY, |"));
      expect(afterFirst).toEqual(["CALENDARQUARTER"]);
    });

    it("offers one tab stop per listed column after VALUES (", async () => {
      const items = await complete("INSERT INTO JUST_DATA..DIMDATE (DATEKEY, CALENDARQUARTER) VALUES (|");
      expect(textOf(items[0])).toBe("${1:DATEKEY}, ${2:CALENDARQUARTER}");
    });

    it("offers only statement-opening keywords at the start of a statement", async () => {
      const result = labels(await complete("SELECT 1;\nSE|"));
      expect(result).toEqual(expect.arrayContaining(["SELECT", "SET"]));
      expect(result).not.toEqual(expect.arrayContaining(["OFFSET"]));
      expect(result).not.toContain("CASE");
      expect(result).not.toContain("INTERSECT");
    });

    it("treats BETWEEN ... AND as one predicate", async () => {
      const result = labels(await complete("SELECT * FROM JUST_DATA..DIMDATE D WHERE D.DATEKEY BETWEEN 1 AND 5 |"));
      expect(result).toEqual(expect.arrayContaining(["AND", "OR", "GROUP"]));
      expect(result).not.toContain("BETWEEN");
      expect(result).not.toContain("IN");
    });

    it.each([
      ["upper", "sel|", "SELECT"],
      ["lower", "SEL|", "select"],
      ["matchTyped", "sel|", "select"],
      ["matchTyped", "SEL|", "SELECT"],
    ] as const)("inserts keywords with completionKeywordCase=%s (%s -> %s)", async (keywordCase, sql, expected) => {
      const baseContext = await metadataProvider.getContext("file:///completion-engine.sql");
      metadataProvider.getContext.mockResolvedValue({ ...baseContext, completionKeywordCase: keywordCase } as typeof baseContext);
      const item = (await complete(sql)).find((candidate) => candidate.label === "SELECT");
      expect(item?.label).toBe("SELECT");
      expect(textOf(item) ?? item?.label).toBe(expected);
    });
  });

  describe("dialect snippets", () => {
    it("offers snippets of the active dialect at a statement start only", async () => {
      expect(labels(await complete("nzsel|"))).toEqual(
        expect.arrayContaining(["nzselect", "nzselectall", "nzselecttop"]),
      );
      expect(labels(await complete("SELECT 1;\nnzsel|"))).toContain("nzselect");
      expect(labels(await complete("SELECT * FROM JUST_DATA..DIMDATE WHERE nzsel|"))).not.toContain("nzselect");
    });

    it("lists a snippet with several prefixes once and keeps the alternative prefix searchable", async () => {
      const items = (await complete("DROP|")).filter((item) => item.kind === CompletionItemKind.Snippet);
      expect(labels(items)).toEqual(expect.arrayContaining(["nzdroptable", "nzdroptablesimple", "nzdropnocheck"]));
      expect(labels(items)).not.toContain("DROP TABLE");
      expect(items.find((item) => item.label === "nzdroptable")?.filterText).toContain("DROP TABLE");
    });

    it("does not offer snippets of other dialects", async () => {
      expect(labels(await complete("duckdb|"))).not.toContain("duckdb-read-csv");
      metadataProvider.databaseKind = "duckdb";
      expect(labels(await complete("duckdb|"))).toContain("duckdb-read-csv");
      expect(labels(await complete("nzsel|"))).not.toContain("nzselect");
    });
  });

  describe("object path and target-context completions", () => {
    it("suggests XLSX sheet views inside a full-path File SQL identifier", async () => {
      metadataProvider.databaseKind = "file";
      metadataProvider.effectiveDatabase = "memory";
      metadataProvider.setViews("memory", [
        "/home/dusko/source/sql_samples/data1.xlsx",
        "/home/dusko/source/sql_samples/data1.xlsx#sheet=Sales",
        "/home/dusko/source/sql_samples/data1.xlsx#sheet=Inventory",
      ]);

      const items = await complete(
        'SELECT * FROM "/home/dusko/source/sql_samples/data1.xlsx#sheet=In|',
        CompletionTriggerKind.TriggerCharacter,
      );

      expect(labels(items)).toEqual([
        "/home/dusko/source/sql_samples/data1.xlsx#sheet=Inventory",
      ]);
      expect(items[0]?.insertText).toBe(
        '"/home/dusko/source/sql_samples/data1.xlsx#sheet=Inventory"',
      );
      expect(items[0]?.textEdit).toMatchObject({
        newText: '"/home/dusko/source/sql_samples/data1.xlsx#sheet=Inventory"',
      });
      expect(metadataProvider.getViews).toHaveBeenCalledWith(
        expect.any(String),
        "memory",
      );
    });

    it("returns tables for schema dot completion in FROM context", async () => {
      metadataProvider.setTables("BAZA", ["ORDERS_TBL"], "ADMIN");
      const items = await complete("SELECT * FROM ADMIN.|");
      expect(labels(items)).toContain("ORDERS_TBL");
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "BAZA",
        "ADMIN",
      );
      expect(metadataProvider.getSchemas).not.toHaveBeenCalledWith(
        expect.any(String),
        "ADMIN",
      );
    });

    it("returns matching FROM objects when the first letter is typed automatically", async () => {
      metadataProvider.effectiveDatabase = "JUST_DATA";
      metadataProvider.setSchemas("JUST_DATA", ["DATA_SCHEMA"]);
      metadataProvider.setTables("JUST_DATA", ["DATA_TABLE"]);
      metadataProvider.setViews("JUST_DATA", ["DATA_VIEW"]);
      metadataProvider.setTables("BAZA", ["DATA_OTHER_DB"]);
      metadataProvider.setViews("BAZA", ["DATA_OTHER_VIEW"]);

      const items = await complete(
        "SELECT * FROM DATA|",
        CompletionTriggerKind.TriggerCharacter,
      );

      expect(labels(items)).toEqual(
        expect.arrayContaining(["DATA_SCHEMA", "DATA_TABLE", "DATA_VIEW"]),
      );
      expect(labels(items)).not.toEqual(
        expect.arrayContaining(["DATA_OTHER_DB", "DATA_OTHER_VIEW"]),
      );
      expect(metadataProvider.getTables).not.toHaveBeenCalledWith(
        expect.any(String),
        "BAZA",
      );
      expect(metadataProvider.getViews).not.toHaveBeenCalledWith(
        expect.any(String),
        "BAZA",
      );
      expect(
        items.every((item) => Array.isArray(item.commitCharacters)),
      ).toBe(true);
    });

    it("returns matching database names for an unqualified FROM prefix", async () => {
      metadataProvider.setTables("BAZA", ["JUST_TABLE"]);
      const items = await complete(
        "SELECT * FROM JUS|",
        CompletionTriggerKind.TriggerCharacter,
      );

      expect(labels(items)).toContain("JUST_DATA");
      expect(items.find((item) => item.label === "JUST_DATA")?.kind).toBe(
        CompletionItemKind.Module,
      );
      expect(labels(items)).toContain("JUST_TABLE");
      expect(metadataProvider.getSchemas).toHaveBeenCalledWith(
        expect.any(String),
        "BAZA",
      );
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "BAZA",
      );
      expect(metadataProvider.getTables).not.toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA",
      );
      expect(metadataProvider.getViews).not.toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA",
      );
    });

    it("lists matching databases before matching active-database tables in FROM root", async () => {
      metadataProvider.setDatabases(["JUST_DATA", "JUST_DATA_2", "SYSTEM"]);
      metadataProvider.effectiveDatabase = "JUST_DATA";
      metadataProvider.effectiveSchema = "PUBLIC";
      metadataProvider.setSchemas("JUST_DATA", ["PUBLIC", "ADMIN"]);
      metadataProvider.setTables("JUST_DATA", [
        "DIMDATE",
        "JB_CF_GROOM_T",
        "JB_CF_ILIKE_T",
        "JB_UI_GRID_1M",
      ]);

      const items = await complete(
        "SELECT * FROM J|",
        CompletionTriggerKind.TriggerCharacter,
      );
      const sorted = [...items].sort((left, right) =>
        String(left.sortText ?? left.label).localeCompare(
          String(right.sortText ?? right.label),
        ),
      );

      expect(
        sorted.map((item) => [item.label, item.kind, item.detail]),
      ).toEqual([
        ["JUST_DATA", CompletionItemKind.Module, "Database"],
        ["JUST_DATA_2", CompletionItemKind.Module, "Database"],
        ["JB_CF_GROOM_T", CompletionItemKind.Class, "Table"],
        ["JB_CF_ILIKE_T", CompletionItemKind.Class, "Table"],
        ["JB_UI_GRID_1M", CompletionItemKind.Class, "Table"],
      ]);
    });

    it("returns schemas for known database dot completion in FROM context", async () => {
      const items = await complete("SELECT * FROM JUST_DATA.|");
      expect(labels(items)).toEqual(
        expect.arrayContaining(["PUBLIC", "ADMIN"]),
      );
      expect(metadataProvider.getSchemas).toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA",
      );
      expect(metadataProvider.getTables).not.toHaveBeenCalledWith(
        expect.any(String),
        "BAZA",
        "JUST_DATA",
      );
    });

    it("returns schemas for known database dot completion inside multiline CTE FROM clause", async () => {
      const items = await complete(`WITH CTE1 AS (
    SELECT * FROM
        JUST_DATA.|
)
SELECT * FROM CTE1`);
      expect(labels(items)).toEqual(
        expect.arrayContaining(["PUBLIC", "ADMIN"]),
      );
      expect(metadataProvider.getSchemas).toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA",
      );
    });

    it("returns tables for schema dot completion inside multiline CTE FROM clause", async () => {
      metadataProvider.setTables("BAZA", ["ORDERS_TBL"], "ADMIN");
      const items = await complete(`WITH CTE1 AS (
    SELECT * FROM
        ADMIN.|
)
SELECT * FROM CTE1`);
      expect(labels(items)).toContain("ORDERS_TBL");
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "BAZA",
        "ADMIN",
      );
      expect(metadataProvider.getSchemas).not.toHaveBeenCalledWith(
        expect.any(String),
        "ADMIN",
      );
    });

    it("returns tables for schema dot completion in CREATE TEMP TABLE AS SELECT", async () => {
      metadataProvider.setTables("BAZA", ["ORDERS_TBL"], "ADMIN");
      await complete("CREATE TEMP TABLE TMP_X AS SELECT * FROM ADMIN.|");
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "BAZA",
        "ADMIN",
      );
      expect(metadataProvider.getSchemas).not.toHaveBeenCalledWith(
        expect.any(String),
        "ADMIN",
      );
    });

    it("returns tables for DB.SCHEMA dot completion in CREATE TABLE AS SELECT", async () => {
      const items = await complete(
        "CREATE TABLE TMP_X AS SELECT * FROM JUST_DATA.ADMIN.|",
      );
      expect(labels(items)).toContain("DEPARTMENT");
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA",
        "ADMIN",
      );
    });

    it("returns SQLite tables for catalog dot completion", async () => {
      metadataProvider.databaseKind = "sqlite";
      metadataProvider.effectiveDatabase = "main";
      metadataProvider.setTables("main", ["sales", "stock", "suppliers"]);

      const items = await complete("SELECT * FROM main.s|");

      expect(labels(items)).toEqual(
        expect.arrayContaining(["sales", "stock", "suppliers"]),
      );
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "main",
      );
    });

    it("returns DB2 tables for schema dot completion using the effective database", async () => {
      metadataProvider.databaseKind = "db2";
      metadataProvider.effectiveDatabase = "TESTDB";
      metadataProvider.setTables(
        "TESTDB",
        ["EMPLOYEES", "EMP_AUDIT"],
        "DB2INST1",
      );

      const items = await complete("SELECT * FROM DB2INST1.E|");

      expect(labels(items)).toEqual(
        expect.arrayContaining(["EMPLOYEES", "EMP_AUDIT"]),
      );
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "TESTDB",
        "DB2INST1",
      );
      expect(metadataProvider.getSchemas).not.toHaveBeenCalled();
    });

    it("returns PostgreSQL tables for schema dot completion using the effective database", async () => {
      metadataProvider.databaseKind = "postgresql";
      metadataProvider.effectiveDatabase = "APPDB";
      metadataProvider.setTables("APPDB", ["orders", "order_items"], "public");

      const items = await complete("SELECT * FROM public.o|");

      expect(labels(items)).toEqual(
        expect.arrayContaining(["orders", "order_items"]),
      );
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "APPDB",
        "public",
      );
      expect(metadataProvider.getSchemas).not.toHaveBeenCalled();
    });

    it("returns PostgreSQL tables and views for schema dot completion in FROM clauses", async () => {
      metadataProvider.databaseKind = "postgresql";
      metadataProvider.effectiveDatabase = "APPDB";
      metadataProvider.setTables("APPDB", ["orders"], "public");
      metadataProvider.setViews("APPDB", ["v_order_summary"], "public");

      const items = await complete("SELECT * FROM public.|");

      expect(labels(items)).toEqual(
        expect.arrayContaining(["orders", "v_order_summary"]),
      );
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "APPDB",
        "public",
      );
      expect(metadataProvider.getViews).toHaveBeenCalledWith(
        expect.any(String),
        "APPDB",
        "public",
      );
    });

    it("returns PostgreSQL schemas in root FROM suggestions", async () => {
      metadataProvider.databaseKind = "postgresql";
      metadataProvider.effectiveDatabase = "APPDB";
      metadataProvider.setSchemas("APPDB", ["public", "sales"]);

      const items = await complete("SELECT * FROM pu|");

      expect(labels(items)).toEqual(expect.arrayContaining(["public"]));
      expect(metadataProvider.getSchemas).toHaveBeenCalledWith(
        expect.any(String),
        "APPDB",
      );
    });

    it("keeps PostgreSQL keyword completions dialect-specific when the runtime companion is registered", async () => {
      metadataProvider.databaseKind = "postgresql";
      metadataProvider.effectiveDatabase = "APPDB";

      // Mid-statement fallback: the whole dialect keyword catalog.
      const items = await complete("CREATE TABLE T (A INT) |");
      const upperLabels = labels(items).map((label) => label.toUpperCase());

      expect(upperLabels).toContain("ON CONFLICT");
      expect(upperLabels).toContain("RETURNING");
      expect(upperLabels).not.toContain("GROOM");
    });

    it("returns PostgreSQL alias columns after qualifier dot and partial prefix", async () => {
      metadataProvider.databaseKind = "postgresql";
      metadataProvider.effectiveDatabase = "APPDB";
      metadataProvider.setTables("APPDB", ["orders"], "public");
      metadataProvider.setColumns("APPDB", "orders", ["id", "total", "status"], "public");

      const items = await complete("SELECT o.| FROM public.orders o");
      expect(labels(items)).toEqual(expect.arrayContaining(["id", "total", "status"]));

      const partial = await complete("SELECT * FROM public.orders o WHERE o.to|");
      expect(labels(partial)).toEqual(expect.arrayContaining(["total"]));
      expect(labels(partial)).not.toContain("id");
    });

    it("returns Oracle alias columns after qualifier dot and partial prefix", async () => {
      metadataProvider.databaseKind = "oracle";
      metadataProvider.effectiveDatabase = "ORCL";
      metadataProvider.setTables("ORCL", ["ORDERS"], "HR");
      metadataProvider.setColumns("ORCL", "ORDERS", ["ORDER_ID", "TOTAL", "STATUS"], "HR");

      const items = await complete("SELECT o.| FROM HR.ORDERS o");
      expect(labels(items)).toEqual(expect.arrayContaining(["ORDER_ID", "TOTAL", "STATUS"]));

      const partial = await complete("SELECT * FROM HR.ORDERS o WHERE o.TO|");
      expect(labels(partial)).toEqual(expect.arrayContaining(["TOTAL"]));
      expect(labels(partial)).not.toContain("ORDER_ID");
    });

    it("returns Db2 alias columns after qualifier dot and partial prefix", async () => {
      metadataProvider.databaseKind = "db2";
      metadataProvider.effectiveDatabase = "TESTDB";
      metadataProvider.setTables("TESTDB", ["EMPLOYEES"], "DB2INST1");
      metadataProvider.setColumns("TESTDB", "EMPLOYEES", ["EMP_ID", "NAME"], "DB2INST1");

      const items = await complete("SELECT e.| FROM DB2INST1.EMPLOYEES e");
      expect(labels(items)).toEqual(expect.arrayContaining(["EMP_ID", "NAME"]));

      const partial = await complete("SELECT * FROM DB2INST1.EMPLOYEES e WHERE e.EM|");
      expect(labels(partial)).toEqual(expect.arrayContaining(["EMP_ID"]));
      expect(labels(partial)).not.toContain("NAME");
    });

    it("returns MySQL alias columns after qualifier dot and partial prefix", async () => {
      metadataProvider.databaseKind = "mysql";
      metadataProvider.effectiveDatabase = "appdb";
      metadataProvider.setTables("appdb", ["orders"]);
      metadataProvider.setColumns("appdb", "orders", ["id", "total"]);

      const items = await complete("SELECT o.| FROM orders o");
      expect(labels(items)).toEqual(expect.arrayContaining(["id", "total"]));

      const partial = await complete("SELECT * FROM orders o WHERE o.to|");
      expect(labels(partial)).toEqual(expect.arrayContaining(["total"]));
      expect(labels(partial)).not.toContain("id");
    });

    it("returns MSSQL alias columns after qualifier dot and partial prefix", async () => {
      metadataProvider.databaseKind = "mssql";
      metadataProvider.effectiveDatabase = "AppDb";
      metadataProvider.setTables("AppDb", ["Orders"], "dbo");
      metadataProvider.setColumns("AppDb", "Orders", ["Id", "Total"], "dbo");

      const items = await complete("SELECT o.| FROM dbo.Orders o");
      expect(labels(items)).toEqual(expect.arrayContaining(["Id", "Total"]));

      const partial = await complete("SELECT * FROM dbo.Orders o WHERE o.To|");
      expect(labels(partial)).toEqual(expect.arrayContaining(["Total"]));
      expect(labels(partial)).not.toContain("Id");
    });

    it("offers only PostgreSQL statement-opening keywords at a statement start", async () => {
      metadataProvider.databaseKind = "postgresql";
      metadataProvider.effectiveDatabase = "APPDB";

      const upperLabels = labels(await complete("|")).map((label) => label.toUpperCase());

      expect(upperLabels).toEqual(expect.arrayContaining(["SELECT", "INSERT", "WITH"]));
      expect(upperLabels).not.toContain("ON CONFLICT");
      expect(upperLabels).not.toContain("GROOM");
    });

    it("keeps PostgreSQL keyword completions available without runtime dialect registration", async () => {
      __TEST_ONLY_resetDatabaseDialectRegistry();
      ensureBuiltInDialectsRegistered();
      metadataProvider.databaseKind = "postgresql";
      metadataProvider.effectiveDatabase = "APPDB";

      // Mid-statement fallback: the whole dialect keyword catalog.
      const items = await complete("CREATE TABLE T (A INT) |");
      const upperLabels = labels(items).map((label) => label.toUpperCase());

      expect(upperLabels).toContain("ON CONFLICT");
      expect(upperLabels).toContain("RETURNING");
      expect(upperLabels).not.toContain("GROOM");
    });

    it("keeps Oracle keyword completions available without runtime dialect registration", async () => {
      __TEST_ONLY_resetDatabaseDialectRegistry();
      ensureBuiltInDialectsRegistered();
      metadataProvider.databaseKind = "oracle";
      metadataProvider.effectiveDatabase = "ORCL";

      const items = await complete("CREATE TABLE T (A INT) |");
      const upperLabels = labels(items).map((label) => label.toUpperCase());

      expect(upperLabels).toContain("CONNECT BY");
      expect(upperLabels).toContain("DUAL");
      expect(upperLabels).not.toContain("GROOM");
    });

    it("completes Oracle PL/SQL parameters and local variables", async () => {
      metadataProvider.databaseKind = "oracle";
      metadataProvider.effectiveDatabase = "ORCL";

      const items = await complete(`CREATE OR REPLACE FUNCTION F(P_AMOUNT IN NUMBER)
RETURN NUMBER IS
  V_TOTAL NUMBER;
BEGIN
  V_TOTAL := P_AMOUNT;
  RETURN |;
END;`);

      expect(items).toEqual(expect.arrayContaining([
        expect.objectContaining({
          label: "V_TOTAL",
          kind: CompletionItemKind.Variable,
        }),
        expect.objectContaining({
          label: "P_AMOUNT",
          kind: CompletionItemKind.Variable,
        }),
      ]));
    });

    it("completes NZPLSQL DECLARE variables and ALIAS FOR names", async () => {
      metadataProvider.databaseKind = "netezza";
      metadataProvider.effectiveDatabase = "JUST_DATA";

      const items = await complete(`CREATE OR REPLACE PROCEDURE ADMIN.MY_PROC(INT)
RETURNS INT4
LANGUAGE NZPLSQL AS
BEGIN_PROC
DECLARE
  V_TOTAL INT;
  V_ARG ALIAS FOR $1;
BEGIN
  V_TOTAL := |;
END;
END_PROC;`);

      expect(items).toEqual(expect.arrayContaining([
        expect.objectContaining({
          label: "V_TOTAL",
          kind: CompletionItemKind.Variable,
        }),
        expect.objectContaining({
          label: "V_ARG",
          kind: CompletionItemKind.Variable,
        }),
      ]));
    });

    it("returns DB2 tables for schema dot completion even when no partial object name is typed yet", async () => {
      metadataProvider.databaseKind = "db2";
      metadataProvider.effectiveDatabase = "TESTDB";
      metadataProvider.setTables(
        "TESTDB",
        ["EMPLOYEES", "EMP_AUDIT"],
        "DB2INST1",
      );
      metadataProvider.setViews("TESTDB", ["EMP_VIEW"], "DB2INST1");

      const items = await complete("SELECT * FROM DB2INST1.|");

      expect(labels(items)).toEqual(
        expect.arrayContaining(["EMPLOYEES", "EMP_AUDIT", "EMP_VIEW"]),
      );
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "TESTDB",
        "DB2INST1",
      );
      expect(metadataProvider.getViews).toHaveBeenCalledWith(
        expect.any(String),
        "TESTDB",
        "DB2INST1",
      );
    });

    it("returns DB2 tables for db.schema dot completion", async () => {
      metadataProvider.databaseKind = "db2";
      metadataProvider.effectiveDatabase = "TESTDB";
      metadataProvider.setTables(
        "TESTDB",
        ["EMPLOYEES", "EMP_AUDIT"],
        "DB2INST1",
      );

      const items = await complete("SELECT * FROM TESTDB.DB2INST1.|");

      expect(labels(items)).toEqual(
        expect.arrayContaining(["EMPLOYEES", "EMP_AUDIT"]),
      );
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "TESTDB",
        "DB2INST1",
      );
      expect(metadataProvider.getSchemas).not.toHaveBeenCalled();
    });

    it("does not treat DB2 double-dot notation as a valid table path", async () => {
      metadataProvider.databaseKind = "db2";
      metadataProvider.effectiveDatabase = "TESTDB";
      metadataProvider.setTables("TESTDB", ["EMPLOYEES"], "DB2INST1");

      const items = await complete("SELECT * FROM DB2INST1..E|");

      expect(labels(items)).not.toContain("EMPLOYEES");
      expect(metadataProvider.getTables).not.toHaveBeenCalled();
      expect(metadataProvider.getSchemas).not.toHaveBeenCalled();
    });

    it("returns DB2 schemas for db dot completion when qualifier matches the database name", async () => {
      metadataProvider.databaseKind = "db2";
      metadataProvider.effectiveDatabase = "TESTDB";
      metadataProvider.setSchemas("TESTDB", ["DB2INST1", "HR"]);

      const items = await complete("SELECT * FROM TESTDB.|");

      expect(labels(items)).toEqual(expect.arrayContaining(["DB2INST1", "HR"]));
      expect(metadataProvider.getSchemas).toHaveBeenCalledWith(
        expect.any(String),
        "TESTDB",
      );
    });

    it("returns DB2 tables for db.schema partial completion", async () => {
      metadataProvider.databaseKind = "db2";
      metadataProvider.effectiveDatabase = "TESTDB";
      metadataProvider.setTables(
        "TESTDB",
        ["EMPLOYEES", "EMP_AUDIT"],
        "DB2INST1",
      );
      metadataProvider.setViews("TESTDB", ["EMP_VIEW"], "DB2INST1");

      const items = await complete("SELECT * FROM TESTDB.DB2INST1.E|");

      expect(labels(items)).toEqual(
        expect.arrayContaining(["EMPLOYEES", "EMP_AUDIT", "EMP_VIEW"]),
      );
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "TESTDB",
        "DB2INST1",
      );
      expect(metadataProvider.getViews).toHaveBeenCalledWith(
        expect.any(String),
        "TESTDB",
        "DB2INST1",
      );
    });

    it("returns MSSQL schemas for db dot completion when qualifier matches the database name", async () => {
      metadataProvider.databaseKind = "mssql";
      metadataProvider.effectiveDatabase = "TESTDB";
      metadataProvider.setSchemas("TESTDB", ["dbo", "HR"]);

      const items = await complete("SELECT * FROM TESTDB.|");

      expect(labels(items)).toEqual(expect.arrayContaining(["dbo", "HR"]));
      expect(items.find((item) => item.label === "dbo")?.insertText).toBe("dbo");
      expect(metadataProvider.getSchemas).toHaveBeenCalledWith(
        expect.any(String),
        "TESTDB",
      );
    });

    it("returns MSSQL schemas for db dot completion without relying on active database context", async () => {
      metadataProvider.databaseKind = "mssql";
      metadataProvider.effectiveDatabase = undefined;
      metadataProvider.setSchemas("TESTDB", ["dbo", "HR"]);

      const items = await complete("SELECT * FROM TESTDB.|");

      expect(labels(items)).toEqual(expect.arrayContaining(["dbo", "HR"]));
      expect(metadataProvider.getSchemas).toHaveBeenCalledWith(
        expect.any(String),
        "TESTDB",
      );
    });

    it("returns MSSQL schemas for bracket-quoted db dot completion", async () => {
      metadataProvider.databaseKind = "mssql";
      metadataProvider.effectiveDatabase = undefined;
      metadataProvider.setSchemas("TESTDB", ["dbo", "HR"]);

      const items = await complete("SELECT * FROM [TESTDB].|");

      expect(labels(items)).toEqual(expect.arrayContaining(["dbo", "HR"]));
      expect(metadataProvider.getSchemas).toHaveBeenCalledWith(
        expect.any(String),
        "TESTDB",
      );
    });

    it("returns MSSQL dbo fallback for db dot completion on trigger-character invocation when schema discovery is empty", async () => {
      metadataProvider.databaseKind = "mssql";
      metadataProvider.effectiveDatabase = "TESTDB";

      const items = await complete(
        "SELECT * FROM TESTDB.|",
        CompletionTriggerKind.TriggerCharacter,
      );

      expect(labels(items)).toContain("dbo");
      expect(metadataProvider.getSchemas).toHaveBeenCalledWith(
        expect.any(String),
        "TESTDB",
      );
    });

    it("returns MSSQL tables for db.schema dot completion", async () => {
      metadataProvider.databaseKind = "mssql";
      metadataProvider.effectiveDatabase = "TESTDB";
      metadataProvider.setTables("TESTDB", ["EMPLOYEES", "departments"], "dbo");
      metadataProvider.setViews("TESTDB", ["V_EMPLOYEES"], "dbo");

      const items = await complete("SELECT * FROM TESTDB.dbo.|");

      expect(labels(items)).toEqual(
        expect.arrayContaining(["EMPLOYEES", "departments", "V_EMPLOYEES"]),
      );
      expect(items.find((item) => item.label === "departments")?.insertText)
        .toBe("departments");
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "TESTDB",
        "dbo",
      );
      expect(metadataProvider.getViews).toHaveBeenCalledWith(
        expect.any(String),
        "TESTDB",
        "dbo",
      );
    });

    it("returns MSSQL tables for db.. double-dot completion", async () => {
      metadataProvider.databaseKind = "mssql";
      metadataProvider.effectiveDatabase = "TESTDB";
      metadataProvider.setTables("TESTDB", ["EMPLOYEES", "DEPARTMENTS"]);

      const items = await complete("SELECT * FROM TESTDB..|");

      expect(labels(items)).toEqual(
        expect.arrayContaining(["EMPLOYEES", "DEPARTMENTS"]),
      );
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "TESTDB",
      );
    });

    it("returns tables for schema dot completion in CREATE OR REPLACE TABLE target", async () => {
      metadataProvider.setTables("BAZA", ["ORDERS_TBL"], "ADMIN");
      await complete("CREATE OR REPLACE TABLE ADMIN.|");
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "BAZA",
        "ADMIN",
      );
      expect(metadataProvider.getSchemas).not.toHaveBeenCalledWith(
        expect.any(String),
        "ADMIN",
      );
    });

    it("returns tables for DB.. completion in CTE FROM clause", async () => {
      const items = await complete(`WITH CTE1 AS (
    SELECT * FROM JUST_DATA..|
)
SELECT * FROM CTE1`);
      expect(labels(items)).toEqual(
        expect.arrayContaining(["DIMACCOUNT", "DIMDATE", "DIMEMPLOYEE"]),
      );
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA",
      );
    });

    it("falls back to all schemas when the Netezza default schema is unavailable", async () => {
      metadataProvider.setTables("JUST_DATA", ["DIMDATE", "DEPARTMENT"]);
      const items = await complete("SELECT * FROM JUST_DATA..|");

      expect(labels(items)).toEqual(
        expect.arrayContaining(["DIMDATE", "DEPARTMENT", "V_SALES", "EMPLOYEE_V"]),
      );
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA",
      );
      expect(metadataProvider.getViews).toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA",
      );
    });

    it("constrains Netezza DB.. completion to the database default schema", async () => {
      metadataProvider.setDefaultSchema("JUST_DATA", "ADMIN");
      metadataProvider.setTables("JUST_DATA", ["DIMDATE"], "PUBLIC");
      metadataProvider.setTables("JUST_DATA", ["DEPARTMENT"], "ADMIN");
      metadataProvider.setViews("JUST_DATA", ["PUBLIC_V"], "PUBLIC");
      metadataProvider.setViews("JUST_DATA", ["ADMIN_V"], "ADMIN");

      const items = await complete("SELECT * FROM JUST_DATA..|");

      expect(labels(items)).toEqual(
        expect.arrayContaining(["DEPARTMENT", "ADMIN_V"]),
      );
      expect(labels(items)).not.toContain("DIMDATE");
      expect(labels(items)).not.toContain("PUBLIC_V");
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA",
        "ADMIN",
      );
      expect(metadataProvider.getViews).toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA",
        "ADMIN",
      );
    });

    it("resolves captured same-named Netezza objects by DB.. and DB.SCHEMA.", async () => {
      const fixture = NETEZZA_CROSS_SCHEMA_FIXTURE;
      metadataProvider.setDefaultSchema(fixture.database, fixture.defaultSchema);
      metadataProvider.setTables(
        fixture.database,
        fixture.tablesBySchema.ADMIN.map((table) => String(table.OBJNAME)),
        fixture.defaultSchema,
      );
      metadataProvider.setTables(
        fixture.database,
        fixture.tablesBySchema.PUBLIC.map((table) => String(table.OBJNAME)),
        fixture.otherSchema,
      );

      const defaultItems = await complete(
        `SELECT * FROM ${fixture.database}..|`,
      );
      const sharedDefault = defaultItems.filter(
        (item) => item.label === fixture.sharedTable,
      );
      expect(sharedDefault).toHaveLength(1);
      expect((sharedDefault[0].data as { schema?: string }).schema)
        .toBe(fixture.defaultSchema);
      expect(labels(defaultItems)).toContain("ADMIN_ONLY");
      expect(labels(defaultItems)).not.toContain("PUBLIC_ONLY");

      const otherItems = await complete(
        `SELECT * FROM ${fixture.database}.${fixture.otherSchema}.|`,
      );
      const sharedOther = otherItems.filter(
        (item) => item.label === fixture.sharedTable,
      );
      expect(sharedOther).toHaveLength(1);
      expect((sharedOther[0].data as { schema?: string }).schema)
        .toBe(fixture.otherSchema);
      expect(labels(otherItems)).toContain("PUBLIC_ONLY");
      expect(labels(otherItems)).not.toContain("ADMIN_ONLY");

      const acceptedDefault = await complete(
        `SELECT * FROM ${fixture.database}..CUST|`,
      );
      const defaultItem = acceptedDefault.find(
        (item) => item.label === fixture.sharedTable,
      );
      expect(defaultItem?.insertText).toBe(fixture.sharedTable);
      expect(defaultItem?.textEdit).toBeUndefined();

      const acceptedQualified = await complete(
        `SELECT * FROM ${fixture.database}.${fixture.otherSchema}.CUST|`,
      );
      const qualifiedItem = acceptedQualified.find(
        (item) => item.label === fixture.sharedTable,
      );
      expect(qualifiedItem?.insertText).toBe(fixture.sharedTable);
      expect(qualifiedItem?.textEdit).toBeUndefined();
    });

    it("keeps the DB.. prefix when accepting a Netezza object completion", async () => {
      const items = await complete("SELECT * FROM JUST_DATA..DIM|");
      const item = items.find((candidate) => candidate.label === "DIMACCOUNT");

      expect(item).toBeDefined();
      // The server inserts only the object name and never rewrites the typed
      // DB.. prefix into another qualification form.
      expect(item?.insertText).toBe("DIMACCOUNT");
      expect(item?.textEdit).toBeUndefined();
    });

    it("keeps the DB.. source-layer fix when FROM personalization is disabled", async () => {
      metadataProvider.setDefaultSchema("JUST_DATA", "ADMIN");
      metadataProvider.setTables("JUST_DATA", ["DIMDATE"], "PUBLIC");
      metadataProvider.setTables("JUST_DATA", ["DEPARTMENT"], "ADMIN");
      const store = new JoinKnowledgeStore();
      store.appendObjectPreference({
        kind: "exclude",
        object: { database: "JUST_DATA", schema: "ADMIN", name: "DEPARTMENT" },
        databaseKind: "netezza",
        now: "2026-10-25T10:00:00.000Z",
        id: "excluded-1",
      });
      applyKnowledge(store, false);

      const items = await complete("SELECT * FROM JUST_DATA..|");

      // The exclude is ignored, but the source-layer correction still applies:
      // only the default schema is offered and same-named PUBLIC objects are
      // never suggested under the unqualified DB.. prefix.
      expect(labels(items)).toContain("DEPARTMENT");
      expect(labels(items)).not.toContain("DIMDATE");
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA",
        "ADMIN",
      );
    });

    it("returns database/table suggestions for UPDATE target table", async () => {
      const items = await complete("UPDATE |");
      expect(labels(items)).toEqual(
        expect.arrayContaining(["BAZA", "JUST_DATA", "USERS", "ORDERS"]),
      );
      expect(metadataProvider.getDatabases).toHaveBeenCalled();
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "BAZA",
      );
    });

    it("returns tables for schema dot completion in UPDATE target", async () => {
      metadataProvider.setTables("BAZA", ["ORDERS_TBL"], "ADMIN");
      await complete("UPDATE ADMIN.|");
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "BAZA",
        "ADMIN",
      );
      expect(metadataProvider.getSchemas).not.toHaveBeenCalledWith(
        expect.any(String),
        "ADMIN",
      );
    });

    it("returns tables for DB.SCHEMA dot completion in UPDATE target", async () => {
      const items = await complete("UPDATE JUST_DATA.ADMIN.|");
      expect(labels(items)).toContain("DEPARTMENT");
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA",
        "ADMIN",
      );
    });

    it("returns tables for schema dot completion in DROP TABLE target", async () => {
      metadataProvider.setTables("BAZA", ["ORDERS_TBL"], "ADMIN");
      await complete("DROP TABLE ADMIN.|");
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "BAZA",
        "ADMIN",
      );
      expect(metadataProvider.getSchemas).not.toHaveBeenCalledWith(
        expect.any(String),
        "ADMIN",
      );
    });

    it("returns views for schema dot completion in DROP VIEW target", async () => {
      metadataProvider.setViews("BAZA", ["ADMIN_V"], "ADMIN");
      await complete("DROP VIEW ADMIN.|");
      expect(metadataProvider.getViews).toHaveBeenCalledWith(
        expect.any(String),
        "BAZA",
        "ADMIN",
      );
      expect(metadataProvider.getSchemas).not.toHaveBeenCalledWith(
        expect.any(String),
        "ADMIN",
      );
    });

    it("returns only views for DROP VIEW target name completion", async () => {
      const items = await complete("DROP VIEW |");
      expect(labels(items)).toContain("EMPLOYEE_V");
      expect(labels(items)).not.toContain("USERS");
      expect(metadataProvider.getViews).toHaveBeenCalledWith(
        expect.any(String),
        "BAZA",
      );
      expect(metadataProvider.getTables).not.toHaveBeenCalled();
    });

    it("returns only views for DB.SCHEMA dot completion in DROP VIEW target", async () => {
      const items = await complete("DROP VIEW JUST_DATA.ADMIN.|");
      expect(labels(items)).toContain("EMPLOYEE_V");
      expect(metadataProvider.getViews).toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA",
        "ADMIN",
      );
      expect(metadataProvider.getTables).not.toHaveBeenCalled();
    });

    it("returns database and view suggestions for CREATE VIEW target", async () => {
      const items = await complete("CREATE VIEW |");
      expect(labels(items)).toEqual(
        expect.arrayContaining(["BAZA", "JUST_DATA", "EMPLOYEE_V"]),
      );
      expect(metadataProvider.getDatabases).toHaveBeenCalled();
      expect(metadataProvider.getViews).toHaveBeenCalledWith(
        expect.any(String),
        "BAZA",
      );
      expect(metadataProvider.getTables).not.toHaveBeenCalled();
    });

    it("returns views for schema dot completion in CREATE VIEW target", async () => {
      metadataProvider.setViews("BAZA", ["ADMIN_V"], "ADMIN");
      await complete("CREATE VIEW ADMIN.|");
      expect(metadataProvider.getViews).toHaveBeenCalledWith(
        expect.any(String),
        "BAZA",
        "ADMIN",
      );
      expect(metadataProvider.getSchemas).not.toHaveBeenCalledWith(
        expect.any(String),
        "ADMIN",
      );
      expect(metadataProvider.getTables).not.toHaveBeenCalled();
    });

    it("returns only views for DB.SCHEMA dot completion in CREATE OR REPLACE VIEW target", async () => {
      const items = await complete("CREATE OR REPLACE VIEW JUST_DATA.ADMIN.|");
      expect(labels(items)).toEqual(
        expect.arrayContaining(["V_SALES", "EMPLOYEE_V"]),
      );
      expect(metadataProvider.getViews).toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA",
        "ADMIN",
      );
      expect(metadataProvider.getTables).not.toHaveBeenCalled();
    });

    it("returns database/procedure suggestions for DROP PROCEDURE target", async () => {
      const items = await complete("DROP PROCEDURE |");
      expect(labels(items)).toEqual(
        expect.arrayContaining(["BAZA", "JUST_DATA", "MY_PROC"]),
      );
      expect(metadataProvider.getDatabases).toHaveBeenCalled();
      expect(metadataProvider.getProcedures).toHaveBeenCalledWith(
        expect.any(String),
        "BAZA",
      );
    });

    it("returns procedures for DB.SCHEMA dot completion in DROP PROCEDURE target", async () => {
      const items = await complete("DROP PROCEDURE JUST_DATA.ADMIN.|");
      expect(labels(items)).toEqual(
        expect.arrayContaining(["MY_PROC", "SP_LOAD"]),
      );
      expect(metadataProvider.getProcedures).toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA",
        "ADMIN",
      );
    });

    it("returns procedures for DB.SCHEMA dot completion in ALTER PROCEDURE target", async () => {
      const items = await complete("ALTER PROCEDURE JUST_DATA.ADMIN.|");
      expect(labels(items)).toEqual(
        expect.arrayContaining(["MY_PROC", "SP_LOAD"]),
      );
      expect(metadataProvider.getProcedures).toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA",
        "ADMIN",
      );
    });

    it("returns tables for DB.SCHEMA dot completion in TRUNCATE TABLE target", async () => {
      const items = await complete("TRUNCATE TABLE JUST_DATA.ADMIN.|");
      expect(labels(items)).toContain("DEPARTMENT");
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA",
        "ADMIN",
      );
    });

    it("returns database and table suggestions for CREATE SYNONYM FOR target", async () => {
      const items = await complete("CREATE SYNONYM DIMACCOUNT_XYZ2 FOR |");
      expect(labels(items)).toEqual(
        expect.arrayContaining(["BAZA", "JUST_DATA", "USERS", "ORDERS"]),
      );
      expect(metadataProvider.getDatabases).toHaveBeenCalled();
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "BAZA",
      );
    });

    it("returns default-scope tables for DB dot completion in CREATE SYNONYM FOR target", async () => {
      const items = await complete(
        "CREATE SYNONYM DIMACCOUNT_XYZ2 FOR JUST_DATA.|",
      );
      expect(labels(items)).toEqual(
        expect.arrayContaining(["DIMACCOUNT", "DIMDATE", "DIMEMPLOYEE"]),
      );
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA",
      );
      expect(metadataProvider.getSchemas).not.toHaveBeenCalled();
    });

    it("returns tables for bracket-prefixed DB dot completion in CREATE SYNONYM FOR target", async () => {
      const items = await complete(
        "CREATE SYNONYM DIMACCOUNT_XYZ2 FOR JUST_DATA.[DIM|",
      );
      expect(labels(items)).toEqual(
        expect.arrayContaining(["DIMACCOUNT", "DIMDATE", "DIMEMPLOYEE"]),
      );
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA",
      );
    });

    it("returns tables for DB.SCHEMA dot completion in CREATE SYNONYM FOR target", async () => {
      const items = await complete(
        "CREATE SYNONYM DIMACCOUNT_XYZ2 FOR JUST_DATA.ADMIN.|",
      );
      expect(labels(items)).toContain("DEPARTMENT");
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA",
        "ADMIN",
      );
    });

    it("returns MSSQL schemas for db dot completion in CREATE SYNONYM FOR target", async () => {
      metadataProvider.databaseKind = "mssql";
      metadataProvider.effectiveDatabase = "TESTDB";
      metadataProvider.setSchemas("TESTDB", ["dbo", "HR"]);

      await complete("CREATE SYNONYM MySyn FOR TESTDB.|");

      expect(metadataProvider.getSchemas).toHaveBeenCalledWith(
        expect.any(String),
        "TESTDB",
      );
      expect(metadataProvider.getTables).not.toHaveBeenCalledWith(
        expect.any(String),
        "TESTDB",
      );
    });
  });

  describe("alias and scope-aware column completions", () => {
    it("returns CTE columns from parser-based local definitions", async () => {
      const items = await complete(
        "WITH CTE AS (SELECT ID, NAME FROM USERS) SELECT * FROM CTE C WHERE C.|",
      );
      expect(labels(items)).toEqual(expect.arrayContaining(["ID", "NAME"]));
      expect(metadataProvider.getColumns).not.toHaveBeenCalled();
    });

    it("uses parser alias binding for metadata column completion", async () => {
      const items = await complete("SELECT * FROM BAZA..USERS U WHERE U.|");
      expect(labels(items)).toEqual(
        expect.arrayContaining(["ID", "USER_ID", "USERNAME"]),
      );
      expect(metadataProvider.getColumns).toHaveBeenCalledWith(
        expect.any(String),
        "BAZA",
        "USERS",
        undefined,
        { allowDatabaseFetch: false, requestSource: "completion" },
      );
    });

    it("resolves Netezza DB.. aliases to columns", async () => {
      const items = await complete(
        "SELECT * FROM JUST_DATA..DIMDATE D WHERE D.|",
      );

      expect(labels(items)).toEqual(
        expect.arrayContaining(["DATEKEY", "CALENDARQUARTER"]),
      );
      expect(metadataProvider.getColumns).toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA",
        "DIMDATE",
        undefined,
        { allowDatabaseFetch: false, requestSource: "completion" },
      );
    });

    it("uses base table metadata for simple SELECT * subquery alias completion", async () => {
      const items = await complete(`SELECT F1.|
FROM (SELECT * FROM JUST_DATA..FACTPRODUCTINVENTORY LIMIT 5000) F1`);
      expect(labels(items)).toContain("PRODUCTKEY");
      expect(metadataProvider.getColumns).toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA",
        "FACTPRODUCTINVENTORY",
        undefined,
        { allowDatabaseFetch: false, requestSource: "completion" },
      );
    });

    it("prevents CTE alias leakage between different CTE definitions (#6)", async () => {
      const items = await complete(`WITH ABC_1 AS (
    SELECT A.| FROM JUST_DATA..DIMACCOUNT A
),
ABC_2 AS (
    SELECT * FROM JUST_DATA..DIMDATE A
)
SELECT * FROM ABC_2 X`);
      const itemLabels = labels(items);
      expect(itemLabels).toContain("ACCOUNTKEY");
      expect(itemLabels).not.toContain("DATEKEY");
    });

    it("uses base table metadata for simple SELECT * CTE completion", async () => {
      const items = await complete(`WITH CTE_1 AS (
    SELECT A.* FROM JUST_DATA..DIMACCOUNT A
)
SELECT Y.| FROM CTE_1 Y`);
      expect(labels(items)).toEqual(
        expect.arrayContaining(["ACCOUNTKEY", "ACCOUNTCODEALTERNATEKEY"]),
      );
    });

    it("supports alias column completion in CTE select list before FROM alias definition", async () => {
      const items = await complete(`WITH CTE1 AS (
    SELECT
        A.|
    FROM
        JUST_DATA..DIMACCOUNT A
)
SELECT * FROM CTE1 C1`);
      expect(labels(items)).toContain("ACCOUNTKEY");
      expect(metadataProvider.getColumns).toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA",
        "DIMACCOUNT",
        undefined,
        { allowDatabaseFetch: false, requestSource: "completion" },
      );
    });

    it("supports alias column completion for DB.SCHEMA.TABLE inside CTE select list", async () => {
      const items = await complete(`WITH CTE1 AS (
    SELECT C.| FROM JUST_DATA.ADMIN.DEPARTMENT C
)
SELECT * FROM CTE1 A`);
      expect(labels(items)).toEqual(
        expect.arrayContaining(["DEPARTMENT_ID", "NAME"]),
      );
      expect(metadataProvider.getColumns).toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA",
        "DEPARTMENT",
        "ADMIN",
        { allowDatabaseFetch: false, requestSource: "completion" },
      );
    });

    it("returns alias columns in SELECT list and does not switch to FROM context", async () => {
      const items = await complete("SELECT X.| FROM JUST_DATA..DIMACCOUNT X");
      expect(labels(items)).toContain("ACCOUNTKEY");
      expect(metadataProvider.getSchemas).not.toHaveBeenCalled();
      expect(metadataProvider.getTables).not.toHaveBeenCalled();
    });

    describe("column ordering by learned usage", () => {
      function applyColumnUsage(columns: Array<[string, number]>): void {
        const objectKey = objectRefKey({ name: "ORDERS" });
        setJoinKnowledgeSnapshot({
          version: 1,
          relations: [],
          objectPreferences: [],
          workspace: {
            version: 1,
            relations: [],
            objects: [],
            columns: columns.map(([column, files]) => ({
              key: `${objectKey}\u0000${column}`,
              object: { name: "ORDERS" },
              column,
              distinctFiles: files,
              distinctQueries: files,
              firstSeenAt: "2026-10-25T10:00:00.000Z",
              lastSeenAt: "2026-10-25T10:00:00.000Z",
            })),
            truncated: false,
            generatedAt: "2026-10-25T10:00:00.000Z",
          },
        });
      }

      function ordered(items: CompletionItem[], names: string[]): string[] {
        return items
          .filter((item) => names.includes(String(item.label)))
          .sort((left, right) => String(left.sortText).localeCompare(String(right.sortText)))
          .map((item) => String(item.label));
      }

      it("orders alias columns by the clause prior without column knowledge", async () => {
        // SELECT lists values: key-like columns (…ID/…KEY/…SK, PK/FK) go last.
        const items = await complete("SELECT o.| FROM ORDERS o");
        expect(items.find((item) => item.label === "ID")?.sortText).toBe("3_1_ID");
        // ON joins keys: key-like columns go first.
        const on = await complete("SELECT * FROM USERS u JOIN ORDERS o ON o.| ");
        expect(on.find((item) => item.label === "USER_ID")?.sortText).toBe("3_0_USER_ID");
        // WHERE keeps the catalog order (keys first measured worse there).
        const where = await complete("SELECT * FROM ORDERS o WHERE o.|");
        expect(where.find((item) => item.label === "ID")?.sortText).toBe("3_ID");
        // SUM(/AVG( arguments prefer non-key measures; without types keys go last.
        const sum = await complete("SELECT SUM(o.|) FROM ORDERS o");
        expect(sum.find((item) => item.label === "ID")?.sortText).toBe("3_1_ID");
      });

      it("orders alias columns by usage breadth after a qualifier", async () => {
        applyColumnUsage([["USER_ID", 8], ["ORDER_ID", 2]]);
        const items = await complete("SELECT o.| FROM ORDERS o");
        expect(ordered(items, ["ID", "ORDER_ID", "USER_ID"])).toEqual(["USER_ID", "ORDER_ID", "ID"]);
        expect(items.find((item) => item.label === "ID")?.sortText).toBe("3_50_1_ID");
      });

      it("orders unqualified scoped columns by usage after the match rank", async () => {
        applyColumnUsage([["USER_ID", 8]]);
        const items = await complete("SELECT * FROM ORDERS WHERE |");
        expect(ordered(items, ["ID", "ORDER_ID", "USER_ID"])[0]).toBe("USER_ID");

        // A typed prefix still decides first: learned usage only reorders equal matches.
        const prefixed = await complete("SELECT * FROM ORDERS WHERE OR|");
        expect(ordered(prefixed, ["ORDER_ID", "USER_ID"])).toEqual(["ORDER_ID"]);
      });

      it("ignores learned usage when personalizeColumns is off", async () => {
        applyColumnUsage([["USER_ID", 8]]);
        setJoinKnowledgeOptions({ personalizeColumns: false });
        const items = await complete("SELECT o.| FROM ORDERS o");
        // The catalog clause prior is not learned usage and stays.
        expect(items.find((item) => item.label === "USER_ID")?.sortText).toBe("3_1_USER_ID");
      });
    });

    it("completes columns and wildcard expansion for MSSQL temporary tables", async () => {
      metadataProvider.databaseKind = "mssql";
      metadataProvider.effectiveDatabase = "TESTDB";

      const columnItems = await complete(
        "CREATE TABLE #temp_completion (ID INT, NAME VARCHAR(20)); SELECT #temp_completion.|",
      );
      expect(labels(columnItems)).toEqual(expect.arrayContaining(["ID", "NAME"]));

      const wildcardItems = await complete(
        "CREATE TABLE #temp_completion (ID INT, NAME VARCHAR(20)); SELECT #temp_completion.*|",
      );
      expect(
        wildcardItems.find((item) => item.label === "* (Expand Columns)")?.textEdit?.newText,
      ).toBe("#temp_completion.ID, #temp_completion.NAME");
    });

    it("returns alias columns for OF alias inside incomplete NZPLSQL procedure", async () => {
      const items = await complete(`CREATE OR REPLACE PROCEDURE SOME_NAME()
RETURNS INTEGER
EXECUTE AS OWNER
LANGUAGE NZPLSQL AS
BEGIN_PROC
BEGIN
INSERT INTO JUST_DATA..DIMDATE(DATEKEY)
SELECT 1
FROM
    (SELECT DISTINCT 10 AS COL1 FROM DIMDATE) AS S
    JOIN JUST_DATA..DIMEMPLOYEE E ON E.EMPLOYEEKEY = S.COL1
    LEFT JOIN JUST_DATA..DIMACCOUNT OF ON E.BIRTHDATE = OF.|
RETURN 1;
END;
END_PROC;`);

      expect(labels(items)).toContain("ACCOUNTKEY");
      expect(metadataProvider.getColumns).toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA",
        "DIMACCOUNT",
        undefined,
        { allowDatabaseFetch: false, requestSource: "completion" },
      );
    });

    it("returns only alias columns for partial qualifier prefix without SQL functions", async () => {
      const items = await complete(
        "SELECT * FROM JUST_DATA..DIMACCOUNT X WHERE X.ACC|",
      );
      const itemLabels = labelsWithoutExpand(items);
      expect(itemLabels).toEqual(
        expect.arrayContaining(["ACCOUNTCODEALTERNATEKEY", "ACCOUNTNAME"]),
      );
      expect(itemLabels).not.toContain("DATE_PART");
      expect(
        items.some(
          (item) =>
            item.kind === CompletionItemKind.Function &&
            String(item.label).toUpperCase() === "DATE_PART",
        ),
      ).toBe(false);
    });

    it("supports alias completion in unfinished CTE statement", async () => {
      const items = await complete(`WITH CTE1 AS (
    SELECT C.| FROM JUST_DATA.ADMIN.DEPARTMENT C`);
      expect(labels(items)).toContain("DEPARTMENT_ID");
      expect(metadataProvider.getColumns).toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA",
        "DEPARTMENT",
        "ADMIN",
        { allowDatabaseFetch: false, requestSource: "completion" },
      );
    });

    it("does not expose inner subquery alias outside subquery scope", async () => {
      const items =
        await complete(`SELECT X.LINENUMBER FROM JUST_DATA..VASSOCSEQLINEITEMS X
JOIN (SELECT AA.ACCOUNTTYPE FROM JUST_DATA..DIMACCOUNT AA) ON 1=1
WHERE AA.|`);
      const itemLabels = labels(items);
      expect(itemLabels).not.toContain("ACCOUNTTYPE");
      expect(itemLabels).not.toContain("OPERATOR");
    });

    it("returns scope-aware unqualified columns in expression context", async () => {
      const items = await complete("SELECT * FROM BAZA..USERS U WHERE US|");
      expect(labels(items)).toEqual(
        expect.arrayContaining(["USER_ID", "USERNAME"]),
      );
    });

    it("returns qualified suggestions for ambiguous unqualified columns", async () => {
      const items = await complete(
        "SELECT ID FROM BAZA..USERS U JOIN BAZA..ORDERS O ON U.ID = O.USER_ID WHERE I|",
      );
      expect(labels(items)).toEqual(expect.arrayContaining(["U.ID", "O.ID"]));
    });

    it("returns CTE columns in second CTE referencing first CTE alias", async () => {
      const items = await complete(`WITH CTE1 AS (
    SELECT D.ACCOUNTKEY, D.ACCOUNTNAME FROM JUST_DATA..DIMACCOUNT D
),
CTE2 AS (
    SELECT C1.| FROM CTE1 C1
)
SELECT * FROM CTE2`);
      expect(labels(items)).toEqual(
        expect.arrayContaining(["ACCOUNTKEY", "ACCOUNTNAME"]),
      );
    });

    it("does not suggest nested CTE outside its scope in JOIN context", async () => {
      const items = await complete(`WITH CTE1 AS (
    WITH CTE2 AS (
        SELECT 1 AS ID, 'Alice' AS NAME
        UNION ALL
        SELECT 2 AS ID, 'Bob' AS NAME
    )
    SELECT CTE2.ID AS ID_2 FROM CTE2
)
SELECT * FROM CTE1 C
JOIN |`);
      const upperLabels = labels(items).map((label) => label.toUpperCase());
      expect(upperLabels).toContain("CTE1");
      expect(upperLabels).not.toContain("CTE2");
    });

    it("returns columns in nested CTE contexts", async () => {
      const items = await complete(`WITH CTE1 AS (
    SELECT D.ID FROM BAZA..DEPT D
),
CTE2 AS (
    WITH CTE3 AS (
        SELECT C1.ID FROM CTE1 C1
    )
    SELECT C3.| FROM CTE3 C3
)
SELECT * FROM CTE2`);
      expect(labels(items)).toContain("ID");
    });

    it("returns columns for deep nested subquery aliases", async () => {
      const items = await complete(`SELECT SQ2.|
FROM (
    SELECT SQ1.ID
    FROM (
        SELECT D.ID FROM BAZA..DEPT D
    ) SQ1
) SQ2`);
      expect(labels(items)).toContain("ID");
    });

    it("returns column suggestions in UPDATE alias context", async () => {
      const items = await complete(
        "UPDATE JUST_DATA.ADMIN.DEPARTMENT C SET C.|",
      );
      expect(labels(items)).toContain("ID");
      expect(metadataProvider.getColumns).toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA",
        "DEPARTMENT",
        "ADMIN",
        { allowDatabaseFetch: false, requestSource: "completion" },
      );
    });

    it("returns column suggestions in DELETE alias context", async () => {
      const items = await complete(
        "DELETE FROM JUST_DATA.ADMIN.DEPARTMENT C WHERE C.|",
      );
      expect(labels(items)).toContain("ID");
      expect(metadataProvider.getColumns).toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA",
        "DEPARTMENT",
        "ADMIN",
        { allowDatabaseFetch: false, requestSource: "completion" },
      );
    });

    it("returns PostgreSQL alias columns for unqualified table references", async () => {
      metadataProvider.databaseKind = "postgresql";
      metadataProvider.effectiveDatabase = "APPDB";
      metadataProvider.setTables("APPDB", ["orders"]);
      metadataProvider.setColumns("APPDB", "orders", [
        "id",
        "customer_id",
        "status",
      ]);

      const items = await complete("SELECT * FROM orders x WHERE x.|");

      expect(labels(items)).toEqual(
        expect.arrayContaining(["id", "customer_id", "status"]),
      );
      expect(metadataProvider.getColumns).toHaveBeenCalledWith(
        expect.any(String),
        "APPDB",
        "orders",
        undefined,
      );
    });
  });

  describe("functions, variables, and wildcard expansion", () => {
    it("does not duplicate AND/OR/NOT keywords in WHERE expression context", async () => {
      metadataProvider.setTables("BAZA", ["USERS"], "ADMIN");
      metadataProvider.setColumns("BAZA", "USERS", ["ID", "NAME"], "ADMIN");

      const items = await complete("SELECT * FROM BAZA..USERS WHERE |");
      const keywordLabels = labels(items).filter((label) =>
        ["AND", "OR", "NOT"].includes(label.toUpperCase()),
      );

      expect(new Set(keywordLabels.map((label) => label.toUpperCase())).size).toBe(
        keywordLabels.length,
      );
      expect(keywordLabels.map((label) => label.toUpperCase())).toEqual(
        expect.arrayContaining(["AND", "OR", "NOT"]),
      );
    });

    it("ranks a direct function prefix before a column fragment", async () => {
      const items = await complete("SELECT CO| FROM JUST_DATA..DIMACCOUNT");
      expect(items[0].kind).toBe(CompletionItemKind.Function);
      const column = items.find(item => item.label === "ACCOUNTCODEALTERNATEKEY");
      expect(column).toBeDefined();
      expect(items[0].sortText! < column!.sortText!).toBe(true);
    });

    it("returns SQL functions in expression context", async () => {
      const items = await complete("SELECT CO|");
      expect(labels(items)).toContain("COALESCE");
    });

    it("returns PostgreSQL SQL functions when the document context kind is postgresql", async () => {
      metadataProvider.databaseKind = "postgresql";

      const items = await complete("SELECT CO|");

      expect(labels(items)).toContain("COALESCE");
    });

    it("returns SQL functions at start of next SELECT expression after comma", async () => {
      const items = await complete(
        "SELECT A.ID AS COL, C| FROM JUST_DATA..DEPARTMENT A",
      );
      expect(labels(items)).toContain("COALESCE");
    });

    it("ranks scoped columns before session variables, functions, and keywords in SELECT list", async () => {
      const items = await complete("SELECT | FROM JUST_DATA..DIMACCOUNT");
      const columnItem = items.find((item) => item.detail === "Column in scope");
      const sessionItem = items.find(
        (item) => item.detail === "Session variable",
      );
      const functionItem = items.find(
        (item) => item.kind === CompletionItemKind.Function,
      );
      const keywordItem = items.find((item) => item.detail === "SQL Keyword");

      expect(columnItem).toBeDefined();
      expect(sessionItem).toBeDefined();
      expect(functionItem).toBeDefined();
      expect(keywordItem).toBeDefined();
      expect(columnItem!.sortText!).toMatch(/^2_/);
      expect(columnItem!.sortText! < sessionItem!.sortText!).toBe(true);
      expect(sessionItem!.sortText! < functionItem!.sortText!).toBe(true);
      expect(functionItem!.sortText! < keywordItem!.sortText!).toBe(true);
    });

    it("ranks scoped columns before session variables and SQL functions after a typed letter", async () => {
      const items = await complete("SELECT C| FROM JUST_DATA..DIMACCOUNT");
      const columnItem = items.find((item) => item.detail === "Column in scope");
      const sessionItem = items.find(
        (item) => item.detail === "Session variable",
      );
      const functionItem = items.find(
        (item) => item.kind === CompletionItemKind.Function,
      );

      expect(columnItem).toBeDefined();
      expect(sessionItem).toBeDefined();
      expect(functionItem).toBeDefined();
      expect(columnItem!.sortText! < sessionItem!.sortText!).toBe(true);
      expect(sessionItem!.sortText! < functionItem!.sortText!).toBe(true);
    });

    it("ranks scoped columns first when table alias is used in SELECT list", async () => {
      const items = await complete("SELECT C| FROM JUST_DATA..DIMACCOUNT X");
      const columnItem = items.find((item) => item.detail === "Column in scope");
      const sessionItem = items.find(
        (item) => item.detail === "Session variable",
      );

      expect(columnItem).toBeDefined();
      expect(sessionItem).toBeDefined();
      expect(columnItem!.sortText! < sessionItem!.sortText!).toBe(true);
    });

    it("does not return SQL functions after completed SELECT expression without comma", async () => {
      const items = await complete("SELECT 1 |");
      expect(labels(items)).not.toEqual(
        expect.arrayContaining(["COALESCE", "COUNT", "SUM"]),
      );
    });

    it("does not return SQL functions in SELECT AS alias position", async () => {
      const items = await complete("SELECT 1 AS |");
      expect(labels(items)).not.toEqual(
        expect.arrayContaining(["COALESCE", "COUNT", "SUM"]),
      );
    });

    it("proposes EXPAND when user types A.*", async () => {
      const items = await complete("SELECT A.*| FROM JUST_DATA..DIMACCOUNT A");
      const expandItem = items.find(
        (item) => item.label === "* (Expand Columns)",
      );
      expect(expandItem).toBeDefined();
      expect(expandItem?.kind).toBe(CompletionItemKind.Snippet);
      const expansion =
        expandItem?.textEdit?.newText ?? expandItem?.insertText ?? "";
      expect(expansion).toContain("A.ACCOUNTKEY");
      expect(expansion).toContain("A.ACCOUNTCODEALTERNATEKEY");
    });

    it("proposes EXPAND when user types alias .* with whitespace", async () => {
      const items = await complete("SELECT A .*| FROM JUST_DATA..DIMACCOUNT A");
      const expandItem = items.find(
        (item) => item.label === "* (Expand Columns)",
      );
      expect(expandItem).toBeDefined();
      const expansion =
        expandItem?.textEdit?.newText ?? expandItem?.insertText ?? "";
      expect(expansion).toContain("A.ACCOUNTKEY");
      expect(expansion).toContain("A.ACCOUNTCODEALTERNATEKEY");
    });

    it("returns variable completion when invoked", async () => {
      const items = await complete(`@SET RUN_ID = 1;
SELECT \${|`);
      const variableItem = items.find((item) => item.label === "${RUN_ID}");
      expect(variableItem?.kind).toBe(CompletionItemKind.Variable);
      expect(variableItem?.insertText).toBe("RUN_ID}");
    });

    it("does not return variable completion on trigger-character invocation", async () => {
      const items = await complete(
        `@SET RUN_ID = 1;
SELECT \${|`,
        CompletionTriggerKind.TriggerCharacter,
      );
      const variableItem = items.find((item) => item.label === "${RUN_ID}");
      expect(variableItem).toBeUndefined();
    });

    it("returns the complete SAS-like macro snippet set after percent trigger", async () => {
      const items = await complete(
        "%|",
        CompletionTriggerKind.TriggerCharacter,
      );
      const letItem = items.find((item) => item.label === "%let variable = value;");
      const sqlItem = items.find((item) => item.label === "%sql(SELECT ...)");
      const sqlListItem = items.find((item) => item.label === "%sqllist(SELECT ...)");
      const exportItem = items.find((item) => item.label === "%export(format, file, query, update);");
      const pythonItem = items.find((item) => item.label === "%python script.py [args...]");
      const doItem = items.find((item) => item.label === "%do; ... %end;");
      const ifItem = items.find((item) => item.label === "%if ... %then %do; ... %end;");
      const elseItem = items.find((item) => item.label === "%else %do; ... %end;");
      const endItem = items.find((item) => item.label === "%end;");
      const includeItem = items.find((item) => item.label === "%include 'path.sql';");
      const evalItem = items.find((item) => item.label === "%eval(expression)");
      const putItem = items.find((item) => item.label === "%put message;");

      expect(letItem).toBeDefined();
      expect(letItem?.kind).toBe(CompletionItemKind.Snippet);
      expect(letItem?.textEdit?.newText).toBe("let ${1:variable_name} = ${2:value};");
      expect(sqlItem?.kind).toBe(CompletionItemKind.Snippet);
      expect(sqlItem?.textEdit?.newText).toBe("sql(SELECT ${1:expression} FROM ${2:table})");
      expect(sqlListItem?.kind).toBe(CompletionItemKind.Snippet);
      expect(sqlListItem?.textEdit?.newText).toBe("sqllist(SELECT ${1:column} FROM ${2:table})");
      expect(exportItem?.kind).toBe(CompletionItemKind.Snippet);
      expect(exportItem?.textEdit?.newText).toContain("export(format='${1:xlsx}'");
      expect(exportItem?.textEdit?.newText).toContain("update=${6:false}");
      expect(pythonItem?.kind).toBe(CompletionItemKind.Snippet);
      expect(pythonItem?.textEdit?.newText).toContain("python ${1:script.py}");
      expect(doItem?.kind).toBe(CompletionItemKind.Snippet);
      expect(doItem?.textEdit?.newText).toContain("do;\n");
      expect(ifItem?.kind).toBe(CompletionItemKind.Snippet);
      expect(ifItem?.textEdit?.newText).toContain("%then %do;");
      expect(elseItem?.kind).toBe(CompletionItemKind.Snippet);
      expect(endItem?.kind).toBe(CompletionItemKind.Snippet);
      expect(includeItem?.kind).toBe(CompletionItemKind.Snippet);
      expect(evalItem?.kind).toBe(CompletionItemKind.Snippet);
      expect(putItem?.kind).toBe(CompletionItemKind.Snippet);
    });

    it("filters SAS-like macro directives when a percent prefix is typed", async () => {
      const items = await complete("%E|");

      expect(labels(items)).toEqual(expect.arrayContaining([
        "%else %do; ... %end;",
        "%end;",
        "%eval(expression)",
        "%export(format, file, query, update);",
      ]));
      expect(labels(items)).not.toContain("%let variable = value;");
      expect(items.find((item) => item.label === "%export(format, file, query, update);")?.textEdit).toMatchObject({
        range: Range.create(0, 1, 0, 2),
        newText: expect.stringContaining("export(format='"),
      });
    });

    it("returns the @SET declaration snippet after an at-sign trigger", async () => {
      const items = await complete("@|", CompletionTriggerKind.TriggerCharacter);
      const setItem = items.find((item) => item.label === "@SET variable = value;");

      expect(setItem).toBeDefined();
      expect(setItem?.kind).toBe(CompletionItemKind.Snippet);
      expect(setItem?.textEdit?.newText).toBe("SET ${1:variable_name} = ${2:value};");
    });

    it("returns %EXPORT argument name completions", async () => {
      const items = await complete("%export(|");
      const itemLabels = labels(items);

      expect(itemLabels).toEqual(expect.arrayContaining([
        "format='xlsx'",
        "file='/tmp/results.xlsx'",
        "sheet='Query Results'",
        "query=(SELECT ...)",
        "overwrite=false",
        "update=false",
      ]));
    });

    it("filters already-used %EXPORT arguments and offers format values", async () => {
      const items = await complete("%export(file='report.xlsx', format='x|)");

      expect(labels(items)).toEqual(expect.arrayContaining(["xlsx", "xlsb"]));
      expect(labels(items)).not.toContain("format='xlsx'");
      expect(labels(items)).not.toContain("file='/tmp/results.xlsx'");
      expect(items.find((item) => item.label === "xlsx")?.kind).toBe(CompletionItemKind.Value);
    });

    it("offers boolean values for %EXPORT update", async () => {
      const items = await complete("%export(update=t|)");

      expect(labels(items)).toEqual(["true"]);
      expect(items[0]?.detail).toContain("Update existing workbook");
    });

    it("preserves macro variable completion inside %EXPORT values", async () => {
      const fileItems = await complete(`%let output_path = '/tmp/report.xlsx';
%export(file='&out|)`);
      const fileItem = fileItems.find((item) => item.label === "&output_path");

      expect(fileItem).toBeDefined();
      expect(fileItem?.kind).toBe(CompletionItemKind.Variable);
      expect(fileItem?.textEdit?.newText).toBe("output_path");
      expect(fileItem?.textEdit).toMatchObject({
        range: Range.create(1, 15, 1, 18),
      });

      const updateItems = await complete(`%let update_flag = true;
%export(update=&up|)`);
      const updateItem = updateItems.find((item) => item.label === "&update_flag");

      expect(updateItem).toBeDefined();
      expect(updateItem?.kind).toBe(CompletionItemKind.Variable);
      expect(updateItem?.textEdit?.newText).toBe("update_flag");
      expect(updateItem?.textEdit).toMatchObject({
        range: Range.create(1, 16, 1, 18),
      });
      expect(labels(updateItems)).not.toContain("true");
    });

    it("returns inline macro variable completions after ampersand trigger", async () => {
      const items = await complete(
        `%let points_cutoff = 20;
SELECT &|`,
        CompletionTriggerKind.TriggerCharacter,
      );
      const variableItem = items.find((item) => item.label === "&points_cutoff");

      expect(variableItem).toBeDefined();
      expect(variableItem?.kind).toBe(CompletionItemKind.Variable);
      expect(variableItem?.textEdit?.newText).toBe("points_cutoff");
    });

    it("returns inline macro variable completions after dollar trigger", async () => {
      const items = await complete(
        `%let points_cutoff = 20;
SELECT $|`,
        CompletionTriggerKind.TriggerCharacter,
      );
      const variableItem = items.find((item) => item.label === "$points_cutoff");

      expect(variableItem).toBeDefined();
      expect(variableItem?.textEdit?.newText).toBe("points_cutoff");
    });

    it("returns inline macro variable completions inside braced dollar references", async () => {
      const items = await complete(
        `%let points_cutoff = 20;
SELECT \${po|`,
      );
      const variableItem = items.find((item) => item.label === "${points_cutoff}");

      expect(variableItem).toBeDefined();
      expect(variableItem?.textEdit?.newText).toBe("points_cutoff}");
    });

    it("does not return inline macro variables declared below the cursor", async () => {
      const items = await complete(
        `SELECT &|
%let points_cutoff = 20;`,
        CompletionTriggerKind.TriggerCharacter,
      );

      expect(items.find((item) => item.label === "&points_cutoff")).toBeUndefined();
    });
  });

  describe("CTE and CTAS wildcard column propagation", () => {
    it("expands CTAS SELECT * columns for later alias completion", async () => {
      const items = await complete(`CREATE TEMP TABLE TEST_TABLE AS
(
    SELECT * FROM JUST_DATA..DIMACCOUNT
) DISTRIBUTE ON RANDOM;

SELECT
    TT.|
FROM TEST_TABLE TT;`);
      expect(labels(items)).toEqual(
        expect.arrayContaining(["ACCOUNTKEY", "ACCOUNTCODEALTERNATEKEY"]),
      );
    });

    it("combines explicit and wildcard columns for CTE alias completion", async () => {
      const items = await complete(`WITH TEST_TABLE AS
(
    SELECT DD.DATEKEY, DA.* FROM JUST_DATA..DIMACCOUNT DA
     JOIN JUST_DATA..DIMDATE DD ON 1=1
)
SELECT
    TT.|
 FROM TEST_TABLE TT;`);
      expect(labels(items)).toEqual(
        expect.arrayContaining([
          "DATEKEY",
          "ACCOUNTKEY",
          "ACCOUNTCODEALTERNATEKEY",
        ]),
      );
    });

    it("combines wildcard columns from both joined tables in CTE alias completion", async () => {
      const items = await complete(`WITH TEST_TABLE AS
(
    SELECT DD.*, DA.* FROM JUST_DATA..DIMACCOUNT DA
     JOIN JUST_DATA..DIMDATE DD ON 1=1
)
SELECT
    TT.|
 FROM TEST_TABLE TT;`);
      expect(labels(items)).toEqual(
        expect.arrayContaining([
          "DATEKEY",
          "CALENDARQUARTER",
          "ACCOUNTKEY",
          "ACCOUNTCODEALTERNATEKEY",
        ]),
      );
    });

    it("expands CTAS wildcard-derived columns for TT* snippet completion", async () => {
      const items = await complete(`CREATE TEMP TABLE TEST_TABLE AS
(
    SELECT DD.DATEKEY, DA.* FROM JUST_DATA..DIMACCOUNT DA
     JOIN JUST_DATA..DIMDATE DD ON 1=1
) DISTRIBUTE ON RANDOM;

SELECT
    TT*|
 FROM TEST_TABLE TT;`);
      const expandItem = items.find(
        (item) => item.label === "* (Expand Columns)",
      );
      expect(expandItem).toBeDefined();
      const expansion =
        expandItem?.textEdit?.newText ?? expandItem?.insertText ?? "";
      expect(expansion).toContain("TT.DATEKEY");
      expect(expansion).toContain("TT.ACCOUNTKEY");
      expect(expansion).toContain("TT.ACCOUNTCODEALTERNATEKEY");
    });

    it("expands wildcard sources across UNION ALL branches in CTE definitions", async () => {
      const sql = `WITH TEST_TABLE AS
(
    SELECT DA.* FROM JUST_DATA..DIMACCOUNT DA
    UNION ALL
    SELECT DD.* FROM JUST_DATA..DIMDATE DD
)
SELECT
    TT.|
 FROM TEST_TABLE TT;`;
      const items = await complete(sql);
      expect(labels(items)).toEqual(
        expect.arrayContaining([
          "ACCOUNTKEY",
          "ACCOUNTCODEALTERNATEKEY",
          "DATEKEY",
          "CALENDARQUARTER",
        ]),
      );
    });

    it("resolves wildcard columns through nested FROM subquery aliases", async () => {
      const sql = `WITH TEST_TABLE AS
(
    SELECT SQ.* FROM
    (
        SELECT DA.* FROM JUST_DATA..DIMACCOUNT DA
    ) SQ
)
SELECT
    TT.|
 FROM TEST_TABLE TT;`;
      const items = await complete(sql);
      expect(labels(items)).toEqual(
        expect.arrayContaining(["ACCOUNTKEY", "ACCOUNTCODEALTERNATEKEY"]),
      );
    });

    it("does not treat COUNT(*) as wildcard table expansion", async () => {
      const items = await complete(`CREATE TEMP TABLE TEST_TABLE AS
(
    SELECT COUNT(*) AS CNT FROM JUST_DATA..DIMACCOUNT
) DISTRIBUTE ON RANDOM;

SELECT
    TT.|
FROM TEST_TABLE TT;`);
      const itemLabels = labelsWithoutExpand(items);
      expect(itemLabels).toContain("CNT");
      expect(itemLabels).not.toContain("ACCOUNTKEY");
      expect(itemLabels).not.toContain("ACCOUNTCODEALTERNATEKEY");
    });

    it("keeps wildcard-derived columns through chained CTE SELECT *", async () => {
      const items = await complete(`WITH TEST_TABLE AS
(
    SELECT DD.DATEKEY, DA.* FROM JUST_DATA..DIMACCOUNT DA
     JOIN JUST_DATA..DIMDATE DD ON 1=1
)
, TEST_TABLE_2 AS
(
    SELECT * FROM TEST_TABLE
)
SELECT
    TT.|
 FROM TEST_TABLE_2 TT;`);
      expect(labels(items)).toEqual(
        expect.arrayContaining([
          "DATEKEY",
          "ACCOUNTKEY",
          "ACCOUNTCODEALTERNATEKEY",
        ]),
      );
    });
  });

  describe("complex CTE scope edge-cases", () => {
    it("should suggest correct columns inside first CTE with WHERE clause", async () => {
      const items = await complete(`WITH SOME_NAME AS
(
    SELECT X.| FROM JUST_DATA..DIMACCOUNT X
    WHERE X.ACCOUNTCODEALTERNATEKEY IS NOT NULL
)
, SOME_NAME2 AS
(
    SELECT X.* FROM JUST_DATA..DIMEMPLOYEE X
    WHERE X.BASERATE IS NOT NULL
)
SELECT * FROM SOME_NAME SN
JOIN SOME_NAME2 SN2 ON 1 = 1`);
      const itemLabels = labels(items);
      expect(itemLabels).toContain("ACCOUNTKEY");
      expect(itemLabels).toContain("ACCOUNTCODEALTERNATEKEY");
      expect(itemLabels).not.toContain("EMPLOYEEKEY");
      expect(itemLabels).not.toContain("BASERATE");
    });

    it("should suggest correct columns inside second CTE with WHERE clause", async () => {
      const items = await complete(`WITH SOME_NAME AS
(
    SELECT X.* FROM JUST_DATA..DIMACCOUNT X
    WHERE X.ACCOUNTCODEALTERNATEKEY IS NOT NULL
)
, SOME_NAME2 AS
(
    SELECT X.| FROM JUST_DATA..DIMEMPLOYEE X
    WHERE X.BASERATE IS NOT NULL
)
SELECT * FROM SOME_NAME SN
JOIN SOME_NAME2 SN2 ON 1 = 1`);
      const itemLabels = labels(items);
      expect(itemLabels).toContain("EMPLOYEEKEY");
      expect(itemLabels).toContain("BASERATE");
      expect(itemLabels).not.toContain("ACCOUNTKEY");
      expect(itemLabels).not.toContain("ACCOUNTCODEALTERNATEKEY");
    });

    it("should correctly resolve SN2 alias to second CTE (SOME_NAME2 -> DIMEMPLOYEE) not first CTE", async () => {
      const items = await complete(`WITH SOME_NAME AS
(
    SELECT Y.* FROM JUST_DATA..DIMACCOUNT Y
)
, SOME_NAME2 AS
(
    SELECT X.* FROM JUST_DATA..DIMEMPLOYEE X
)
SELECT SN2.|
FROM SOME_NAME SN
JOIN SOME_NAME2 SN2 ON 1 = 1`);
      const itemLabels = labels(items);
      expect(itemLabels).toContain("EMPLOYEEKEY");
      expect(itemLabels).toContain("BASERATE");
      expect(itemLabels).not.toContain("ACCOUNTKEY");
    });

    it("resolves SN alias to first CTE columns in outer query", async () => {
      const items = await complete(`WITH SOME_NAME AS
(
    SELECT Y.* FROM JUST_DATA..DIMACCOUNT Y
)
, SOME_NAME2 AS
(
    SELECT X.* FROM JUST_DATA..DIMEMPLOYEE X
)
SELECT SN.|
FROM SOME_NAME SN
JOIN SOME_NAME2 SN2 ON 1 = 1`);
      const itemLabels = labels(items);
      expect(itemLabels).toContain("ACCOUNTKEY");
      expect(itemLabels).toContain("ACCOUNTCODEALTERNATEKEY");
      expect(itemLabels).not.toContain("EMPLOYEEKEY");
      expect(itemLabels).not.toContain("BASERATE");
    });

    it("should suggest correct columns for CTE aliases in outer JOIN query", async () => {
      const items = await complete(`WITH SOME_NAME AS
(
    SELECT * FROM JUST_DATA..DIMACCOUNT X
)
, SOME_NAME2 AS
(
    SELECT * FROM JUST_DATA..DIMEMPLOYEE X
)
SELECT SN2.|
FROM SOME_NAME SN
JOIN SOME_NAME2 SN2 ON 1 = 1
WHERE SN2.BASERATE IS NOT NULL
AND SN.ACCOUNTCODEALTERNATEKEY IS NOT NULL`);
      const itemLabels = labels(items);
      expect(itemLabels).toContain("EMPLOYEEKEY");
      expect(itemLabels).toContain("BASERATE");
      expect(itemLabels).not.toContain("ACCOUNTKEY");
      expect(itemLabels).not.toContain("ACCOUNTCODEALTERNATEKEY");
    });

    it("should suggest correct columns for first CTE alias in outer query WHERE clause", async () => {
      const items = await complete(`WITH SOME_NAME AS
(
    SELECT * FROM JUST_DATA..DIMACCOUNT X
)
, SOME_NAME2 AS
(
    SELECT * FROM JUST_DATA..DIMEMPLOYEE X
)
SELECT SN2.* FROM SOME_NAME SN
JOIN SOME_NAME2 SN2 ON 1 = 1
WHERE SN2.BASERATE IS NOT NULL
AND SN.|`);
      const itemLabels = labels(items);
      expect(itemLabels).toContain("ACCOUNTKEY");
      expect(itemLabels).toContain("ACCOUNTCODEALTERNATEKEY");
      expect(itemLabels).not.toContain("EMPLOYEEKEY");
      expect(itemLabels).not.toContain("BASERATE");
    });

    it("should suggest BASERATE but not ACCOUNTCODEALTERNATEKEY at Y. in second CTE", async () => {
      const items = await complete(`WITH SOME_NAME AS
(
    SELECT X.* FROM JUST_DATA..DIMACCOUNT X
    WHERE X.ACCOUNTCODEALTERNATEKEY IS NOT NULL
)
, SOME_NAME2 AS
(
    SELECT Y.| FROM JUST_DATA..DIMEMPLOYEE Y
    WHERE Y.BASERATE IS NOT NULL
)
SELECT * FROM SOME_NAME SN
JOIN SOME_NAME2 SN2 ON 1 = 1`);
      const itemLabels = labels(items);
      expect(itemLabels).toContain("BASERATE");
      expect(itemLabels).toContain("EMPLOYEEKEY");
      expect(itemLabels).not.toContain("ACCOUNTCODEALTERNATEKEY");
      expect(itemLabels).not.toContain("ACCOUNTKEY");
    });

    it("should suggest ACCOUNTCODEALTERNATEKEY but not BASERATE at SN. in outer SELECT", async () => {
      const items = await complete(`WITH SOME_NAME AS
(
    SELECT X.* FROM JUST_DATA..DIMACCOUNT X
    WHERE X.ACCOUNTCODEALTERNATEKEY IS NOT NULL
)
, SOME_NAME2 AS
(
    SELECT X.* FROM JUST_DATA..DIMEMPLOYEE X
    WHERE X.BASERATE IS NOT NULL
)
SELECT
  SN.|
FROM SOME_NAME SN
JOIN SOME_NAME2 SN2 ON 1 = 1`);
      const itemLabels = labels(items);
      expect(itemLabels).toContain("ACCOUNTCODEALTERNATEKEY");
      expect(itemLabels).toContain("ACCOUNTKEY");
      expect(itemLabels).not.toContain("BASERATE");
      expect(itemLabels).not.toContain("EMPLOYEEKEY");
    });

    it("should suggest BASERATE but not ACCOUNTCODEALTERNATEKEY at SN2. in outer SELECT (likely fails - known issue)", async () => {
      const items = await complete(`WITH SOME_NAME AS
(
    SELECT X.* FROM JUST_DATA..DIMACCOUNT X
    WHERE X.ACCOUNTCODEALTERNATEKEY IS NOT NULL
)
, SOME_NAME2 AS
(
    SELECT X.* FROM JUST_DATA..DIMEMPLOYEE X
    WHERE X.BASERATE IS NOT NULL
)
SELECT
  SN2.|
FROM SOME_NAME SN
JOIN SOME_NAME2 SN2 ON 1 = 1`);
      const itemLabels = labels(items);
      expect(itemLabels).toContain("BASERATE");
      expect(itemLabels).toContain("EMPLOYEEKEY");
      expect(itemLabels).not.toContain("ACCOUNTCODEALTERNATEKEY");
      expect(itemLabels).not.toContain("ACCOUNTKEY");
    });

    it("should correctly resolve SN alias when SN2 is defined first in outer SELECT list", async () => {
      const items = await complete(`WITH SOME_NAME AS
(
    SELECT Y.* FROM JUST_DATA..DIMACCOUNT Y
)
, SOME_NAME2 AS
(
    SELECT X.* FROM JUST_DATA..DIMEMPLOYEE X
)
SELECT
    SN2.*,
    SN.|
FROM SOME_NAME SN
JOIN SOME_NAME2 SN2 ON 1 = 1`);
      const itemLabels = labels(items);
      expect(itemLabels).toContain("ACCOUNTKEY");
      expect(itemLabels).toContain("ACCOUNTCODEALTERNATEKEY");
      expect(itemLabels).not.toContain("EMPLOYEEKEY");
      expect(itemLabels).not.toContain("BASERATE");
    });

    it("should resolve aliases correctly in complex user query", async () => {
      const sql = `WITH SOME_NAME AS
(
    SELECT X.* FROM JUST_DATA..DIMACCOUNT X
    WHERE X.ACCOUNTCODEALTERNATEKEY IS NOT NULL
)
, SOME_NAME2 AS
(
    SELECT X.* FROM JUST_DATA..DIMEMPLOYEE X
    WHERE X.BASERATE IS NOT NULL
)
SELECT
    SN2.*,
    SN.*
FROM SOME_NAME SN
JOIN SOME_NAME2 SN2 ON 1 = 1
WHERE SN2.BASERATE IS NOT NULL
AND SN.ACCOUNTCODEALTERNATEKEY IS NOT NULL`;

      const document = TextDocument.create(
        "file:///completion-engine.sql",
        "sql",
        1,
        sql,
      );

      const sn2Pos = document.positionAt(sql.indexOf("SN2.*") + "SN2.".length);
      const sn2Items = await engine.provideCompletionItems(
        document,
        sn2Pos,
        CompletionTriggerKind.Invoked,
      );
      const sn2Labels = labels(sn2Items);
      expect(sn2Labels).toContain("EMPLOYEEKEY");
      expect(sn2Labels).toContain("BASERATE");
      expect(sn2Labels).not.toContain("ACCOUNTKEY");

      const snPos = document.positionAt(sql.indexOf("SN.*") + "SN.".length);
      const snItems = await engine.provideCompletionItems(
        document,
        snPos,
        CompletionTriggerKind.Invoked,
      );
      const snLabels = labels(snItems);
      expect(snLabels).toContain("ACCOUNTKEY");
      expect(snLabels).toContain("ACCOUNTCODEALTERNATEKEY");
      expect(snLabels).not.toContain("EMPLOYEEKEY");
    });

    const sqlPrefix = `DROP TABLE SOM_TEMP IF EXISTS;
CREATE TEMP TABLE SOM_TEMP AS
(
SELECT
    A.ACCOUNTKEY
FROM
    JUST_DATA..DIMACCOUNT A
) DISTRIBUTE ON RANDOM;
WITH SOME_CTE AS
(
    WITH CTE_INNER_1 AS (
        SELECT
            X.ACCOUNTKEY, X.OPERATOR, X.CUSTOMMEMBERS, T1.KKK
        FROM
            JUST_DATA..DIMACCOUNT X
            JOIN (
                SELECT Z.ACCOUNTKEY AS KKK
                FROM JUST_DATA..DIMACCOUNT Z
                WHERE Z.ACCOUNTKEY IS NOT NULL
            ) T1 ON T1.KKK IS NOT NULL
    )
    SELECT T.ACCOUNTKEY, CI.OPERATOR, CI.CUSTOMMEMBERS
    FROM SOM_TEMP T
    JOIN CTE_INNER_1 CI ON CI.ACCOUNTKEY = T.ACCOUNTKEY
)`;

    it("suggests ACCOUNTKEY, OPERATOR, CUSTOMMEMBERS for CTE. in outer WHERE clause", async () => {
      const items = await complete(`${sqlPrefix}
SELECT * FROM
SOM_TEMP ST
JOIN SOME_CTE CTE ON CTE.ACCOUNTKEY = ST.ACCOUNTKEY
WHERE ST.ACCOUNTKEY IS NOT NULL
AND CTE.|`);
      const itemLabels = labelsWithoutExpand(items);
      expect(itemLabels).toEqual(
        expect.arrayContaining(["ACCOUNTKEY", "OPERATOR", "CUSTOMMEMBERS"]),
      );
      expect(itemLabels).toHaveLength(3);
    });

    it("suggests only SOM_TEMP columns for ST. in outer WHERE clause", async () => {
      const items = await complete(`${sqlPrefix}
SELECT * FROM
SOM_TEMP ST
JOIN SOME_CTE CTE ON CTE.ACCOUNTKEY = ST.ACCOUNTKEY
WHERE ST.ACCOUNTKEY IS NOT NULL
AND ST.|`);
      const itemLabels = labelsWithoutExpand(items);
      expect(itemLabels).toEqual(["ACCOUNTKEY"]);
    });

    it("returns no suggestions for out-of-scope CI. alias in outer WHERE clause", async () => {
      const items = await complete(`${sqlPrefix}
SELECT * FROM
SOM_TEMP ST
JOIN SOME_CTE CTE ON CTE.ACCOUNTKEY = ST.ACCOUNTKEY
WHERE ST.ACCOUNTKEY IS NOT NULL
AND CI.|`);
      expect(items).toHaveLength(0);
    });
  });

  describe("statement-scoped parsing with document cache", () => {
    it("keeps CTAS temp table columns available in a later statement", async () => {
      const items = await complete(`CREATE TEMP TABLE TMP_STAGE AS (
  SELECT A.ACCOUNTKEY, A.ACCOUNTCODEALTERNATEKEY
  FROM JUST_DATA..DIMACCOUNT A
);
SELECT T.|
FROM TMP_STAGE T`);
      expect(labels(items)).toEqual(
        expect.arrayContaining(["ACCOUNTKEY", "ACCOUNTCODEALTERNATEKEY"]),
      );
      expect(metadataProvider.getColumns).not.toHaveBeenCalled();
    });

    it("keeps CTAS TEMPORARY table columns available in a later statement", async () => {
      const items = await complete(`CREATE TEMPORARY TABLE TMP_STAGE AS (
  SELECT A.ACCOUNTKEY, A.ACCOUNTCODEALTERNATEKEY
  FROM JUST_DATA..DIMACCOUNT A
);
SELECT T.|
FROM TMP_STAGE T`);
      expect(labels(items)).toEqual(
        expect.arrayContaining(["ACCOUNTKEY", "ACCOUNTCODEALTERNATEKEY"]),
      );
      expect(metadataProvider.getColumns).not.toHaveBeenCalled();
    });

    it("keeps CTAS WITH temp table columns available in a later statement", async () => {
      const items = await complete(`CREATE TEMP TABLE TT1 AS
WITH BASE AS (
    SELECT ACCOUNTKEY, ACCOUNTNAME FROM JUST_DATA..DIMACCOUNT
)
SELECT * FROM BASE;
SELECT T.|
FROM TT1 T`);
      expect(labels(items)).toEqual(
        expect.arrayContaining(["ACCOUNTKEY", "ACCOUNTNAME"]),
      );
      expect(metadataProvider.getColumns).not.toHaveBeenCalled();
    });

    it("keeps parenthesized CTAS WITH temp table columns with trailing qualifier dot in next statement", async () => {
      const items = await complete(`CREATE TEMP TABLE TT1 AS
(
    WITH ABC1 AS (
        SELECT 1 AS JEDEN
    )
    SELECT JEDEN FROM ABC1
);

SELECT * FROM TT1 T
WHERE T.|`);
      expect(labels(items)).toEqual(expect.arrayContaining(["JEDEN"]));
      expect(metadataProvider.getColumns).not.toHaveBeenCalled();
    });

    it("does not leak subquery aliases from a previous statement", async () => {
      metadataProvider.setColumns("BAZA", "SQ", ["REMOTE_COL"]);
      const items = await complete(`SELECT SQ.ID
FROM (SELECT 1 AS ID) SQ;
SELECT SQ.|`);
      const itemLabels = labels(items);
      expect(itemLabels).not.toContain("ID");
      expect(itemLabels).toContain("REMOTE_COL");
      expect(metadataProvider.getColumns).toHaveBeenCalledWith(
        expect.any(String),
        "BAZA",
        "SQ",
        undefined,
        { allowDatabaseFetch: false, requestSource: "completion" },
      );
    });
  });

  describe("INSERT INTO completions", () => {
    it("returns database and table targets at INSERT INTO statement start", async () => {
      const items = await complete("INSERT INTO |");
      expect(labels(items)).toEqual(
        expect.arrayContaining(["BAZA", "JUST_DATA", "USERS", "ORDERS"]),
      );
      expect(metadataProvider.getDatabases).toHaveBeenCalled();
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "BAZA",
      );
    });

    it("returns columns inside INSERT column list", async () => {
      metadataProvider.setTables("JUST_DATA", ["FILMS"]);
      metadataProvider.setColumns("JUST_DATA", "FILMS", [
        "CODE",
        "TITLE",
        "DID",
      ]);

      const items = await complete("INSERT INTO JUST_DATA..FILMS (CODE, |");
      expect(labels(items)).toEqual(
        expect.arrayContaining(["TITLE", "DID"]),
      );
      // Columns already listed are not offered again.
      expect(labels(items)).not.toContain("CODE");
    });

    it("returns columns for table alias in INSERT SELECT", async () => {
      const items = await complete(
        "INSERT INTO JUST_DATA..DIMACCOUNT SELECT A.| FROM JUST_DATA..DIMACCOUNT A",
      );
      expect(labels(items)).toEqual(
        expect.arrayContaining(["ACCOUNTKEY", "ACCOUNTNAME"]),
      );
      expect(metadataProvider.getColumns).toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA",
        "DIMACCOUNT",
        undefined,
        { allowDatabaseFetch: false, requestSource: "completion" },
      );
    });
  });

  describe("MERGE statement completions", () => {
    it("returns columns for USING table alias in MERGE statement", async () => {
      // Test that columns are resolved for the USING table alias
      const items = await complete(`MERGE INTO JUST_DATA..DIMACCOUNT T
USING JUST_DATA..DIMEMPLOYEE S ON T.ACCOUNTKEY = S.EMPLOYEEKEY
WHEN MATCHED THEN UPDATE SET S.|`);
      expect(labels(items)).toEqual(
        expect.arrayContaining(["EMPLOYEEKEY", "BASERATE"]),
      );
      expect(metadataProvider.getColumns).toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA",
        "DIMEMPLOYEE",
        undefined,
        { allowDatabaseFetch: false, requestSource: "completion" },
      );
    });

    it("returns columns for target table alias in MERGE UPDATE clause", async () => {
      const items = await complete(`MERGE INTO JUST_DATA..DIMACCOUNT T
USING JUST_DATA..DIMEMPLOYEE S ON T.ACCOUNTKEY = S.EMPLOYEEKEY
WHEN MATCHED THEN UPDATE SET T.|`);
      expect(labels(items)).toEqual(
        expect.arrayContaining(["ACCOUNTKEY", "ACCOUNTNAME"]),
      );
      expect(metadataProvider.getColumns).toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA",
        "DIMACCOUNT",
        undefined,
        { allowDatabaseFetch: false, requestSource: "completion" },
      );
    });

    it("returns columns for USING table alias in MERGE DELETE clause", async () => {
      const items = await complete(`MERGE INTO JUST_DATA..DIMACCOUNT T
USING JUST_DATA..DIMEMPLOYEE S ON T.ACCOUNTKEY = S.EMPLOYEEKEY
WHEN NOT MATCHED THEN DELETE WHERE S.|`);
      expect(labels(items)).toEqual(
        expect.arrayContaining(["EMPLOYEEKEY", "BASERATE"]),
      );
    });

    it("returns unqualified semantic columns in MERGE UPDATE SET clause", async () => {
      const items = await complete(`MERGE INTO JUST_DATA..DIMACCOUNT T
USING JUST_DATA..DIMEMPLOYEE S ON T.ACCOUNTKEY = S.EMPLOYEEKEY
WHEN MATCHED THEN UPDATE SET |`);
      const itemLabels = labels(items);
      expect(itemLabels).toContain("BASERATE");
      expect(itemLabels).toContain("ACCOUNTKEY");
    });

    it("returns qualified suggestions for ambiguous MERGE columns in UPDATE SET clause", async () => {
      metadataProvider.setColumns("JUST_DATA", "DIMEMPLOYEE", [
        "ACCOUNTKEY",
        "EMPLOYEEKEY",
        "BASERATE",
      ]);
      const items = await complete(`MERGE INTO JUST_DATA..DIMACCOUNT T
USING JUST_DATA..DIMEMPLOYEE S ON T.ACCOUNTKEY = S.EMPLOYEEKEY
WHEN MATCHED THEN UPDATE SET ACC|`);
      const itemLabels = labels(items);
      expect(itemLabels).toContain("T.ACCOUNTKEY");
      expect(itemLabels).toContain("S.ACCOUNTKEY");
      expect(itemLabels).not.toContain("ACCOUNTKEY");
    });
  });

  describe("CREATE TABLE AS SELECT completions", () => {
    it("returns tables for schema dot completion in CREATE TABLE AS SELECT", async () => {
      metadataProvider.setTables("BAZA", ["ORDERS_TBL"], "ADMIN");
      await complete("CREATE TABLE ADMIN.|");
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "BAZA",
        "ADMIN",
      );
      expect(metadataProvider.getSchemas).not.toHaveBeenCalledWith(
        expect.any(String),
        "ADMIN",
      );
    });

    it("returns tables for schema dot completion in CREATE TEMP TABLE AS SELECT", async () => {
      metadataProvider.setTables("BAZA", ["ORDERS_TBL"], "ADMIN");
      await complete("CREATE TEMP TABLE ADMIN.|");
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "BAZA",
        "ADMIN",
      );
      expect(metadataProvider.getSchemas).not.toHaveBeenCalledWith(
        expect.any(String),
        "ADMIN",
      );
    });

    it("returns tables for schema dot completion in CREATE TEMPORARY TABLE AS SELECT", async () => {
      metadataProvider.setTables("BAZA", ["ORDERS_TBL"], "ADMIN");
      await complete("CREATE TEMPORARY TABLE ADMIN.|");
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "BAZA",
        "ADMIN",
      );
      expect(metadataProvider.getSchemas).not.toHaveBeenCalledWith(
        expect.any(String),
        "ADMIN",
      );
    });

    it("returns columns for table alias in CREATE TABLE AS SELECT", async () => {
      const items = await complete(
        "CREATE TABLE NEW_TBL AS SELECT A.| FROM JUST_DATA..DIMACCOUNT A",
      );
      expect(labels(items)).toEqual(
        expect.arrayContaining(["ACCOUNTKEY", "ACCOUNTNAME"]),
      );
      expect(metadataProvider.getColumns).toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA",
        "DIMACCOUNT",
        undefined,
        { allowDatabaseFetch: false, requestSource: "completion" },
      );
    });
  });

  describe("SELECT INTO completions", () => {
    it("returns columns for source table alias in SELECT INTO", async () => {
      const items = await complete(
        "SELECT A.| INTO NEW_TABLE FROM JUST_DATA..DIMACCOUNT A",
      );
      expect(labels(items)).toEqual(
        expect.arrayContaining(["ACCOUNTKEY", "ACCOUNTNAME"]),
      );
      expect(metadataProvider.getColumns).toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA",
        "DIMACCOUNT",
        undefined,
        { allowDatabaseFetch: false, requestSource: "completion" },
      );
    });
  });

  describe("procedure call completions (EXECUTE/CALL)", () => {
    it("returns database and procedure targets for EXECUTE statement start", async () => {
      const items = await complete("EXECUTE |");
      expect(labels(items)).toEqual(
        expect.arrayContaining(["BAZA", "JUST_DATA", "MY_PROC"]),
      );
      expect(metadataProvider.getDatabases).toHaveBeenCalled();
      expect(metadataProvider.getProcedures).toHaveBeenCalledWith(
        expect.any(String),
        "BAZA",
      );
    });

    it("returns procedures for schema-qualified CALL targets", async () => {
      const items = await complete("CALL JUST_DATA.ADMIN.|");
      expect(labels(items)).toEqual(
        expect.arrayContaining(["MY_PROC", "SP_LOAD"]),
      );
      expect(metadataProvider.getProcedures).toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA",
        "ADMIN",
      );
    });
  });

  describe("ALTER TABLE completions", () => {
    it("returns database/table suggestions for ALTER TABLE target", async () => {
      const items = await complete("ALTER TABLE |");
      expect(labels(items)).toEqual(
        expect.arrayContaining(["BAZA", "JUST_DATA", "USERS", "ORDERS"]),
      );
      expect(metadataProvider.getDatabases).toHaveBeenCalled();
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "BAZA",
      );
    });

    it("returns tables for schema dot completion in ALTER TABLE target", async () => {
      metadataProvider.setTables("BAZA", ["ORDERS_TBL"], "ADMIN");
      await complete("ALTER TABLE ADMIN.|");
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "BAZA",
        "ADMIN",
      );
      expect(metadataProvider.getSchemas).not.toHaveBeenCalledWith(
        expect.any(String),
        "ADMIN",
      );
    });

    it("returns tables for DB.SCHEMA dot completion in ALTER TABLE target", async () => {
      const items = await complete("ALTER TABLE JUST_DATA.ADMIN.|");
      expect(labels(items)).toContain("DEPARTMENT");
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA",
        "ADMIN",
      );
    });

    it("returns columns for table alias in ALTER TABLE subquery", async () => {
      const items = await complete(
        "ALTER TABLE T ADD COLUMN (SELECT A.| FROM JUST_DATA..DIMACCOUNT A)",
      );
      expect(labels(items)).toEqual(
        expect.arrayContaining(["ACCOUNTKEY", "ACCOUNTNAME"]),
      );
    });

    it("returns ALTER TABLE actions after table name", async () => {
      const items = await complete("ALTER TABLE USERS |");
      const itemLabels = labels(items).map((label) => label.toUpperCase());
      expect(itemLabels).toEqual(
        expect.arrayContaining([
          "ADD COLUMN",
          "DROP COLUMN",
          "RENAME TO",
          "OWNER TO",
          "ORGANIZE ON",
        ]),
      );
      expect(itemLabels).not.toContain("USERS");
      expect(itemLabels).not.toContain("ORDERS");
    });

    it("does not re-suggest table name at end of unqualified ALTER TABLE target", async () => {
      const items = await complete("ALTER TABLE USERS|");
      const itemLabels = labels(items).map((label) => label.toUpperCase());
      expect(itemLabels).toEqual(
        expect.arrayContaining(["ADD COLUMN", "DROP COLUMN"]),
      );
      expect(itemLabels).not.toContain("USERS");
    });

    it("returns columns for DROP COLUMN", async () => {
      const items = await complete("ALTER TABLE USERS DROP COLUMN |");
      expect(labels(items)).toEqual(
        expect.arrayContaining(["ID", "USER_ID", "USERNAME"]),
      );
    });

    it("returns columns for DROP without COLUMN keyword", async () => {
      const items = await complete("ALTER TABLE USERS DROP |");
      const itemLabels = labels(items).map((label) => label.toUpperCase());
      expect(itemLabels).toEqual(
        expect.arrayContaining(["COLUMN", "CONSTRAINT"]),
      );
    });

    it("completes additional columns after DROP col shorthand", async () => {
      const items = await complete("ALTER TABLE USERS DROP USERNAME, |");
      expect(labels(items)).toEqual(
        expect.arrayContaining(["ID", "USER_ID", "USERNAME"]),
      );
    });

    it("returns data types for ADD COLUMN name", async () => {
      const items = await complete(
        "ALTER TABLE USERS ADD COLUMN NEW_COL |",
      );
      const itemLabels = labels(items).map((label) => label.toUpperCase());
      expect(itemLabels).toEqual(
        expect.arrayContaining(["VARCHAR", "INTEGER", "BIGINT", "DATE"]),
      );
    });
  });

  describe("JOIN context completions", () => {
    it("returns databases and tables for JOIN target", async () => {
      const items = await complete(
        "SELECT * FROM JUST_DATA..DIMACCOUNT A JOIN |",
      );
      // Should include databases and tables from effective database
      expect(labels(items)).toEqual(
        expect.arrayContaining(["BAZA", "JUST_DATA"]),
      );
      expect(metadataProvider.getDatabases).toHaveBeenCalled();
    });

    it("returns tables for schema dot completion in JOIN context", async () => {
      metadataProvider.setTables("BAZA", ["ORDERS_TBL"], "ADMIN");
      await complete("SELECT * FROM JUST_DATA..DIMACCOUNT A JOIN ADMIN.|");
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "BAZA",
        "ADMIN",
      );
      expect(metadataProvider.getSchemas).not.toHaveBeenCalledWith(
        expect.any(String),
        "ADMIN",
      );
    });

    it("returns tables for DB.. completion in JOIN context", async () => {
      const items = await complete(
        "SELECT * FROM JUST_DATA..DIMACCOUNT A JOIN JUST_DATA..|",
      );
      expect(labels(items)).toEqual(
        expect.arrayContaining(["DIMDATE", "DIMEMPLOYEE"]),
      );
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA",
      );
    });

    it("returns columns for JOIN table alias in ON clause", async () => {
      const items = await complete(
        "SELECT * FROM JUST_DATA..DIMACCOUNT A JOIN JUST_DATA..DIMEMPLOYEE B ON A.|",
      );
      expect(labels(items)).toEqual(
        expect.arrayContaining(["ACCOUNTKEY", "ACCOUNTNAME"]),
      );
    });

    it("returns columns for second JOIN table alias in ON clause", async () => {
      const items = await complete(
        "SELECT * FROM JUST_DATA..DIMACCOUNT A JOIN JUST_DATA..DIMEMPLOYEE B ON B.|",
      );
      expect(labels(items)).toEqual(
        expect.arrayContaining(["EMPLOYEEKEY", "BASERATE"]),
      );
    });

    it("offers metadata-backed JOIN predicates at an empty ON clause", async () => {
      metadataProvider.setRelationColumns("BAZA", "USERS", [
        { name: "PK_USER_ID", type: "INTEGER", isPk: true },
      ]);
      metadataProvider.setRelationColumns("BAZA", "ORDERS", [
        { name: "FK_USER_ID", type: "INTEGER", isFk: true },
      ]);

      const items = await complete("SELECT * FROM BAZA..USERS U JOIN BAZA..ORDERS O ON |");
      const joinItem = items.find((item) => item.detail === "Join condition (key match)");

      expect(joinItem).toBeUndefined();
      const cachedKeyItem = items.find((item) => item.detail === "Join condition (cached key/name match)");
      expect(cachedKeyItem).toBeDefined();
      expect(String(cachedKeyItem?.insertText)).toContain("PK_USER_ID");
      expect(String(cachedKeyItem?.insertText)).toContain("FK_USER_ID");
      expect(String(cachedKeyItem?.sortText)).toMatch(new RegExp(`^${JOIN_PREDICATE_TIERS.cachedKey}`));
      // Predicates must outrank plain in-scope columns once the editor sorts by sortText.
      const firstColumn = items.find((item) => item.detail === "Column in scope");
      expect(firstColumn).toBeDefined();
      expect(String(cachedKeyItem?.sortText) < String(firstColumn?.sortText)).toBe(true);
    });

    it("ranks name-match JOIN predicates above plain columns by sortText", async () => {
      metadataProvider.setRelationColumns("BAZA", "USERS", [{ name: "ID", type: "INTEGER" }, { name: "NAME", type: "VARCHAR" }]);
      metadataProvider.setRelationColumns("BAZA", "ORDERS", [{ name: "ID", type: "INTEGER" }, { name: "ORDER_NO", type: "INTEGER" }]);

      const items = await complete("SELECT * FROM BAZA..USERS U JOIN BAZA..ORDERS O ON |");
      const ordered = [...items].sort((left, right) =>
        (left.sortText ?? left.label) < (right.sortText ?? right.label) ? -1 : 1,
      );
      expect(ordered[0].detail).toMatch(/^Join condition/);
    });

    it("suggests cache-backed related targets in non-Netezza dialects", async () => {
      metadataProvider.databaseKind = "postgresql";
      metadataProvider.effectiveSchema = "public";
      metadataProvider.setCachedJoinTargets([{
        name: "orders",
        database: "BAZA",
        schema: "public",
        joinMatches: [{
          sourceTable: "users",
          sourceSchema: "public",
          sourceColumn: "owner_id",
          targetColumn: "id",
        }],
      }]);

      const items = await complete(
        "SELECT * FROM users u JOIN |",
        CompletionTriggerKind.TriggerCharacter,
      );

      expect(metadataProvider.getCachedJoinTargets).toHaveBeenCalled();
      expect(items.map((item) => item.label)).toContain(
        "public.orders O ON u.owner_id = O.id",
      );
    });

    it("offers related targets ahead of the ordinary list on explicit invoke after JOIN", async () => {
      metadataProvider.databaseKind = "postgresql";
      metadataProvider.effectiveSchema = "public";
      metadataProvider.setCachedJoinTargets([{
        name: "orders",
        database: "BAZA",
        schema: "public",
        joinMatches: [{
          sourceTable: "users",
          sourceSchema: "public",
          sourceColumn: "owner_id",
          targetColumn: "id",
          relationType: "foreignKey",
        }],
      }]);

      const items = await complete("SELECT * FROM users u JOIN |");
      const ordered = [...items].sort((left, right) =>
        (left.sortText ?? left.label) < (right.sortText ?? right.label) ? -1 : 1,
      );

      expect(ordered[0].label).toBe("public.orders O ON u.owner_id = O.id");
    });

    it("ranks declared FK targets above cached name heuristics", async () => {
      metadataProvider.setCachedJoinTargets([
        {
          name: "orders",
          database: "BAZA",
          schema: "public",
          joinMatches: [{
            sourceTable: "users", sourceSchema: "public", sourceColumn: "owner_id", targetColumn: "user_key",
            relationType: "foreignKey", constraintName: "fk_orders_users", ordinalPosition: 1,
          }],
        },
        {
          name: "usage",
          database: "BAZA",
          schema: "public",
          joinMatches: [{
            sourceTable: "users", sourceSchema: "public", sourceColumn: "id", targetColumn: "user_id",
            relationType: "heuristic",
          }],
        },
      ]);
      metadataProvider.databaseKind = "postgresql";
      metadataProvider.effectiveSchema = "public";

      const items = await complete("SELECT * FROM users u JOIN |", CompletionTriggerKind.TriggerCharacter);
      expect(items.find((item) => item.label.startsWith("public.orders"))?.sortText).toMatch(/^0_/);
      expect(items.find((item) => item.label.startsWith("public.usage"))?.sortText).toMatch(/^2_/);
      expect(items.find((item) => item.label.startsWith("public.orders"))?.detail).toBe("JOIN with declared foreign key");
    });

    it("orders composite FK JOIN predicates by constraint ordinal", async () => {
      metadataProvider.databaseKind = "postgresql";
      metadataProvider.effectiveSchema = "public";
      metadataProvider.setCachedJoinTargets([{
        name: "orders",
        database: "BAZA",
        schema: "public",
        joinMatches: [
          {
            sourceTable: "users", sourceSchema: "public", sourceColumn: "customer_key", targetColumn: "customer_id",
            relationType: "foreignKey", constraintName: "fk_orders_users", ordinalPosition: 2,
          },
          {
            sourceTable: "users", sourceSchema: "public", sourceColumn: "tenant_key", targetColumn: "tenant_id",
            relationType: "foreignKey", constraintName: "fk_orders_users", ordinalPosition: 1,
          },
        ],
      }]);

      const items = await complete(
        "SELECT * FROM users u JOIN |",
        CompletionTriggerKind.TriggerCharacter,
      );

      expect(items.find((item) => item.detail === "JOIN with declared foreign key")?.insertText)
        .toContain("u.tenant_key = O.tenant_id AND u.customer_key = O.customer_id");
    });

    it("suggests exact composite FK predicates before optional heuristics", async () => {
      metadataProvider.databaseKind = "postgresql";
      metadataProvider.effectiveSchema = "public";
      metadataProvider.setRelationColumns("BAZA", "ORDERS", [
        { name: "TENANT_ID", joinReferences: [{ fromDatabase: "BAZA", fromSchema: "public", fromTable: "orders", fromColumn: "TENANT_ID", toDatabase: "BAZA", toSchema: "public", toTable: "customers", toColumn: "TENANT_KEY", constraintName: "fk_order_customer", ordinalPosition: 1 }] },
        { name: "CUSTOMER_ID", joinReferences: [{ fromDatabase: "BAZA", fromSchema: "public", fromTable: "orders", fromColumn: "CUSTOMER_ID", toDatabase: "BAZA", toSchema: "public", toTable: "customers", toColumn: "CUSTOMER_KEY", constraintName: "fk_order_customer", ordinalPosition: 2 }] },
      ], "public");
      metadataProvider.setRelationColumns("BAZA", "CUSTOMERS", [
        { name: "TENANT_KEY" },
        { name: "CUSTOMER_KEY" },
      ], "public");
      metadataProvider.joinCompletionSettings = {
        ...DEFAULT_JOIN_COMPLETION_SETTINGS,
        nameHeuristicsEnabled: false,
      };

      const items = await complete(
        "SELECT * FROM orders o JOIN customers c ON |",
        CompletionTriggerKind.TriggerCharacter,
      );
      expect(items.map((item) => `${item.detail}: ${String(item.insertText)}`)).toContain(
        'Join condition (declared foreign key): o."TENANT_ID" = c."TENANT_KEY" AND o."CUSTOMER_ID" = c."CUSTOMER_KEY"',
      );
    });

    it("suggests configured composite relations with differing column names", async () => {
      metadataProvider.joinCompletionSettings = {
        ...DEFAULT_JOIN_COMPLETION_SETTINGS,
        relations: [{
          left: { database: "BAZA", schema: "ADMIN", table: "USERS" },
          right: { database: "BAZA", schema: "ADMIN", table: "ORDERS" },
          columns: [
            { left: "TENANT_KEY", right: "TENANT_ID" },
            { left: "USER_KEY", right: "OWNER_ID" },
          ],
        }],
      };

      const items = await complete(
        "SELECT * FROM BAZA.ADMIN.USERS U JOIN |",
        CompletionTriggerKind.TriggerCharacter,
      );

      const suggestion = items.find((item) => item.detail === "JOIN with configured relationship");
      expect(suggestion?.label).toContain("BAZA.ADMIN.ORDERS O ON ");
      expect(suggestion?.insertText).toContain("U.TENANT_KEY = O.TENANT_ID AND U.USER_KEY = O.OWNER_ID");
      expect(items[0]?.sortText).toMatch(/^0_/);
    });

    it("applies a score inside the configured manual tier without promoting it", async () => {
      const users = { database: "BAZA", schema: "ADMIN", table: "USERS" };
      const orders = { database: "BAZA", schema: "ADMIN", table: "ORDERS" };
      const payments = { database: "BAZA", schema: "ADMIN", table: "PAYMENTS" };
      const ordersRelation = {
        left: users,
        right: orders,
        columns: [{ left: "USER_ID", right: "OWNER_ID" }],
      };
      metadataProvider.joinCompletionSettings = {
        ...DEFAULT_JOIN_COMPLETION_SETTINGS,
        relations: [
          ordersRelation,
          {
            left: users,
            right: payments,
            columns: [{ left: "USER_ID", right: "OWNER_ID" }],
          },
        ],
      };
      const identity = canonicalizeRelation(ordersRelation, "netezza");
      expect(identity).toBeDefined();
      const store = new JoinKnowledgeStore();
      store.appendRelationScoreOverride({
        relation: identity!.display,
        databaseKind: "netezza",
        adjustment: 3,
        now: "2026-10-25T10:00:00.000Z",
        id: "score-manual",
      });
      setJoinKnowledgeSnapshot(store.buildSnapshot());

      const items = await complete(
        "SELECT * FROM BAZA.ADMIN.USERS U JOIN |",
        CompletionTriggerKind.TriggerCharacter,
      );
      const ordersItem = items.find((item) =>
        item.label.includes("ORDERS") && item.detail === "JOIN with configured relationship"
      );
      const paymentsItem = items.find((item) =>
        item.label.includes("PAYMENTS") && item.detail === "JOIN with configured relationship"
      );
      expect(ordersItem?.sortText).toMatch(/^0_0_\d\d_/);
      expect(paymentsItem?.sortText).toMatch(/^0_0_\d\d_/);
      // +3 moves the relation 30 points up inside the manual tier.
      expect(scoreOf(paymentsItem) - scoreOf(ordersItem)).toBe(30);
      expect(String(ordersItem?.sortText) < String(paymentsItem?.sortText)).toBe(true);
    });

    it("suggests configured composite predicates after an empty ON", async () => {
      metadataProvider.joinCompletionSettings = {
        ...DEFAULT_JOIN_COMPLETION_SETTINGS,
        relations: [{
          left: { database: "BAZA", schema: "ADMIN", table: "USERS" },
          right: { database: "BAZA", schema: "ADMIN", table: "ORDERS" },
          columns: [
            { left: "USER_KEY", right: "OWNER_ID" },
            { left: "TENANT_KEY", right: "TENANT_ID" },
          ],
        }],
      };

      const items = await complete(
        "SELECT * FROM BAZA.ADMIN.USERS U JOIN BAZA.ADMIN.ORDERS O ON |",
        CompletionTriggerKind.TriggerCharacter,
      );

      expect(items.some((item) =>
        item.detail === "Join condition (configured relationship)"
        && item.insertText === "U.USER_KEY = O.OWNER_ID AND U.TENANT_KEY = O.TENANT_ID",
      )).toBe(true);
    });

    it("ranks configured JOIN targets above catalog FK targets", async () => {
      metadataProvider.databaseKind = "postgresql";
      metadataProvider.effectiveSchema = "public";
      metadataProvider.setCachedJoinTargets([{
        name: "orders",
        database: "BAZA",
        schema: "public",
        joinMatches: [{
          sourceTable: "users",
          sourceSchema: "public",
          sourceColumn: "owner_id",
          targetColumn: "id",
          relationType: "foreignKey",
        }],
      }]);
      metadataProvider.joinCompletionSettings = {
        ...DEFAULT_JOIN_COMPLETION_SETTINGS,
        relations: [{
          left: { database: "BAZA", schema: "public", table: "users" },
          right: { database: "BAZA", schema: "public", table: "orders" },
          columns: [{ left: "owner_id", right: "id" }],
        }],
      };

      const items = await complete("SELECT * FROM users u JOIN |");
      const suggestion = items.find((item) => item.label.startsWith("public.orders"));
      expect(suggestion?.detail).toBe("JOIN with configured relationship");
      expect(suggestion?.sortText).toMatch(new RegExp(`^${JOIN_TARGET_TIERS.manual}`));
      // The catalog FK duplicate is collapsed into the authoritative manual one.
      expect(items.filter((item) => item.label.startsWith("public.orders"))).toHaveLength(1);
    });

    it("adds a confirmed relation without catalog metadata and ranks it above FK", async () => {
      const store = new JoinKnowledgeStore();
      store.appendRelationOverride({
        kind: "confirm",
        relation: {
          left: { database: "BAZA", schema: "public", table: "users" },
          right: { database: "BAZA", schema: "public", table: "orders" },
          columns: [{ left: "owner_id", right: "id" }],
        },
        databaseKind: "postgresql",
        now: "2026-10-25T10:00:00.000Z",
        id: "confirmed-1",
      });
      applyKnowledge(store);
      metadataProvider.databaseKind = "postgresql";
      metadataProvider.effectiveSchema = "public";

      const targets = await complete("SELECT * FROM users u JOIN |");
      const target = targets.find((item) => item.detail === "JOIN with confirmed relationship");
      expect(target?.insertText).toBe("public.orders O ON u.owner_id = O.id");
      expect(target?.sortText).toMatch(new RegExp(`^${JOIN_TARGET_TIERS.confirmed}`));

      const predicates = await complete("SELECT * FROM users u JOIN orders o ON |");
      const predicate = predicates.find((item) => item.detail === "Join condition (confirmed relationship)");
      expect(predicate?.insertText).toBe("u.owner_id = o.id");
      expect(predicate?.sortText).toMatch(new RegExp(`^${JOIN_PREDICATE_TIERS.confirmed}`));
    });

    it("adds a favorite relation at 0_3_ without confirmation semantics", async () => {
      const store = new JoinKnowledgeStore();
      store.appendRelationOverride({
        kind: "favorite",
        relation: {
          left: { database: "BAZA", schema: "public", table: "users" },
          right: { database: "BAZA", schema: "public", table: "orders" },
          columns: [{ left: "owner_id", right: "id" }],
        },
        databaseKind: "postgresql",
        now: "2026-10-25T10:00:00.000Z",
        id: "favorite-1",
      });
      applyKnowledge(store);
      metadataProvider.databaseKind = "postgresql";
      metadataProvider.effectiveSchema = "public";

      const targets = await complete("SELECT * FROM users u JOIN |");
      const target = targets.find(
        (item) => typeof item.detail === "string"
          && item.detail.includes("JOIN with favorite relationship"),
      );
      expect(target).toBeDefined();
      expect(target?.sortText).toMatch(
        new RegExp(`^${JOIN_TARGET_TIERS.favorite}\\d\\d_`),
      );
      expect(target?.sortText?.startsWith(JOIN_TARGET_TIERS.confirmed)).toBe(false);
      expect(target?.data).toMatchObject({
        joinKnowledgeFavorite: true,
        joinKnowledgeRelation: {
          left: { table: "users" },
          right: { table: "orders" },
          columns: [{ left: "owner_id", right: "id" }],
        },
      });

      const predicates = await complete("SELECT * FROM users u JOIN orders o ON |");
      const predicate = predicates.find(
        (item) => item.detail === "Join condition (favorite relationship)",
      );
      expect(predicate).toBeDefined();
      expect(predicate?.sortText).toMatch(
        new RegExp(`^${JOIN_PREDICATE_TIERS.favorite}\\d\\d_`),
      );
    });

    it("keeps catalog FK ahead of a favorite duplicate", async () => {
      metadataProvider.databaseKind = "postgresql";
      metadataProvider.effectiveSchema = "public";
      metadataProvider.setCachedJoinTargets([{
        name: "orders",
        database: "BAZA",
        schema: "public",
        joinMatches: [{
          sourceTable: "users",
          sourceSchema: "public",
          sourceColumn: "owner_id",
          targetColumn: "id",
          relationType: "foreignKey",
        }],
      }]);
      const store = new JoinKnowledgeStore();
      store.appendRelationOverride({
        kind: "favorite",
        relation: {
          left: { database: "BAZA", schema: "public", table: "users" },
          right: { database: "BAZA", schema: "public", table: "orders" },
          columns: [{ left: "owner_id", right: "id" }],
        },
        databaseKind: "postgresql",
        now: "2026-10-25T10:00:00.000Z",
        id: "favorite-fk-1",
      });
      applyKnowledge(store);

      const items = await complete("SELECT * FROM users u JOIN |");
      const matching = items.filter((item) => item.label.startsWith("public.orders"));
      expect(matching).toHaveLength(1);
      expect(matching[0].sortText).toMatch(new RegExp(`^${JOIN_TARGET_TIERS.catalogFk}`));
    });

    it("adds eligible workspace evidence at 0_5_ and hides below-threshold evidence", async () => {
      metadataProvider.databaseKind = "postgresql";
      metadataProvider.effectiveSchema = "public";
      applyWorkspace(workspaceRelation({ files: 2, queries: 1 }));

      const targets = await complete("SELECT * FROM users u JOIN |");
      const target = targets.find(
        (item) => typeof item.detail === "string"
          && item.detail.includes("workspace SQL"),
      );
      expect(target).toBeDefined();
      expect(target?.sortText).toMatch(new RegExp(`^${JOIN_TARGET_TIERS.workspace}`));
      expect(target?.label).toBe("public.orders O ON u.owner_id = O.id");
      expect(target?.data).toMatchObject({
        joinKnowledgeRelation: {
          left: { table: "users" },
          right: { table: "orders" },
          columns: [{ left: "owner_id", right: "id" }],
        },
      });
      expect(target?.labelDetails).toBeUndefined();
      expect(target?.command).toMatchObject({
        command: "netezza.recordJoinKnowledgeAcceptance",
        arguments: [{
          left: { table: "users" },
          right: { table: "orders" },
          columns: [{ left: "owner_id", right: "id" }],
        }],
      });

      const predicates = await complete("SELECT * FROM users u JOIN orders o ON |");
      expect(predicates.some(
        (item) => typeof item.detail === "string"
          && item.detail.includes("workspace SQL"),
      )).toBe(true);

      applyWorkspace(workspaceRelation({ files: 1, queries: 1, belowThreshold: true }));
      const hidden = await complete("SELECT * FROM users u JOIN |");
      expect(hidden.some(
        (item) => typeof item.detail === "string"
          && item.detail.includes("workspace SQL"),
      )).toBe(false);
    });

    it("adds eligible executed evidence at 0_4_ and hides below-threshold evidence", async () => {
      metadataProvider.databaseKind = "netezza";
      metadataProvider.effectiveDatabase = "BAZA";
      metadataProvider.effectiveSchema = undefined;
      const relation = canonicalizeRelation({
        left: { database: "BAZA", table: "USERS" },
        right: { database: "BAZA", table: "ORDERS" },
        columns: [{ left: "ID", right: "ID" }],
      }, "netezza");
      expect(relation).toBeDefined();
      const store = new JoinKnowledgeStore();
      store.recordExecutedStatement({
        executionKey: "exec-1",
        databaseKind: "netezza",
        relations: [relation!],
        objects: [{ object: { database: "BAZA", name: "ORDERS" }, kind: "select" }],
        now: "2026-10-25T10:00:00.000Z",
      });
      store.recordExecutedStatement({
        executionKey: "exec-2",
        databaseKind: "netezza",
        relations: [relation!],
        objects: [{ object: { database: "BAZA", name: "ORDERS" }, kind: "select" }],
        now: "2026-10-26T10:00:00.000Z",
      });
      setJoinKnowledgeSnapshot(store.buildSnapshot(), { personalizeFromObjects: true });

      const targets = await complete("SELECT * FROM USERS u JOIN |");
      const target = targets.find(
        (item) => typeof item.detail === "string"
          && item.detail.includes("successful executions"),
      );
      expect(target).toBeDefined();
      expect(target?.sortText).toMatch(new RegExp(`^${JOIN_TARGET_TIERS.executed}`));
      expect(target?.label).toContain("ORDERS");

      const predicates = await complete("SELECT * FROM USERS u JOIN ORDERS o ON |");
      expect(predicates.some(
        (item) => typeof item.detail === "string"
          && item.detail.includes("successful executions"),
      )).toBe(true);

      const single = new JoinKnowledgeStore();
      single.recordExecutedStatement({
        executionKey: "exec-single",
        databaseKind: "netezza",
        relations: [relation!],
        objects: [],
        now: "2026-10-25T10:00:00.000Z",
      });
      setJoinKnowledgeSnapshot(single.buildSnapshot(), { personalizeFromObjects: true });
      const hidden = await complete("SELECT * FROM USERS u JOIN |");
      expect(hidden.some(
        (item) => typeof item.detail === "string"
          && item.detail.includes("successful executions"),
      )).toBe(false);
    });

    it("applies a manual relation score without changing its evidence tier", async () => {
      metadataProvider.databaseKind = "postgresql";
      metadataProvider.effectiveSchema = "public";
      const workspace = workspaceRelation({ band: false });
      const identity = workspace.relations[0].relation;
      const store = new JoinKnowledgeStore();
      store.appendRelationScoreOverride({
        relation: identity.display,
        databaseKind: "postgresql",
        adjustment: 3,
        now: "2026-10-25T10:00:00.000Z",
        id: "score-workspace",
      });
      setJoinKnowledgeSnapshot({ version: 1, relations: [], objectPreferences: [], workspace });
      const baseTarget = (await complete("SELECT * FROM users u JOIN |"))
        .find((item) => item.detail?.includes("workspace SQL"));
      const basePredicate = (await complete("SELECT * FROM users u JOIN orders o ON |"))
        .find((item) => item.detail?.includes("workspace SQL"));

      setJoinKnowledgeSnapshot({
        ...store.buildSnapshot(),
        workspace,
      });

      const targets = await complete("SELECT * FROM users u JOIN |");
      const target = targets.find((item) => item.detail?.includes("workspace SQL"));
      expect(target?.sortText).toMatch(new RegExp(`^${JOIN_TARGET_TIERS.workspace}\\d\\d_`));
      expect(scoreOf(baseTarget) - scoreOf(target)).toBe(30);

      const predicates = await complete("SELECT * FROM users u JOIN orders o ON |");
      const predicate = predicates.find((item) => item.detail?.includes("workspace SQL"));
      expect(predicate?.sortText).toMatch(new RegExp(`^${JOIN_PREDICATE_TIERS.workspace}\\d\\d_`));
      expect(scoreOf(basePredicate) - scoreOf(predicate)).toBe(30);
    });

    it("restores the unadjusted sortText when a relation score is reset", async () => {
      metadataProvider.databaseKind = "postgresql";
      metadataProvider.effectiveSchema = "public";
      const workspace = workspaceRelation({ band: false });
      const identity = workspace.relations[0].relation;
      const store = new JoinKnowledgeStore();
      store.appendRelationScoreOverride({
        relation: identity.display,
        databaseKind: "postgresql",
        adjustment: 3,
        now: "2026-10-25T10:00:00.000Z",
        id: "score-reset",
      });
      setJoinKnowledgeSnapshot({ version: 1, relations: [], objectPreferences: [], workspace });
      const unadjustedTarget = (await complete("SELECT * FROM users u JOIN |"))
        .find((item) => item.detail?.includes("workspace SQL"));
      const unadjustedPredicate = (await complete("SELECT * FROM users u JOIN orders o ON |"))
        .find((item) => item.detail?.includes("workspace SQL"));
      setJoinKnowledgeSnapshot({ ...store.buildSnapshot(), workspace });

      let targets = await complete("SELECT * FROM users u JOIN |");
      const scored = targets.find((item) => item.detail?.includes("workspace SQL"));
      expect(scoreOf(unadjustedTarget) - scoreOf(scored)).toBe(30);

      expect(store.revertRelationScoreOverride("score-reset", "2026-10-25T10:05:00.000Z"))
        .toBe(true);
      setJoinKnowledgeSnapshot({ ...store.buildSnapshot(), workspace });

      targets = await complete("SELECT * FROM users u JOIN |");
      const resetTarget = targets.find((item) => item.detail?.includes("workspace SQL"));
      expect(resetTarget).toBeDefined();
      expect(resetTarget?.sortText).toBe(unadjustedTarget?.sortText);

      const predicates = await complete("SELECT * FROM users u JOIN orders o ON |");
      const resetPredicate = predicates.find((item) => item.detail?.includes("workspace SQL"));
      expect(resetPredicate).toBeDefined();
      expect(resetPredicate?.sortText).toBe(unadjustedPredicate?.sortText);
    });

    describe("within-tier JOIN scoring", () => {
      const NOW = "2026-10-26T12:00:00.000Z";

      function evidence(
        left: string,
        right: string,
        column: string,
        files: number,
        lastSeenAt: string,
      ): WorkspaceIndexSnapshot["relations"][number] {
        const identity = canonicalizeRelation({
          left: { table: left },
          right: { table: right },
          columns: [{ left: column, right: column }],
        }, "netezza");
        if (!identity) {
          throw new Error("invalid fixture");
        }
        return {
          key: identity.key,
          relation: identity,
          observations: files,
          distinctFiles: files,
          distinctQueries: files,
          belowThreshold: false,
          firstSeenAt: lastSeenAt,
          lastSeenAt,
        };
      }

      function applyEvidence(relations: WorkspaceIndexSnapshot["relations"]): void {
        setJoinKnowledgeSnapshot({
          version: 1,
          relations: [],
          objectPreferences: [],
          workspace: {
            version: 1,
            relations,
            objects: [],
            truncated: false,
            generatedAt: NOW,
          },
        }, { now: NOW });
      }

      function targetOrder(items: CompletionItem[]): string[] {
        return [...items]
          .filter((item) => item.detail?.includes("workspace SQL"))
          .sort((left, right) => String(left.sortText).localeCompare(String(right.sortText)))
          .map((item) => String(
            (item.data as { joinKnowledgeRelation?: { right?: { table?: string } } })
              ?.joinKnowledgeRelation?.right?.table,
          ).toUpperCase());
      }

      it("orders workspace targets by breadth and freshness instead of the alphabet", async () => {
        applyEvidence([
          evidence("ORDERS", "AUDIT_LOG", "ORDER_ID", 2, "2025-06-01T00:00:00.000Z"),
          evidence("ORDERS", "CUSTOMERS", "CUSTOMER_ID", 8, "2026-10-20T00:00:00.000Z"),
        ]);
        const items = await complete("SELECT * FROM ORDERS o JOIN |", CompletionTriggerKind.TriggerCharacter);
        expect(targetOrder(items)).toEqual(["CUSTOMERS", "AUDIT_LOG"]);
        for (const item of items.filter((entry) => entry.detail?.includes("workspace SQL"))) {
          expect(item.sortText).toMatch(new RegExp(`^${JOIN_TARGET_TIERS.workspace}\\d\\d_`));
        }
      });

      it("prefers relations of the most recently joined source", async () => {
        applyEvidence([
          evidence("ORDERS", "AUDIT_LOG", "ORDER_ID", 3, "2026-10-20T00:00:00.000Z"),
          evidence("CUSTOMERS", "REGIONS", "REGION_ID", 3, "2026-10-20T00:00:00.000Z"),
        ]);
        const items = await complete(
          "SELECT * FROM ORDERS o JOIN CUSTOMERS c ON c.CUSTOMER_ID = o.CUSTOMER_ID JOIN |",
          CompletionTriggerKind.TriggerCharacter,
        );
        expect(targetOrder(items)).toEqual(["REGIONS", "AUDIT_LOG"]);
      });

      it("demotes a target that is already part of the statement without hiding it", async () => {
        applyEvidence([
          evidence("ORDERS", "CUSTOMERS", "CUSTOMER_ID", 8, "2026-10-20T00:00:00.000Z"),
          evidence("ORDERS", "AUDIT_LOG", "ORDER_ID", 2, "2025-06-01T00:00:00.000Z"),
        ]);
        const items = await complete(
          "SELECT * FROM ORDERS o JOIN CUSTOMERS c ON c.CUSTOMER_ID = o.CUSTOMER_ID JOIN |",
          CompletionTriggerKind.TriggerCharacter,
        );
        // CUSTOMERS (from ORDERS) and ORDERS (reverse, from CUSTOMERS) are both
        // already in the statement; they stay available below the new target.
        expect(targetOrder(items)).toEqual(["AUDIT_LOG", "CUSTOMERS", "ORDERS"]);
      });
    });

    it("attaches the FROM acceptance command and ranks accepted objects", async () => {
      const before = await complete("SELECT * FROM |");
      const orders = before.find((item) => item.label === "ORDERS");
      expect(orders?.command).toEqual({
        title: "Remember selected FROM suggestion",
        command: "netezza.recordSqlObjectAcceptance",
        arguments: [expect.objectContaining({
          object: { database: "BAZA", name: "ORDERS" },
          databaseKind: "netezza",
          effectiveDatabase: "BAZA",
        })],
      });

      const store = new JoinKnowledgeStore();
      for (let index = 0; index < 6; index += 1) {
        store.recordAcceptedObject({
          object: { database: "BAZA", name: "ORDERS" },
          databaseKind: "netezza",
          now: "2026-10-25T10:00:00.000Z",
        });
      }
      applyKnowledge(store);
      const after = await complete("SELECT * FROM |");
      const ranked = after.find((item) => item.label === "ORDERS");
      const neutral = after.find((item) => item.label === "USERS");
      expect(String(ranked?.sortText) < String(neutral?.sortText)).toBe(true);
    });

    it("does not attach the FROM acceptance command when personalization is off", async () => {
      setJoinKnowledgeOptions({ personalizeFromObjects: false });
      const items = await complete("SELECT * FROM |");
      expect(items.find((item) => item.label === "ORDERS")?.command).toBeUndefined();
    });

    it("applies a learned FROM band recorded from unqualified workspace SQL", async () => {
      setJoinKnowledgeSnapshot({
        version: 1,
        relations: [],
        objectPreferences: [],
        workspace: {
          version: 1,
          relations: [],
          objects: [{
            key: objectRefKey({ name: "ORDERS" }),
            object: { name: "ORDERS" },
            usage: { select: 4, insert: 0, update: 0, delete: 0 },
            distinctFiles: 4,
            distinctQueries: 4,
            belowThreshold: false,
            band: 10,
            firstSeenAt: "2026-10-25T10:00:00.000Z",
            lastSeenAt: "2026-10-25T10:00:00.000Z",
          }],
          truncated: false,
          generatedAt: "2026-10-25T10:00:00.000Z",
        },
      });
      const items = await complete("SELECT * FROM |");
      const orders = items.find((item) => item.label === "ORDERS");
      const users = items.find((item) => item.label === "USERS");
      expect(orders?.sortText).toContain("10_ORDERS");
      expect(String(orders?.sortText) < String(users?.sortText)).toBe(true);
    });

    it("suppresses blocked workspace evidence whose stored key is unscoped", async () => {
      metadataProvider.databaseKind = "postgresql";
      metadataProvider.effectiveSchema = "public";
      const unscopedInput = {
        left: { table: "users" },
        right: { table: "orders" },
        columns: [{ left: "owner_id", right: "id" }],
      };
      const unscoped = canonicalizeRelation(unscopedInput, "postgresql")!;
      const store = new JoinKnowledgeStore();
      store.appendRelationOverride({
        kind: "block",
        relation: unscopedInput,
        databaseKind: "postgresql",
        now: "2026-10-25T10:00:00.000Z",
        id: "block-unscoped",
      });
      const workspace = workspaceRelation();
      workspace.relations[0] = {
        ...workspace.relations[0],
        key: unscoped.key,
        relation: unscoped,
      };
      setJoinKnowledgeSnapshot({ ...store.buildSnapshot(), workspace });

      const items = await complete("SELECT * FROM users u JOIN |");
      expect(items.some((item) =>
        typeof item.detail === "string" && item.detail.includes("workspace SQL"),
      )).toBe(false);
    });

    it("shows workspace evidence without an effective database or schema", async () => {
      metadataProvider.databaseKind = undefined as unknown as DatabaseKind;
      metadataProvider.effectiveDatabase = undefined;
      metadataProvider.effectiveSchema = undefined;
      const relation = canonicalizeRelation({
        left: { table: "USERS" },
        right: { table: "ORDERS" },
        columns: [{ left: "USER_ID", right: "OWNER_ID" }],
      }, "netezza")!;
      applyWorkspace({
        version: 1,
        relations: [{
          key: relation.key,
          relation,
          observations: 2,
          distinctFiles: 2,
          distinctQueries: 2,
          belowThreshold: false,
          firstSeenAt: "2026-10-25T10:00:00.000Z",
          lastSeenAt: "2026-10-25T10:00:00.000Z",
        }],
        objects: [],
        truncated: false,
        generatedAt: "2026-10-25T10:00:00.000Z",
      });

      const items = await complete("SELECT * FROM USERS u JOIN |");
      const target = items.find(
        (item) => typeof item.detail === "string"
          && item.detail.includes("workspace SQL"),
      );
      expect(target).toBeDefined();
      expect(target?.label).toContain("ORDERS O ON");
      expect(target?.label).toContain("USER_ID");
      expect(target?.sortText).toMatch(new RegExp(`^${JOIN_TARGET_TIERS.workspace}`));
    });

    it("keeps catalog FK ahead of workspace evidence for the same relation", async () => {
      metadataProvider.databaseKind = "postgresql";
      metadataProvider.effectiveSchema = "public";
      metadataProvider.setCachedJoinTargets([{
        name: "orders",
        database: "BAZA",
        schema: "public",
        joinMatches: [{
          sourceTable: "users",
          sourceSchema: "public",
          sourceColumn: "owner_id",
          targetColumn: "id",
          relationType: "foreignKey",
        }],
      }]);
      applyWorkspace(workspaceRelation({ files: 3, queries: 3 }));

      const items = await complete("SELECT * FROM users u JOIN |");
      const matching = items.filter((item) => item.label.startsWith("public.orders"));
      expect(matching).toHaveLength(1);
      expect(matching[0].sortText).toMatch(new RegExp(`^${JOIN_TARGET_TIERS.catalogFk}`));
    });

    it("lets a block win over a favorite", async () => {
      const store = new JoinKnowledgeStore();
      const relationInput = {
        left: { database: "BAZA", schema: "public", table: "users" },
        right: { database: "BAZA", schema: "public", table: "orders" },
        columns: [{ left: "owner_id", right: "id" }],
      };
      store.appendRelationOverride({
        kind: "favorite",
        relation: relationInput,
        databaseKind: "postgresql",
        now: "2026-10-25T10:00:00.000Z",
        id: "favorite-block-1",
      });
      store.appendRelationOverride({
        kind: "block",
        relation: relationInput,
        databaseKind: "postgresql",
        now: "2026-10-25T10:01:00.000Z",
        id: "block-favorite-1",
      });
      applyKnowledge(store);
      metadataProvider.databaseKind = "postgresql";
      metadataProvider.effectiveSchema = "public";

      const items = await complete("SELECT * FROM users u JOIN |");
      expect(items.some((item) => item.label.startsWith("public.orders"))).toBe(false);
    });

    it("removes a blocked relation from target and predicate suggestions", async () => {
      const store = new JoinKnowledgeStore();
      store.appendRelationOverride({
        kind: "block",
        relation: {
          left: { database: "BAZA", schema: "public", table: "users" },
          right: { database: "BAZA", schema: "public", table: "orders" },
          columns: [{ left: "owner_id", right: "id" }],
        },
        databaseKind: "postgresql",
        now: "2026-10-25T10:00:00.000Z",
        id: "blocked-1",
      });
      applyKnowledge(store);
      metadataProvider.databaseKind = "postgresql";
      metadataProvider.effectiveSchema = "public";
      metadataProvider.joinCompletionSettings = {
        ...DEFAULT_JOIN_COMPLETION_SETTINGS,
        relations: [{
          left: { database: "BAZA", schema: "public", table: "users" },
          right: { database: "BAZA", schema: "public", table: "orders" },
          columns: [{ left: "owner_id", right: "id" }],
        }],
      };
      metadataProvider.setCachedJoinTargets([{
        name: "orders",
        database: "BAZA",
        schema: "public",
        joinMatches: [{
          sourceTable: "users",
          sourceSchema: "public",
          sourceColumn: "owner_id",
          targetColumn: "id",
          relationType: "foreignKey",
        }],
      }]);

      const targets = await complete("SELECT * FROM users u JOIN |");
      expect(targets.some((item) => item.label.startsWith("public.orders"))).toBe(false);
      const predicates = await complete("SELECT * FROM users u JOIN orders o ON |");
      expect(predicates.some((item) => item.detail === "Join condition (declared foreign key)")).toBe(false);
      // Block is applied before tiering, so it also suppresses a configured
      // workspace relation; reverting the block restores it.
      expect(predicates.some((item) => item.detail === "Join condition (configured relationship)")).toBe(false);
    });

    it("restores a configured relation after a block is reverted", async () => {
      const configuredRelation = {
        left: { database: "BAZA", schema: "public", table: "users" },
        right: { database: "BAZA", schema: "public", table: "orders" },
        columns: [{ left: "owner_id", right: "id" }],
      };
      metadataProvider.databaseKind = "postgresql";
      metadataProvider.effectiveSchema = "public";
      metadataProvider.joinCompletionSettings = {
        ...DEFAULT_JOIN_COMPLETION_SETTINGS,
        relations: [configuredRelation],
      };
      const store = new JoinKnowledgeStore();
      store.appendRelationOverride({
        kind: "block",
        relation: configuredRelation,
        databaseKind: "postgresql",
        now: "2026-10-25T10:00:00.000Z",
        id: "blocked-revert-1",
      });
      applyKnowledge(store);

      const blockedTargets = await complete("SELECT * FROM users u JOIN |");
      expect(blockedTargets.some(
        (item) => item.detail === "JOIN with configured relationship",
      )).toBe(false);
      const blockedPredicates = await complete(
        "SELECT * FROM users u JOIN orders o ON |",
      );
      expect(blockedPredicates.some(
        (item) => item.detail === "Join condition (configured relationship)",
      )).toBe(false);

      expect(store.revertRelationOverride(
        "blocked-revert-1",
        "2026-10-25T11:00:00.000Z",
      )).toBe(true);
      applyKnowledge(store);

      const restoredTargets = await complete("SELECT * FROM users u JOIN |");
      const target = restoredTargets.find(
        (item) => item.detail === "JOIN with configured relationship",
      );
      expect(target).toBeDefined();
      expect(target?.sortText).toMatch(new RegExp(`^${JOIN_TARGET_TIERS.manual}`));

      const restoredPredicates = await complete(
        "SELECT * FROM users u JOIN orders o ON |",
      );
      const predicate = restoredPredicates.find(
        (item) => item.detail === "Join condition (configured relationship)",
      );
      expect(predicate).toBeDefined();
      expect(predicate?.sortText).toMatch(
        new RegExp(`^${JOIN_PREDICATE_TIERS.manual}`),
      );
    });

    it("uses configured aliases and suffixes collisions", async () => {      metadataProvider.setCachedJoinTargets([
        {
          name: "ORDERS",
          database: "BAZA",
          joinMatches: [{ sourceTable: "USERS", sourceColumn: "ID", targetColumn: "ID" }],
        },
        {
          name: "OUTLETS",
          database: "BAZA",
          joinMatches: [{ sourceTable: "USERS", sourceColumn: "ID", targetColumn: "ID" }],
        },
      ]);
      metadataProvider.joinCompletionSettings = {
        ...DEFAULT_JOIN_COMPLETION_SETTINGS,
        aliases: [{ table: { database: "BAZA", table: "ORDERS" }, alias: "SALE" }],
      };

      const items = await complete(
        "SELECT * FROM BAZA..USERS SALE JOIN |",
        CompletionTriggerKind.TriggerCharacter,
      );

      expect(items.some((item) => item.label.includes("ORDERS SALE2 ON"))).toBe(true);
      expect(items.some((item) => item.label.includes("OUTLETS O ON"))).toBe(true);
    });

    it("disables cached name/key heuristics while retaining configured relationships", async () => {
      metadataProvider.setCachedJoinTargets([{
        name: "ORDERS",
        database: "BAZA",
        joinMatches: [{ sourceTable: "USERS", sourceColumn: "ID", targetColumn: "ID" }],
      }]);
      metadataProvider.joinCompletionSettings = {
        ...DEFAULT_JOIN_COMPLETION_SETTINGS,
        nameHeuristicsEnabled: false,
      };

      const items = await complete(
        "SELECT * FROM BAZA..USERS U JOIN |",
        CompletionTriggerKind.TriggerCharacter,
      );

      expect(items).toEqual([]);
      expect(metadataProvider.getCachedJoinTargets).toHaveBeenCalled();
    });
  });

  describe("keyword completions", () => {
    it("returns SQL keywords at statement start", async () => {
      const items = await complete("|");
      const labels_upper = labels(items).map((l) => l.toUpperCase());
      expect(labels_upper).toEqual(
        expect.arrayContaining([
          "SELECT",
          "INSERT",
          "UPDATE",
          "DELETE",
          "CREATE",
          "ALTER",
          "DROP",
        ]),
      );
    });

    it("returns WHERE keyword in SELECT context", async () => {
      const items = await complete("SELECT * FROM JUST_DATA..DIMACCOUNT |");
      const labels_upper = labels(items).map((l) => l.toUpperCase());
      expect(labels_upper).toContain("WHERE");
    });

    it("returns AND keyword in WHERE clause", async () => {
      const items = await complete(
        "SELECT * FROM JUST_DATA..DIMACCOUNT WHERE ACCOUNTKEY = 1 AND |",
      );
      const labels_upper = labels(items).map((l) => l.toUpperCase());
      expect(labels_upper).toContain("AND");
    });
  });

  describe("GROOM TABLE completions", () => {
    it("returns database/table suggestions for GROOM TABLE target", async () => {
      const items = await complete("GROOM TABLE |");
      expect(labels(items)).toEqual(
        expect.arrayContaining(["BAZA", "JUST_DATA", "USERS", "ORDERS"]),
      );
      expect(metadataProvider.getDatabases).toHaveBeenCalled();
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "BAZA",
      );
    });

    it("returns tables for schema dot completion in GROOM TABLE target", async () => {
      metadataProvider.setTables("BAZA", ["ORDERS_TBL"], "ADMIN");
      await complete("GROOM TABLE ADMIN.|");
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "BAZA",
        "ADMIN",
      );
      expect(metadataProvider.getSchemas).not.toHaveBeenCalledWith(
        expect.any(String),
        "ADMIN",
      );
    });

    it("returns tables for DB.SCHEMA dot completion in GROOM TABLE target", async () => {
      const items = await complete("GROOM TABLE JUST_DATA.ADMIN.|");
      expect(labels(items)).toContain("DEPARTMENT");
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA",
        "ADMIN",
      );
    });
  });

  describe("whitespace-triggered completion restraint", () => {
    const TRIGGER = CompletionTriggerKind.TriggerCharacter;

    it("does not suggest keywords or columns after FROM alias + space on whitespace trigger", async () => {
      const items = await complete(
        "SELECT * FROM JUST_DATA..DIMACCOUNT A |",
        TRIGGER,
      );
      const itemLabels = labels(items);
      expect(itemLabels).not.toEqual(
        expect.arrayContaining([
          "LEFT",
          "RIGHT",
          "FULL",
          "WHERE",
          "GROUP",
          "ORDER",
          "JOIN",
          "INNER",
          "CROSS",
        ]),
      );
      expect(
        items.some((item) => item.detail === "Column in scope"),
      ).toBe(false);
      expect(itemLabels).not.toEqual(
        expect.arrayContaining([
          "_V_DATABASE",
          "_V_SESSION",
          "_V_VIEW",
          "INSERT",
          "DROP",
          "GROOM",
          "CREATE",
        ]),
      );
    });

    it("suggests join/where keywords after FROM alias + space when invoked with Ctrl+Space", async () => {
      const items = await complete(
        "SELECT * FROM JUST_DATA..DIMACCOUNT A |",
      );
      const itemLabels = labels(items);
      expect(itemLabels).toEqual(
        expect.arrayContaining([
          "LEFT",
          "RIGHT",
          "FULL",
          "WHERE",
          "GROUP",
          "ORDER",
          "JOIN",
          "INNER",
          "CROSS",
        ]),
      );
      expect(itemLabels).not.toContain("_V_DATABASE");
      expect(itemLabels).not.toContain("INSERT");
    });

    it("does not offer scoped columns after FROM alias + space on whitespace trigger", async () => {
      const items = await complete(
        "SELECT * FROM JUST_DATA..DIMACCOUNT A |",
        TRIGGER,
      );
      expect(
        items.some((item) => item.detail === "Column in scope"),
      ).toBe(false);
    });

    it("does not offer scoped columns after FROM table + space on whitespace trigger", async () => {
      const items = await complete(
        "SELECT * FROM JUST_DATA..DIMACCOUNT |",
        TRIGGER,
      );
      expect(
        items.some((item) => item.detail === "Column in scope"),
      ).toBe(false);
    });

    it("does not offer scoped columns after FROM alias + space when invoked with Ctrl+Space", async () => {
      const items = await complete(
        "SELECT * FROM JUST_DATA..DIMACCOUNT A |",
      );
      expect(
        items.some((item) => item.detail === "Column in scope"),
      ).toBe(false);
    });

    it("does not offer scoped columns after FROM alias + space even when a column-matching letter is typed", async () => {
      const items = await complete(
        "SELECT * FROM JUST_DATA..DIMACCOUNT A ACC|",
        TRIGGER,
      );
      expect(
        items.some((item) => item.detail === "Column in scope"),
      ).toBe(false);
      expect(
        items.some((item) => item.kind === CompletionItemKind.Function),
      ).toBe(false);
    });

    it("suggests join/where keywords after FROM alias + space once a letter is typed", async () => {
      const items = await complete(
        "SELECT * FROM JUST_DATA..DIMACCOUNT A W|",
        TRIGGER,
      );
      expect(labels(items)).toContain("WHERE");
    });

    it("does not offer qualifier columns right after FROM alias (A.| is invalid there)", async () => {
      const items = await complete(
        "SELECT * FROM JUST_DATA..DIMACCOUNT A A.|",
        TRIGGER,
      );
      expect(
        items.some((item) => item.detail === "Column in scope"),
      ).toBe(false);
      expect(labels(items)).not.toContain("* (Expand Columns)");
    });

    it("does not offer wildcard expansion right after FROM alias (A.*| is invalid there)", async () => {
      const items = await complete(
        "SELECT * FROM JUST_DATA..DIMACCOUNT A A.*|",
        TRIGGER,
      );
      expect(labels(items)).not.toContain("* (Expand Columns)");
      expect(
        items.some((item) => item.detail === "Column in scope"),
      ).toBe(false);
    });

    it("offers qualifier columns in WHERE clause after FROM alias", async () => {
      const items = await complete(
        "SELECT * FROM JUST_DATA..DIMACCOUNT A WHERE A.|",
        TRIGGER,
      );
      expect(labels(items)).toEqual(
        expect.arrayContaining([
          "* (Expand Columns)",
          "ACCOUNTKEY",
          "ACCOUNTNAME",
        ]),
      );
    });

    it("offers qualifier columns in SELECT list after FROM alias", async () => {
      const items = await complete(
        "SELECT A.| FROM JUST_DATA..DIMACCOUNT A",
        TRIGGER,
      );
      expect(labels(items)).toEqual(
        expect.arrayContaining(["* (Expand Columns)", "ACCOUNTKEY"]),
      );
    });

    it("offers qualifier columns in JOIN ON clause after FROM alias", async () => {
      const items = await complete(
        "SELECT * FROM JUST_DATA..DIMACCOUNT A JOIN JUST_DATA..DIMEMPLOYEE B ON A.|",
        TRIGGER,
      );
      expect(labels(items)).toEqual(
        expect.arrayContaining(["* (Expand Columns)", "ACCOUNTKEY"]),
      );
    });

    it("offers qualifier columns in GROUP BY clause after FROM alias", async () => {
      const items = await complete(
        "SELECT * FROM JUST_DATA..DIMACCOUNT A GROUP BY A.|",
        TRIGGER,
      );
      expect(labels(items)).toEqual(
        expect.arrayContaining(["* (Expand Columns)", "ACCOUNTKEY"]),
      );
    });

    it("offers qualifier columns in ORDER BY clause after FROM alias", async () => {
      const items = await complete(
        "SELECT * FROM JUST_DATA..DIMACCOUNT A ORDER BY A.|",
        TRIGGER,
      );
      expect(labels(items)).toEqual(
        expect.arrayContaining(["* (Expand Columns)", "ACCOUNTKEY"]),
      );
    });

    it("offers qualifier columns in HAVING clause after FROM alias", async () => {
      const items = await complete(
        "SELECT * FROM JUST_DATA..DIMACCOUNT A HAVING A.|",
        TRIGGER,
      );
      expect(labels(items)).toEqual(
        expect.arrayContaining(["* (Expand Columns)", "ACCOUNTKEY"]),
      );
    });

    it("offers qualifier columns in UPDATE SET clause after FROM alias", async () => {
      const items = await complete(
        "UPDATE JUST_DATA..DIMACCOUNT A SET A.|",
        TRIGGER,
      );
      expect(labels(items)).toEqual(
        expect.arrayContaining(["* (Expand Columns)", "ACCOUNTKEY"]),
      );
    });

    it("offers SELECT output aliases in bare HAVING scope (live Netezza)", async () => {
      const items = await complete(
        "SELECT ID, COUNT(*) AS N FROM BAZA..USERS GROUP BY ID HAVING |",
      );
      expect(labels(items)).toEqual(
        expect.arrayContaining(["N", "ID"]),
      );
    });

    it("keeps quoted SELECT alias spelling case-sensitive (live Netezza)", async () => {
      const items = await complete(
        'WITH X AS (SELECT 1 AS "MixedCase") SELECT X.| FROM X',
      );
      expect(labels(items)).toContain("MixedCase");
      expect(labels(items)).not.toContain("MIXEDCASE");
    });

    it("offers only common columns inside JOIN USING parens (live Netezza)", async () => {
      metadataProvider.setColumns("JUST_DATA", "CUSTOMERS", ["CUSTOMER_ID", "EMAIL"], "SALES");
      metadataProvider.setColumns("JUST_DATA", "ORDERS", ["ORDER_ID", "CUSTOMER_ID", "ORDER_DATE"], "SALES");
      const items = await complete(
        "SELECT * FROM JUST_DATA.SALES.CUSTOMERS C JOIN JUST_DATA.SALES.ORDERS O USING (|)",
      );
      expect(labels(items)).toContain("CUSTOMER_ID");
      expect(labels(items)).not.toContain("EMAIL");
      expect(labels(items)).not.toContain("ORDER_ID");
    });

    it("prefers CTAS explicit output column names over the query projection (live Netezza)", async () => {
      const items = await complete(
        "CREATE TEMP TABLE T1 (K, Q) AS SELECT DATEKEY, CALENDARQUARTER FROM JUST_DATA..DIMDATE;\nSELECT T1.| FROM T1",
      );
      expect(labels(items)).toEqual(
        expect.arrayContaining(["K", "Q"]),
      );
      expect(labels(items)).not.toContain("DATEKEY");
    });

    it("expands star through two nested derived-table levels", async () => {
      metadataProvider.setColumns("JUST_DATA", "CUSTOMERS", ["CUSTOMER_ID", "EMAIL"], "SALES");
      const items = await complete(
        "SELECT E.| FROM (SELECT * FROM (SELECT CUSTOMER_ID FROM JUST_DATA.SALES.CUSTOMERS) D) E",
      );
      expect(labels(items)).toEqual(
        expect.arrayContaining(["CUSTOMER_ID"]),
      );
      expect(labels(items)).not.toContain("EMAIL");
    });

    it("includes LIMIT, OFFSET, and UNION among keywords after FROM alias + Ctrl+Space", async () => {
      const items = await complete(
        "SELECT * FROM JUST_DATA..DIMACCOUNT A |",
      );
      expect(labels(items)).toEqual(
        expect.arrayContaining(["LIMIT", "OFFSET", "UNION", "HAVING"]),
      );
      expect(labels(items)).not.toEqual(
        expect.arrayContaining(["OUTER", "FETCH"]),
      );
    });

    it("does not suggest keywords after FROM table + space on whitespace trigger", async () => {
      const items = await complete(
        "SELECT * FROM JUST_DATA..DIMACCOUNT |",
        TRIGGER,
      );
      const itemLabels = labels(items);
      expect(itemLabels).not.toEqual(
        expect.arrayContaining(["LEFT", "RIGHT", "FULL", "WHERE", "GROUP", "ORDER"]),
      );
      expect(itemLabels).not.toContain("_V_DATABASE");
      expect(itemLabels).not.toContain("INSERT");
    });

    it("suggests join/where keywords after FROM table + space when invoked", async () => {
      const items = await complete("SELECT * FROM JUST_DATA..DIMACCOUNT |");
      expect(labels(items)).toEqual(
        expect.arrayContaining(["LEFT", "RIGHT", "FULL", "WHERE", "GROUP", "ORDER"]),
      );
    });

    it("keeps keywords in GROUP BY context instead of dumping statement keywords", async () => {
      const items = await complete(
        "SELECT * FROM JUST_DATA..DIMACCOUNT GROUP BY |",
      );
      const itemLabels = labels(items);
      expect(itemLabels).toEqual(
        expect.arrayContaining(["BY", "ORDER", "HAVING"]),
      );
      expect(itemLabels).not.toContain("INSERT");
      expect(itemLabels).not.toContain("SELECT");
    });

    it("keeps keywords in ORDER BY context instead of dumping statement keywords", async () => {
      const items = await complete(
        "SELECT * FROM JUST_DATA..DIMACCOUNT ORDER BY |",
      );
      const itemLabels = labels(items);
      expect(itemLabels).toEqual(
        expect.arrayContaining(["BY", "ASC", "DESC", "NULLS", "FIRST", "LAST"]),
      );
      expect(itemLabels).not.toContain("INSERT");
      expect(itemLabels).not.toContain("SELECT");
    });

    it("does not expose _V_* system views as keywords at statement start", async () => {
      const items = await complete("|", TRIGGER);
      const itemLabels = labels(items);
      expect(itemLabels).not.toEqual(
        expect.arrayContaining([
          "_V_DATABASE",
          "_V_SESSION",
          "_V_TABLE",
          "_V_OBJECT_DATA",
        ]),
      );
    });

    it("does not suggest SQL functions right after whitespace in expression contexts", async () => {
      const items = await complete(
        "SELECT * FROM JUST_DATA..DIMACCOUNT WHERE ACCOUNTKEY = 1 AND |",
        TRIGGER,
      );
      expect(
        items.some((item) => item.kind === CompletionItemKind.Function),
      ).toBe(false);
    });

    it("suggests SQL functions once a letter is typed in expression contexts", async () => {
      const items = await complete(
        "SELECT * FROM JUST_DATA..DIMACCOUNT WHERE ACCOUNTKEY = 1 AND C|",
        TRIGGER,
      );
      expect(labels(items)).toContain("COALESCE");
    });

    it("suggests no keyword dump inside VALUES parentheses", async () => {
      const items = await complete(
        "INSERT INTO JUST_DATA..DIMACCOUNT VALUES (|",
        TRIGGER,
      );
      expect(
        items.some((item) => item.kind === CompletionItemKind.Keyword),
      ).toBe(false);
    });

    it("suggests SQL functions once a letter is typed inside VALUES parentheses", async () => {
      const items = await complete(
        "INSERT INTO JUST_DATA..DIMACCOUNT VALUES (A|",
        TRIGGER,
      );
      expect(labels(items)).toContain("ABS");
    });

    it("suggests the next table after a comma in the FROM list when invoked", async () => {
      const items = await complete(
        "SELECT * FROM JUST_DATA..DIMACCOUNT A, |",
      );
      expect(labels(items)).toEqual(
        expect.arrayContaining(["USERS", "ORDERS", "DEPT"]),
      );
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "BAZA",
      );
    });

    it("suggests SET after a completed UPDATE target when invoked", async () => {
      const items = await complete("UPDATE JUST_DATA..DIMACCOUNT |");
      expect(labels(items)).toContain("SET");
      expect(labels(items)).not.toContain("DIMACCOUNT");
    });

    it("suggests TABLE and VIEWS after bare GROOM when invoked", async () => {
      const items = await complete("GROOM |");
      const itemLabels = labels(items);
      expect(itemLabels).toEqual(
        expect.arrayContaining(["TABLE", "VIEWS"]),
      );
      expect(itemLabels).not.toContain("INSERT");
    });

    it("keeps system views in table position but sorts them after user objects when invoked", async () => {
      const items = await complete("SELECT * FROM |");
      const systemView = items.find(
        (item) => item.label === "_V_SESSION",
      );
      const userTable = items.find((item) => item.label === "USERS");
      expect(systemView).toBeDefined();
      expect(userTable).toBeDefined();
      expect(String(systemView?.sortText)).toMatch(/^9_/);
      expect(String(userTable?.sortText)).toMatch(/^3_/);
      expect(String(systemView!.sortText!) > String(userTable!.sortText!)).toBe(
        true,
      );
    });

    it("never opens the list on a plain whitespace trigger in SELECT list position", async () => {
      const items = await complete("SELECT * |", TRIGGER);
      expect(items).toHaveLength(0);
    });

    it("opens the list on whitespace position when invoked with Ctrl+Space", async () => {
      const items = await complete("SELECT * |");
      expect(items.length).toBeGreaterThan(0);
    });

    it("opens the list once a letter is typed after whitespace", async () => {
      const items = await complete("SELECT * F|", TRIGGER);
      expect(labels(items)).toContain("FROM");
      expect(items.find((item) => item.label === "FROM")?.commitCharacters).toEqual(
        [],
      );
    });

    it("does not keep FROM active after a non-matching continuation", async () => {
      const items = await complete("SELECT * FX|", TRIGGER);
      expect(labels(items)).not.toContain("FROM");
      expect(items).toHaveLength(0);
    });

    it("does not keep SELECT active after a non-matching continuation", async () => {
      const items = await complete("SELECT * SX|", TRIGGER);
      expect(labels(items)).not.toContain("SELECT");
      expect(items).toHaveLength(0);
    });

    it("never opens the list after a complete WHERE predicate + space", async () => {
      const items = await complete(
        "SELECT * FROM JUST_DATA..DIMACCOUNT WHERE ACCOUNTKEY = 1 |",
        TRIGGER,
      );
      expect(items).toHaveLength(0);
    });

    it("never opens the list on space right after a dot", async () => {
      const items = await complete(
        "SELECT * FROM JUST_DATA..DIMACCOUNT A WHERE A.|",
        TRIGGER,
      );
      expect(labels(items)).toEqual(
        expect.arrayContaining(["* (Expand Columns)", "ACCOUNTKEY"]),
      );
      const itemsAfterSpace = await complete(
        "SELECT * FROM JUST_DATA..DIMACCOUNT A WHERE A. |",
        TRIGGER,
      );
      expect(itemsAfterSpace).toHaveLength(0);
    });

    it("opens the list with SQL functions on Ctrl+Space in expression context", async () => {
      const items = await complete(
        "SELECT * FROM JUST_DATA..DIMACCOUNT WHERE |",
      );
      expect(
        items.some((item) => item.kind === CompletionItemKind.Function),
      ).toBe(true);
    });

    it("does not offer session values after a complete WHERE predicate on Ctrl+Space", async () => {
      const items = await complete(
        "SELECT * FROM JUST_DATA..DIMACCOUNT WHERE ACCOUNTKEY = 1 |",
      );
      expect(
        items.some((item) => item.detail === "Session variable"),
      ).toBe(false);
    });

    it("does not offer session values after AS on Ctrl+Space", async () => {
      const items = await complete("SELECT 1 AS |");
      expect(
        items.some((item) => item.detail === "Session variable"),
      ).toBe(false);
    });

    it("suggests SELECT continuation after UNION + Ctrl+Space", async () => {
      const items = await complete(
        "SELECT * FROM JUST_DATA..DIMACCOUNT A UNION |",
      );
      expect(labels(items)).toEqual(
        expect.arrayContaining(["SELECT", "WITH", "INTERSECT", "EXCEPT", "ALL"]),
      );
      expect(labels(items)).not.toEqual(
        expect.arrayContaining(["LEFT", "LIMIT"]),
      );
    });

    it("keeps predicate operators available after a typed expression prefix", async () => {
      const inItems = await complete(
        "SELECT * FROM JUST_DATA..DIMACCOUNT WHERE ACCOUNTKEY I|",
        TRIGGER,
      );
      const betweenItems = await complete(
        "SELECT * FROM JUST_DATA..DIMACCOUNT WHERE ACCOUNTKEY B|",
        TRIGGER,
      );

      expect(labels(inItems)).toContain("IN");
      expect(labels(betweenItems)).toContain("BETWEEN");
    });

    it("offers AS after a FROM target alias prefix", async () => {
      const items = await complete(
        "SELECT * FROM JUST_DATA..DIMACCOUNT A|",
        TRIGGER,
      );
      expect(labels(items)).toContain("AS");
    });

    it("does not treat LIMIT or OFFSET values as FROM continuations", async () => {
      const limitItems = await complete(
        "SELECT * FROM JUST_DATA..DIMACCOUNT LIMIT |",
      );
      const offsetItems = await complete(
        "SELECT * FROM JUST_DATA..DIMACCOUNT LIMIT 10 OFFSET |",
      );

      expect(labels(limitItems)).not.toEqual(
        expect.arrayContaining(["JOIN", "WHERE", "GROUP"]),
      );
      expect(labels(offsetItems)).not.toEqual(
        expect.arrayContaining(["JOIN", "WHERE", "GROUP"]),
      );
    });

    it("keeps nested SELECT expressions out of FROM table-path completion", async () => {
      const items = await complete("SELECT * FROM (SELECT 1, |");

      expect(labels(items)).not.toContain("USERS");
      expect(items.some((item) => item.kind === CompletionItemKind.Function)).toBe(
        true,
      );
    });

    it("suggests SET for a single-letter UPDATE target", async () => {
      const items = await complete("UPDATE X |");
      expect(labels(items)).toContain("SET");
    });

    it("suggests SET for an UPDATE target with AS alias", async () => {
      const items = await complete("UPDATE JUST_DATA..DIMACCOUNT AS X |");
      expect(labels(items)).toContain("SET");
      expect(labels(items)).not.toContain("DIMACCOUNT");
    });
  });

  describe("additional column resolution scenarios", () => {
    type QuotedAliasCompletionScenario = {
      name: string;
      databaseKind: DatabaseKind;
      effectiveDatabase: string | undefined;
      database: string;
      table: string;
      schema?: string;
      columns: string[];
      sql: string;
    };

    it("returns columns for qualified table reference without alias", async () => {
      const items = await complete(
        "SELECT JUST_DATA..DIMACCOUNT.| FROM JUST_DATA..DIMACCOUNT",
      );
      expect(labels(items)).toEqual(
        expect.arrayContaining(["ACCOUNTKEY", "ACCOUNTNAME"]),
      );
      expect(metadataProvider.getColumns).toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA",
        "DIMACCOUNT",
        undefined,
        { allowDatabaseFetch: false, requestSource: "completion" },
      );
    });

    it("returns columns for qualified table reference with schema", async () => {
      const items = await complete(
        "SELECT JUST_DATA.ADMIN.DEPARTMENT.| FROM JUST_DATA.ADMIN.DEPARTMENT",
      );
      expect(labels(items)).toEqual(
        expect.arrayContaining(["DEPARTMENT_ID", "NAME"]),
      );
      expect(metadataProvider.getColumns).toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA",
        "DEPARTMENT",
        "ADMIN",
        { allowDatabaseFetch: false, requestSource: "completion" },
      );
    });

    it("returns columns for SQLite catalog.table qualifier", async () => {
      metadataProvider.databaseKind = "sqlite";
      metadataProvider.effectiveDatabase = "main";
      metadataProvider.setTables("main", ["sales"]);
      metadataProvider.setColumns("main", "sales", ["id", "sku"]);

      const items = await complete("SELECT main.sales.| FROM main.sales");

      expect(labels(items)).toEqual(expect.arrayContaining(["id", "sku"]));
      expect(metadataProvider.getColumns).toHaveBeenCalledWith(
        expect.any(String),
        "main",
        "sales",
        undefined,
      );
    });

    it("returns columns for SQLite attached catalog.table qualifier using schema-style parser output", async () => {
      metadataProvider.databaseKind = "sqlite";
      metadataProvider.effectiveDatabase = "main";
      metadataProvider.setTables("salesdb", ["orders"]);
      metadataProvider.setColumns("salesdb", "orders", ["id", "amount"]);

      const items = await complete(
        "SELECT salesdb.orders.| FROM salesdb.orders",
      );

      expect(labelsWithoutExpand(items)).toEqual(
        expect.arrayContaining(["id", "amount"]),
      );
      expect(metadataProvider.getColumns).toHaveBeenCalledWith(
        expect.any(String),
        "salesdb",
        "orders",
        undefined,
      );
    });

    it("returns columns for DB2 schema.table qualifier using effective database", async () => {
      metadataProvider.databaseKind = "db2";
      metadataProvider.effectiveDatabase = "TESTDB";
      metadataProvider.setColumns(
        "TESTDB",
        "EM",
        ["EMPNO", "ENAME"],
        "DB2INST1",
      );

      const items = await complete("SELECT DB2INST1.EM.| FROM DB2INST1.EM");

      expect(labelsWithoutExpand(items)).toEqual(
        expect.arrayContaining(["EMPNO", "ENAME"]),
      );
      expect(metadataProvider.getColumns).toHaveBeenCalledWith(
        expect.any(String),
        "TESTDB",
        "EM",
        "DB2INST1",
      );
    });

    it("returns columns for DB2 db.schema.table qualifier", async () => {
      metadataProvider.databaseKind = "db2";
      metadataProvider.effectiveDatabase = "TESTDB";
      metadataProvider.setColumns(
        "TESTDB",
        "EM",
        ["EMPNO", "ENAME"],
        "DB2INST1",
      );

      const items = await complete(
        "SELECT TESTDB.DB2INST1.EM.| FROM TESTDB.DB2INST1.EM",
      );

      expect(labelsWithoutExpand(items)).toEqual(
        expect.arrayContaining(["EMPNO", "ENAME"]),
      );
      expect(metadataProvider.getColumns).toHaveBeenCalledWith(
        expect.any(String),
        "TESTDB",
        "EM",
        "DB2INST1",
      );
    });

    it("returns columns for DB2 alias binding over db.schema.table references", async () => {
      metadataProvider.databaseKind = "db2";
      metadataProvider.effectiveDatabase = "TESTDB";
      metadataProvider.setColumns(
        "TESTDB",
        "EM",
        ["EMPNO", "ENAME"],
        "DB2INST1",
      );

      const items = await complete("SELECT e.| FROM TESTDB.DB2INST1.EM e");

      expect(labelsWithoutExpand(items)).toEqual(
        expect.arrayContaining(["EMPNO", "ENAME"]),
      );
      expect(metadataProvider.getColumns).toHaveBeenCalledWith(
        expect.any(String),
        "TESTDB",
        "EM",
        "DB2INST1",
      );
    });

    it("returns columns for DB2 nickname aliases as table-like objects", async () => {
      metadataProvider.databaseKind = "db2";
      metadataProvider.effectiveDatabase = "TESTDB";
      metadataProvider.setColumns(
        "TESTDB",
        "EM_REMOTE",
        ["EMPNO", "ENAME"],
        "DB2INST1",
      );

      const items = await complete("SELECT n.| FROM DB2INST1.EM_REMOTE n");

      expect(labelsWithoutExpand(items)).toEqual(
        expect.arrayContaining(["EMPNO", "ENAME"]),
      );
      expect(metadataProvider.getColumns).toHaveBeenCalledWith(
        expect.any(String),
        "TESTDB",
        "EM_REMOTE",
        "DB2INST1",
      );
    });

    it("does not resolve DB2 double-dot aliases as valid table references", async () => {
      metadataProvider.databaseKind = "db2";
      metadataProvider.effectiveDatabase = "TESTDB";
      metadataProvider.setColumns(
        "TESTDB",
        "EM",
        ["EMPNO", "ENAME"],
        "DB2INST1",
      );

      await complete("SELECT e.| FROM DB2INST1..EM e");

      expect(metadataProvider.getColumns).not.toHaveBeenCalled();
    });

    it("returns columns for SQLite attached database alias bindings", async () => {
      metadataProvider.databaseKind = "sqlite";
      metadataProvider.effectiveDatabase = "main";
      metadataProvider.setTables("salesdb", ["orders"]);
      metadataProvider.setColumns("salesdb", "orders", ["id", "amount"]);

      const items = await complete("SELECT o.| FROM salesdb.orders o");

      expect(labelsWithoutExpand(items)).toEqual(
        expect.arrayContaining(["id", "amount"]),
      );
      expect(metadataProvider.getColumns).toHaveBeenCalledWith(
        expect.any(String),
        "salesdb",
        "orders",
        undefined,
      );
    });

    it("returns columns for MySQL database.table qualifier", async () => {
      metadataProvider.databaseKind = "mysql";
      metadataProvider.effectiveDatabase = "salesdb";
      metadataProvider.setTables("salesdb", ["orders"]);
      metadataProvider.setColumns("salesdb", "orders", ["id", "amount"]);

      const items = await complete(
        "SELECT salesdb.orders.| FROM salesdb.orders",
      );

      expect(labelsWithoutExpand(items)).toEqual(
        expect.arrayContaining(["id", "amount"]),
      );
      expect(metadataProvider.getColumns).toHaveBeenCalledWith(
        expect.any(String),
        "salesdb",
        "orders",
        undefined,
      );
    });

    const quotedAliasCompletionScenarios: QuotedAliasCompletionScenario[] = [
      {
        name: "Netezza double-quoted db..table alias",
        databaseKind: "netezza",
        effectiveDatabase: "JUST_DATA",
        database: "JUST_DATA",
        table: "DIMACCOUNT",
        columns: ["ACCOUNTKEY", "ACCOUNTNAME"],
        sql: 'SELECT "a".| FROM "JUST_DATA".."DIMACCOUNT" "a"',
      },
      {
        name: "SQLite double-quoted catalog.table alias",
        databaseKind: "sqlite",
        effectiveDatabase: "main",
        database: "salesdb",
        table: "orders",
        columns: ["id", "amount"],
        sql: 'SELECT "o".| FROM "salesdb"."orders" "o"',
      },
      {
        name: "DB2 double-quoted schema.table alias",
        databaseKind: "db2",
        effectiveDatabase: "TESTDB",
        database: "TESTDB",
        schema: "DB2INST1",
        table: "EM",
        columns: ["EMPNO", "ENAME"],
        sql: 'SELECT "e".| FROM "DB2INST1"."EM" "e"',
      },
      {
        name: "Oracle double-quoted schema.table alias",
        databaseKind: "oracle",
        effectiveDatabase: "ORCL",
        database: "ORCL",
        schema: "HR",
        table: "EMPLOYEES",
        columns: ["EMPLOYEE_ID", "LAST_NAME"],
        sql: 'SELECT "e".| FROM "HR"."EMPLOYEES" "e"',
      },
      {
        name: "PostgreSQL double-quoted schema.table alias",
        databaseKind: "postgresql",
        effectiveDatabase: "APPDB",
        database: "APPDB",
        schema: "public",
        table: "orders",
        columns: ["id", "customer_id", "status"],
        sql: 'SELECT "o".| FROM "public"."orders" "o"',
      },
      {
        name: "Snowflake double-quoted db.schema.table alias",
        databaseKind: "snowflake",
        effectiveDatabase: "ANALYTICS",
        database: "ANALYTICS",
        schema: "PUBLIC",
        table: "ORDERS",
        columns: ["ORDER_ID", "AMOUNT"],
        sql: 'SELECT "o".| FROM "ANALYTICS"."PUBLIC"."ORDERS" "o"',
      },
      {
        name: "Vertica double-quoted schema.table alias",
        databaseKind: "vertica",
        effectiveDatabase: "VMART",
        database: "VMART",
        schema: "public",
        table: "orders",
        columns: ["order_id", "amount"],
        sql: 'SELECT "o".| FROM "public"."orders" "o"',
      },
      {
        name: "MySQL backtick-quoted database.table alias",
        databaseKind: "mysql",
        effectiveDatabase: "salesdb",
        database: "salesdb",
        table: "orders",
        columns: ["id", "amount"],
        sql: "SELECT `o`.| FROM `salesdb`.`orders` `o`",
      },
      {
        name: "MSSQL bracket-quoted db.schema.table alias",
        databaseKind: "mssql",
        effectiveDatabase: "TESTDB",
        database: "TESTDB",
        schema: "dbo",
        table: "Orders",
        columns: ["OrderID", "CustomerID"],
        sql: "SELECT [o].| FROM [TESTDB].[dbo].[Orders] [o]",
      },
      {
        name: "DuckDB double-quoted schema.table alias",
        databaseKind: "duckdb",
        effectiveDatabase: "DUCKDB",
        database: "DUCKDB",
        schema: "main",
        table: "orders",
        columns: ["order_id", "amount"],
        sql: 'SELECT "o".| FROM "main"."orders" "o"',
      },
    ];

    it.each(quotedAliasCompletionScenarios)(
      "returns columns for $name",
      async (scenario) => {
        metadataProvider.databaseKind = scenario.databaseKind;
        metadataProvider.effectiveDatabase = scenario.effectiveDatabase;
        metadataProvider.setColumns(
          scenario.database,
          scenario.table,
          scenario.columns,
          scenario.schema,
        );

        const items = await complete(scenario.sql);

        expect(labelsWithoutExpand(items)).toEqual(
          expect.arrayContaining(scenario.columns),
        );
        const isNetezzaDoubleDot =
          scenario.databaseKind === "netezza" &&
          scenario.sql.includes("..") &&
          scenario.schema === undefined;
        if (isNetezzaDoubleDot) {
          expect(metadataProvider.getColumns).toHaveBeenCalledWith(
            expect.any(String),
            scenario.database,
            scenario.table,
            undefined,
            { allowDatabaseFetch: false, requestSource: "completion" },
          );
        } else {
          expect(metadataProvider.getColumns).toHaveBeenCalledWith(
            expect.any(String),
            scenario.database,
            scenario.table,
            scenario.schema,
          );
        }
      },
    );

    it("returns columns for MySQL backtick-quoted database.table qualifier", async () => {
      metadataProvider.databaseKind = "mysql";
      metadataProvider.effectiveDatabase = "salesdb";
      metadataProvider.setColumns("salesdb", "orders", ["id", "amount"]);

      const items = await complete(
        "SELECT `salesdb`.`orders`.| FROM `salesdb`.`orders`",
      );

      expect(labelsWithoutExpand(items)).toEqual(
        expect.arrayContaining(["id", "amount"]),
      );
      expect(metadataProvider.getColumns).toHaveBeenCalledWith(
        expect.any(String),
        "salesdb",
        "orders",
        undefined,
      );
    });

    it("returns tables for MySQL database dot completion", async () => {
      metadataProvider.databaseKind = "mysql";
      metadataProvider.effectiveDatabase = "salesdb";
      metadataProvider.setTables("salesdb", ["orders", "customers"]);

      const items = await complete("SELECT * FROM salesdb.|");

      expect(labelsWithoutExpand(items)).toEqual(
        expect.arrayContaining(["orders", "customers"]),
      );
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "salesdb",
      );
    });

    it("returns columns for alias with explicit column list CTE", async () => {
      const items = await complete(`WITH CTE1(ACCT_ID, ACCT_NAME) AS (
    SELECT ACCOUNTKEY, ACCOUNTNAME FROM JUST_DATA..DIMACCOUNT
)
SELECT C.| FROM CTE1 C`);
      expect(labels(items)).toEqual(
        expect.arrayContaining(["ACCT_ID", "ACCT_NAME"]),
      );
    });

    it("returns only explicit CTE columns when CTE has column list and SELECT star", async () => {
      const session = new DocumentParseSession();
      const scopedEngine = new LspCompletionEngine(metadataProvider, session);
      const items = await completeWithEngine(
        scopedEngine,
        `WITH c(out_a, out_b) AS (
  SELECT * FROM JUST_DATA..DIMDATE
)
SELECT c.|
FROM c`,
      );

      expect(labelsWithoutExpand(items).sort()).toEqual(["out_a", "out_b"]);
    });

    it("does not shadow cached metadata with CTEs from earlier statements", async () => {
      const session = new DocumentParseSession();
      const scopedEngine = new LspCompletionEngine(metadataProvider, session);
      const items = await completeWithEngine(
        scopedEngine,
        `WITH DIMDATE AS (
  SELECT 999 AS cte_only_col
)
SELECT * FROM DIMDATE;

WITH cte2 AS (
  SELECT * FROM JUST_DATA..DIMDATE
)
SELECT cte2.|
FROM cte2`,
      );

      expect(labels(items)).toEqual(
        expect.arrayContaining(["DATEKEY", "CALENDARQUARTER"]),
      );
      expect(labels(items)).not.toContain("cte_only_col");
    });

    it("handles UNION query with column completion", async () => {
      const items = await complete(`SELECT A.| FROM JUST_DATA..DIMACCOUNT A
UNION ALL
SELECT ACCOUNTKEY FROM JUST_DATA..DIMEMPLOYEE`);
      expect(labels(items)).toEqual(
        expect.arrayContaining(["ACCOUNTKEY", "ACCOUNTNAME"]),
      );
    });

    it("handles INTERSECT query with column completion", async () => {
      const items = await complete(`SELECT A.| FROM JUST_DATA..DIMACCOUNT A
INTERSECT
SELECT ACCOUNTKEY FROM JUST_DATA..DIMEMPLOYEE`);
      expect(labels(items)).toEqual(
        expect.arrayContaining(["ACCOUNTKEY", "ACCOUNTNAME"]),
      );
    });

    it("handles EXCEPT query with column completion", async () => {
      const items = await complete(`SELECT A.| FROM JUST_DATA..DIMACCOUNT A
EXCEPT
SELECT ACCOUNTKEY FROM JUST_DATA..DIMEMPLOYEE`);
      expect(labels(items)).toEqual(
        expect.arrayContaining(["ACCOUNTKEY", "ACCOUNTNAME"]),
      );
    });

    it("handles EXCEPT with parenthesized WITH query on the right-hand side", async () => {
      const items = await complete(`SELECT 1 AS A
EXCEPT
(
  WITH X AS (
    SELECT ACCOUNTKEY, ACCOUNTNAME FROM JUST_DATA..DIMACCOUNT
  )
  SELECT X.| FROM X
)`);
      expect(labels(items)).toEqual(
        expect.arrayContaining(["ACCOUNTKEY", "ACCOUNTNAME"]),
      );
    });
  });

  describe("edge cases and error handling", () => {
    it("returns keywords for empty document", async () => {
      const items = await complete("|");
      expect(items.length).toBeGreaterThan(0); // Should still return keywords
    });

    it("handles completion at end of incomplete SQL", async () => {
      const items = await complete("SELECT * FROM|");
      expect(Array.isArray(items)).toBe(true);
    });

    it("handles completion in comment", async () => {
      const items = await complete(
        "SELECT * FROM JUST_DATA..DIMACCOUNT /* comment | */",
      );
      // Should still provide completions or gracefully handle
      expect(Array.isArray(items)).toBe(true);
    });

    it("handles completion after string literal", async () => {
      const items = await complete(
        "SELECT 'test' | FROM JUST_DATA..DIMACCOUNT",
      );
      // After string literal, should provide column suggestions from table
      const hasColumns = labels(items).some((l) =>
        ["ACCOUNTKEY", "ACCOUNTNAME"].includes(l),
      );
      expect(hasColumns || items.length > 0).toBe(true);
    });

    it("handles completion in subquery after ORDER BY", async () => {
      const items = await complete(
        "SELECT * FROM (SELECT A.| FROM JUST_DATA..DIMACCOUNT A ORDER BY ACCOUNTKEY) SQ",
      );
      expect(labels(items)).toEqual(
        expect.arrayContaining(["ACCOUNTKEY", "ACCOUNTNAME"]),
      );
    });

    it("handles completion with nested parentheses", async () => {
      const items = await complete(
        "SELECT * FROM JUST_DATA..DIMACCOUNT WHERE (ACCOUNTKEY IN (SELECT |",
      );
      // Should provide column suggestions
      expect(Array.isArray(items)).toBe(true);
    });

    it("keeps alias completion when SQL suffix is unterminated", async () => {
      const items = await complete(
        `SELECT A.| FROM JUST_DATA..DIMACCOUNT A WHERE '`,
      );
      expect(labels(items)).toEqual(
        expect.arrayContaining(["ACCOUNTKEY", "ACCOUNTNAME"]),
      );
    });

    it("keeps unqualified semantic completion with unterminated trailing literal", async () => {
      const items = await complete(
        `SELECT * FROM JUST_DATA..DIMACCOUNT A WHERE ACC|'`,
      );
      expect(labels(items)).toContain("ACCOUNTKEY");
    });
  });

  describe("database context inheritance", () => {
    it("uses effective database for unqualified table references", async () => {
      metadataProvider.effectiveDatabase = "JUST_DATA";
      await complete("SELECT * FROM |");
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA",
      );
    });

    it("falls back to BAZA when no effective database set", async () => {
      metadataProvider.effectiveDatabase = "BAZA";
      await complete("SELECT * FROM |");
      expect(metadataProvider.getTables).toHaveBeenCalledWith(
        expect.any(String),
        "BAZA",
      );
    });

    it("includes DB2 schemas in root FROM suggestions", async () => {
      metadataProvider.databaseKind = "db2";
      metadataProvider.effectiveDatabase = "TESTDB";
      metadataProvider.setSchemas("TESTDB", ["DB2INST1", "HR"]);

      const items = await complete("SELECT * FROM |");

      expect(labels(items)).toEqual(expect.arrayContaining(["DB2INST1", "HR"]));
      expect(metadataProvider.getSchemas).toHaveBeenCalledWith(
        expect.any(String),
        "TESTDB",
      );
    });
  });

  describe("complex multi-CTE scenarios", () => {
    it("handles three chained CTEs correctly", async () => {
      const items = await complete(`WITH
CTE1 AS (SELECT ACCOUNTKEY, ACCOUNTNAME FROM JUST_DATA..DIMACCOUNT),
CTE2 AS (SELECT * FROM CTE1),
CTE3 AS (SELECT * FROM CTE2)
SELECT C.| FROM CTE3 C`);
      expect(labels(items)).toEqual(
        expect.arrayContaining(["ACCOUNTKEY", "ACCOUNTNAME"]),
      );
    });

    it("handles CTE referencing multiple base tables", async () => {
      const items = await complete(`WITH CTE1 AS (
    SELECT A.ACCOUNTKEY, D.DATEKEY
    FROM JUST_DATA..DIMACCOUNT A
    JOIN JUST_DATA..DIMDATE D ON 1=1
)
SELECT C.| FROM CTE1 C`);
      const itemLabels = labels(items);
      expect(itemLabels).toContain("ACCOUNTKEY");
      expect(itemLabels).toContain("DATEKEY");
    });

    it("handles recursive CTE (if supported)", async () => {
      const items = await complete(`WITH RECURSIVE CTE1 AS (
    SELECT 1 AS LEVEL, ACCOUNTKEY FROM JUST_DATA..DIMACCOUNT
    UNION ALL
    SELECT LEVEL + 1, ACCOUNTKEY FROM CTE1 WHERE LEVEL < 5
)
SELECT C.| FROM CTE1 C`);
      const itemLabels = labels(items);
      expect(itemLabels).toContain("LEVEL");
      expect(itemLabels).toContain("ACCOUNTKEY");
    });
  });

  describe("table-valued function and special syntax", () => {
    it("handles completion after TABLE keyword", async () => {
      const items = await complete("SELECT * FROM TABLE(|");
      expect(Array.isArray(items)).toBe(true);
    });

    it("handles completion in LIMIT clause", async () => {
      const items = await complete(
        "SELECT * FROM JUST_DATA..DIMACCOUNT LIMIT |",
      );
      // Should provide number suggestions or nothing
      expect(Array.isArray(items)).toBe(true);
    });

    it("handles completion in OFFSET clause", async () => {
      const items = await complete(
        "SELECT * FROM JUST_DATA..DIMACCOUNT LIMIT 10 OFFSET |",
      );
      expect(Array.isArray(items)).toBe(true);
    });
  });

  // ═══════════════════════════════════════════════════════════════════
  // P50: PARITY GATE — Completion Regression Smoke Tests
  // These tests form a protected CI gate. Do NOT remove or weaken
  // assertions without explicit approval.
  // ═══════════════════════════════════════════════════════════════════
  describe("PARITY GATE — completion regression smoke tests", () => {
    it("GATE: resolves columns correctly in 3-way JOIN with mixed alias paths", async () => {
      const items = await complete(`SELECT A.|
FROM JUST_DATA..DIMACCOUNT A
JOIN JUST_DATA..DIMDATE D ON D.DATEKEY = A.ACCOUNTKEY
JOIN JUST_DATA..DIMEMPLOYEE E ON E.EMPLOYEEKEY = A.ACCOUNTKEY`);
      const itemLabels = labels(items);
      expect(itemLabels).toContain("ACCOUNTKEY");
      expect(itemLabels).toContain("ACCOUNTNAME");
      expect(itemLabels).not.toContain("DATEKEY");
      expect(itemLabels).not.toContain("EMPLOYEEKEY");

      const itemsD = await complete(`SELECT D.|
FROM JUST_DATA..DIMACCOUNT A
JOIN JUST_DATA..DIMDATE D ON D.DATEKEY = A.ACCOUNTKEY
JOIN JUST_DATA..DIMEMPLOYEE E ON E.EMPLOYEEKEY = A.ACCOUNTKEY`);
      expect(labels(itemsD)).toContain("DATEKEY");
      expect(labels(itemsD)).toContain("CALENDARQUARTER");
      expect(labels(itemsD)).not.toContain("ACCOUNTKEY");
    });

    it("GATE: propagates wildcard columns through 3 chained CTEs correctly", async () => {
      const items = await complete(`WITH
CTE1 AS (SELECT ACCOUNTKEY, ACCOUNTNAME FROM JUST_DATA..DIMACCOUNT),
CTE2 AS (SELECT * FROM CTE1),
CTE3 AS (SELECT * FROM CTE2)
SELECT C.|
FROM CTE3 C`);
      const itemLabels = labels(items);
      expect(itemLabels).toContain("ACCOUNTKEY");
      expect(itemLabels).toContain("ACCOUNTNAME");
      expect(itemLabels).not.toContain("DATEKEY");
      expect(itemLabels).not.toContain("EMPLOYEEKEY");
    });

    it("GATE: CTAS temp table columns survive across statement boundary", async () => {
      const items = await complete(`CREATE TEMP TABLE STG AS (
  SELECT A.ACCOUNTKEY, A.ACCOUNTNAME FROM JUST_DATA..DIMACCOUNT A
) DISTRIBUTE ON RANDOM;
SELECT S.| FROM STG S`);
      const itemLabels = labels(items);
      expect(itemLabels).toContain("ACCOUNTKEY");
      expect(itemLabels).toContain("ACCOUNTNAME");
      expect(metadataProvider.getColumns).not.toHaveBeenCalled();
    });

    it("GATE: MERGE target and source aliases resolve independently", async () => {
      const itemsTarget = await complete(`MERGE INTO JUST_DATA..DIMACCOUNT T
USING JUST_DATA..DIMEMPLOYEE S ON T.ACCOUNTKEY = S.EMPLOYEEKEY
WHEN MATCHED THEN UPDATE SET T.|`);
      const targetLabels = labels(itemsTarget);
      expect(targetLabels).toContain("ACCOUNTKEY");
      expect(targetLabels).toContain("ACCOUNTNAME");
      expect(targetLabels).not.toContain("EMPLOYEEKEY");

      const itemsSource = await complete(`MERGE INTO JUST_DATA..DIMACCOUNT T
USING JUST_DATA..DIMEMPLOYEE S ON T.ACCOUNTKEY = S.EMPLOYEEKEY
WHEN MATCHED THEN UPDATE SET S.|`);
      const sourceLabels = labels(itemsSource);
      expect(sourceLabels).toContain("EMPLOYEEKEY");
      expect(sourceLabels).toContain("BASERATE");
      expect(sourceLabels).not.toContain("ACCOUNTNAME");
    });

    it("GATE: wildcard expansion excludes COUNT(*) but includes table wildcards", async () => {
      const items = await complete(`CREATE TEMP TABLE MIXED AS (
  SELECT COUNT(*) AS ROW_CNT, DA.* FROM JUST_DATA..DIMACCOUNT DA
) DISTRIBUTE ON RANDOM;
SELECT M.| FROM MIXED M`);
      const itemLabels = labelsWithoutExpand(items);
      expect(itemLabels).toContain("ROW_CNT");
      expect(itemLabels).toContain("ACCOUNTKEY");
      expect(itemLabels).toContain("ACCOUNTCODEALTERNATEKEY");
    });

    it("GATE: alias completion works with broken trailing SQL (error-tolerant)", async () => {
      const items1 = await complete(
        `SELECT A.| FROM JUST_DATA..DIMACCOUNT A WHERE '`,
      );
      expect(labels(items1)).toContain("ACCOUNTKEY");
      expect(labels(items1)).toContain("ACCOUNTNAME");

      const items2 = await complete(
        `SELECT A.| FROM JUST_DATA..DIMACCOUNT A WHERE ACCOUNTKEY =`,
      );
      expect(labels(items2)).toContain("ACCOUNTKEY");
    });

    it("returns columns for DB..TABLE alias when table lives outside effective schema", async () => {
      metadataProvider.effectiveSchema = "ADMIN";
      metadataProvider.netezzaSchemasEnabled = false;
      metadataProvider.setColumns(
        "JUST_DATA_5",
        "DIMACCOUNT_NS",
        ["ACCOUNTKEY", "ACCOUNTNAME"],
        "PUBLIC",
      );

      const items = await complete(
        "SELECT C.| FROM JUST_DATA_5..DIMACCOUNT_NS C",
      );

      expect(labelsWithoutExpand(items)).toEqual(
        expect.arrayContaining(["ACCOUNTKEY", "ACCOUNTNAME"]),
      );
      expect(metadataProvider.getColumns).toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA_5",
        "DIMACCOUNT_NS",
        undefined,
        { allowDatabaseFetch: false, requestSource: "completion" },
      );
    });

    it("returns columns for DB..TABLE alias using database default schema when schemas are enabled", async () => {
      metadataProvider.effectiveSchema = "ADMIN";
      metadataProvider.netezzaSchemasEnabled = true;
      metadataProvider.setDefaultSchema("JUST_DATA_5", "PUBLIC");
      metadataProvider.setColumns(
        "JUST_DATA_5",
        "DIMACCOUNT_NS",
        ["ACCOUNTKEY", "ACCOUNTNAME"],
        "PUBLIC",
      );

      const items = await complete(
        "SELECT C.| FROM JUST_DATA_5..DIMACCOUNT_NS C",
      );

      expect(labelsWithoutExpand(items)).toEqual(
        expect.arrayContaining(["ACCOUNTKEY", "ACCOUNTNAME"]),
      );
      expect(metadataProvider.getNetezzaDefaultSchema).toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA_5",
      );
      expect(metadataProvider.getColumns).toHaveBeenCalledWith(
        expect.any(String),
        "JUST_DATA_5",
        "DIMACCOUNT_NS",
        "PUBLIC",
        { allowDatabaseFetch: false, requestSource: "completion" },
      );
    });
  });

  describe("alias resolution with qualified table names", () => {
    it("returns columns for PostgreSQL schema.table alias (public.orders)", async () => {
      metadataProvider.databaseKind = "postgresql";
      metadataProvider.effectiveDatabase = "appdb";
      metadataProvider.effectiveSchema = "public";
      metadataProvider.setColumns(
        "appdb",
        "orders",
        ["id", "customer_id", "status"],
        "public",
      );

      const items = await complete("SELECT o.| FROM public.orders o");

      expect(labelsWithoutExpand(items)).toEqual(
        expect.arrayContaining(["id", "customer_id", "status"]),
      );
    });

    it("returns columns for PostgreSQL plain table name with default schema", async () => {
      metadataProvider.databaseKind = "postgresql";
      metadataProvider.effectiveDatabase = "appdb";
      metadataProvider.effectiveSchema = "public";
      metadataProvider.setColumns(
        "appdb",
        "orders",
        ["id", "customer_id", "status"],
        "public",
      );

      const items = await complete("SELECT o.| FROM orders o");

      expect(labelsWithoutExpand(items)).toEqual(
        expect.arrayContaining(["id", "customer_id", "status"]),
      );
    });

    it("returns columns for Snowflake schema.table alias (PUBLIC.MY_CUSTOMER)", async () => {
      metadataProvider.databaseKind = "snowflake";
      metadataProvider.effectiveDatabase = "ANALYTICS";
      metadataProvider.effectiveSchema = "PUBLIC";
      metadataProvider.setColumns(
        "ANALYTICS",
        "MY_CUSTOMER",
        ["CUSTOMER_ID", "NAME"],
        "PUBLIC",
      );

      const items = await complete("SELECT c.| FROM PUBLIC.MY_CUSTOMER c");

      expect(labelsWithoutExpand(items)).toEqual(
        expect.arrayContaining(["CUSTOMER_ID", "NAME"]),
      );
    });

    it("returns columns for Snowflake fully qualified (DB.SCHEMA.TABLE)", async () => {
      metadataProvider.databaseKind = "snowflake";
      metadataProvider.effectiveDatabase = "SNOWFLAKE_LEARNING_DB";
      metadataProvider.effectiveSchema = "PUBLIC";
      metadataProvider.setColumns(
        "SNOWFLAKE_LEARNING_DB",
        "MY_CUSTOMER",
        ["CUSTOMER_ID", "NAME"],
        "PUBLIC",
      );

      const items = await complete(
        "SELECT c.| FROM SNOWFLAKE_LEARNING_DB.PUBLIC.MY_CUSTOMER c",
      );

      expect(labelsWithoutExpand(items)).toEqual(
        expect.arrayContaining(["CUSTOMER_ID", "NAME"]),
      );
    });

    it("returns columns for MSSQL plain table name with default schema", async () => {
      metadataProvider.databaseKind = "mssql";
      metadataProvider.effectiveDatabase = "TESTDB";
      metadataProvider.effectiveSchema = "dbo";
      metadataProvider.setColumns(
        "TESTDB",
        "employees",
        ["EmployeeID", "Name"],
        "dbo",
      );

      const items = await complete("SELECT e.| FROM employees e");

      expect(labelsWithoutExpand(items)).toEqual(
        expect.arrayContaining(["EmployeeID", "Name"]),
      );
    });

    it("returns columns for MSSQL double-dot notation (DB..TABLE)", async () => {
      metadataProvider.databaseKind = "mssql";
      metadataProvider.effectiveDatabase = "TESTDB";
      metadataProvider.effectiveSchema = "dbo";
      metadataProvider.setColumns(
        "TESTDB",
        "employees",
        ["EmployeeID", "Name"],
        "dbo",
      );

      const items = await complete("SELECT e.| FROM TESTDB..employees e");

      expect(labelsWithoutExpand(items)).toEqual(
        expect.arrayContaining(["EmployeeID", "Name"]),
      );
    });

    it("returns columns for Vertica schema.table alias (public.employees)", async () => {
      metadataProvider.databaseKind = "vertica";
      metadataProvider.effectiveDatabase = "VMART";
      metadataProvider.effectiveSchema = "public";
      metadataProvider.setColumns(
        "VMART",
        "employees",
        ["employee_id", "name"],
        "public",
      );

      const items = await complete("SELECT e.| FROM public.employees e");

      expect(labelsWithoutExpand(items)).toEqual(
        expect.arrayContaining(["employee_id", "name"]),
      );
    });

    it("returns columns for Vertica plain table name with default schema", async () => {
      metadataProvider.databaseKind = "vertica";
      metadataProvider.effectiveDatabase = "VMART";
      metadataProvider.effectiveSchema = "public";
      metadataProvider.setColumns(
        "VMART",
        "employees",
        ["employee_id", "name"],
        "public",
      );

      const items = await complete("SELECT e.| FROM employees e");

      expect(labelsWithoutExpand(items)).toEqual(
        expect.arrayContaining(["employee_id", "name"]),
      );
    });

    it("returns columns for MySQL database.table alias", async () => {
      metadataProvider.databaseKind = "mysql";
      metadataProvider.effectiveDatabase = "mydb";
      metadataProvider.effectiveSchema = undefined;
      metadataProvider.setColumns("mydb", "orders", ["id", "amount"]);

      const items = await complete("SELECT o.| FROM mydb.orders o");

      expect(labelsWithoutExpand(items)).toEqual(
        expect.arrayContaining(["id", "amount"]),
      );
    });

    it("resolves Access aliases through the flat default catalog", async () => {
      metadataProvider.databaseKind = "access";
      metadataProvider.effectiveDatabase = "default";
      metadataProvider.effectiveSchema = "default";
      metadataProvider.setColumns("default", "Tabela1", ["ID", "Opis"]);

      const items = await complete(
        "SELECT * FROM Tabela1 X WHERE X.|",
      );

      expect(labelsWithoutExpand(items)).toEqual(
        expect.arrayContaining(["ID", "Opis"]),
      );
      expect(metadataProvider.getColumns).toHaveBeenCalledWith(
        expect.any(String),
        "default",
        "Tabela1",
      );
      expect(metadataProvider.getColumns).not.toHaveBeenCalledWith(
        expect.any(String),
        "default",
        "Tabela1",
        expect.anything(),
      );
    });
  });

  describe("case-normalized metadata lookup fallbacks", () => {
    it("falls back to lowercase catalog names for PostgreSQL unquoted aliases", async () => {
      const strictProvider = new StrictCaseMetadataProvider(
        "postgresql",
        "appdb",
        "public",
      );
      strictProvider.setColumns("appdb", "orders", ["id", "customer_id"], "public");
      const strictEngine = new LspCompletionEngine(strictProvider);

      const items = await completeWithEngine(
        strictEngine,
        "SELECT o.| FROM PUBLIC.ORDERS o",
      );

      expect(labelsWithoutExpand(items)).toEqual(
        expect.arrayContaining(["id", "customer_id"]),
      );
      expect(strictProvider.getColumns).toHaveBeenNthCalledWith(
        1,
        expect.any(String),
        "appdb",
        "orders",
        "public",
      );
      expect(strictProvider.getColumns).toHaveBeenCalledTimes(1);
    });

    it("falls back to uppercase catalog names for Snowflake unquoted aliases", async () => {
      const strictProvider = new StrictCaseMetadataProvider(
        "snowflake",
        "ANALYTICS",
        "PUBLIC",
      );
      strictProvider.setColumns(
        "ANALYTICS",
        "MY_CUSTOMER",
        ["CUSTOMER_ID", "NAME"],
        "PUBLIC",
      );
      const strictEngine = new LspCompletionEngine(strictProvider);

      const items = await completeWithEngine(
        strictEngine,
        "SELECT c.| FROM analytics.public.my_customer c",
      );

      expect(labelsWithoutExpand(items)).toEqual(
        expect.arrayContaining(["CUSTOMER_ID", "NAME"]),
      );
      expect(strictProvider.getColumns).toHaveBeenNthCalledWith(
        1,
        expect.any(String),
        "analytics",
        "my_customer",
        "public",
      );
      expect(strictProvider.getColumns).toHaveBeenNthCalledWith(
        2,
        expect.any(String),
        "ANALYTICS",
        "MY_CUSTOMER",
        "PUBLIC",
      );
    });

    it("keeps exact-case lookups first for quoted PostgreSQL identifiers", async () => {
      const strictProvider = new StrictCaseMetadataProvider(
        "postgresql",
        "appdb",
        "public",
      );
      strictProvider.setColumns("appdb", "OrderLines", ["LineID"], "Sales");
      const strictEngine = new LspCompletionEngine(strictProvider);

      const items = await completeWithEngine(
        strictEngine,
        'SELECT "o".| FROM "Sales"."OrderLines" "o"',
      );

      expect(labelsWithoutExpand(items)).toEqual(
        expect.arrayContaining(["LineID"]),
      );
      expect(strictProvider.getColumns).toHaveBeenCalledTimes(1);
      expect(strictProvider.getColumns).toHaveBeenCalledWith(
        expect.any(String),
        "appdb",
        "OrderLines",
        "Sales",
      );
    });
  });

  describe("completion row estimates", () => {
    it("shows the cached row estimate in table suggestion detail", async () => {
      metadataProvider.setRowCount("BAZA", "ORDERS", 18484);

      const items = await complete("SELECT * FROM ORD|");
      const orders = items.find((item) => item.label === "ORDERS");

      expect(orders?.detail).toBe("Table · ~18k rows");
    });

    it("leaves the detail unchanged when no estimate is cached", async () => {
      const items = await complete("SELECT * FROM ORD|");
      const orders = items.find((item) => item.label === "ORDERS");

      expect(orders?.detail).toBe("Table");
    });
  });

  describe("supported dialect authoring matrix (TQ09)", () => {
    interface MatrixDialect {
      kind: DatabaseKind;
      database: string;
      schema?: string;
      table: string;
      columns: [string, string, string];
      qualified: string;
      quotedAlias: string;
      lateralSql: string;
      lateralColumns: string[];
    }

    const DIALECTS: MatrixDialect[] = [
      {
        kind: "postgresql",
        database: "APPDB",
        schema: "public",
        table: "orders",
        columns: ["id", "total", "status"],
        qualified: "public.orders",
        quotedAlias: '"o"',
        lateralSql: "SELECT * FROM public.orders o, LATERAL (SELECT o.total AS t) l WHERE l.|",
        lateralColumns: ["t"],
      },
      {
        kind: "oracle",
        database: "ORCL",
        schema: "HR",
        table: "ORDERS",
        columns: ["ID", "TOTAL", "STATUS"],
        qualified: "HR.ORDERS",
        quotedAlias: '"o"',
        lateralSql: "SELECT * FROM HR.ORDERS o, LATERAL (SELECT o.TOTAL AS t FROM DUAL) l WHERE l.|",
        lateralColumns: ["t"],
      },
      {
        kind: "db2",
        database: "TESTDB",
        schema: "DB2INST1",
        table: "EMPLOYEES",
        columns: ["ID", "TOTAL", "STATUS"],
        qualified: "DB2INST1.EMPLOYEES",
        quotedAlias: '"o"',
        lateralSql: "SELECT * FROM DB2INST1.EMPLOYEES o, LATERAL (SELECT o.TOTAL AS t FROM SYSIBM.SYSDUMMY1) l WHERE l.|",
        lateralColumns: ["t"],
      },
      {
        kind: "mysql",
        database: "appdb",
        table: "orders",
        columns: ["id", "total", "status"],
        qualified: "orders",
        quotedAlias: "`o`",
        lateralSql: "SELECT * FROM orders o, LATERAL (SELECT o.total AS t) l WHERE l.|",
        lateralColumns: ["t"],
      },
      {
        kind: "mssql",
        database: "AppDb",
        schema: "dbo",
        table: "Orders",
        columns: ["Id", "Total", "Status"],
        qualified: "dbo.Orders",
        quotedAlias: "[o]",
        lateralSql: "SELECT * FROM dbo.Orders o CROSS APPLY (SELECT o.Total AS t) a WHERE a.|",
        lateralColumns: ["t"],
      },
    ];

    type TypingDialect = Omit<MatrixDialect, "lateralSql" | "lateralColumns" | "quotedAlias">;
    const typingDialects: TypingDialect[] = [
      ...DIALECTS,
      { kind: "netezza", database: "BAZA", table: "ORDERS", columns: ["ID", "TOTAL", "STATUS"],
        qualified: "ORDERS" },
    ];

    const setupDialect = (dialect: TypingDialect): void => {
      metadataProvider.databaseKind = dialect.kind;
      metadataProvider.effectiveDatabase = dialect.database;
      metadataProvider.setTables(dialect.database, [dialect.table], dialect.schema);
      metadataProvider.setColumns(
        dialect.database,
        dialect.table,
        [...dialect.columns],
        dialect.schema,
      );
    };

    describe.each(typingDialects)("typing in $kind", (dialect) => {
      const source = dialect.qualified;
      const contexts = [
        "SELECT @ FROM " + source + " o",
        "SELECT * FROM " + source + " o WHERE @",
        "SELECT * FROM " + source + " o ORDER BY @",
        "SELECT * FROM " + source + " o GROUP BY @",
        "SELECT * FROM " + source + " o JOIN " + source + " b ON @",
        "SELECT * FROM " + source + " o WHERE ( @ )",
        "SELECT COUNT(@) FROM " + source + " o",
        "SELECT * FROM " + source + " o WHERE 1 = 1 AND @",
        "SELECT * FROM " + source + " o WHERE 1 = 1 OR @",
        "SELECT * FROM " + source + " o WHERE 1 = @",
      ];
      const [id, amount] = dialect.columns;
      it.each([
        "WITH a AS (SELECT " + amount + " FROM " + source + "), b AS (SELECT * FROM a) SELECT b.to| FROM b",
        "SELECT d.to| FROM (SELECT * FROM (SELECT " + amount + " FROM " + source + ") inner_q) d",
        "SELECT * FROM " + source + " o WHERE EXISTS (SELECT 1 FROM " + source + " i WHERE i." + id + " = o.to|)",
        "SELECT * FROM " + source + " o WHERE EXISTS (SELECT 1 FROM " + source + " i WHERE i." + id + " = o." + id + ") AND o.to|",
      ])("resolves nested scope in %s", async sql => {
        setupDialect(dialect);
        expect(labels(await complete(sql))).toEqual([amount]);
      });

      it.each(contexts)("ranks edits in %s", async (sql) => {
        setupDialect(dialect);
        const [, total, status] = dialect.columns;
        const names = [total, total + "_AMOUNT", "A_" + total, status];
        metadataProvider.setColumns(dialect.database, dialect.table, names, dialect.schema);
        for (const prefix of ["t", "to", "tot", "total", "zzzz"]) {
          const items = await complete(sql.replace("@", "o." + prefix + "|"));
          const sorted = items.slice().sort((a, b) => (a.sortText ?? a.label).localeCompare(b.sortText ?? b.label));
          if (prefix === "zzzz") {
            expect(sorted).toHaveLength(0);
          } else {
            expect(sorted[0]?.label).toBe(total);
            expect(labels(sorted)).not.toContain(status);
            expect(new Set(labels(sorted)).size).toBe(sorted.length);
            expect(sorted[0]?.textEdit?.newText).toBe(total);
          }
        }
      });
    });

    it.each(DIALECTS)(
      "completes schema-qualified objects and partial names in FROM ($kind)",
      async (dialect) => {
        setupDialect(dialect);
        const prefix = dialect.schema ? `${dialect.schema}.` : "";
        const partial = dialect.table.slice(0, 2);

        const items = await complete(`SELECT * FROM ${prefix}${partial}|`);

        expect(labels(items)).toContain(dialect.table);
      },
    );

    it.each(DIALECTS)(
      "completes CTE columns after qualifier dot and partial prefix ($kind)",
      async (dialect) => {
        setupDialect(dialect);
        const [first, second] = dialect.columns;

        const dotted = await complete(
          `WITH c AS (SELECT ${first}, ${second} FROM ${dialect.qualified}) SELECT c.| FROM c c`,
        );
        expect(labels(dotted)).toEqual(expect.arrayContaining([first, second]));

        const partial = await complete(
          `WITH c AS (SELECT ${first}, ${second} FROM ${dialect.qualified}) SELECT c.${second.slice(0, 2)}| FROM c c`,
        );
        expect(labels(partial)).toContain(second);
        expect(labels(partial)).not.toContain(first);
      },
    );

    it.each(DIALECTS)(
      "does not leak inner subquery alias columns outside the subquery ($kind)",
      async (dialect) => {
        setupDialect(dialect);
        const [first, second] = dialect.columns;

        const items = await complete(
          `SELECT X.${first} FROM ${dialect.qualified} X JOIN (SELECT AA.${first} FROM ${dialect.qualified} AA) ON 1=1 WHERE AA.|`,
        );

        expect(labels(items)).not.toContain(first);
        expect(labels(items)).not.toContain(second);
      },
    );

    it.each(DIALECTS)(
      "resolves quoted alias qualifiers with dot and partial prefixes ($kind)",
      async (dialect) => {
        setupDialect(dialect);
        const [first, second, third] = dialect.columns;

        const dotted = await complete(
          `SELECT ${dialect.quotedAlias}.| FROM ${dialect.qualified} ${dialect.quotedAlias}`,
        );
        expect(labels(dotted)).toEqual(expect.arrayContaining([first, second, third]));

        const partial = await complete(
          `SELECT ${dialect.quotedAlias}.${second.slice(0, 2)}| FROM ${dialect.qualified} ${dialect.quotedAlias}`,
        );
        expect(labels(partial)).toContain(second);
        expect(labels(partial)).not.toContain(first);
      },
    );

    it.each(DIALECTS)(
      "completes lateral/apply derived table columns ($kind)",
      async (dialect) => {
        setupDialect(dialect);

        const items = await complete(dialect.lateralSql);

        expect(labels(items)).toEqual(expect.arrayContaining(dialect.lateralColumns));
      },
    );

    it("completes Oracle CROSS APPLY and OUTER APPLY derived table columns", async () => {
      const oracle = DIALECTS.find((dialect) => dialect.kind === "oracle")!;
      setupDialect(oracle);

      for (const keyword of ["CROSS", "OUTER"]) {
        const items = await complete(
          `SELECT * FROM HR.ORDERS o ${keyword} APPLY (SELECT o.TOTAL AS t FROM DUAL) a WHERE a.|`,
        );
        expect(labels(items)).toContain("t");
      }
    });

    it("completes Db2 CROSS JOIN LATERAL derived table columns", async () => {
      const db2 = DIALECTS.find((dialect) => dialect.kind === "db2")!;
      setupDialect(db2);

      const items = await complete(
        "SELECT * FROM DB2INST1.EMPLOYEES o CROSS JOIN LATERAL (SELECT o.TOTAL AS t FROM SYSIBM.SYSDUMMY1) l WHERE l.|",
      );

      expect(labels(items)).toContain("t");
    });

    it("completes MSSQL OUTER APPLY derived table columns", async () => {
      const mssql = DIALECTS.find((dialect) => dialect.kind === "mssql")!;
      setupDialect(mssql);

      const items = await complete(
        "SELECT * FROM dbo.Orders o OUTER APPLY (SELECT o.Total AS t) a WHERE a.|",
      );

      expect(labels(items)).toContain("t");
    });
  });

  describe("DocumentParseSession", () => {
    it("reuses parse cache for repeated qualifier completion on the same statement", async () => {
      metadataProvider.setColumns("JUST_DATA", "T1", ["COL1", "COL2"]);
      const session = new DocumentParseSession();
      const sessionEngine = new LspCompletionEngine(metadataProvider, session);
      const parseSpy = jest.spyOn(parsingRuntime, "parseSqlStatements");

      await completeWithEngine(
        sessionEngine,
        "SELECT X.| FROM JUST_DATA.ADMIN.T1 X",
      );
      const callsAfterFirst = parseSpy.mock.calls.length;
      await completeWithEngine(
        sessionEngine,
        "SELECT X.| FROM JUST_DATA.ADMIN.T1 X",
      );

      expect(callsAfterFirst).toBeGreaterThan(0);
      expect(parseSpy.mock.calls.length).toBe(callsAfterFirst);
      parseSpy.mockRestore();
    });
  });
});
