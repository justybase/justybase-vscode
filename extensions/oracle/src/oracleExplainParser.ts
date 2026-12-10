import { clampConfidence, type DatabaseExplainProvider } from '@justybase/contracts';

export interface OracleExplainNode {
    id: number;
    operation: string;
    options?: string;
    objectOwner?: string;
    objectName?: string;
    objectType?: string;
    cost?: number;
    cardinality: number;
    bytes?: number;
    cpuCost?: number;
    ioCost?: number;
    actualRows?: number;
    actualTimeMs?: number;
    filter?: string;
    accessPredicates?: string;
    children: OracleExplainNode[];
    raw: Record<string, unknown>;
}

export interface OracleExplainPlan {
    root: OracleExplainNode;
    statementId?: string;
}

function resolveKey(record: Record<string, unknown>, ...keys: string[]): unknown {
    for (const key of keys) {
        if (key in record) {
            return record[key];
        }
    }
    return undefined;
}

function toFiniteNumber(value: unknown): number {
    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : 0;
    }

    if (typeof value === 'string' && value.trim().length > 0) {
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : 0;
    }

    return 0;
}

function toOptionalNumber(value: unknown): number | undefined {
    const parsed = toFiniteNumber(value);
    return parsed > 0 || value === 0 ? parsed : undefined;
}

