jest.mock('../core/queryRunner', () => ({
    runQueryRaw: jest.fn(),
    queryResultToRows: jest.fn((result?: { columns?: Array<{ name: string }>; data?: unknown[][] }) => {
        if (!result?.columns || !result.data) {
            return [];
        }

        return result.data.map((row) => {
            const mapped: Record<string, unknown> = {};
            result.columns?.forEach((column, index) => {
                mapped[column.name] = row[index];
            });
            return mapped;
        });
    })
}));

import type { ExtensionContext } from 'vscode';
import type { DatabaseSessionMonitorServices } from '@justybase/contracts';
import { createSessionMonitorServices } from '../core/sessionMonitorProviderUtils';
import type { ConnectionManager } from '../core/connectionManager';
import { runQueryRaw } from '../core/queryRunner';
import { duckdbSessionMonitorProvider } from '../../extensions/duckdb/src/duckdbSessionMonitorProvider';
import { duckdbDialect } from '../../extensions/duckdb/src/duckdbDialect';
import { db2SessionMonitorProvider } from '../../extensions/db2/src/db2SessionMonitorProvider';
import { db2Dialect } from '../../extensions/db2/src/db2Dialect';
import { mssqlSessionMonitorProvider } from '../../extensions/mssql/src/mssqlSessionMonitorProvider';
import { mssqlDialect } from '../../extensions/mssql/src/mssqlDialect';
import { mysqlSessionMonitorProvider } from '../../extensions/mysql/src/mysqlSessionMonitorProvider';
import { mysqlDialect } from '../../extensions/mysql/src/mysqlDialect';
import { oracleSessionMonitorProvider } from '../../extensions/oracle/src/oracleSessionMonitorProvider';
import { oracleDialect } from '../../extensions/oracle/src/oracleDialect';
import { clickhouseSessionMonitorProvider } from '../../extensions/clickhouse/src/clickhouseSessionMonitorProvider';
import { netezzaSessionMonitorProvider } from '../dialects/netezza/sessionMonitor';

const mockedRunQueryRaw = runQueryRaw as jest.MockedFunction<typeof runQueryRaw>;

function createMockContext(): ExtensionContext {
    return {} as ExtensionContext;
}

function createMockConnectionManager(
    details: Partial<{ database: string; user: string }> = {}
): jest.Mocked<Pick<ConnectionManager, 'getActiveConnectionName' | 'getConnection'>> {
    return {
        getActiveConnectionName: jest.fn().mockReturnValue('test-connection'),
        getConnection: jest.fn().mockResolvedValue({
            database: details.database ?? 'analytics',
            user: details.user ?? 'tester'
        })
    } as unknown as jest.Mocked<Pick<ConnectionManager, 'getActiveConnectionName' | 'getConnection'>>;
}

function mockRows(rows: readonly Record<string, unknown>[]): void {
    const columns = rows.length > 0
        ? Object.keys(rows[0]).map((name) => ({ name }))
        : [];
    const data = rows.map((row) => columns.map((column) => row[column.name]));
    mockedRunQueryRaw.mockResolvedValue({
        columns,
        data
    } as never);
}

function lastSql(): string {
    const lastCall = mockedRunQueryRaw.mock.calls[mockedRunQueryRaw.mock.calls.length - 1];
    return String(lastCall?.[1] ?? '');
}

describe('partial dialect session monitor wiring', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('enables supportsSessionMonitor and exposes providers for partial dialects', () => {
        expect(duckdbDialect.capabilities.supportsSessionMonitor).toBe(true);
        expect(duckdbDialect.advancedFeatures?.sessionMonitor).toBe(duckdbSessionMonitorProvider);

        expect(oracleDialect.capabilities.supportsSessionMonitor).toBe(true);
        expect(oracleDialect.advancedFeatures?.sessionMonitor).toBe(oracleSessionMonitorProvider);

        expect(db2Dialect.capabilities.supportsSessionMonitor).toBe(true);
        expect(db2Dialect.advancedFeatures?.sessionMonitor).toBe(db2SessionMonitorProvider);

        expect(mssqlDialect.capabilities.supportsSessionMonitor).toBe(true);
        expect(mssqlDialect.advancedFeatures?.sessionMonitor).toBe(mssqlSessionMonitorProvider);

        expect(mysqlDialect.capabilities.supportsSessionMonitor).toBe(true);
        expect(mysqlDialect.advancedFeatures?.sessionMonitor).toBe(mysqlSessionMonitorProvider);
    });
});

