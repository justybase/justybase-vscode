import { jest } from '@jest/globals';
import { describe, expect, it } from '@jest/globals';

jest.unmock('chevrotain');

import { getDatabaseSqlAuthoring } from '../core/sqlAuthoringRegistry';
import { resolveSqlParsingRuntime } from '../sqlParser/parsingRuntime';
import { SqlQualityEngine } from '../providers/sqlQualityEngine';
import { SqlValidator } from '../sqlParser/validator';

describe('MSSQL SQL authoring', () => {
  it('exposes MSSQL types, built-ins, signatures, rules and static assets', () => {
    const authoring = getDatabaseSqlAuthoring('mssql');

    expect(authoring.validation.databaseKind).toBe('mssql');
    expect(authoring.validation.syntaxValidationMode).toBe('strict');
    expect(authoring.validation.getTypeSpec('INT')?.canonical).toBe('INT');
    expect(authoring.validation.getTypeSpec('varchar')?.warnIfNoLength).toBe(true);
    expect(authoring.validation.getTypeSpec('DATETIME2')?.canonical).toBe('DATETIME2');
    expect(authoring.validation.getTypeSpec('UNIQUEIDENTIFIER')?.canonical).toBe('UNIQUEIDENTIFIER');
    expect(authoring.validation.builtinFunctions.has('ISNULL')).toBe(true);
    expect(authoring.validation.builtinFunctions.has('CONVERT')).toBe(true);
    expect(authoring.validation.builtinFunctions.has('GETDATE')).toBe(true);
    expect(authoring.validation.builtinFunctions.has('STRING_AGG')).toBe(true);
    expect(authoring.signatures.get('ISNULL')?.[0].parameters).toEqual([
      'check_expression',
      'replacement_value',
    ]);
    expect(authoring.signatures.get('COUNT')?.[0].parameters).toEqual(['expression']);
    expect(authoring.signatures.get('GETDATE')?.[0].parameters).toEqual([]);
    expect(authoring.signatures.get('STRING_AGG')?.[0].parameters).toEqual([
      'expression',
      'separator',
    ]);
    expect(authoring.qualityRules.map((rule) => rule.id)).toEqual([
      'MSS001',
      'MSS002',
      'MSS003',
      'MSS004',
      'MSS005',
      'MSS006',
      'MSS007',
      'MSS008',
    ]);
    expect(authoring.parsing?.lexerModulePath).toBe('src/dialects/mssql/sql/lexer.ts');
    expect(authoring.parsing?.parserModulePath).toBe('src/dialects/mssql/sql/parser.ts');
    expect(authoring.staticAssets?.snippetsPath).toBe('dialects/mssql/snippets/mssql.code-snippets');
    expect(authoring.staticAssets?.grammarPath).toBe('dialects/mssql/syntaxes/mssql.tmLanguage.json');
    expect(authoring.staticAssets?.grammarScopeName).toBe('mssql.injection');
  });

  it('registers the dedicated MSSQL parsing runtime', () => {
    const runtime = resolveSqlParsingRuntime({
      authoring: getDatabaseSqlAuthoring('mssql'),
      databaseKind: 'mssql',
    });
    expect(runtime.id).toBe('mssql');
  });

  it('does not register Netezza-only NZ/NZP quality rules', () => {
    const authoring = getDatabaseSqlAuthoring('mssql');
    expect(authoring.qualityRules.some((rule) => rule.id.startsWith('NZ'))).toBe(false);
  });

  it('runs MSS001 (SELECT *) and ignores explicit projections', () => {
    const rules = getDatabaseSqlAuthoring('mssql').qualityRules;
    const mss001 = (sql: string) =>
      rules.flatMap((rule) => rule.check(sql)).filter((issue) => issue.ruleId === 'MSS001');

    expect(mss001('SELECT * FROM dbo.T')).toHaveLength(1);
    expect(mss001('SELECT TOP 10 * FROM dbo.T ORDER BY Id')).toHaveLength(1);
    expect(mss001('SELECT TOP (10) * FROM dbo.T ORDER BY Id')).toHaveLength(1);
    expect(mss001('SELECT Id, Total FROM dbo.T')).toHaveLength(0);
    expect(mss001("SELECT '*' AS star_text FROM dbo.T")).toHaveLength(0);
  });

  it('runs MSS002/MSS003 for DELETE and UPDATE without WHERE', () => {
    const rules = getDatabaseSqlAuthoring('mssql').qualityRules;
    const ids = (sql: string) => rules.flatMap((rule) => rule.check(sql)).map((issue) => issue.ruleId);

    expect(ids('DELETE FROM dbo.T')).toContain('MSS002');
    expect(ids('DELETE FROM [dbo].[Orders]')).toContain('MSS002');
    expect(ids('DELETE FROM #temp_table')).toContain('MSS002');
    expect(ids('DELETE FROM ##global_temp')).toContain('MSS002');
    expect(ids('DELETE FROM dbo.T WHERE Id = 1')).not.toContain('MSS002');

    expect(ids('UPDATE dbo.T SET Status = 1')).toContain('MSS003');
    expect(ids('UPDATE [dbo].[Orders] SET [Status] = 1')).toContain('MSS003');
    expect(ids('UPDATE ##global_temp SET Id = 1')).toContain('MSS003');
    expect(ids('UPDATE dbo.T SET Status = 1 WHERE Id = 2')).not.toContain('MSS003');
    expect(ids("UPDATE dbo.T SET Note = 'delete from x' WHERE Id = 2")).not.toContain('MSS002');
  });

  it('runs MSS004/MSS005 for Netezza-only GROOM and DISTRIBUTE ON', () => {
    const rules = getDatabaseSqlAuthoring('mssql').qualityRules;
    const ids = (sql: string) => rules.flatMap((rule) => rule.check(sql)).map((issue) => issue.ruleId);

    expect(ids('GROOM TABLE dbo.T')).toContain('MSS004');
    expect(ids('CREATE TABLE dbo.T (Id INT) DISTRIBUTE ON (Id)')).toContain('MSS005');
    expect(ids('CREATE TABLE dbo.T (Id INT) DISTRIBUTE BY HASH (Id)')).not.toContain('MSS005');
    expect(ids("SELECT 'GROOM' AS word FROM dbo.T")).not.toContain('MSS004');
  });

  it('runs MSS006 for TOP and OFFSET/FETCH without ORDER BY', () => {
    const rules = getDatabaseSqlAuthoring('mssql').qualityRules;
    const mss006 = (sql: string) =>
      rules.flatMap((rule) => rule.check(sql)).filter((issue) => issue.ruleId === 'MSS006');

    expect(mss006('SELECT TOP 10 Id FROM dbo.T')).toHaveLength(1);
    expect(mss006('SELECT TOP (10) Id FROM dbo.T')).toHaveLength(1);
    expect(mss006('SELECT Id FROM dbo.T ORDER BY Id OFFSET 20 ROWS')).toHaveLength(0);
    expect(
      mss006('SELECT Id FROM dbo.T OFFSET 20 ROWS FETCH NEXT 10 ROWS ONLY'),
    ).toHaveLength(1);
    expect(
      mss006('SELECT TOP 10 Id FROM dbo.T ORDER BY Id'),
    ).toHaveLength(0);
    expect(
      mss006('SELECT Id FROM dbo.T ORDER BY Id OFFSET 20 ROWS FETCH NEXT 10 ROWS ONLY'),
    ).toHaveLength(0);
    expect(
      mss006('SELECT TOP 5 Id FROM dbo.T; SELECT TOP 5 Id FROM dbo.U ORDER BY Id;'),
    ).toHaveLength(1);
  });

  it('runs MSS007/MSS008 for Netezza LIMIT and DB..TABLE notation', () => {
    const rules = getDatabaseSqlAuthoring('mssql').qualityRules;
    const ids = (sql: string) => rules.flatMap((rule) => rule.check(sql)).map((issue) => issue.ruleId);

    expect(ids('SELECT * FROM dbo.T LIMIT 5')).toContain('MSS007');
    expect(ids("SELECT 'LIMIT 5' AS note FROM dbo.T")).not.toContain('MSS007');
    expect(ids('SELECT * FROM DB..TABLE')).toContain('MSS008');
    expect(ids('SELECT * FROM dbo.T')).not.toContain('MSS008');
  });

  it('wires MSSQL rules and strict validation through SqlQualityEngine', () => {
    const authoring = getDatabaseSqlAuthoring('mssql');
    const engine = new SqlQualityEngine(
      new SqlValidator(undefined, authoring.validation),
      authoring.qualityRules,
    );

    const result = engine.analyze('SELECT * FROM dbo.T; GROOM TABLE dbo.T');
    expect(result.issues.map((issue) => issue.ruleId)).toEqual(
      expect.arrayContaining(['MSS001', 'MSS004']),
    );

    const unsupported = engine.analyze('SELECT Id FROM dbo.T LIMIT 5');
    expect(unsupported.parserResult.errors.length).toBeGreaterThan(0);
    expect(unsupported.issues.map((issue) => issue.ruleId)).toContain('MSS007');
  });
});
