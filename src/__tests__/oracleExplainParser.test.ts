import {
    createDatabaseCapabilities,
    findCapabilityDrift,
} from '@justybase/contracts';
import { oracleAdvancedFeatures } from '../../extensions/oracle/src/oracleDdlGenerator';
import { oracleDialect } from '../../extensions/oracle/src/oracleDialect';
import {
    buildOracleAnalyzeQuery,
    buildOracleAnalyzeRetrieveQuery,
    buildOracleExplainQuery,
    buildOracleExplainRetrieveQuery,
    isOracleExplainJson,
    isOraclePlanTableRows,
    oracleExplainProvider,
    parseOracleExplainJson,
    renderOracleExplainPlan,
} from '../../extensions/oracle/src/oracleExplainParser';
import { oracleTuningAdvisor } from '../../extensions/oracle/src/oracleTuningAdvisor';
import { parseExplainOutput } from '../views/explainPlanView';

describe('oracleExplainParser', () => {
    const samplePlan = JSON.stringify({
        plan: {
            operation: 'SELECT STATEMENT',
            cost: 500,
            cardinality: 5000,
            bytes: 250000,
            children: [
                {
                    operation: 'TABLE ACCESS',
                    options: 'FULL',
                    object_name: 'ORDERS',
                    object_owner: 'HR',
                    cost: 450,
                    cardinality: 100000,
                    bytes: 4800000,
                    filter_predicates: "STATUS = 'OPEN'",
                    children: [],
                },
                {
                    operation: 'INDEX',
                    options: 'UNIQUE SCAN',
                    object_name: 'CUSTOMERS_PK',
                    cost: 1,
                    cardinality: 1,
                    bytes: 50,
                    children: [],
                },
            ],
        },
    });

    it('detects Oracle explain JSON payloads', () => {
        expect(isOracleExplainJson(samplePlan)).toBe(true);
        expect(isOracleExplainJson('Id | Operation | Name')).toBe(false);
    });

    it('parses Oracle explain JSON into a structured tree', () => {
        const parsed = parseOracleExplainJson(samplePlan);
        expect(parsed.root.operation).toBe('SELECT STATEMENT');
        expect(parsed.root.children).toHaveLength(2);
        expect(parsed.root.children[0].objectName).toBe('ORDERS');
    });

    it('renders Oracle explain plan as text', () => {
        const rendered = renderOracleExplainPlan(parseOracleExplainJson(samplePlan));
        expect(rendered).toContain('SELECT STATEMENT');
        expect(rendered).toContain('TABLE ACCESS');
        expect(rendered).toContain('ORDERS');
        expect(rendered).toContain('cost=');
    });

    it('builds Oracle EXPLAIN PLAN and retrieval queries', () => {
        expect(buildOracleExplainQuery('SELECT * FROM orders')).toContain('EXPLAIN PLAN FOR');
        expect(buildOracleExplainRetrieveQuery()).toContain('PLAN_TABLE');
        expect(buildOracleExplainQuery('SELECT 1 FROM DUAL', 'JBTEST1'))
            .toContain("EXPLAIN PLAN SET STATEMENT_ID = 'JBTEST1' FOR SELECT 1 FROM DUAL");
        expect(buildOracleExplainRetrieveQuery('JBTEST1')).toContain("WHERE STATEMENT_ID = 'JBTEST1'");
        expect(buildOracleExplainRetrieveQuery()).toContain('MAX(TIMESTAMP)');
    });

    const planTableRows = [
        {
            ID: 0, PARENT_ID: null, OPERATION: 'SELECT STATEMENT', OPTIONS: null,
            OBJECT_OWNER: null, OBJECT_NAME: null, OBJECT_TYPE: null,
            COST: 15, CARDINALITY: 5, BYTES: 250, CPU_COST: 100, IO_COST: 2,
            FILTER_PREDICATES: null, ACCESS_PREDICATES: null, STATEMENT_ID: 'JBTEST1',
        },
        {
            ID: 1, PARENT_ID: 0, OPERATION: 'TABLE ACCESS', OPTIONS: 'FULL',
            OBJECT_OWNER: 'HR', OBJECT_NAME: 'EMPLOYEES', OBJECT_TYPE: 'TABLE',
            COST: 10, CARDINALITY: 5, BYTES: 250, CPU_COST: 80, IO_COST: 2,
            FILTER_PREDICATES: "EMPLOYEES.\"DEPARTMENT_ID\" = 10", ACCESS_PREDICATES: null, STATEMENT_ID: 'JBTEST1',
        },
        {
            ID: 2, PARENT_ID: 0, OPERATION: 'TABLE ACCESS', OPTIONS: 'BY INDEX ROWID',
            OBJECT_OWNER: 'HR', OBJECT_NAME: 'DEPARTMENTS', OBJECT_TYPE: 'TABLE',
            COST: 4, CARDINALITY: 5, BYTES: 100, CPU_COST: 20, IO_COST: 1,
            FILTER_PREDICATES: null, ACCESS_PREDICATES: null, STATEMENT_ID: 'JBTEST1',
        },
    ];

    it('recognises flat PLAN_TABLE rows as a plan payload', () => {
        expect(isOraclePlanTableRows(planTableRows)).toBe(true);
        expect(isOraclePlanTableRows([])).toBe(false);
        expect(isOraclePlanTableRows([{ OPERATION: 'SELECT STATEMENT' }])).toBe(false);
        expect(isOracleExplainJson(JSON.stringify(planTableRows))).toBe(true);
    });

    it('rebuilds the plan tree from flat PLAN_TABLE rows', () => {
        const plan = parseOracleExplainJson(JSON.stringify(planTableRows));

        expect(plan.root.operation).toBe('SELECT STATEMENT');
        expect(plan.statementId).toBe('JBTEST1');
        expect(plan.root.children).toHaveLength(2);
        expect(plan.root.children[0].objectName).toBe('EMPLOYEES');
        expect(plan.root.children[0].objectOwner).toBe('HR');

        const collected: string[] = [];
        const stack = [plan.root];
        while (stack.length > 0) {
            const node = stack.pop()!;
            collected.push(node.operation);
            stack.push(...node.children);
        }
        expect(collected).toHaveLength(planTableRows.length);
    });

    it('keeps every row reachable when PARENT_ID links are missing', () => {
        const orphaned = planTableRows.map((row) => ({ ...row, PARENT_ID: null }));
        const plan = parseOracleExplainJson(orphaned);

        const collected: string[] = [];
        const stack = [plan.root];
        while (stack.length > 0) {
            const node = stack.pop()!;
            collected.push(node.operation);
            stack.push(...node.children);
        }
        expect(collected).toHaveLength(planTableRows.length);
    });

    it('provider scopes EXPLAIN and readback by a generated STATEMENT_ID', () => {
        const query = oracleExplainProvider.buildQuery('SELECT * FROM HR.EMPLOYEES');
        expect(query).toMatch(/EXPLAIN PLAN SET STATEMENT_ID = 'JB[A-Z0-9]+' FOR SELECT \* FROM HR\.EMPLOYEES/u);

        const statementId = /'([^']+)'/u.exec(query)?.[1];
        expect(statementId).toBeDefined();
        expect(oracleExplainProvider.buildRetrieveQuery?.()).toContain(`WHERE STATEMENT_ID = '${statementId}'`);
        expect(oracleExplainProvider.buildRetrieveQuery?.()).toContain('FROM PLAN_TABLE');
    });

    it('normalizes retrieved rows into the shared plan-text shape and passes text through', () => {
        expect(oracleExplainProvider.normalizeOutput?.('plain text output')).toBe('plain text output');

        const normalized = oracleExplainProvider.normalizeOutput?.(JSON.stringify(planTableRows)) ?? '';
        expect(normalized).toContain('SELECT STATEMENT (cost=15..15 rows=5 width=50 conf=');
        expect(normalized).toContain('table "HR.EMPLOYEES"');

        const parsed = parseExplainOutput(normalized);
        expect(parsed.nodes).toHaveLength(1);
        expect(parsed.nodes[0]?.type).toBe('SELECT STATEMENT');
        expect(parsed.nodes[0]?.children).toHaveLength(2);
        expect(parsed.nodes[0]?.children[0]?.type).toBe('TABLE ACCESS FULL');
        expect(parsed.nodes[0]?.children[0]?.table).toBe('HR.EMPLOYEES');
        expect(parsed.totalCost).toBe(15);
    });

    it('explains how to provision PLAN_TABLE on catalog errors', () => {
        const hint = oracleExplainProvider.formatError?.('ORA-00942: table or view does not exist');
        expect(hint).toContain('utlxplan.sql');

        const privileges = oracleExplainProvider.formatError?.('ORA-01031: insufficient privileges');
        expect(privileges).toContain('PLAN_TABLE');

        expect(oracleExplainProvider.formatError?.('ORA-00900: invalid SQL statement')).toBeUndefined();
    });

    it('feeds the Oracle tuning advisor from flat PLAN_TABLE rows', () => {
        const report = oracleTuningAdvisor.analyze({
            sql: 'SELECT * FROM HR.EMPLOYEES',
            explainPlanText: JSON.stringify(planTableRows),
        });
        expect(report.recommendations.map((item) => item.id)).toContain('ORTA-001');
    });

    it('analyze mode executes through DBMS_SQL with a marker and reads back statistics', () => {
        const query = buildOracleAnalyzeQuery(`SELECT * FROM t WHERE name = 'x'`, 'JBTEST99');
        expect(query).toContain('DBMS_SQL.PARSE');
        expect(query).toContain('/*+ GATHER_PLAN_STATISTICS */ /*JBEXPLAIN:JBTEST99*/');
        expect(query).toContain(`'x'`.replace("'", "''"));
        expect(query).toContain('DBMS_SQL.FETCH_ROWS');

        const dml = buildOracleAnalyzeQuery('UPDATE t SET name = name WHERE id = 1', 'JBTEST98');
        expect(dml).toContain('/*+ GATHER_PLAN_STATISTICS */ /*JBEXPLAIN:JBTEST98*/');
        expect(dml).not.toContain('FETCH_ROWS');

        const withQuery = buildOracleAnalyzeQuery('WITH x AS (SELECT 1 FROM DUAL) SELECT * FROM x', 'JBTEST97');
        expect(withQuery).toContain('SELECT /*+ GATHER_PLAN_STATISTICS */ /*JBEXPLAIN:JBTEST97*/');

        const retrieve = buildOracleAnalyzeRetrieveQuery('JBTEST99');
        expect(retrieve).toContain('V$SQL_PLAN_STATISTICS');
        expect(retrieve).toContain('LAST_OUTPUT_ROWS AS ACTUAL_ROWS');
        expect(retrieve).toContain("'%JBEXPLAIN:JBTEST99%'");
        expect(retrieve).toContain('V$SQL_PLAN p');
    });

    it('parses actual rows and elapsed time from analyze readback rows', () => {
        const rows = planTableRows.map((row, index) => ({
            ...row,
            ACTUAL_ROWS: index === 0 ? 5 : index === 1 ? 5 : 5,
            ELAPSED_US: index === 0 ? 42000 : undefined,
        }));
        const plan = parseOracleExplainJson(JSON.stringify(rows));

        expect(plan.root.actualRows).toBe(5);
        expect(plan.root.actualTimeMs).toBe(42);
        expect(plan.root.children[0].actualRows).toBe(5);
    });

    it('serializes concurrent explains instead of cross-reading plans', () => {
        const first = oracleExplainProvider.buildQuery('SELECT 1 FROM DUAL');
        expect(first).toContain('EXPLAIN PLAN SET STATEMENT_ID');

        expect(() => oracleExplainProvider.buildQuery('SELECT 2 FROM DUAL'))
            .toThrow(/already in progress/u);

        const retrieve = oracleExplainProvider.buildRetrieveQuery!();
        const firstId = /'([^']+)'/u.exec(first)?.[1];
        expect(retrieve).toContain(`WHERE STATEMENT_ID = '${firstId}'`);

        // Lock released by the retrieval: the next explain may proceed.
        expect(() => oracleExplainProvider.buildQuery('SELECT 2 FROM DUAL')).not.toThrow();
        oracleExplainProvider.buildRetrieveQuery!();
    });

    it('releases the explain lock on formatError and after the stale timeout', () => {
        oracleExplainProvider.buildQuery('SELECT 1 FROM DUAL');
        oracleExplainProvider.formatError?.('ORA-00942: table or view does not exist');
        expect(() => oracleExplainProvider.buildQuery('SELECT 1 FROM DUAL')).not.toThrow();

        const realNow = Date.now();
        const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(realNow + 31_000);
        try {
            expect(() => oracleExplainProvider.buildQuery('SELECT 1 FROM DUAL')).not.toThrow();
        } finally {
            nowSpy.mockRestore();
            oracleExplainProvider.buildRetrieveQuery!();
        }
    });

    it('advertises EXPLAIN only because the provider exists', () => {
        expect(oracleDialect.capabilities.supportsExplainPlan).toBe(true);
        expect(oracleDialect.capabilities.supportsExplainGraph).toBe(true);
        expect(oracleDialect.advancedFeatures?.explain).toBe(oracleExplainProvider);

        const drift = findCapabilityDrift(
            createDatabaseCapabilities(oracleDialect.capabilities),
            oracleAdvancedFeatures,
        );
        expect(drift.missingProvider).toEqual([]);
        expect(drift.missingFlag).toEqual([]);
    });
});
