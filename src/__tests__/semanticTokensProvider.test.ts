jest.unmock('chevrotain');

import * as vscode from 'vscode';
import type { ConnectionManager } from '../core/connectionManager';
import type { MetadataCache } from '../metadataCache';
import { NetezzaSemanticTokensProvider } from '../providers/semanticTokensProvider';
import { parseSemanticScopeWithParser } from '../providers/parsers/parserSqlContext';
import { DocumentParseSession } from '../sqlParser/documentParseSession';
import * as parsingRuntime from '../sqlParser/parsingRuntime';
import { LARGE_SCRIPT_CHAR_THRESHOLD } from '../sqlParser/validationConfig';

jest.mock('vscode', () => jest.requireActual('./__mocks__/vscode'));

const FUNCTION_IDX = 1;
const KEYWORD_IDX = 2;
const VARIABLE_IDX = 5;
const TYPE_IDX = 6;
const COLUMN_IDX = 7;
const TABLE_IDX = 8;
const ALIAS_IDX = 9;
const SCHEMA_IDX = 10;
const DATABASE_IDX = 11;
const LOCAL_VARIABLE_IDX = 12;
const READONLY_MASK = 1 << 0;
const ITALIC_MASK = 1 << 2;

function decodeSemanticTokens(data: Uint32Array): Array<{
  line: number;
  char: number;
  length: number;
  tokenType: number;
  tokenModifiers: number;
}> {
  const tokens: Array<{
    line: number;
    char: number;
    length: number;
    tokenType: number;
    tokenModifiers: number;
  }> = [];

  for (let i = 0; i < data.length; i += 5) {
    tokens.push({
      line: data[i],
      char: data[i + 1],
      length: data[i + 2],
      tokenType: data[i + 3],
      tokenModifiers: data[i + 4],
    });
  }

  return tokens;
}

function findTokenAtOffset(
  tokens: ReturnType<typeof decodeSemanticTokens>,
  document: vscode.TextDocument,
  offset: number,
  length: number,
): ReturnType<typeof decodeSemanticTokens>[number] | undefined {
  const position = document.positionAt(offset);
  return tokens.find(
    (token) =>
      token.line === position.line &&
      token.char === position.character &&
      token.length === length,
  );
}

function identifierOffsets(text: string, identifier: string): number[] {
  const escaped = identifier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`(?<![A-Za-z0-9_])${escaped}(?![A-Za-z0-9_])`, 'gi');
  const offsets: number[] = [];
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    offsets.push(match.index);
  }
  return offsets;
}

function findToken(
  tokens: ReturnType<typeof decodeSemanticTokens>,
  text: string,
  document: vscode.TextDocument,
  identifier: string,
  occurrence = 0,
): ReturnType<typeof decodeSemanticTokens>[number] | undefined {
  const offset = identifierOffsets(text, identifier)[occurrence];
  expect(offset).toBeDefined();
  return findTokenAtOffset(tokens, document, offset, identifier.length);
}

function createDocument(sql: string, version = 1): vscode.TextDocument {
  return {
    uri: vscode.Uri.parse('file:///test.sql'),
    languageId: 'sql',
    version,
    lineCount: sql.split('\n').length,
    getText: () => sql,
    positionAt: (offset: number) => {
      const before = sql.slice(0, offset);
      const lines = before.split('\n');
      return new vscode.Position(lines.length - 1, lines[lines.length - 1].length);
    },
    offsetAt: (position: vscode.Position) => {
      const lines = sql.split('\n');
      let offset = 0;
      for (let i = 0; i < position.line; i++) {
        offset += lines[i].length + 1;
      }
      return offset + position.character;
    },
  } as vscode.TextDocument;
}

function createMockConnectionManager(
  overrides: Partial<ConnectionManager> = {},
): ConnectionManager {
  return {
    getExecutionDatabaseKind: jest.fn().mockReturnValue('netezza'),
    getConnectionForExecution: jest.fn().mockReturnValue('CONN_1'),
    getDocumentDatabase: jest.fn().mockReturnValue(undefined),
    getConnectionMetadata: jest.fn().mockReturnValue({ database: 'MYDB' }),
    ...overrides,
  } as unknown as ConnectionManager;
}

function createMockMetadataCache(
  overrides: Partial<MetadataCache> = {},
): MetadataCache {
  return {
    getColumns: jest.fn(),
    getColumnsAnySchema: jest.fn().mockReturnValue([{ ATTNAME: 'KNOWN_COL' }]),
    ...overrides,
  } as unknown as MetadataCache;
}

function tokensFor(
  provider: NetezzaSemanticTokensProvider,
  sql: string,
): ReturnType<typeof decodeSemanticTokens> {
  const document = createDocument(sql);
  const result = provider.provideDocumentSemanticTokens(
    document,
    new vscode.CancellationTokenSource().token,
  );
  if (result instanceof Promise) throw new Error('Expected synchronous semantic tokens in tests');
  return decodeSemanticTokens(result.data);
}

function requireSemanticTokens(
  result: vscode.SemanticTokens | Promise<vscode.SemanticTokens>,
): vscode.SemanticTokens {
  if (result instanceof Promise) throw new Error('Expected synchronous semantic tokens in tests');
  return result;
}

