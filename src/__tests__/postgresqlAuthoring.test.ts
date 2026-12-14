import { describe, expect, it } from '@jest/globals';
import { getDatabaseSqlAuthoring } from '../core/sqlAuthoringRegistry';

describe('PostgreSQL SQL authoring', () => {
  it('exposes PostgreSQL types, built-ins, signatures and static assets', () => {
    const authoring = getDatabaseSqlAuthoring('postgresql');

    expect(authoring.validation.databaseKind).toBe('postgresql');
    expect(authoring.validation.syntaxValidationMode).toBe('strict');
    expect(authoring.validation.getTypeSpec('TIMESTAMP WITH TIME ZONE')?.canonical).toBe('TIMESTAMP WITH TIME ZONE');
    expect(authoring.validation.getTypeSpec('VARCHAR')?.paramsMin).toBe(0);
    expect(authoring.validation.builtinFunctions.has('JSONB_AGG')).toBe(true);
    expect(authoring.validation.builtinFunctions.has('GEN_RANDOM_UUID')).toBe(true);
    expect(authoring.validation.builtinFunctions.has('UNNEST')).toBe(true);
    expect(authoring.signatures.get('JSONB_SET')?.[0].parameters).toEqual([
      'target',
      'path',
      'new_value',
      'create_missing?',
    ]);
    expect(authoring.signatures.get('REGEXP_REPLACE')?.[0].parameters).toContain('flags?');
    expect(authoring.qualityRules.map((rule) => rule.id)).toEqual(['PGQ001', 'PGQ002', 'PGQ003', 'PGQ004']);
    expect(authoring.parsing?.parserModulePath).toBe('src/dialects/postgresql/sql/parser.ts');
    expect(authoring.parsing?.lexerModulePath).toBe('src/dialects/postgresql/sql/lexer.ts');
    expect(authoring.staticAssets?.snippetsPath).toBe(
      'dialects/postgresql/snippets/postgresql.code-snippets',
    );
    expect(authoring.staticAssets?.grammarPath).toBe(
      'dialects/postgresql/syntaxes/postgresql.tmLanguage.json',
    );
    expect(authoring.staticAssets?.grammarScopeName).toBe('postgresql.injection');
  });

  it('does not register Netezza- or Oracle-only quality rules', () => {
    const authoring = getDatabaseSqlAuthoring('postgresql');

    expect(authoring.qualityRules.some((rule) => rule.id.startsWith('NZ'))).toBe(false);
    expect(authoring.qualityRules.some((rule) => rule.id.startsWith('ORA'))).toBe(false);
  });

  it('runs PostgreSQL safety rules for destructive DML and SELECT *', () => {
    const rules = getDatabaseSqlAuthoring('postgresql').qualityRules;
    const issues = rules.flatMap((rule) =>
      rule.check('DELETE FROM public.orders; UPDATE public.orders SET status = 1; SELECT * FROM public.orders;'),
    );

    expect(issues.map((issue) => issue.ruleId)).toEqual(['PGQ001', 'PGQ002', 'PGQ003']);
  });

  it('accepts DELETE/UPDATE with WHERE and quoted schema-qualified targets', () => {
    const rules = getDatabaseSqlAuthoring('postgresql').qualityRules;

    expect(rules.flatMap((rule) => rule.check('DELETE FROM public.orders WHERE id = 1;'))).toEqual([]);
    expect(
      rules.flatMap((rule) => rule.check('UPDATE "MySchema"."MyTable" SET x = 1 WHERE id = 2;')),
    ).toEqual([]);
  });

  it('flags comparisons with NULL but accepts IS NULL / IS NOT NULL', () => {
    const rules = getDatabaseSqlAuthoring('postgresql').qualityRules;
    const pgq004 = (sql: string) =>
      rules.flatMap((rule) => rule.check(sql)).filter((issue) => issue.ruleId === 'PGQ004');

    expect(pgq004('SELECT id FROM t WHERE x = NULL')).toHaveLength(1);
    expect(pgq004('SELECT id FROM t WHERE x <> NULL')).toHaveLength(1);
    expect(pgq004('SELECT id FROM t WHERE NULL = x')).toHaveLength(1);
    expect(pgq004('SELECT id FROM t WHERE x IS NULL')).toHaveLength(0);
    expect(pgq004('SELECT id FROM t WHERE x IS NOT NULL')).toHaveLength(0);
    expect(pgq004("SELECT id FROM t WHERE note = 'x = NULL'")).toHaveLength(0);
    expect(pgq004('SELECT id FROM t WHERE x = NULLIF(y, 1)')).toHaveLength(0);
  });

  it('does not treat semicolons inside dollar-quoted bodies as statement terminators', () => {
    const rules = getDatabaseSqlAuthoring('postgresql').qualityRules;
    const pgq003 = (sql: string) =>
      rules.flatMap((rule) => rule.check(sql)).filter((issue) => issue.ruleId === 'PGQ003');

    expect(pgq003("UPDATE t SET note = $$a;b$$ WHERE id = 1;")).toHaveLength(0);
    expect(pgq003("UPDATE t SET note = $body$a; UPDATE u SET x = 1$body$ WHERE id = 1;")).toHaveLength(0);
    expect(pgq003("UPDATE t SET note = $$a;b$$;")).toHaveLength(1);
  });
});
