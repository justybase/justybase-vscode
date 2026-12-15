import { jest } from '@jest/globals';
import { describe, expect, it } from '@jest/globals';

jest.unmock('chevrotain');

import type { DatabaseKind } from '../contracts/database';
import { getDatabaseSqlAuthoring } from '../core/sqlAuthoringRegistry';
import { formatSql } from '../services/sqlFormatting';
import { parseSqlStatements } from '../sqlParser/parsingRuntime';

/**
 * TQ09 authoring matrix for the promoted dialects: signature metadata is
 * structurally valid and exposes the dialect overlays, while formatting is
 * idempotent and preserves parse validity. Snowflake/Vertica/ClickHouse are
 * intentionally not part of this hardening matrix.
 */
const SUPPORTED_DIALECTS: DatabaseKind[] = [
  'postgresql',
  'oracle',
  'db2',
  'mysql',
  'mssql',
];

interface SignatureExpectation {
  kind: DatabaseKind;
  signatures: Record<string, string[]>;
}

const SIGNATURE_EXPECTATIONS: SignatureExpectation[] = [
  {
    kind: 'postgresql',
    signatures: {
      COUNT: ['expression'],
      DATE_TRUNC: ['precision', 'source'],
      JSONB_SET: ['target', 'path', 'new_value', 'create_missing?'],
      REGEXP_REPLACE: ['source', 'pattern', 'replacement', 'start?', 'flags?'],
      FORMAT: ['format_string', '...'],
      GENERATE_SERIES: ['start', 'stop', 'step?'],
    },
  },
  {
    kind: 'oracle',
    signatures: {
      COUNT: ['expression'],
      COALESCE: ['value1', 'value2', '...'],
      TO_DATE: ['value', 'format?'],
      TO_CHAR: ['value', 'format?'],
      SUBSTR: ['value', 'start', 'length?'],
      NVL: ['value', 'fallback'],
      REGEXP_LIKE: ['source', 'pattern', 'match_parameter?'],
      SYS_CONTEXT: ['namespace', 'parameter'],
      ADD_MONTHS: ['date', 'months'],
    },
  },
  {
    kind: 'db2',
    signatures: {
      COUNT: ['expression'],
      COALESCE: ['value1', 'value2', '...'],
      CONCAT: ['left', 'right'],
      VARCHAR: ['expression', 'length?'],
    },
  },
  {
    kind: 'mysql',
    signatures: {
      COUNT: ['expression'],
      COALESCE: ['value1', 'value2', '...'],
      NOW: [],
      CONCAT: ['str1', 'str2', '...'],
    },
  },
  {
    kind: 'mssql',
    signatures: {
      COUNT: ['expression'],
      ISNULL: ['check_expression', 'replacement_value'],
      GETDATE: [],
      STRING_AGG: ['expression', 'separator'],
      SYSDATETIME: [],
    },
  },
];

describe('supported dialect authoring matrix (TQ09)', () => {
  describe('signature audit', () => {
    it.each(SUPPORTED_DIALECTS)(
      '%s exposes structurally valid canonical signatures',
      (kind) => {
        const signatures = getDatabaseSqlAuthoring(kind).signatures;
        expect(signatures.size).toBeGreaterThan(0);

        for (const [key, entries] of signatures) {
          expect(key).toBe(key.toUpperCase());
          expect(entries.length).toBeGreaterThan(0);
          for (const entry of entries) {
            expect(entry.name).toBe(key);
            expect(typeof entry.description).toBe('string');
            expect(entry.description.trim().length).toBeGreaterThan(0);
            expect(Array.isArray(entry.parameters)).toBe(true);
            for (const parameter of entry.parameters) {
              expect(typeof parameter).toBe('string');
              expect(parameter.trim().length).toBeGreaterThan(0);
            }
          }
        }
      },
    );

    it.each(SIGNATURE_EXPECTATIONS)(
      '$kind declares its dialect-specific signature overlays',
      ({ kind, signatures }) => {
        const authoring = getDatabaseSqlAuthoring(kind).signatures;
        for (const [name, parameters] of Object.entries(signatures)) {
          const resolved = authoring.get(name);
          expect(resolved).toBeDefined();
          expect(
            resolved?.some(
              (signature) =>
                signature.name === name &&
                JSON.stringify(signature.parameters) === JSON.stringify(parameters),
            ),
          ).toBe(true);
        }
      },
    );
  });

  describe('formatter idempotence and parse preservation', () => {
    const SAMPLES: Array<{ kind: DatabaseKind; sql: string }> = [
      {
        kind: 'postgresql',
        sql: "SELECT o.id, o.total FROM public.orders o JOIN public.customers c ON c.id = o.customer_id WHERE o.total > 100 AND c.active = true ORDER BY o.id LIMIT 20",
      },
      {
        kind: 'oracle',
        sql: "SELECT o.ID, NVL(o.TOTAL, 0) AS TOTAL FROM HR.ORDERS o WHERE o.STATUS = 'OPEN' ORDER BY o.ID",
      },
      {
        kind: 'db2',
        sql: "SELECT e.ID, COALESCE(e.TOTAL, 0) AS TOTAL FROM DB2INST1.EMPLOYEES e WHERE e.STATUS = 'A' ORDER BY e.ID FETCH FIRST 10 ROWS ONLY WITH UR",
      },
      {
        kind: 'mysql',
        sql: "SELECT `o`.`id`, COALESCE(`o`.`total`, 0) AS `total` FROM `appdb`.`orders` `o` WHERE `o`.`status` = 'open' ORDER BY `o`.`id` LIMIT 10",
      },
      {
        kind: 'mssql',
        sql: "SELECT TOP 10 o.Id, ISNULL(o.Total, 0) AS Total FROM dbo.Orders o CROSS APPLY (SELECT o.Id AS OrderId) a WHERE o.Status = 'open' ORDER BY o.Id",
      },
    ];

    it.each(SAMPLES)(
      '$kind formats idempotently with a parse-preserving round trip',
      ({ kind, sql }) => {
        const options = {
          databaseKind: kind,
          tabWidth: 4,
          keywordCase: 'upper' as const,
          linesBetweenQueries: 2,
        };

        const original = parseSqlStatements({ sql, databaseKind: kind });
        expect(original.lexResult.errors).toHaveLength(0);
        expect(original.actionableParserErrors).toHaveLength(0);

        const once = formatSql(sql, options);
        expect(once).not.toBe(sql);
        expect(formatSql(once, options)).toBe(once);

        const formatted = parseSqlStatements({ sql: once, databaseKind: kind });
        expect(formatted.lexResult.errors).toHaveLength(0);
        expect(formatted.actionableParserErrors).toHaveLength(0);
        expect(formatted.cst?.children.statement?.length ?? 0).toBe(
          original.cst?.children.statement?.length ?? 0,
        );
      },
    );

    it.each(SAMPLES)(
      '$kind keeps formatted SQL parse-preserving in lower keyword case',
      ({ kind, sql }) => {
        const options = {
          databaseKind: kind,
          tabWidth: 2,
          keywordCase: 'lower' as const,
        };
        const once = formatSql(sql, options);
        expect(formatSql(once, options)).toBe(once);

        const formatted = parseSqlStatements({ sql: once, databaseKind: kind });
        expect(formatted.lexResult.errors).toHaveLength(0);
        expect(formatted.actionableParserErrors).toHaveLength(0);
      },
    );
  });
});