describe('netezzaSessionMonitorProvider', () => {
    const context = createMockContext();
    const connectionManager = createMockConnectionManager() as unknown as ConnectionManager;
    const services = createSessionMonitorServices(context, connectionManager);

    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('passes the explicitly selected connection to session queries', async () => {
        mockRows([{ ID: 7, DBNAME: 'JUST_DATA' }]);

        await netezzaSessionMonitorProvider.getSessions(
            context,
            services,
            'JUST_DATA',
            'NetezzaWarehouse',
        );

        expect(mockedRunQueryRaw).toHaveBeenCalledWith(
            context,
            expect.stringContaining('FROM _V_SESSION'),
            true,
            connectionManager,
            'NetezzaWarehouse',
            undefined,
            undefined,
            undefined,
            1000,
            false,
        );
    });

    it('rejects session zero through the shared positive session-id validation', async () => {
        await expect(
            netezzaSessionMonitorProvider.killSession(context, services, 0),
        ).rejects.toThrow('Invalid Netezza session ID: 0');
        expect(mockedRunQueryRaw).not.toHaveBeenCalled();
    });

    it('does not expose the connection password through the service port', async () => {
        const getConnection = jest.fn().mockResolvedValue({
            host: 'db.example.test',
            database: 'analytics',
            user: 'tester',
            password: 'secret',
        });
        const passwordBearingManager = {
            getActiveConnectionName: jest.fn().mockReturnValue('test-connection'),
            getConnection,
        } as unknown as ConnectionManager;
        const safeServices = createSessionMonitorServices(context, passwordBearingManager);

        await expect(safeServices.getConnectionDetails?.('test-connection')).resolves.toEqual({
            host: 'db.example.test',
            database: 'analytics',
            user: 'tester',
        });
    });

    it('treats database-scoped storage as unavailable when the host omits that optional capability', async () => {
        const minimalServices = {
            query: jest.fn(),
            execute: jest.fn(),
            getConnectionDetails: jest.fn().mockResolvedValue({
                host: 'db.example.test',
                database: 'analytics',
                user: 'tester',
            }),
        } as unknown as DatabaseSessionMonitorServices;

        await expect(
            netezzaSessionMonitorProvider.getStorage(context, minimalServices),
        ).resolves.toEqual([]);
        expect(minimalServices.query).not.toHaveBeenCalled();
    });
});

describe('mysqlSessionMonitorProvider', () => {
    const context = createMockContext();
    const connectionManager = createMockConnectionManager() as unknown as ConnectionManager;
    const services = createSessionMonitorServices(context, connectionManager);

    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('queries INFORMATION_SCHEMA.PROCESSLIST for sessions with optional database filtering', async () => {
        mockRows([{ ID: 12, PID: 12, USERNAME: 'app', DBNAME: 'sales', STATUS: 'Sending data' }]);

        const sessions = await mysqlSessionMonitorProvider.getSessions(context, services, 'sales');

        expect(sessions[0]).toMatchObject({ ID: 12, USERNAME: 'app', DBNAME: 'sales' });
        expect(lastSql()).toContain('FROM information_schema.PROCESSLIST');
        expect(lastSql()).toContain("UPPER(COALESCE(DB, DATABASE(), ''))");
    });

    it('normalizes numeric storage fields', async () => {
        mockRows([{ DATABASE: 'sales', SCHEMA: 'sales', ALLOC_MB: '12.5', USED_MB: '11.25', AVG_SKEW: '0', TABLE_COUNT: '4' }]);

        const storage = await mysqlSessionMonitorProvider.getStorage(context, services);

        expect(storage[0]).toMatchObject({
            ALLOC_MB: 12.5,
            USED_MB: 11.25,
            AVG_SKEW: 0,
            TABLE_COUNT: 4
        });
    });

    it('kills valid sessions with KILL', async () => {
        mockedRunQueryRaw.mockResolvedValue(undefined as never);

        await mysqlSessionMonitorProvider.killSession(context, services, 42);

        expect(lastSql()).toContain('KILL 42');
    });

    it('rejects invalid session IDs', async () => {
        await expect(mysqlSessionMonitorProvider.killSession(context, services, 0)).rejects.toThrow(
            'Invalid MySQL session ID: 0'
        );
    });
});

