import type { DatabaseConnection, DatabaseConnectionConfig, DatabaseSessionMonitorProvider } from '../../contracts/database';
import { db2Harness, mssqlHarness, oracleHarness, postgresqlHarness } from './optionalDialectIntegrationHarness';
import { postgresqlSessionMonitorProvider } from '../../../extensions/postgresql/src/postgresqlSessionMonitorProvider';
import { oracleSessionMonitorProvider } from '../../../extensions/oracle/src/oracleSessionMonitorProvider';
import { mssqlSessionMonitorProvider } from '../../../extensions/mssql/src/mssqlSessionMonitorProvider';
import { db2SessionMonitorProvider } from '../../../extensions/db2/src/db2SessionMonitorProvider';
import { withTimeout } from './connectionLifecycleHelpers';

/**
 * Live check of session-monitor Cancel and Kill: connection A runs a long
 * sleep, connection B cancels the statement (A must stay usable) and then
 * kills A's session. Unconfigured dialects are skipped.
 */
interface CancelCase {
    kind: string;
    config?: DatabaseConnectionConfig;
    create(config: DatabaseConnectionConfig): DatabaseConnection;
    provider: DatabaseSessionMonitorProvider;
    sessionIdSql: string;
    sleepSql: string;
    pingSql: string;
}

const cases: CancelCase[] = [
    { kind: 'postgresql', config: postgresqlHarness.config, create: c => postgresqlHarness.createConnection(c), provider: postgresqlSessionMonitorProvider,
        sessionIdSql: 'SELECT pg_backend_pid() AS ID', sleepSql: 'SELECT pg_sleep(30)', pingSql: 'SELECT 1 AS X' },
    { kind: 'oracle', config: oracleHarness.config, create: c => oracleHarness.createConnection(c), provider: oracleSessionMonitorProvider,
        sessionIdSql: "SELECT SYS_CONTEXT('USERENV', 'SID') AS ID FROM DUAL", sleepSql: 'BEGIN DBMS_SESSION.SLEEP(30); END;', pingSql: 'SELECT 1 AS X FROM DUAL' },
    { kind: 'mssql', config: mssqlHarness.config, create: c => mssqlHarness.createConnection(c), provider: mssqlSessionMonitorProvider,
        sessionIdSql: 'SELECT @@SPID AS ID', sleepSql: "WAITFOR DELAY '00:00:30'", pingSql: 'SELECT 1 AS X' },
    { kind: 'db2', config: db2Harness.config, create: c => db2Harness.createConnection(c), provider: db2SessionMonitorProvider,
        sessionIdSql: 'SELECT MON_GET_APPLICATION_HANDLE() AS ID FROM SYSIBM.SYSDUMMY1', sleepSql: 'WITH t(n) AS (SELECT 1 FROM SYSIBM.SYSDUMMY1 UNION ALL SELECT n + 1 FROM t WHERE n < 2000000000) SELECT COUNT(*) FROM t', pingSql: 'SELECT 1 AS X FROM SYSIBM.SYSDUMMY1' },
];

async function rows(connection: DatabaseConnection, sql: string): Promise<Record<string, unknown>[]> {
    const reader = await connection.createCommand(sql).executeReader();
    const out: Record<string, unknown>[] = [];
    try {
        while (await reader.read()) {
            const row: Record<string, unknown> = {};
            for (let i = 0; i < reader.fieldCount; i++) row[reader.getName(i)] = reader.getValue(i);
            out.push(row);
        }
    } finally {
        await reader.close();
    }
    return out;
}

const waitForStart = () => new Promise(resolve => setTimeout(resolve, 2000));

