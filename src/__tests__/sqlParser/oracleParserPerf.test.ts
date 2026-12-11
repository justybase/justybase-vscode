import { jest } from '@jest/globals';

jest.unmock('chevrotain');

import { performance } from 'node:perf_hooks';
import { describe, expect, it } from '@jest/globals';
import { createSqlParserInstance } from '../../dialects/oracle/sql/parser';

describe('OracleSqlParser construction performance', () => {
  // The 2000 ms budget is enforced without coverage instrumentation by the
  // dedicated test:parser-perf job. Under Jest coverage the same
  // construction inflates past the budget on CI runners, so ci.yml sets
  // JUSTYBASE_PARSER_PERF_SKIP_INSTRUMENTED for the coverage suite.
  const budgetIt =
    process.env.JUSTYBASE_PARSER_PERF_SKIP_INSTRUMENTED === '1' ? it.skip : it;

  budgetIt('creates a parser within the 2000 ms initialization budget', () => {
    const startedAt = performance.now();
    const parser = createSqlParserInstance();
    const elapsedMs = performance.now() - startedAt;

    expect(parser).toBeDefined();
    expect(elapsedMs).toBeLessThan(2000);
  });
});