describe('clickhouseSessionMonitorProvider', () => {
    const context = createMockContext();
    const connectionManager = createMockConnectionManager() as unknown as ConnectionManager;
    const services = createSessionMonitorServices(context, connectionManager);

    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('exposes query IDs from system.processes', async () => {
        mockRows([{ QS_SESSIONID: 12, QS_QUERY_ID: 'query-12', QS_SQL: 'SELECT 1' }]);

        const queries = await clickhouseSessionMonitorProvider.getQueries(
            context,
            services,
            'analytics',
            'ClickHouse',
        );

        expect(queries[0]).toMatchObject({ QS_SESSIONID: 12, QS_QUERY_ID: 'query-12' });
        expect(lastSql()).toContain('FROM system.processes');
        expect(lastSql()).toContain('query_id AS "QS_QUERY_ID"');
    });

    it('kills a query by escaped native query_id', async () => {
        mockedRunQueryRaw.mockResolvedValue(undefined as never);

        await clickhouseSessionMonitorProvider.killQuery!(
            context,
            services,
            "query-'42",
            'ClickHouse',
        );

        expect(lastSql()).toContain("KILL QUERY WHERE query_id = 'query-''42' SYNC");
    });

    it('rejects an empty query_id before executing SQL', async () => {
        await expect(clickhouseSessionMonitorProvider.killQuery!(
            context,
            services,
            '   ',
        )).rejects.toThrow('query_id cannot be empty');
        expect(mockedRunQueryRaw).not.toHaveBeenCalled();
    });
});

describe('mssqlSessionMonitorProvider', () => {
    const context = createMockContext();
    const connectionManager = createMockConnectionManager() as unknown as ConnectionManager;
    const services = createSessionMonitorServices(context, connectionManager);

    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('queries dm_exec_requests for active SQL Server requests', async () => {
        mockRows([{ QS_SESSIONID: 77, QS_SQL: 'SELECT 1', QS_ESTMEM: '256', USERNAME: 'sa' }]);

        const queries = await mssqlSessionMonitorProvider.getQueries(context, services, 'master');

        expect(queries[0]).toMatchObject({ QS_SESSIONID: 77, USERNAME: 'sa', QS_ESTMEM: '256' });
        expect(lastSql()).toContain('FROM sys.dm_exec_requests r');
        expect(lastSql()).toContain('DB_NAME(r.database_id)');
    });

    it('normalizes SQL Server storage fields', async () => {
        mockRows([{ DATABASE: 'master', SCHEMA: 'dbo', ALLOC_MB: '64', USED_MB: '48.5', AVG_SKEW: '0', TABLE_COUNT: '3' }]);

        const storage = await mssqlSessionMonitorProvider.getStorage(context, services);

        expect(storage[0]).toMatchObject({
            ALLOC_MB: 64,
            USED_MB: 48.5,
            AVG_SKEW: 0,
            TABLE_COUNT: 3
        });
    });

    it('kills valid SQL Server sessions with KILL', async () => {
        mockedRunQueryRaw.mockResolvedValue(undefined as never);

        await mssqlSessionMonitorProvider.killSession(context, services, 88);

        expect(lastSql()).toContain('KILL 88;');
    });

    it('rejects invalid session IDs', async () => {
        await expect(mssqlSessionMonitorProvider.killSession(context, services, -1)).rejects.toThrow(
            'Invalid MS SQL Server session ID: -1'
        );
    });
});

