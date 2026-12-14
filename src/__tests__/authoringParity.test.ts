import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from '@jest/globals';
import { SUPPORTED_DATABASE_KINDS } from '../contracts/database';
import { getDatabaseSqlAuthoring } from '../core/sqlAuthoringRegistry';

/**
 * TQ09 authoring parity across dialects: every dialect that ships a parser
 * declares parsing paths, every declared static asset exists on disk, and
 * quality-rule sets are present where the dialect has a safety-rule module.
 * Snowflake/Vertica have no parser yet (parsing intentionally absent).
 */
describe('dialect authoring parity', () => {
  const repoRoot = join(__dirname, '..', '..');

  it.each([...SUPPORTED_DATABASE_KINDS])('%s declares existing static assets', (kind) => {
    const authoring = getDatabaseSqlAuthoring(kind);
    const assets = authoring.staticAssets;
    if (!assets) {
      return;
    }
    if (assets.snippetsPath) {
      expect(existsSync(join(repoRoot, assets.snippetsPath))).toBe(true);
    }
    if (assets.grammarPath) {
      expect(existsSync(join(repoRoot, assets.grammarPath))).toBe(true);
    }
    if (assets.snippetsPath || assets.grammarPath) {
      expect(assets.grammarScopeName).toBeTruthy();
    }
  });

  it.each([...SUPPORTED_DATABASE_KINDS])('%s quality rules are registered without foreign prefixes', (kind) => {
    const authoring = getDatabaseSqlAuthoring(kind);
    const ids = authoring.qualityRules.map((rule) => rule.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      expect(id).toMatch(/^[A-Z]+\d+$/);
    }
  });

  it('dialects with parsers declare parsing paths', () => {
    for (const kind of ['netezza', 'postgresql', 'oracle', 'db2', 'mssql', 'mysql', 'clickhouse', 'sqlite', 'duckdb'] as const) {
      const authoring = getDatabaseSqlAuthoring(kind);
      expect(authoring.parsing?.lexerModulePath).toBeTruthy();
      expect(authoring.parsing?.parserModulePath).toBeTruthy();
      if (authoring.parsing?.lexerModulePath) {
        expect(existsSync(join(repoRoot, authoring.parsing.lexerModulePath))).toBe(true);
      }
      if (authoring.parsing?.parserModulePath) {
        expect(existsSync(join(repoRoot, authoring.parsing.parserModulePath))).toBe(true);
      }
    }
  });
});