function toOptionalString(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function buildNode(record: Record<string, unknown>, nextId: () => number): OracleExplainNode {
    const childArrays = resolveKey(record, 'children', 'Children', 'CHILDREN', 'Plans');
    const childNodes = Array.isArray(childArrays) ? childArrays : [];

    return {
        id: nextId(),
        operation: toOptionalString(resolveKey(record, 'operation', 'Operation', 'OPERATION')) ?? 'Unknown',
        options: toOptionalString(resolveKey(record, 'options', 'Options', 'OPTIONS')),
        objectOwner: toOptionalString(resolveKey(record, 'objectOwner', 'object_owner', 'OBJECT_OWNER')),
        objectName: toOptionalString(resolveKey(record, 'objectName', 'object_name', 'OBJECT_NAME')),
        objectType: toOptionalString(resolveKey(record, 'objectType', 'object_type', 'OBJECT_TYPE')),
        cost: toOptionalNumber(resolveKey(record, 'cost', 'Cost', 'COST')),
        cardinality: toFiniteNumber(resolveKey(record, 'cardinality', 'Cardinality', 'CARDINALITY')),
        bytes: toOptionalNumber(resolveKey(record, 'bytes', 'Bytes', 'BYTES')),
        cpuCost: toOptionalNumber(resolveKey(record, 'cpuCost', 'cpu_cost', 'CPU_COST')),
        ioCost: toOptionalNumber(resolveKey(record, 'ioCost', 'io_cost', 'IO_COST')),
        actualRows: toOptionalNumber(resolveKey(record, 'actualRows', 'actual_rows', 'ACTUAL_ROWS')),
        actualTimeMs: toOptionalNumber(resolveKey(record, 'actualTimeMs', 'actual_time_ms', 'ACTUAL_TIME_MS')),
        filter: toOptionalString(resolveKey(record, 'filter', 'filterPredicates', 'filter_predicates', 'FILTER_PREDICATES')),
        accessPredicates: toOptionalString(resolveKey(record, 'accessPredicates', 'access_predicates', 'ACCESS_PREDICATES')),
        children: childNodes
            .filter((child): child is Record<string, unknown> => !!child && typeof child === 'object')
            .map((child) => buildNode(child, nextId)),
        raw: record,
    };
}

type OraclePlanTree = Record<string, unknown> & { children: OraclePlanTree[] };

const OPERATION_KEYS = ['OPERATION', 'Operation', 'operation'] as const;
const ID_KEYS = ['ID', 'Id', 'id'] as const;
const PARENT_ID_KEYS = ['PARENT_ID', 'Parent_Id', 'ParentId', 'parent_id', 'parentId'] as const;
const STATEMENT_ID_KEYS = ['STATEMENT_ID', 'Statement_Id', 'StatementId', 'statement_id', 'statementId'] as const;

/**
 * Flat PLAN_TABLE rows (the shape the shared EXPLAIN runner retrieves after
 * `EXPLAIN PLAN FOR`): one row per operator, linked by ID/PARENT_ID.
 */
export function isOraclePlanTableRows(value: unknown): boolean {
    if (!Array.isArray(value) || value.length === 0) {
        return false;
    }
    return value.every((row) => {
        if (!row || typeof row !== 'object' || Array.isArray(row)) {
            return false;
        }
        const record = row as Record<string, unknown>;
        return resolveKey(record, ...OPERATION_KEYS) !== undefined
            && resolveKey(record, ...ID_KEYS) !== undefined;
    });
}

function planTableRowToRecord(row: Record<string, unknown>): OraclePlanTree {
    const elapsedUs = toOptionalNumber(resolveKey(row, 'ELAPSED_US', 'Elapsed_Us', 'elapsed_us'));
    return {
        operation: toOptionalString(resolveKey(row, ...OPERATION_KEYS)) ?? 'Unknown',
        options: toOptionalString(resolveKey(row, 'OPTIONS', 'Options', 'options')),
        object_owner: toOptionalString(resolveKey(row, 'OBJECT_OWNER', 'Object_Owner', 'object_owner')),
        object_name: toOptionalString(resolveKey(row, 'OBJECT_NAME', 'Object_Name', 'object_name')),
        object_type: toOptionalString(resolveKey(row, 'OBJECT_TYPE', 'Object_Type', 'object_type')),
        cost: toOptionalNumber(resolveKey(row, 'COST', 'Cost', 'cost')),
        cardinality: toFiniteNumber(resolveKey(row, 'CARDINALITY', 'Cardinality', 'cardinality')),
        bytes: toOptionalNumber(resolveKey(row, 'BYTES', 'Bytes', 'bytes')),
        cpu_cost: toOptionalNumber(resolveKey(row, 'CPU_COST', 'Cpu_Cost', 'cpu_cost')),
        io_cost: toOptionalNumber(resolveKey(row, 'IO_COST', 'Io_Cost', 'io_cost')),
        filter_predicates: toOptionalString(resolveKey(row, 'FILTER_PREDICATES', 'Filter_Predicates', 'filter_predicates')),
        access_predicates: toOptionalString(resolveKey(row, 'ACCESS_PREDICATES', 'Access_Predicates', 'access_predicates')),
        // EXPLAIN ANALYZE readback (V$SQL_PLAN_STATISTICS) actuals.
        actual_rows: toOptionalNumber(resolveKey(row, 'ACTUAL_ROWS', 'Actual_Rows', 'actual_rows')),
        actual_time_ms: elapsedUs === undefined ? undefined : elapsedUs / 1000,
        children: [],
    };
}

/** Rebuilds the nested plan tree from flat PLAN_TABLE rows, keeping every row reachable. */
export function buildOraclePlanTreeFromRows(
    rows: readonly Record<string, unknown>[],
): { plan: OraclePlanTree; statementId?: string } | undefined {
    if (!isOraclePlanTableRows(rows)) {
        return undefined;
    }

    const sorted = [...rows].sort(
        (left, right) => toFiniteNumber(resolveKey(left, ...ID_KEYS)) - toFiniteNumber(resolveKey(right, ...ID_KEYS)),
    );
    const nodesById = new Map<number, OraclePlanTree>();
    for (const row of sorted) {
        const id = toFiniteNumber(resolveKey(row, ...ID_KEYS));
        if (!nodesById.has(id)) {
            nodesById.set(id, planTableRowToRecord(row));
        }
    }

    const roots: OraclePlanTree[] = [];
    for (const row of sorted) {
        const id = toFiniteNumber(resolveKey(row, ...ID_KEYS));
        const node = nodesById.get(id);
        if (!node) {
            continue;
        }
        const parentRaw = resolveKey(row, ...PARENT_ID_KEYS);
        const parentId = parentRaw === null || parentRaw === undefined ? undefined : toFiniteNumber(parentRaw);
        const parent = parentId !== undefined && parentId !== id ? nodesById.get(parentId) : undefined;
        if (parent) {
            parent.children.push(node);
        } else {
            roots.push(node);
        }
    }

    const root = roots[0];
    if (!root) {
        return undefined;
    }
    // Rows whose parent link is missing would otherwise vanish from the tree.
    for (const extraRoot of roots.slice(1)) {
        root.children.push(extraRoot);
    }

    return {
        plan: root,
        statementId: toOptionalString(resolveKey(sorted[0], ...STATEMENT_ID_KEYS)),
    };
}

interface OracleEnvelope {
    plan?: Record<string, unknown>;
    statementId?: string;
}

function normalizeEnvelope(input: unknown): OracleEnvelope {
	let parsed = input;
	if (typeof input === 'string') {
		try {
			parsed = JSON.parse(input);
		} catch {
			throw new Error('Invalid JSON in Oracle EXPLAIN PLAN payload.');
		}
	}

    if (Array.isArray(parsed)) {
        const tree = buildOraclePlanTreeFromRows(parsed as Record<string, unknown>[]);
        if (tree) {
            return tree;
        }
        const first = parsed[0];
        if (first && typeof first === 'object') {
            return { plan: first as Record<string, unknown> };
        }
    }

    if (parsed && typeof parsed === 'object') {
        const record = parsed as Record<string, unknown>;

        const planValue = resolveKey(record, 'plan', 'Plan', 'PLAN');
        if (planValue && typeof planValue === 'object' && !Array.isArray(planValue)) {
            return {
                plan: planValue as Record<string, unknown>,
                statementId: toOptionalString(resolveKey(record, 'statementId', 'statement_id', 'STATEMENT_ID')),
            };
        }

        if (resolveKey(record, 'operation', 'Operation', 'OPERATION') !== undefined) {
            return {
                plan: record,
                statementId: toOptionalString(resolveKey(record, 'statementId', 'statement_id', 'STATEMENT_ID')),
            };
        }

        return { plan: record };
    }

    throw new Error('Unsupported Oracle EXPLAIN PLAN JSON payload.');
}

export function isOracleExplainJson(text: string): boolean {
    const trimmed = text.trim();
    if (!trimmed.startsWith('[') && !trimmed.startsWith('{')) {
        return false;
    }

    try {
        let parsed: unknown = JSON.parse(trimmed);

        if (Array.isArray(parsed)) {
            if (isOraclePlanTableRows(parsed)) {
                return true;
            }
            parsed = parsed[0];
        }

        if (!parsed || typeof parsed !== 'object') {
            return false;
        }

        const record = parsed as Record<string, unknown>;

        const planValue = resolveKey(record, 'plan', 'Plan', 'PLAN');
        if (planValue && typeof planValue === 'object') {
            const inner = planValue as Record<string, unknown>;
            return resolveKey(inner, 'operation', 'Operation', 'OPERATION') !== undefined;
        }

        return resolveKey(record, 'operation', 'Operation', 'OPERATION') !== undefined;
    } catch {
        return false;
    }
}

export function parseOracleExplainJson(input: string | unknown): OracleExplainPlan {
    const envelope = normalizeEnvelope(input);
    if (!envelope.plan || typeof envelope.plan !== 'object') {
        throw new Error('Oracle EXPLAIN PLAN JSON does not contain a valid plan object.');
    }

    let currentId = 0;
    const nextId = (): number => {
        currentId += 1;
        return currentId;
    };

    return {
        root: buildNode(envelope.plan, nextId),
        statementId: envelope.statementId,
    };
}

function formatExplainNodeLabel(node: OracleExplainNode): string {
    const optionsSuffix = node.options ? ` ${node.options}` : '';
    // Shared plan-text shape: the generic Explain Plan graph parser matches
    // `<type> table "<owner>.<name>" (cost=A..B rows=N width=W conf=C)`.
    const tableSuffix = node.objectName
        ? ` table "${node.objectOwner ? `${node.objectOwner}.` : ''}${node.objectName}"`
        : '';
    const cost = node.cost ?? 0;
    const rows = Math.round(node.cardinality);
    const width = node.bytes !== undefined && rows > 0 ? Math.round(node.bytes / rows) : 0;
    const confidence =
        node.actualRows !== undefined && node.cardinality > 0
            ? clampConfidence(1 / (1 + Math.abs(Math.log10(Math.max(node.actualRows, 1) / Math.max(node.cardinality, 1)))))
            : 1;

    return `${node.operation}${optionsSuffix}${tableSuffix} (cost=${cost}..${cost} rows=${rows} width=${width} conf=${confidence.toFixed(2)})`;
}

function flattenExplainText(node: OracleExplainNode, depth = 0): string[] {
    const indent = depth > 0 ? ' '.repeat(depth * 3) : '';
    const lines = [`${indent}${formatExplainNodeLabel(node)}`];

    if (node.filter) {
        lines.push(`${indent}   Filter: ${node.filter}`);
    }
    if (node.accessPredicates) {
        lines.push(`${indent}   Access: ${node.accessPredicates}`);
    }

    for (const child of node.children) {
        lines.push(...flattenExplainText(child, depth + 1));
    }

    return lines;
}

export function renderOracleExplainPlan(plan: OracleExplainPlan): string {
    const lines = flattenExplainText(plan.root);

    if (plan.statementId) {
        lines.push(`Statement ID: ${plan.statementId}`);
    }

    return lines.join('\n');
}

function escapeStatementId(statementId: string): string {
    return statementId.replace(/'/gu, "''");
}

export function buildOracleExplainQuery(sql: string, statementId?: string): string {
    const trimmed = sql.trim();
    return statementId
        ? `EXPLAIN PLAN SET STATEMENT_ID = '${escapeStatementId(statementId)}' FOR ${trimmed}`
        : `EXPLAIN PLAN FOR ${trimmed}`;
}

export function buildOracleExplainRetrieveQuery(statementId?: string): string {
    const columns = [
        'SELECT ID, PARENT_ID, OPERATION, OPTIONS, OBJECT_OWNER, OBJECT_NAME, OBJECT_TYPE,',
        '       COST, CARDINALITY, BYTES, CPU_COST, IO_COST, FILTER_PREDICATES, ACCESS_PREDICATES,',
        '       STATEMENT_ID',
        'FROM PLAN_TABLE',
    ];
    // PLAN_TABLE is shared across sessions: scope the readback to the
    // statement this provider just explained, falling back to the newest
    // plan timestamp when no statement id was recorded.
    columns.push(
        statementId
            ? `WHERE STATEMENT_ID = '${escapeStatementId(statementId)}'`
            : 'WHERE TIMESTAMP = (SELECT MAX(TIMESTAMP) FROM PLAN_TABLE)',
    );
    columns.push('ORDER BY ID');
    return columns.join('\n');
}

/**
 * Inserts `/*+ GATHER_PLAN_STATISTICS *\/` plus a unique marker comment
 * after the first top-level DML/SELECT keyword so the executed statement
 * can be found again in V$SQL by marker. Falls back to a leading marker
 * comment for inputs without a top-level keyword (e.g. PL/SQL blocks).
 */
function insertGatherHintAndMarker(sql: string, marker: string): string {
    const markerComment = `/*${marker}*/`;
    let depth = 0;
    for (let index = 0; index < sql.length; index++) {
        const char = sql[index];
        if (char === "'") {
            index++;
            while (index < sql.length) {
                if (sql[index] === "'") {
                    if (sql[index + 1] === "'") {
                        index += 2;
                        continue;
                    }
                    break;
                }
                index++;
            }
            continue;
        }
        if (char === '-' && sql[index + 1] === '-') {
            while (index < sql.length && sql[index] !== '\n') {
                index++;
            }
            continue;
        }
        if (char === '/' && sql[index + 1] === '*') {
            index += 2;
            while (index < sql.length && !(sql[index] === '*' && sql[index + 1] === '/')) {
                index++;
            }
            index++;
            continue;
        }
        if (char === '(') {
            depth++;
        } else if (char === ')') {
            depth = Math.max(0, depth - 1);
        } else if (depth === 0 && (index === 0 || !/[\w$#]/u.test(sql[index - 1]))) {
            const match = /^(SELECT|INSERT|UPDATE|DELETE|MERGE)\b/iu.exec(sql.slice(index, index + 8));
            if (match) {
                const at = index + match[0].length;
                return `${sql.slice(0, at)} /*+ GATHER_PLAN_STATISTICS */ ${markerComment}${sql.slice(at)}`;
            }
        }
    }
    return `${markerComment} ${sql}`;
}

/**
 * EXPLAIN ANALYZE for Oracle: executes the statement for real through
 * DBMS_SQL with GATHER_PLAN_STATISTICS, then the retrieve query joins
 * V$SQL_PLAN with V$SQL_PLAN_STATISTICS actuals. Only single statements
 * are supported; PL/SQL blocks execute but generally produce no inner
 * statistics rows.
 */
export function buildOracleAnalyzeQuery(sql: string, statementId: string): string {
    const marker = `JBEXPLAIN:${statementId}`;
    const hinted = insertGatherHintAndMarker(sql.trim(), marker);
    const quoted = `'${hinted.replace(/'/gu, "''")}'`;
    const isQuery = /^\s*(SELECT|WITH)\b/iu.test(sql);
    const lines = [
        'DECLARE',
        '  jb_cur NUMBER;',
        '  jb_ignored NUMBER;',
        'BEGIN',
        '  jb_cur := DBMS_SQL.OPEN_CURSOR;',
        `  DBMS_SQL.PARSE(jb_cur, ${quoted}, DBMS_SQL.NATIVE);`,
        '  jb_ignored := DBMS_SQL.EXECUTE(jb_cur);',
    ];
    if (isQuery) {
        lines.push(
            '  LOOP',
            '    EXIT WHEN DBMS_SQL.FETCH_ROWS(jb_cur) = 0;',
            '  END LOOP;',
        );
    }
    lines.push('  DBMS_SQL.CLOSE_CURSOR(jb_cur);', 'END;');
    return lines.join('\n');
}

export function buildOracleAnalyzeRetrieveQuery(statementId?: string): string {
    const markerPattern = statementId
        ? `%JBEXPLAIN:${escapeStatementId(statementId)}%`
        : '%JBEXPLAIN:%';
    return [
        'WITH target AS (',
        '  SELECT SQL_ID, CHILD_NUMBER FROM V$SQL',
        `  WHERE SQL_TEXT LIKE '${markerPattern}'`,
        "    AND SQL_ID <> (SELECT SQL_ID FROM V$SESSION WHERE SID = SYS_CONTEXT('USERENV','SID'))",
        '  ORDER BY LAST_ACTIVE_TIME DESC',
        '  FETCH FIRST 1 ROW ONLY',
        ')',
        'SELECT p.ID, p.PARENT_ID, p.OPERATION, p.OPTIONS, p.OBJECT_OWNER, p.OBJECT_NAME, p.OBJECT_TYPE,',
        '       p.COST, p.CARDINALITY, p.BYTES, p.CPU_COST, p.IO_COST,',
        '       p.FILTER_PREDICATES, p.ACCESS_PREDICATES,',
        '       t.SQL_ID AS STATEMENT_ID,',
        '       s.LAST_OUTPUT_ROWS AS ACTUAL_ROWS, s.LAST_ELAPSED_TIME AS ELAPSED_US',
        'FROM V$SQL_PLAN p',
        'JOIN target t ON t.SQL_ID = p.SQL_ID AND t.CHILD_NUMBER = p.CHILD_NUMBER',
        'LEFT JOIN V$SQL_PLAN_STATISTICS s',
        '  ON s.SQL_ID = p.SQL_ID AND s.CHILD_NUMBER = p.CHILD_NUMBER AND s.OPERATION_ID = p.ID',
        'ORDER BY p.ID',
    ].join('\n');
}

let lastOracleStatementId: string | undefined;
let oracleStatementCounter = 0;

function nextOracleStatementId(): string {
    oracleStatementCounter += 1;
    // PLAN_TABLE.STATEMENT_ID is VARCHAR2(30).
    return `JB${Date.now().toString(36).toUpperCase()}${oracleStatementCounter}`.slice(0, 30);
}

/**
 * The provider interface passes no state between buildQuery and
 * buildRetrieveQuery, so concurrent explains would cross-read each other's
 * PLAN_TABLE rows. Serialize explains at module level instead: a second
 * buildQuery while one is in flight fails loudly (and a stale lock left by
 * a failed execute expires after 30 s or via formatError).
 */
interface OracleExplainInFlight {
    statementId: string;
    startedAt: number;
    analyze: boolean;
}

let oracleExplainInFlight: OracleExplainInFlight | null = null;
const ORACLE_EXPLAIN_LOCK_TIMEOUT_MS = 30_000;

function acquireOracleExplainLock(analyze: boolean): string {
    const now = Date.now();
    if (oracleExplainInFlight && now - oracleExplainInFlight.startedAt < ORACLE_EXPLAIN_LOCK_TIMEOUT_MS) {
        throw new Error(
            'Another Oracle EXPLAIN is already in progress. Wait for it to finish and retry '
            + 'so its PLAN_TABLE rows are not mixed with this statement.',
        );
    }
    const statementId = nextOracleStatementId();
    oracleExplainInFlight = { statementId, startedAt: now, analyze };
    lastOracleStatementId = statementId;
    return statementId;
}

function releaseOracleExplainLock(statementId?: string): void {
    if (!statementId || oracleExplainInFlight?.statementId === statementId) {
        oracleExplainInFlight = null;
    }
}

/**
 * Oracle `EXPLAIN PLAN FOR` writes the plan into PLAN_TABLE instead of
 * returning it, so the provider also supplies the retrieval statement. The
 * shared runner executes it on the same connection and hands the rows to
 * `normalizeOutput` as JSON, which is rebuilt into the shared plan tree.
 * With `analyze`, the statement is executed for real through DBMS_SQL
 * (side effects happen, exactly like EXPLAIN ANALYZE elsewhere) and the
 * readback joins executed-plan statistics for actual rows/elapsed time.
 */
export const oracleExplainProvider: DatabaseExplainProvider = {
    buildQuery(sql: string, options?: { analyze?: boolean }): string {
        const analyze = options?.analyze === true;
        const statementId = acquireOracleExplainLock(analyze);
        return analyze
            ? buildOracleAnalyzeQuery(sql, statementId)
            : buildOracleExplainQuery(sql, statementId);
    },
    buildRetrieveQuery(): string {
        const inFlight = oracleExplainInFlight;
        const statementId = inFlight?.statementId ?? lastOracleStatementId;
        const query = inFlight?.analyze
            ? buildOracleAnalyzeRetrieveQuery(statementId)
            : buildOracleExplainRetrieveQuery(statementId);
        releaseOracleExplainLock(statementId);
        return query;
    },
    normalizeOutput(output: string): string {
        if (!isOracleExplainJson(output)) {
            return output;
        }
        return renderOracleExplainPlan(parseOracleExplainJson(output));
    },
    formatError(message: string): string | undefined {
        releaseOracleExplainLock();
        if (/ORA-00942/i.test(message)) {
            return `${message}\n\nOracle EXPLAIN needs a PLAN_TABLE in the connected schema. Run the utlxplan.sql script shipped with your Oracle installation (\`$ORACLE_HOME/rdbms/admin/utlxplan.sql\`) as that schema owner, then retry.`;
        }
        if (/ORA-01031/i.test(message)) {
            return `${message}\n\nThe connected Oracle user must be able to write to PLAN_TABLE and read its contents for EXPLAIN PLAN.`;
        }
        return undefined;
    },
};