describe('oracleSessionMonitorProvider', () => {
    const context = createMockContext();
    const connectionManager = createMockConnectionManager() as unknown as ConnectionManager;
    const services = createSessionMonitorServices(context, connectionManager);

    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('queries V$SESSION and V$SQL for Oracle sessions', async () => {
        mockRows([{ ID: 21, PID: 21, USERNAME: 'HR', DBNAME: 'ORCL', STATUS: 'ACTIVE' }]);

        const sessions = await oracleSessionMonitorProvider.getSessions(context, services);

        expect(sessions[0]).toMatchObject({ ID: 21, USERNAME: 'HR', DBNAME: 'ORCL' });
        expect(lastSql()).toContain('FROM V$SESSION s');
        expect(lastSql()).toContain('LEFT JOIN V$SQL q');
    });

    it('normalizes Oracle storage fields', async () => {
        mockRows([{ DATABASE: 'ORCL', SCHEMA: 'HR', ALLOC_MB: '8.75', USED_MB: '8.75', AVG_SKEW: '0', TABLE_COUNT: '2' }]);

        const storage = await oracleSessionMonitorProvider.getStorage(context, services);

        expect(storage[0]).toMatchObject({
            ALLOC_MB: 8.75,
            USED_MB: 8.75,
            AVG_SKEW: 0,
            TABLE_COUNT: 2
        });
    });

    it('reads SERIAL# and kills the Oracle session with plain SQL', async () => {
        mockRows([{ SERIAL: 4711 }]);

        await oracleSessionMonitorProvider.killSession(context, services, 15);

        // Deferred kill on purpose: IMMEDIATE also tears down the calling
        // (monitor) connection in thin mode (ORA-00031) — verified live.
        expect(lastSql()).toBe("ALTER SYSTEM KILL SESSION '15,4711'");
    });

    it('cancels the running Oracle statement without killing the session', async () => {
        mockRows([{ SERIAL: 4711 }]);

        await oracleSessionMonitorProvider.cancelQuery!(context, services, 15);

        expect(lastSql()).toBe("ALTER SYSTEM CANCEL SQL '15,4711'");
    });

    it('reports a missing Oracle session instead of killing blindly', async () => {
        mockRows([]);

        await expect(oracleSessionMonitorProvider.killSession(context, services, 15)).rejects.toThrow(
            'Oracle session 15 was not found.'
        );
    });

    it('rejects invalid session IDs', async () => {
        await expect(oracleSessionMonitorProvider.killSession(context, services, 0)).rejects.toThrow(
            'Invalid Oracle session ID: 0'
        );
    });
});

describe('db2SessionMonitorProvider', () => {
    const context = createMockContext();
    const connectionManager = createMockConnectionManager() as unknown as ConnectionManager;
    const services = createSessionMonitorServices(context, connectionManager);

    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('queries MON_GET_CONNECTION for Db2 sessions', async () => {
        mockRows([{ ID: 31, PID: 31, USERNAME: 'DB2INST1', DBNAME: 'SAMPLE', STATUS: 'CONNECTED' }]);

        const sessions = await db2SessionMonitorProvider.getSessions(context, services, 'SAMPLE');

        expect(sessions[0]).toMatchObject({ ID: 31, USERNAME: 'DB2INST1', DBNAME: 'SAMPLE' });
        expect(lastSql()).toContain('FROM TABLE(MON_GET_CONNECTION(NULL, -2))');
        expect(lastSql()).toContain('CURRENT SERVER');
    });

    it('queries MON_GET_ACTIVITY for Db2 running SQL', async () => {
        mockRows([{ QS_SESSIONID: 31, QS_SQL: 'SELECT * FROM STAFF', USERNAME: 'DB2INST1' }]);

        const queries = await db2SessionMonitorProvider.getQueries(context, services, 'SAMPLE');

        expect(queries[0]).toMatchObject({ QS_SESSIONID: 31, USERNAME: 'DB2INST1' });
        expect(lastSql()).toContain('FROM TABLE(MON_GET_ACTIVITY(NULL, -2)) AS a');
    });

    it('kills valid Db2 sessions with FORCE APPLICATION', async () => {
        mockedRunQueryRaw.mockResolvedValue(undefined as never);

        await db2SessionMonitorProvider.killSession(context, services, 512);

        expect(lastSql()).toContain('FORCE APPLICATION (512)');
    });

    it('cancels each running Db2 activity with WLM_CANCEL_ACTIVITY', async () => {
        mockRows([{ UOW_ID: 3, ACTIVITY_ID: 1 }]);

        await db2SessionMonitorProvider.cancelQuery!(context, services, 512);

        expect(lastSql()).toBe('CALL SYSPROC.WLM_CANCEL_ACTIVITY(512, 3, 1)');
    });

    it('reports Db2 applications without a running activity', async () => {
        mockRows([]);

        await expect(db2SessionMonitorProvider.cancelQuery!(context, services, 512)).rejects.toThrow(
            'Application 512 has no running activity to cancel.'
        );
    });

    it('rejects invalid session IDs', async () => {
        await expect(db2SessionMonitorProvider.killSession(context, services, -2)).rejects.toThrow(
            'Invalid Db2 session ID: -2'
        );
    });
});

