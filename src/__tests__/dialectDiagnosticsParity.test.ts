import { jest } from '@jest/globals';
import { describe, expect, it } from '@jest/globals';

jest.unmock('chevrotain');
import { getDatabaseSqlAuthoring } from '../core/sqlAuthoringRegistry';
import { createMockSchemaProvider } from '../sqlParser/schemaProvider';
import { SqlValidator } from '../sqlParser/validator';

/**
 * TQ09 diagnostics parity: strict validation (type-aware comparison
 * warnings SQL025/SQL026 and unknown-function errors) behaves the same
 * across dialects when column types are known, via both schema-provider
 * paths (extension host + LSP share the classification in sql-core).
 */
describe('dialect diagnostics parity', () => {
  it.each([
    {
      kind: 'db2' as const,
      database: 'TESTDB',
      tableSql: 'DB2INST1.EMPLOYEES',
      schema: 'DB2INST1',
      table: 'EMPLOYEES',
    },
    {
      kind: 'mysql' as const,
      database: 'appdb',
      tableSql: 'appdb.orders',
      schema: undefined,
      table: 'orders',
    },
    {
      kind: 'mssql' as const,
      database: 'AppDb',
      tableSql: 'dbo.Orders',
      schema: 'dbo',
      table: 'Orders',
    },
    {
      kind: 'postgresql' as const,
      database: 'APPDB',
      tableSql: 'public.orders',
      schema: 'public',
      table: 'orders',
    },
  ])('$kind warns on implicit type conversions (SQL025/SQL026)', ({ kind, database, tableSql, schema, table }) => {
    const provider = createMockSchemaProvider([
      {
        database,
        schema,
        name: table,
        columns: [
          { name: 'EMP_ID', dataType: 'DECIMAL(10,2)' },
          { name: 'LAST_NAME', dataType: 'VARCHAR(40)' },
        ],
      },
    ]);
    const validator = new SqlValidator(provider, getDatabaseSqlAuthoring(kind).validation);

    const numericVsString = validator.validate(
      `SELECT * FROM ${tableSql} e WHERE e.EMP_ID = 'A'`,
    );
    expect(numericVsString.warnings.map((warning) => warning.code)).toContain('SQL025');

    const textVsNumericOrdered = validator.validate(
      `SELECT * FROM ${tableSql} e WHERE e.LAST_NAME > 5`,
    );
    expect(textVsNumericOrdered.warnings.map((warning) => warning.code)).toContain('SQL026');

    const cleanComparison = validator.validate(
      `SELECT * FROM ${tableSql} e WHERE e.EMP_ID = 5 AND e.LAST_NAME = 'King'`,
    );
    expect(cleanComparison.warnings.map((warning) => warning.code)).not.toContain('SQL025');
    expect(cleanComparison.warnings.map((warning) => warning.code)).not.toContain('SQL026');
  });

  it.each(['db2', 'mysql', 'mssql'] as const)(
    '%s reports unknown functions in strict mode',
    (kind) => {
      const validator = new SqlValidator(undefined, getDatabaseSqlAuthoring(kind).validation);
      const result = validator.validate('SELECT nosuchfnzz(1)');
      expect(result.errors.map((error) => error.code)).toContain('SQL011');
    },
  );

  // PostgreSQL intentionally skips the unknown-function check (huge
  // built-in/extension catalog would false-positive); see sqlVisitorCore.
  it('postgresql does not report unknown functions (documented exclusion)', () => {
    const validator = new SqlValidator(undefined, getDatabaseSqlAuthoring('postgresql').validation);
    const result = validator.validate('SELECT nosuchfnzz(1)');
    expect(result.errors.map((error) => error.code)).not.toContain('SQL011');
  });
});