describe('NetezzaSemanticTokensProvider', () => {
  const provider = new NetezzaSemanticTokensProvider();

  it('uses a single parse for semantic token coloring when parse session is wired', () => {
    const parseSpy = jest.spyOn(parsingRuntime, 'parseSqlStatements');
    const session = new DocumentParseSession();
    const wiredProvider = new NetezzaSemanticTokensProvider(
      undefined,
      undefined,
      session,
    );
    const sql = 'SELECT t.id FROM src t WHERE t.id > 0;';
    const document = createDocument(sql);

    try {
      wiredProvider.provideDocumentSemanticTokens(
        document,
        new vscode.CancellationTokenSource().token,
      );
      expect(parseSpy).toHaveBeenCalledTimes(1);
    } finally {
      parseSpy.mockRestore();
    }
  });

  it('exposes semantic legend with SQL coloring token types', () => {
    const legend = provider.getLegend();
    expect(legend.tokenTypes).toEqual(
      expect.arrayContaining(['column', 'table', 'alias', 'schema', 'database', 'localVariable']),
    );
    expect(legend.tokenModifiers).toEqual(
      expect.arrayContaining(['readonly', 'italic']),
    );
  });

  it('colors table aliases as alias+italic and qualified columns as column', () => {
    const sql = [
      'SELECT ALIAS_TABELI.ACCOUNTKEY FROM JUST_DATA.ADMIN.DIMACCOUNT ALIAS_TABELI',
      'WHERE ALIAS_TABELI.ACCOUNTKEY > 0',
    ].join('\n');
    const document = createDocument(sql);

    const scope = parseSemanticScopeWithParser(sql);
    expect([...scope.globalAliasBindings.keys()]).toContain('ALIAS_TABELI');

    const semanticTokens = provider.provideDocumentSemanticTokens(
      document,
      new vscode.CancellationTokenSource().token,
    );
    const tokens = decodeSemanticTokens(requireSemanticTokens(semanticTokens).data);
    expect(tokens.length).toBeGreaterThan(0);

    const aliasInSelect = findToken(tokens, sql, document, 'ALIAS_TABELI');
    expect(aliasInSelect).toBeDefined();
    expect(aliasInSelect?.tokenType).toBe(ALIAS_IDX);
    expect((aliasInSelect?.tokenModifiers ?? 0) & ITALIC_MASK).toBe(ITALIC_MASK);

    const columnInSelect = findToken(tokens, sql, document, 'ACCOUNTKEY');
    expect(columnInSelect).toBeDefined();
    expect(columnInSelect?.tokenType).toBe(COLUMN_IDX);

    const aliasInWhere = findToken(tokens, sql, document, 'ALIAS_TABELI', 1);
    expect(aliasInWhere).toBeDefined();
    expect((aliasInWhere?.tokenModifiers ?? 0) & ITALIC_MASK).toBe(ITALIC_MASK);
  });

  it('uses Oracle parsing for semantic roles in hierarchical queries', () => {
    const sql = 'SELECT e.employee_id FROM HR.EMPLOYEES e START WITH manager_id IS NULL CONNECT BY PRIOR employee_id = manager_id';
    const document = createDocument(sql);
    const oracleConnectionManager = createMockConnectionManager({
      getExecutionDatabaseKind: jest.fn().mockReturnValue('oracle'),
    });
    const oracleProvider = new NetezzaSemanticTokensProvider(
      undefined,
      oracleConnectionManager,
    );
    const tokens = tokensFor(oracleProvider, sql);

    expect(findToken(tokens, sql, document, 'HR')?.tokenType).toBe(SCHEMA_IDX);
    expect(findToken(tokens, sql, document, 'EMPLOYEES')?.tokenType).toBe(TABLE_IDX);
    expect(findToken(tokens, sql, document, 'e')?.tokenType).toBe(ALIAS_IDX);
  });

  it('colors Oracle MODEL dimensions and measures as columns', () => {
    const sql = 'SELECT id, val FROM orders MODEL DIMENSION BY (id) MEASURES (val) RULES (val[id = 1] = val[id = 1] + 5)';
    const document = createDocument(sql);
    const oracleConnectionManager = createMockConnectionManager({
      getExecutionDatabaseKind: jest.fn().mockReturnValue('oracle'),
    });
    const oracleProvider = new NetezzaSemanticTokensProvider(
      undefined,
      oracleConnectionManager,
    );
    const tokens = tokensFor(oracleProvider, sql);

    expect(findToken(tokens, sql, document, 'orders')?.tokenType).toBe(TABLE_IDX);
    // Occurrence 1 is the DIMENSION BY declaration, 2 is the cell predicate.
    expect(findToken(tokens, sql, document, 'id', 1)?.tokenType).toBe(COLUMN_IDX);
    expect(findToken(tokens, sql, document, 'id', 2)?.tokenType).toBe(COLUMN_IDX);
    // Occurrence 1 is the MEASURES declaration, 2 is the rule target.
    expect(findToken(tokens, sql, document, 'val', 1)?.tokenType).toBe(COLUMN_IDX);
    expect(findToken(tokens, sql, document, 'val', 2)?.tokenType).toBe(COLUMN_IDX);
  });

  it('colors Oracle MODEL function arguments and symbolic ORDER BY dimension', () => {
    const sql = 'SELECT id, val FROM orders MODEL DIMENSION BY (id) MEASURES (val) RULES (val[id IS ANY] ORDER BY id = ABS(val[id = 1]))';
    const document = createDocument(sql);
    const oracleConnectionManager = createMockConnectionManager({
      getExecutionDatabaseKind: jest.fn().mockReturnValue('oracle'),
    });
    const oracleProvider = new NetezzaSemanticTokensProvider(
      undefined,
      oracleConnectionManager,
    );
    const tokens = tokensFor(oracleProvider, sql);

    // Occurrence 3 is the symbolic ORDER BY dimension, 2 the IS ANY predicate.
    expect(findToken(tokens, sql, document, 'id', 3)?.tokenType).toBe(COLUMN_IDX);
    expect(findToken(tokens, sql, document, 'id', 2)?.tokenType).toBe(COLUMN_IDX);
    // Occurrence 3 is the measure inside ABS(...).
    expect(findToken(tokens, sql, document, 'val', 3)?.tokenType).toBe(COLUMN_IDX);
  });

  it('uses PostgreSQL parsing for semantic roles in schema-qualified queries', () => {
    const sql = 'SELECT e.employee_id FROM hr.employees e WHERE e.manager_id IS NULL';
    const document = createDocument(sql);
    const pgConnectionManager = createMockConnectionManager({
      getExecutionDatabaseKind: jest.fn().mockReturnValue('postgresql'),
    });
    const pgProvider = new NetezzaSemanticTokensProvider(
      undefined,
      pgConnectionManager,
    );
    const tokens = tokensFor(pgProvider, sql);

    expect(findToken(tokens, sql, document, 'hr')?.tokenType).toBe(SCHEMA_IDX);
    expect(findToken(tokens, sql, document, 'employees')?.tokenType).toBe(TABLE_IDX);
    // Occurrence 0 is the select-list qualifier; occurrence 1 is the alias definition.
    expect(findToken(tokens, sql, document, 'e', 1)?.tokenType).toBe(ALIAS_IDX);
    expect(findToken(tokens, sql, document, 'employee_id')?.tokenType).toBe(COLUMN_IDX);
  });

  it.each([
    ['mysql', 'SELECT e.employee_id FROM hr.employees e WHERE e.manager_id IS NULL'],
    ['mssql', 'SELECT e.employee_id FROM hr.employees e WHERE e.manager_id IS NULL'],
  ] as const)('uses %s parsing for semantic roles in schema-qualified queries', (kind, sql) => {
    const document = createDocument(sql);
    const connectionManager = createMockConnectionManager({
      getExecutionDatabaseKind: jest.fn().mockReturnValue(kind),
    });
    const dialectProvider = new NetezzaSemanticTokensProvider(
      undefined,
      connectionManager,
    );
    const tokens = tokensFor(dialectProvider, sql);

    expect(findToken(tokens, sql, document, 'hr')?.tokenType).toBe(SCHEMA_IDX);
    expect(findToken(tokens, sql, document, 'employees')?.tokenType).toBe(TABLE_IDX);
    // Occurrence 0 is the select-list qualifier; occurrence 1 is the alias definition.
    expect(findToken(tokens, sql, document, 'e', 1)?.tokenType).toBe(ALIAS_IDX);
    expect(findToken(tokens, sql, document, 'employee_id')?.tokenType).toBe(COLUMN_IDX);
  });

  it('uses Db2 parsing for isolation keywords and alias roles', () => {
    const sql =
      'SELECT e.DEPT_ID FROM JBL_LIVE.JBL_EMPLOYEES e WHERE e.DEPT_ID = 1 FETCH FIRST 5 ROWS ONLY WITH UR';
    const document = createDocument(sql);
    const db2ConnectionManager = createMockConnectionManager({
      getExecutionDatabaseKind: jest.fn().mockReturnValue('db2'),
    });
    const db2Provider = new NetezzaSemanticTokensProvider(
      undefined,
      db2ConnectionManager,
    );
    const tokens = tokensFor(db2Provider, sql);

    expect(findToken(tokens, sql, document, 'JBL_LIVE')?.tokenType).toBe(SCHEMA_IDX);
    expect(findToken(tokens, sql, document, 'JBL_EMPLOYEES')?.tokenType).toBe(TABLE_IDX);
    expect(findToken(tokens, sql, document, 'e')?.tokenType).toBe(ALIAS_IDX);
    expect(findToken(tokens, sql, document, 'WITH UR')?.tokenType).toBe(KEYWORD_IDX);
  });

  it('colors Oracle PL/SQL variables and parameters as local variables', () => {
    const sql = `CREATE OR REPLACE FUNCTION f(p IN NUMBER) RETURN NUMBER IS
      v_count NUMBER;
    BEGIN
      v_count := p;
      RETURN v_count;
    END f;`;
    const document = createDocument(sql);
    const oracleConnectionManager = createMockConnectionManager({
      getExecutionDatabaseKind: jest.fn().mockReturnValue('oracle'),
    });
    const oracleProvider = new NetezzaSemanticTokensProvider(
      undefined,
      oracleConnectionManager,
    );
    const tokens = tokensFor(oracleProvider, sql);

    expect(findToken(tokens, sql, document, 'p')?.tokenType).toBe(LOCAL_VARIABLE_IDX);
    expect(findToken(tokens, sql, document, 'v_count', 0)?.tokenType).toBe(LOCAL_VARIABLE_IDX);
    expect(findToken(tokens, sql, document, 'v_count', 1)?.tokenType).toBe(LOCAL_VARIABLE_IDX);
    expect(findToken(tokens, sql, document, 'v_count', 2)?.tokenType).toBe(LOCAL_VARIABLE_IDX);
  });

  it('colors qualified table references with database, schema, and table types', () => {
    const sql =
      'SELECT ALIAS_TABELI.ACCOUNTKEY FROM JUST_DATA.ADMIN.DIMACCOUNT ALIAS_TABELI';
    const document = createDocument(sql);

    const tokens = decodeSemanticTokens(
      requireSemanticTokens(provider.provideDocumentSemanticTokens(
        document,
        new vscode.CancellationTokenSource().token,
      )).data,
    );

    expect(findToken(tokens, sql, document, 'JUST_DATA')?.tokenType).toBe(DATABASE_IDX);
    expect(findToken(tokens, sql, document, 'ADMIN')?.tokenType).toBe(SCHEMA_IDX);
    expect(findToken(tokens, sql, document, 'DIMACCOUNT')?.tokenType).toBe(TABLE_IDX);
  });

  it('colors UPDATE and DELETE DML identifiers without metadata', () => {
    const updateSql = 'UPDATE t SET col = 1 WHERE t.id > 0';
    const updateDoc = createDocument(updateSql);
    const updateTokens = decodeSemanticTokens(
      requireSemanticTokens(provider.provideDocumentSemanticTokens(
        updateDoc,
        new vscode.CancellationTokenSource().token,
      )).data,
    );

    expect(findToken(updateTokens, updateSql, updateDoc, 't', 0)?.tokenType).toBe(ALIAS_IDX);
    expect(findToken(updateTokens, updateSql, updateDoc, 'col')?.tokenType).toBe(COLUMN_IDX);
    expect(findToken(updateTokens, updateSql, updateDoc, 'id')?.tokenType).toBe(COLUMN_IDX);

    const deleteSql = "DELETE FROM ADMIN.ORDERS o WHERE o.status = 'X'";
    const deleteDoc = createDocument(deleteSql);
    const deleteTokens = decodeSemanticTokens(
      requireSemanticTokens(provider.provideDocumentSemanticTokens(
        deleteDoc,
        new vscode.CancellationTokenSource().token,
      )).data,
    );

    expect(findToken(deleteTokens, deleteSql, deleteDoc, 'ADMIN')?.tokenType).toBe(SCHEMA_IDX);
    expect(findToken(deleteTokens, deleteSql, deleteDoc, 'ORDERS')?.tokenType).toBe(TABLE_IDX);
    expect(findToken(deleteTokens, deleteSql, deleteDoc, 'o')?.tokenType).toBe(ALIAS_IDX);
    expect(findToken(deleteTokens, deleteSql, deleteDoc, 'status')?.tokenType).toBe(COLUMN_IDX);
  });

  it('colors NZPLSQL local variables separately from SQL columns', () => {
    const sql = `CREATE PROCEDURE p(INT4)
RETURNS INT4
LANGUAGE NZPLSQL AS
BEGIN_PROC
DECLARE
  i ALIAS FOR $1;
  v INT4;
BEGIN
  v := i + 1;
  RETURN v;
END;
END_PROC;`;
    const document = createDocument(sql);
    const tokens = decodeSemanticTokens(
      requireSemanticTokens(provider.provideDocumentSemanticTokens(
        document,
        new vscode.CancellationTokenSource().token,
      )).data,
    );

    expect(findToken(tokens, sql, document, 'p')?.tokenType).toBe(TABLE_IDX);
    expect(findToken(tokens, sql, document, 'i')?.tokenType).toBe(LOCAL_VARIABLE_IDX);
    expect(findToken(tokens, sql, document, 'v', 0)?.tokenType).toBe(LOCAL_VARIABLE_IDX);
    expect(findToken(tokens, sql, document, 'v', 1)?.tokenType).toBe(LOCAL_VARIABLE_IDX);
  });

  it('fires onDidChangeSemanticTokens when refresh is called', () => {
    const listener = jest.fn();
    const disposable = provider.onDidChangeSemanticTokens(listener);
    provider.refresh();
    expect(listener).toHaveBeenCalledTimes(1);
    disposable.dispose();
  });

  it('colors INSERT target table and explicit column list', () => {
    const sql = 'INSERT INTO MYDB..TARGET (COL_A, COL_B) VALUES (1, 2)';
    const document = createDocument(sql);
    const tokens = tokensFor(provider, sql);

    expect(findToken(tokens, sql, document, 'MYDB')?.tokenType).toBe(DATABASE_IDX);
    expect(findToken(tokens, sql, document, 'TARGET')?.tokenType).toBe(TABLE_IDX);
    expect(findToken(tokens, sql, document, 'COL_A')?.tokenType).toBe(COLUMN_IDX);
    expect(findToken(tokens, sql, document, 'COL_B')?.tokenType).toBe(COLUMN_IDX);
  });

  it('colors UPDATE with explicit AS alias and keeps table name as table', () => {
    const sql = 'UPDATE ADMIN.ORDERS AS o SET o.status = 1';
    const document = createDocument(sql);
    const tokens = tokensFor(provider, sql);

    expect(findToken(tokens, sql, document, 'ADMIN')?.tokenType).toBe(SCHEMA_IDX);
    expect(findToken(tokens, sql, document, 'ORDERS')?.tokenType).toBe(TABLE_IDX);
    expect(findToken(tokens, sql, document, 'o', 0)?.tokenType).toBe(ALIAS_IDX);
    expect(findToken(tokens, sql, document, 'status')?.tokenType).toBe(COLUMN_IDX);
  });

  it('colors INNER JOIN tables, aliases, and ON clause columns', () => {
    const sql = 'SELECT T1.ID, T2.ID FROM T1 INNER JOIN T2 ON T1.ID = T2.ID';
    const document = createDocument(sql);
    const tokens = tokensFor(provider, sql);

    expect(findToken(tokens, sql, document, 'T1', 1)?.tokenType).toBe(TABLE_IDX);
    expect(findToken(tokens, sql, document, 'T2', 1)?.tokenType).toBe(TABLE_IDX);
    expect(findToken(tokens, sql, document, 'T1', 0)?.tokenType).toBe(ALIAS_IDX);
    expect(findToken(tokens, sql, document, 'ID', 0)?.tokenType).toBe(COLUMN_IDX);
  });

  it('colors Netezza builtins without overriding SQL identifier roles', () => {
    const sql = 'SELECT BTRIM(name), BYTEINT FROM t WHERE ROWID > 0';
    const document = createDocument(sql);
    const tokens = tokensFor(provider, sql);

    expect(findToken(tokens, sql, document, 'BTRIM')?.tokenType).toBe(FUNCTION_IDX);
    expect(findToken(tokens, sql, document, 'BYTEINT')?.tokenType).toBe(TYPE_IDX);
    const rowid = findToken(tokens, sql, document, 'ROWID');
    expect(rowid?.tokenType).toBe(VARIABLE_IDX);
    expect((rowid?.tokenModifiers ?? 0) & READONLY_MASK).toBe(READONLY_MASK);
    expect(findToken(tokens, sql, document, 'name')?.tokenType).toBe(COLUMN_IDX);
    expect(findToken(tokens, sql, document, 't')?.tokenType).toBe(TABLE_IDX);
  });

  it('queries metadata cache and execution database kind when connection is available', () => {
    const getColumns = jest.fn().mockReturnValue([{ ATTNAME: 'ACCOUNTKEY' }]);
    const metadataCache = createMockMetadataCache({ getColumns });
    const connectionManager = createMockConnectionManager();
    const wiredProvider = new NetezzaSemanticTokensProvider(
      metadataCache,
      connectionManager,
    );

    const sql =
      'SELECT ALIAS_TABELI.ACCOUNTKEY FROM JUST_DATA.ADMIN.DIMACCOUNT ALIAS_TABELI';
    tokensFor(wiredProvider, sql);

    expect(connectionManager.getExecutionDatabaseKind).toHaveBeenCalledWith(
      'file:///test.sql',
    );
    expect(connectionManager.getConnectionForExecution).toHaveBeenCalledWith(
      'file:///test.sql',
    );
    expect(getColumns).toHaveBeenCalled();
  });

  it('colors JOIN with DB..TABLE notation', () => {
    const sql = [
      'SELECT d.*',
      'FROM JUST_DATA.ADMIN.DIMDATE d',
      'JOIN JUST_DATA..DIMACCOUNT a ON a.id = d.id',
    ].join('\n');
    const document = createDocument(sql);

    const tokens = tokensFor(provider, sql);

    expect(findToken(tokens, sql, document, 'JUST_DATA', 1)?.tokenType).toBe(DATABASE_IDX);
    expect(findToken(tokens, sql, document, 'DIMACCOUNT')?.tokenType).toBe(TABLE_IDX);
    expect(findToken(tokens, sql, document, 'a', 0)?.tokenType).toBe(ALIAS_IDX);
  });

  it('colors JOIN DB..TABLE after nested block comments', () => {
    const sql = [
      '/* outer start',
      '   /* inner still comment */',
      'outer end */',
      '',
      'SELECT d.*',
      'FROM JUST_DATA.ADMIN.DIMDATE d',
      'JOIN JUST_DATA..DIMACCOUNT a ON a.id = d.id',
    ].join('\n');
    const document = createDocument(sql);
    const tokens = tokensFor(provider, sql);

    expect(findToken(tokens, sql, document, 'DIMACCOUNT')?.tokenType).toBe(TABLE_IDX);
    expect(findToken(tokens, sql, document, 'JUST_DATA', 1)?.tokenType).toBe(DATABASE_IDX);
  });

  it('colors DROP TABLE qualified names with database and table semantic types', () => {
    const sql = 'DROP TABLE MYDB..OLD_TABLE;';
    const document = createDocument(sql);
    const tokens = tokensFor(provider, sql);

    expect(findToken(tokens, sql, document, 'MYDB')?.tokenType).toBe(DATABASE_IDX);
    expect(findToken(tokens, sql, document, 'OLD_TABLE')?.tokenType).toBe(TABLE_IDX);
  });

  it.each([
    [
      'CREATE TABLE',
      'CREATE TABLE JUST_DATA.ADMIN.TEST2 AS (\nSELECT * FROM DIMDATE\n);',
      'TEST2',
    ],
    [
      'CREATE TEMP TABLE',
      'CREATE TEMP TABLE JUST_DATA.ADMIN.TEST_TMP AS (\nSELECT * FROM DIMDATE\n);',
      'TEST_TMP',
    ],
    [
      'CREATE GLOBAL TEMP TABLE',
      'CREATE GLOBAL TEMP TABLE JUST_DATA.ADMIN.TEST1 AS (\nSELECT * FROM DIMDATE\n) DISTRIBUTE ON RANDOM;',
      'TEST1',
    ],
  ])(
    'colors %s CTAS qualified names with database, schema, and table semantic types',
    (_label, sql, tableName) => {
      const document = createDocument(sql);
      const tokens = tokensFor(provider, sql);

      expect(findToken(tokens, sql, document, 'JUST_DATA')?.tokenType).toBe(
        DATABASE_IDX,
      );
      expect(findToken(tokens, sql, document, 'ADMIN')?.tokenType).toBe(
        SCHEMA_IDX,
      );
      expect(findToken(tokens, sql, document, tableName)?.tokenType).toBe(
        TABLE_IDX,
      );
    },
  );

  it.each([
    [
      'GROOM TABLE unqualified',
      'GROOM TABLE DIMACCOUNT2 VERSIONS;',
      { table: 'DIMACCOUNT2' },
    ],
    [
      'GROOM TABLE three-part',
      'GROOM TABLE JUST_DATA.ADMIN.DIMACCOUNT2 VERSIONS;',
      { database: 'JUST_DATA', schema: 'ADMIN', table: 'DIMACCOUNT2' },
    ],
    [
      'GROOM TABLE database double-dot',
      'GROOM TABLE JUST_DATA..DIMACCOUNT2 VERSIONS;',
      { database: 'JUST_DATA', table: 'DIMACCOUNT2' },
    ],
  ])(
    'colors %s qualified names with database, schema, and table semantic types',
    (_label, sql, names) => {
      const document = createDocument(sql);
      const tokens = tokensFor(provider, sql);

      for (const [kind, identifier] of Object.entries(names)) {
        const expectedType =
          kind === 'database'
            ? DATABASE_IDX
            : kind === 'schema'
              ? SCHEMA_IDX
              : TABLE_IDX;
        expect(findToken(tokens, sql, document, identifier)?.tokenType).toBe(
          expectedType,
        );
      }
    },
  );

  it('keeps CREATE TABLE database color when an NZPLSQL procedure follows', () => {
    const sql = `CREATE TABLE JUST_DATA.ADMIN.COLOR_CHECK_FACT (
  ID INT NOT NULL,
  ACCOUNTKEY INT8,
  STATUS NVARCHAR(20),
  CREATED_AT TIMESTAMPTZ
);

CREATE OR REPLACE PROCEDURE ADMIN.SP_COLOR_CHECK(IN INT, INT)
RETURNS INT
LANGUAGE NZPLSQL
EXECUTE AS OWNER
AS BEGIN_PROC
DECLARE
  v_sql VARCHAR(2000);
BEGIN
  v_sql := 'SELECT COUNT(*) FROM JUST_DATA.ADMIN.COLOR_CHECK_FACT';
  EXECUTE IMMEDIATE v_sql;
  RAISE NOTICE 'color check ran';
  RETURN 1;
EXCEPTION
  WHEN OTHERS THEN
    RAISE NOTICE 'color check failed';
    RETURN 0;
END;
END_PROC;`;
    const document = createDocument(sql);
    const tokens = tokensFor(provider, sql);

    expect(findToken(tokens, sql, document, 'JUST_DATA', 0)?.tokenType).toBe(DATABASE_IDX);
    expect(findToken(tokens, sql, document, 'ADMIN', 0)?.tokenType).toBe(SCHEMA_IDX);
    expect(findToken(tokens, sql, document, 'COLOR_CHECK_FACT', 0)?.tokenType).toBe(TABLE_IDX);
  });

  it('does not query metadata cache when no alias bindings are available', () => {
    const getColumnsAnySchema = jest.fn();
    const metadataCache = createMockMetadataCache({ getColumnsAnySchema });
    const connectionManager = createMockConnectionManager();
    const wiredProvider = new NetezzaSemanticTokensProvider(
      metadataCache,
      connectionManager,
    );

    tokensFor(wiredProvider, 'SELECT 1');

    expect(getColumnsAnySchema).not.toHaveBeenCalled();
  });

  it('does not emit semantic tokens inside line or block comments', () => {
    const sql = [
      '--SELECT * FROM JUST_DATA..DIMACCOUNT',
      "-- CALL JUST_DATA..SP_GET_ACCOUNT_DETAILS('12345')",
      '-- DISTRIBUTE ON RANDOM',
      '/* SELECT * FROM MYDB..T */',
      '/*',
      'SELECT 123 FROM JUST_DATA.ADMIN.DIMDATE D',
      'CALL PROCEDURE();',
      '*/',
      'SELECT t.id FROM src t',
    ].join('\n');
    const document = createDocument(sql);
    const tokens = tokensFor(provider, sql);
    const activeCodeOffset = sql.lastIndexOf('SELECT t.id');

    for (const identifier of [
      'SELECT',
      'FROM',
      'DIMACCOUNT',
      'CALL',
      'DISTRIBUTE',
      'MYDB',
    ]) {
      for (const offset of identifierOffsets(sql, identifier)) {
        if (offset >= activeCodeOffset) {
          continue;
        }
        expect(
          findTokenAtOffset(tokens, document, offset, identifier.length),
        ).toBeUndefined();
      }
    }
  });

  it('still colors identifiers when -- appears only inside a string or block comment', () => {
    const blockCommentSql = 'SELECT * FROM /*--*/ JUST_DATA..DIMACCOUNT';
    const blockCommentDoc = createDocument(blockCommentSql);
    const blockCommentTokens = tokensFor(provider, blockCommentSql);

    expect(
      findToken(blockCommentTokens, blockCommentSql, blockCommentDoc, 'JUST_DATA')?.tokenType,
    ).toBe(DATABASE_IDX);
    expect(
      findToken(blockCommentTokens, blockCommentSql, blockCommentDoc, 'DIMACCOUNT')?.tokenType,
    ).toBe(TABLE_IDX);

    const stringSql = "SELECT '--', * FROM JUST_DATA..DIMACCOUNT";
    const stringDoc = createDocument(stringSql);
    const stringTokens = tokensFor(provider, stringSql);

    expect(findToken(stringTokens, stringSql, stringDoc, 'JUST_DATA')?.tokenType).toBe(
      DATABASE_IDX,
    );
    expect(findToken(stringTokens, stringSql, stringDoc, 'DIMACCOUNT')?.tokenType).toBe(
      TABLE_IDX,
    );
  });

  it('tokenizes large scripts without document.positionAt and within a latency budget', () => {
    const statement =
      'SELECT a.col1, a.col2, SUM(a.amt) FROM mydb.admin.fact_sales a WHERE a.col1 > 0 GROUP BY 1, 2;\n';
    const sql = statement.repeat(Math.ceil(200_000 / statement.length));
    expect(sql.length).toBeGreaterThan(LARGE_SCRIPT_CHAR_THRESHOLD);

    const localProvider = new NetezzaSemanticTokensProvider();
    const document = createDocument(sql, 7);
    const positionAtSpy = jest.spyOn(document, 'positionAt');
    const token = new vscode.CancellationTokenSource().token;

    const started = performance.now();
    const result = requireSemanticTokens(
      localProvider.provideDocumentSemanticTokens(document, token),
    );
    const elapsedMs = performance.now() - started;

    expect(positionAtSpy).not.toHaveBeenCalled();
    expect(result.data.length).toBeGreaterThan(0);
    // Lex-only path on large scripts should stay responsive on EH.
    // Istanbul instrumentation changes this synchronous hot path substantially;
    // the CI unit job runs the same assertion separately without coverage.
    const coverageInstrumented = Object.prototype.hasOwnProperty.call(globalThis, '__coverage__');
    if (!coverageInstrumented) expect(elapsedMs).toBeLessThan(150);
  });

  it('returns sync lex-only tokens immediately when debounce is active', () => {
    const sql = [
      'WITH cte_a AS (SELECT 1 AS x)',
      'SELECT cte_a.x FROM cte_a',
    ].join('\n');
    const localProvider = new NetezzaSemanticTokensProvider(
      undefined,
      undefined,
      undefined,
      40,
    );
    const document = createDocument(sql + '\n', 2);
    const result = localProvider.provideDocumentSemanticTokens(
      document,
      new vscode.CancellationTokenSource().token,
    );

    expect(result).not.toBeInstanceOf(Promise);
    const raw = requireSemanticTokens(result);
    expect(raw.data.length).toBeGreaterThan(0);
    const tokens = decodeSemanticTokens(raw.data);
    // Keywords are available immediately with correct positions after Enter.
    expect(findToken(tokens, sql + '\n', document, 'SELECT', 1)?.tokenType).toBe(KEYWORD_IDX);
  });

  it('upgrades to full CTE/alias roles after debounce and onDidChangeSemanticTokens', async () => {
    const sql = [
      'WITH cte_a AS (SELECT 1 AS x)',
      'SELECT cte_a.x FROM cte_a',
    ].join('\n');
    const localProvider = new NetezzaSemanticTokensProvider(
      undefined,
      undefined,
      undefined,
      40,
    );
    const cancellation = new vscode.CancellationTokenSource().token;
    const document = createDocument(sql, 1);

    const upgraded = new Promise<void>((resolve) => {
      const sub = localProvider.onDidChangeSemanticTokens(() => {
        sub.dispose();
        resolve();
      });
    });

    const lexRaw = requireSemanticTokens(
      localProvider.provideDocumentSemanticTokens(document, cancellation),
    );
    expect(lexRaw.data.length).toBeGreaterThan(0);

    await upgraded;

    const fullRaw = requireSemanticTokens(
      localProvider.provideDocumentSemanticTokens(document, cancellation),
    );
    const fullTokens = decodeSemanticTokens(fullRaw.data);
    // After upgrade, CTE name at definition is role-colored (table token type).
    const cteDef = findToken(fullTokens, sql, document, 'cte_a', 0);
    expect(cteDef?.tokenType).toBe(TABLE_IDX);
  });

  it('superseding an upgrade keeps returning fresh sync lex tokens', () => {
    const sqlV1 = 'SELECT cte_a.x FROM (SELECT 1 AS x) cte_a';
    const sqlV2 = 'SELECT cte_a.x FROM (SELECT 1 AS x) cte_a\n';
    const sqlV3 = 'SELECT cte_a.x FROM (SELECT 1 AS x) cte_a\n ';
    const localProvider = new NetezzaSemanticTokensProvider(
      undefined,
      undefined,
      undefined,
      80,
    );
    const cancellation = new vscode.CancellationTokenSource().token;

    const first = requireSemanticTokens(
      localProvider.provideDocumentSemanticTokens(createDocument(sqlV1, 1), cancellation),
    );
    expect(first.data.length).toBeGreaterThan(0);

    const second = requireSemanticTokens(
      localProvider.provideDocumentSemanticTokens(createDocument(sqlV2, 2), cancellation),
    );
    const third = requireSemanticTokens(
      localProvider.provideDocumentSemanticTokens(createDocument(sqlV3, 3), cancellation),
    );

    // Each edit returns current-document lex tokens synchronously (correct lines),
    // not a deferred Promise of stale coordinates.
    expect(second.data.length).toBeGreaterThan(0);
    expect(third.data.length).toBeGreaterThan(0);
    const thirdDoc = createDocument(sqlV3, 3);
    expect(
      findToken(decodeSemanticTokens(third.data), sqlV3, thirdDoc, 'SELECT')?.tokenType,
    ).toBe(KEYWORD_IDX);
  });

  it('lex-only pass reuses prior alias names so TN does not flash as plain identifier', async () => {
    const sqlBase = [
      'SELECT tn.ACCOUNTDESCRIPTION',
      'FROM JUST_DATA..DIMACCOUNT tn',
      'WHERE tn.ACCOUNTTYPE IS NOT NULL',
    ].join('\n');
    const sqlTyped = `${sqlBase}\nAND tn`;
    const localProvider = new NetezzaSemanticTokensProvider(
      undefined,
      undefined,
      undefined,
      40,
    );
    const cancellation = new vscode.CancellationTokenSource().token;

    const upgraded = new Promise<void>((resolve) => {
      const sub = localProvider.onDidChangeSemanticTokens(() => {
        sub.dispose();
        resolve();
      });
    });

    requireSemanticTokens(
      localProvider.provideDocumentSemanticTokens(createDocument(sqlBase, 1), cancellation),
    );
    await upgraded;

    // Next keystroke: sync lex-only should still color known alias TN/tn.
    const lexRaw = requireSemanticTokens(
      localProvider.provideDocumentSemanticTokens(createDocument(sqlTyped, 2), cancellation),
    );
    const lexTokens = decodeSemanticTokens(lexRaw.data);
    const typedDoc = createDocument(sqlTyped, 2);
    const lastTn = findToken(lexTokens, sqlTyped, typedDoc, 'tn', 2);
    expect(lastTn?.tokenType).toBe(ALIAS_IDX);
    expect((lastTn?.tokenModifiers ?? 0) & ITALIC_MASK).toBe(ITALIC_MASK);
  });

  it('lex-only colors SQL keywords without a parse and keeps line positions after Enter', () => {
    const sql = 'SELECT 1\nAND x IS NOT NULL';
    const localProvider = new NetezzaSemanticTokensProvider(
      undefined,
      undefined,
      undefined,
      40,
    );
    const document = createDocument(sql, 3);
    const positionAtSpy = jest.spyOn(document, 'positionAt');
    const parseSpy = jest.spyOn(parsingRuntime, 'parseSqlStatements');

    try {
      const started = performance.now();
      const raw = requireSemanticTokens(
        localProvider.provideDocumentSemanticTokens(
          document,
          new vscode.CancellationTokenSource().token,
        ),
      );
      const elapsedMs = performance.now() - started;
      const tokens = decodeSemanticTokens(raw.data);

      expect(positionAtSpy).not.toHaveBeenCalled();
      expect(parseSpy).not.toHaveBeenCalled();
      expect(elapsedMs).toBeLessThan(50);
      expect(findToken(tokens, sql, document, 'SELECT')?.tokenType).toBe(KEYWORD_IDX);
      expect(findToken(tokens, sql, document, 'AND')?.tokenType).toBe(KEYWORD_IDX);
      expect(findToken(tokens, sql, document, 'AND')?.line).toBe(1);
      expect(findToken(tokens, sql, document, 'IS')?.tokenType).toBe(KEYWORD_IDX);
      expect(findToken(tokens, sql, document, 'NULL')?.tokenType).toBe(KEYWORD_IDX);
    } finally {
      parseSpy.mockRestore();
    }
  });

  it('mid-size progressive lex stays under budget and skips parse on the sync pass', () => {
    const statement = 'SELECT a.col FROM t a WHERE a.col IS NOT NULL;\n';
    // >1500 lines, still under the 150k char large-script lex-only threshold.
    const sql = statement.repeat(2000);
    expect(sql.length).toBeLessThan(LARGE_SCRIPT_CHAR_THRESHOLD);
    expect(sql.split('\n').length).toBeGreaterThan(1500);

    const localProvider = new NetezzaSemanticTokensProvider(
      undefined,
      undefined,
      undefined,
      800,
    );
    const document = createDocument(sql, 9);
    const positionAtSpy = jest.spyOn(document, 'positionAt');
    const parseSpy = jest.spyOn(parsingRuntime, 'parseSqlStatements');

    try {
      const started = performance.now();
      const raw = requireSemanticTokens(
        localProvider.provideDocumentSemanticTokens(
          document,
          new vscode.CancellationTokenSource().token,
        ),
      );
      const elapsedMs = performance.now() - started;

      expect(raw.data.length).toBeGreaterThan(0);
      expect(positionAtSpy).not.toHaveBeenCalled();
      expect(parseSpy).not.toHaveBeenCalled();
      // Istanbul instrumentation changes this synchronous hot path
      // substantially; the non-instrumented test above keeps the strict
      // responsiveness budget for normal Extension Host execution.
      const coverageInstrumented = Object.prototype.hasOwnProperty.call(globalThis, '__coverage__');
      if (!coverageInstrumented) expect(elapsedMs).toBeLessThan(200);
    } finally {
      parseSpy.mockRestore();
      localProvider.dispose();
    }
  });
});