describe('duckdbSessionMonitorProvider', () => {
    const context = createMockContext();

    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('synthesizes a current embedded DuckDB session from connection details', async () => {
        const connectionManager = createMockConnectionManager({
            database: ':memory:',
            user: 'duck-user'
        }) as unknown as ConnectionManager;
        const services = createSessionMonitorServices(context, connectionManager);

        const sessions = await duckdbSessionMonitorProvider.getSessions(context, services, 'analytics');

        expect(sessions).toHaveLength(1);
        expect(sessions[0]).toMatchObject({
            ID: 1,
            USERNAME: 'duck-user',
            DBNAME: 'analytics',
            TYPE: 'duckdb'
        });
        expect(String(sessions[0].CONNTIME)).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
        expect(mockedRunQueryRaw).not.toHaveBeenCalled();
    });

    it('returns no active query rows for embedded DuckDB monitor snapshots', async () => {
        const connectionManager = createMockConnectionManager() as unknown as ConnectionManager;
        const services = createSessionMonitorServices(context, connectionManager);

        await expect(duckdbSessionMonitorProvider.getQueries(context, services)).resolves.toEqual([]);
    });

    it('normalizes DuckDB storage fields from pragma_database_size()', async () => {
        const connectionManager = createMockConnectionManager() as unknown as ConnectionManager;
        const services = createSessionMonitorServices(context, connectionManager);
        mockRows([{ DATABASE: 'memory', SCHEMA: 'main', ALLOC_MB: '4', USED_MB: '3.5', AVG_SKEW: '0', TABLE_COUNT: '2' }]);

        const storage = await duckdbSessionMonitorProvider.getStorage(context, services);

        expect(storage[0]).toMatchObject({
            ALLOC_MB: 4,
            USED_MB: 3.5,
            AVG_SKEW: 0,
            TABLE_COUNT: 2
        });
        expect(lastSql()).toContain('FROM pragma_database_size()');
    });

    it('maps DuckDB memory resources into systemUtil rows', async () => {
        const connectionManager = createMockConnectionManager() as unknown as ConnectionManager;
        const services = createSessionMonitorServices(context, connectionManager);
        mockRows([{ TAG: 'BASE_TABLE', MEMORY_USAGE_BYTES: '2048', TEMPORARY_STORAGE_BYTES: '64' }]);

        const resources = await duckdbSessionMonitorProvider.getResources(context, services);

        expect(resources.gra).toEqual([]);
        expect(resources.sysUtilSummary).toBeNull();
        expect(resources.systemUtil[0]).toMatchObject({
            TAG: 'BASE_TABLE',
            MEMORY_USAGE_BYTES: 2048,
            TEMPORARY_STORAGE_BYTES: 64
        });
        expect(lastSql()).toContain('FROM duckdb_memory()');
    });

    it('reports unsupported session termination explicitly', async () => {
        const connectionManager = createMockConnectionManager() as unknown as ConnectionManager;
        const services = createSessionMonitorServices(context, connectionManager);

        await expect(duckdbSessionMonitorProvider.killSession(context, services, 1)).rejects.toThrow(
            'DuckDB embedded sessions cannot be terminated from the session monitor.'
        );
    });
});