for (const testCase of cases) {
    (testCase.config ? it : it.skip)(`${testCase.kind}: cancel keeps the session and kill ends it`, async () => {
        const config = testCase.config!;
        const target = testCase.create(config);
        const monitor = testCase.create(config);
        await target.connect();
        await monitor.connect();
        const services = {
            query: async <T extends Record<string, unknown>>(sql: string) => (await rows(monitor, sql)) as T[],
            execute: async (sql: string) => { await rows(monitor, sql); },
        };
        try {
            if (testCase.kind === 'oracle') {
                try {
                    await rows(monitor, 'SELECT 1 AS X FROM V$SESSION WHERE ROWNUM = 1');
                } catch (error) {
                    // With a required live run (ephemeral harness), missing
                    // privileges are a configuration error, not a skip.
                    if (process.env.ORACLE_LIVE_TEST_REQUIRED === 'true') {
                        throw error;
                    }
                    console.warn(`Skipping Oracle cancel/kill: the live user cannot read V$SESSION (${(error as Error).message}).`);
                    return;
                }
            }
            const sessionId = Number(Object.values((await rows(target, testCase.sessionIdSql))[0])[0]);
            if (testCase.provider.cancelQuery) {
                const started = Date.now();
                const sleeping = rows(target, testCase.sleepSql).then(() => 'completed', (error: Error) => error.message);
                await waitForStart();
                await testCase.provider.cancelQuery(undefined, services, sessionId);
                const outcome = await sleeping;
                expect(outcome).not.toBe('completed');
                expect(Date.now() - started).toBeLessThan(20000);
                await expect(rows(target, testCase.pingSql)).resolves.toHaveLength(1);
            }
            const sleeping = rows(target, testCase.sleepSql).then(() => 'completed', (error: Error) => error.message);
            await waitForStart();
            await testCase.provider.killSession(undefined, services, sessionId);
            expect(await sleeping).not.toBe('completed');
        } finally {
            await target.close().catch(() => undefined);
            await monitor.close();
        }
    }, 120000);
}

/**
 * Oracle: cancel and kill against a real CPU-bound statement (not sleep).
 * The workload runs ~20 s uncanceled on the ephemeral 23ai container, so a
 * prompt error outcome proves interruption rather than completion.
 */
const oracleWorkloadSql =
    'SELECT SUM(POWER(LEVEL, 1.5) + LOG(10, LEVEL + 1)) FROM DUAL CONNECT BY LEVEL <= 1500000';

/**
 * Errors expected once the target session is gone or already marked for kill.
 * Anything else (for example ORA-01031 for a missing ALTER SYSTEM grant) is a
 * configuration problem and must surface immediately instead of being retried.
 */
function isExpectedSessionGoneError(error: unknown): boolean {
    const message = error instanceof Error ? error.message : String(error);
    return /ORA-000(28|30|31)|NJS-500|was not found/iu.test(message);
}

async function waitForOracleRunning(
    monitor: DatabaseConnection,
    sessionId: number,
    running: Promise<string>,
): Promise<void> {
    // The thin driver reports ACTIVE already during DESCRIBE, and an idle gap
    // can follow before fetch execution begins, so two consecutive ACTIVE
    // polls are only a warm-up heuristic. cancelUntilSettled() below is what
    // guarantees the interruption; this helper just waits for a plausible
    // window and surfaces a workload that settled (or failed) too early.
    let outcome: string | undefined;
    void running.then((value) => { outcome = value; });
    let consecutiveActive = 0;
    for (let attempt = 0; attempt < 75; attempt++) {
        if (outcome !== undefined) {
            throw new Error(`Oracle workload settled before it could be interrupted: ${outcome}`);
        }
        const found = await rows(
            monitor,
            `SELECT SERIAL# AS SERIAL, STATUS, SQL_ID FROM V$SESSION WHERE SID = ${sessionId}`,
        );
        const row = found[0] ?? {};
        if (row.SQL_ID && row.STATUS === 'ACTIVE') {
            consecutiveActive += 1;
            if (consecutiveActive >= 2) {
                return;
            }
        } else {
            consecutiveActive = 0;
        }
        await new Promise(resolve => setTimeout(resolve, 200));
    }
    throw new Error(`Oracle session ${sessionId} did not reach sustained ACTIVE state with a SQL_ID.`);
}

