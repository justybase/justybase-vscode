import { describe, expect, it } from '@jest/globals';
import { getDatabaseSqlAuthoring } from '../core/sqlAuthoringRegistry';

describe('MySQL SQL authoring', () => {
  it('exposes MySQL types, built-ins, signatures and static assets', () => {
    const authoring = getDatabaseSqlAuthoring('mysql');

    expect(authoring.validation.databaseKind).toBe('mysql');
    expect(authoring.validation.syntaxValidationMode).toBe('strict');
    expect(authoring.validation.getTypeSpec('VARCHAR')?.warnIfNoLength).toBe(true);
    expect(authoring.validation.builtinFunctions.has('GROUP_CONCAT')).toBe(true);
    expect(authoring.validation.builtinFunctions.has('JSON_EXTRACT')).toBe(true);
    expect(authoring.qualityRules.map((rule) => rule.id)).toEqual(['MYQ001', 'MYQ002', 'MYQ003', 'MYQ004']);
    expect(authoring.parsing?.parserModulePath).toBe('src/dialects/mysql/sql/parser.ts');
    expect(authoring.parsing?.lexerModulePath).toBe('src/dialects/mysql/sql/lexer.ts');
    expect(authoring.staticAssets?.snippetsPath).toBe('dialects/mysql/snippets/mysql.code-snippets');
    expect(authoring.staticAssets?.grammarPath).toBe('dialects/mysql/syntaxes/mysql.tmLanguage.json');
    expect(authoring.staticAssets?.grammarScopeName).toBe('mysql.injection');
  });

  it('runs MySQL safety rules including backtick-quoted targets', () => {
    const rules = getDatabaseSqlAuthoring('mysql').qualityRules;
    const issues = rules.flatMap((rule) =>
      rule.check('DELETE FROM `orders`; UPDATE orders SET status = 1; SELECT * FROM orders;'),
    );

    expect(issues.map((issue) => issue.ruleId)).toEqual(['MYQ001', 'MYQ002', 'MYQ003']);
    expect(rules.flatMap((rule) => rule.check('DELETE FROM orders WHERE id = 1;'))).toEqual([]);
  });

  it('flags comparisons with NULL but accepts IS NULL', () => {
    const rules = getDatabaseSqlAuthoring('mysql').qualityRules;
    const myq004 = (sql: string) =>
      rules.flatMap((rule) => rule.check(sql)).filter((issue) => issue.ruleId === 'MYQ004');

    expect(myq004('SELECT id FROM t WHERE x = NULL')).toHaveLength(1);
    expect(myq004('SELECT id FROM t WHERE x IS NULL')).toHaveLength(0);
    expect(myq004("SELECT id FROM t WHERE note = 'x = NULL'")).toHaveLength(0);
  });
});