(oracleHarness.config ? it : it.skip)('oracle: cancel interrupts a CPU-bound statement and kill ends it mid-workload', async () => {
    const config = oracleHarness.config!;
    const target = oracleHarness.createConnection(config);
    const monitor = oracleHarness.createConnection(config);
    const services = {
        query: async <T extends Record<string, unknown>>(sql: string) => (await rows(monitor, sql)) as T[],
        execute: async (sql: string) => { await rows(monitor, sql); },
    };
    try {
        await target.connect();
        await monitor.connect();
        try {
            await rows(monitor, 'SELECT 1 AS X FROM V$SESSION WHERE ROWNUM = 1');
        } catch (error) {
            if (process.env.ORACLE_LIVE_TEST_REQUIRED === 'true') {
                throw error;
            }
            console.warn(`Skipping Oracle workload cancel/kill: the live user cannot read V$SESSION (${(error as Error).message}).`);
            return;
        }

        const sessionId = Number(Object.values(
            (await rows(target, "SELECT SYS_CONTEXT('USERENV', 'SID') AS ID FROM DUAL"))[0],
        )[0]);

        // Wrapped in an object: returning the promise directly from an async
        // function would make `await startWorkload()` wait for completion.
        async function startWorkload(): Promise<{ running: Promise<string> }> {
            const running = rows(target, oracleWorkloadSql)
                .then(() => 'completed', (error: Error) => error.message);
            await waitForOracleRunning(monitor, sessionId, running);
            return { running };
        }

        // ALTER SYSTEM CANCEL SQL only interrupts a statement the server is
        // actively executing. The thin driver goes through a DESCRIBE phase
        // (session briefly ACTIVE) and an idle gap before fetch execution
        // begins, so keep cancelling until the workload promise settles.
        // Errors after the session is gone are expected; anything else (for
        // example a missing ALTER SYSTEM grant) surfaces immediately.
        async function cancelUntilSettled(running: Promise<string>): Promise<void> {
            let settled = false;
            void running.then(() => { settled = true; });
            for (let attempt = 0; attempt < 40 && !settled; attempt++) {
                try {
                    await oracleSessionMonitorProvider.cancelQuery!(undefined, services, sessionId);
                } catch (error) {
                    if (settled) return;
                    if (!isExpectedSessionGoneError(error)) throw error;
                }
                await new Promise(resolve => setTimeout(resolve, 300));
            }
        }

        async function killUntilSettled(running: Promise<string>): Promise<void> {
            let settled = false;
            void running.then(() => { settled = true; });
            for (let attempt = 0; attempt < 40 && !settled; attempt++) {
                try {
                    await oracleSessionMonitorProvider.killSession(undefined, services, sessionId);
                } catch (error) {
                    if (settled) return;
                    if (!isExpectedSessionGoneError(error)) throw error;
                }
                await new Promise(resolve => setTimeout(resolve, 300));
            }
        }

        // Cancel: statement aborts promptly, session stays usable.
        const { running: cancellable } = await startWorkload();
        const cancelStarted = Date.now();
        await cancelUntilSettled(cancellable);
        const cancelOutcome = await withTimeout(
            cancellable,
            20000,
            'Oracle workload did not stop within 20000 ms after cancel.',
        );
        expect(cancelOutcome).not.toBe('completed');
        expect(cancelOutcome).toMatch(/ORA-01013|cancel/iu);
        expect(Date.now() - cancelStarted).toBeLessThan(15000);
        await expect(rows(target, 'SELECT 1 AS X FROM DUAL')).resolves.toHaveLength(1);

        // Kill: session dies mid-workload; the monitor connection stays healthy.
        const { running: killable } = await startWorkload();
        await killUntilSettled(killable);
        const killOutcome = await withTimeout(
            killable,
            20000,
            'Oracle workload did not stop within 20000 ms after kill.',
        );
        expect(killOutcome).not.toBe('completed');
        await expect(rows(target, 'SELECT 1 AS X FROM DUAL')).rejects.toThrow();
        await expect(rows(monitor, 'SELECT 1 AS X FROM DUAL')).resolves.toHaveLength(1);
    } finally {
        await target.close().catch(() => undefined);
        await monitor.close().catch(() => undefined);
    }
}, 120000);
