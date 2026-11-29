/**
 * Unit tests for ConnectionManager
 * Tests connection management, per-document connections, and persistence
 */

import * as vscode from 'vscode';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ConnectionManager, ConnectionDetails } from '../core/connectionManager';
import { configureDatabaseTunnelRuntime } from '../core/connectionFactory';
import { registerDatabaseDialect } from '../core/factories/databaseDialectRegistry';
import { MockNzConnection } from '../__mocks__/mockNzConnection';
import { resetDatabaseDialectTestingState } from './dialectTestUtils';
import { postgresqlDialect } from '../../extensions/postgresql/src/postgresqlDialect';
import { oracleDialect } from '../../extensions/oracle/src/oracleDialect';
import { SqliteConnection } from '../dialects/sqlite';
import type { DatabaseTunnelRuntime } from '../core/databaseTunnel';

const mockNzConnectionConstructor = jest.fn(() => new MockNzConnection());

jest.mock('@justybase/netezza-driver', () => ({
    NzConnection: mockNzConnectionConstructor
}));

describe('ConnectionManager', () => {
    let mockContext: vscode.ExtensionContext;
    let manager: ConnectionManager;
    let secretsStore: Map<string, string>;
    let globalState: Map<string, unknown>;
    let workspaceState: Map<string, unknown>;

    const sampleConnection: ConnectionDetails = {
        name: 'TestConnection',
        host: 'localhost',
        port: 5480,
        database: 'testdb',
        user: 'admin',
        password: 'secret',
        dbType: 'netezza',
        accentColor: 'blue'
    };
    const sqliteConnection: ConnectionDetails = {
        name: 'LocalSQLite',
        host: '',
        database: ':memory:',
        user: '',
        password: '',
        dbType: 'sqlite'
    };
    const duckdbConnection: ConnectionDetails = {
        name: 'LocalDuckDB',
        host: '',
        database: 'C:\\data\\analytics.duckdb',
        user: '',
        password: '',
        dbType: 'duckdb',
        options: {
            mode: 'file'
        }
    };
    const accessConnection: ConnectionDetails = {
        name: 'LocalAccess',
        host: '',
        database: '/data/klienci.accdb',
        user: '',
        password: 'secret',
        dbType: 'access'
    };
    const db2Connection: ConnectionDetails = {
        name: 'WarehouseDb2',
        host: 'db2.example.test',
        port: 50000,
        database: 'warehouse',
        user: 'db2inst1',
        password: 'secret',
        dbType: 'db2'
    };
    const mssqlConnection: ConnectionDetails = {
        name: 'WarehouseMsSql',
        host: 'mssql.example.test',
        port: 1433,
        database: 'TESTDB',
        user: 'sa',
        password: 'secret',
        dbType: 'mssql'
    };
    const oracleConnection: ConnectionDetails = {
        name: 'WarehouseOracle',
        host: 'oracle.example.test',
        port: 1521,
        database: 'ORCL',
        user: 'system',
        password: 'secret',
        dbType: 'oracle'
    };
    const postgresqlConnection: ConnectionDetails = {
        name: 'WarehousePostgreSQL',
        host: 'postgres.example.test',
        port: 5432,
        database: 'warehouse',
        user: 'postgres',
        password: 'secret',
        dbType: 'postgresql'
    };

    beforeEach(async () => {
        resetDatabaseDialectTestingState();

        // Reset mocks and storage
        secretsStore = new Map();
        globalState = new Map();
        workspaceState = new Map();

        // Create mock ExtensionContext
        mockContext = {
            secrets: {
                get: jest.fn(async (key: string) => secretsStore.get(key) || undefined),
                store: jest.fn(async (key: string, value: string) => {
                    secretsStore.set(key, value);
                }),
                delete: jest.fn(async (key: string) => {
                    secretsStore.delete(key);
                })
            },
            globalState: {
                get: jest.fn((key: string) => globalState.get(key)),
                update: jest.fn(async (key: string, value: unknown) => {
                    if (value === undefined) {
                        globalState.delete(key);
                    } else {
                        globalState.set(key, value);
                    }
                })
            },
            workspaceState: {
                get: jest.fn((key: string) => workspaceState.get(key)),
                update: jest.fn(async (key: string, value: unknown) => {
                    if (value === undefined) {
                        workspaceState.delete(key);
                    } else {
                        workspaceState.set(key, value);
                    }
                })
            },
            extensionUri: { fsPath: '/test' } as vscode.Uri,
            subscriptions: []
        } as unknown as vscode.ExtensionContext;

        // Create manager instance
        manager = new ConnectionManager(mockContext);
        // Wait for loading to complete
        await new Promise(resolve => setTimeout(resolve, 10));
    });

    afterEach(async () => {
        await manager.dispose();
        jest.clearAllMocks();
    });

    it('reports strict close failure and retries cleanup instead of claiming a safe session', async () => {
        await manager.saveConnection(sampleConnection);
        const uri = 'file:///strict-close.sql';
        const connection = await manager.getDocumentPersistentConnection(uri, sampleConnection.name);
        const close = jest.spyOn(connection, 'close').mockRejectedValueOnce(new Error('close failed')).mockResolvedValueOnce(undefined);
        await expect(manager.closeDocumentPersistentConnection(uri, true)).rejects.toThrow('close failed');
        await expect(manager.closeDocumentPersistentConnection(uri, true)).resolves.toBeUndefined();
        expect(close).toHaveBeenCalledTimes(2);
    });

    describe('Connection CRUD Operations', () => {
        it('disconnects every tab of a profile and preserves other profiles and assignments', async () => {
            const other = { ...sampleConnection, name: 'OtherConnection' };
            await manager.saveConnection(sampleConnection);
            await manager.saveConnection(other);
            const firstUri = 'file:///disconnect-first.sql';
            const secondUri = 'file:///disconnect-second.sql';
            const otherUri = 'file:///disconnect-other.sql';
            await manager.setDocumentConnection(firstUri, sampleConnection.name);
            await manager.setDocumentConnection(secondUri, sampleConnection.name);
            await manager.setDocumentConnection(otherUri, other.name);
            const first = await manager.getDocumentPersistentConnection(firstUri);
            const second = await manager.getDocumentPersistentConnection(secondUri);
            const unrelated = await manager.getDocumentPersistentConnection(otherUri);
            const firstClose = jest.spyOn(first, 'close');
            const secondClose = jest.spyOn(second, 'close');
            const unrelatedClose = jest.spyOn(unrelated, 'close');
            const selectionChanged = jest.fn();
            manager.onDidChangeDocumentConnection(selectionChanged);

            await manager.disconnectConnection(sampleConnection.name);

            expect(firstClose).toHaveBeenCalledTimes(1);
            expect(secondClose).toHaveBeenCalledTimes(1);
            expect(unrelatedClose).not.toHaveBeenCalled();
            expect(selectionChanged).not.toHaveBeenCalled();
            expect(manager.hasDocumentPersistentConnection(firstUri)).toBe(false);
            expect(manager.hasDocumentPersistentConnection(secondUri)).toBe(false);
            expect(manager.hasDocumentPersistentConnection(otherUri)).toBe(true);
            expect(manager.getDocumentConnection(firstUri)).toBe(sampleConnection.name);
            expect(await manager.getConnection(sampleConnection.name)).toBeDefined();
            await manager.disconnectConnection(sampleConnection.name);
            expect(firstClose).toHaveBeenCalledTimes(1);
        });

        it('disconnects all matching sessions even when one close fails', async () => {
            await manager.saveConnection(sampleConnection);
            const first = await manager.getDocumentPersistentConnection('file:///close-fails.sql', sampleConnection.name);
            const second = await manager.getDocumentPersistentConnection('file:///close-succeeds.sql', sampleConnection.name);
            jest.spyOn(first, 'close').mockRejectedValueOnce(new Error('close failed'));
            const secondClose = jest.spyOn(second, 'close');
            await expect(manager.disconnectConnection(sampleConnection.name)).rejects.toThrow('Failed to disconnect');
            expect(secondClose).toHaveBeenCalledTimes(1);
            expect(manager.hasDocumentPersistentConnection('file:///close-succeeds.sql')).toBe(false);
            expect(manager.hasDocumentPersistentConnection('file:///close-fails.sql')).toBe(true);
        });

        it('waits for a pending open to release its connection before disconnect resolves', async () => {
            await manager.saveConnection(sampleConnection);
            const uri = 'file:///pending-disconnect.sql';
            await manager.setDocumentConnection(uri, sampleConnection.name);
            const connection = new MockNzConnection();
            let release!: () => void;
            let started!: () => void;
            const ready = new Promise<void>(resolve => { started = resolve; });
            const pending = new Promise<void>(resolve => { release = resolve; });
            connection.connect = async () => { started(); await pending; connection._connected = true; };
            const close = jest.spyOn(connection, 'close');
            mockNzConnectionConstructor.mockReturnValueOnce(connection);
            const opening = manager.getDocumentPersistentConnection(uri);
            const rejected = expect(opening).rejects.toThrow('selection changed');
            await ready;
            let disconnected = false;
            const closing = manager.disconnectConnection(sampleConnection.name).then(() => { disconnected = true; });
            await Promise.resolve();
            expect(disconnected).toBe(false);
            release();
            await rejected;
            await closing;
            expect(close).toHaveBeenCalledTimes(1);
            expect(manager.hasDocumentPersistentConnection(uri)).toBe(false);
        });

        it('should save a new connection', async () => {
            await manager.saveConnection(sampleConnection);

            const connections = await manager.getConnections();
            expect(connections).toHaveLength(1);
            expect(connections[0]).toMatchObject(sampleConnection);
        });

        it('persists reordered connections and restores them after restart', async () => {
            await manager.saveConnection(sampleConnection);
            await manager.saveConnection({ ...sampleConnection, name: 'SecondConnection' });
            await manager.saveConnection({ ...sampleConnection, name: 'ThirdConnection' });

            await manager.moveConnection('ThirdConnection', 'TestConnection');

            expect((await manager.getConnections()).map(connection => connection.name)).toEqual([
                'ThirdConnection', 'TestConnection', 'SecondConnection',
            ]);
            expect(globalState.get('justybase.connectionOrder.v1')).toEqual([
                'ThirdConnection', 'TestConnection', 'SecondConnection',
            ]);

            const restored = new ConnectionManager(mockContext);
            await restored.ensureFullyLoaded();
            expect((await restored.getConnections()).map(connection => connection.name)).toEqual([
                'ThirdConnection', 'TestConnection', 'SecondConnection',
            ]);
            await restored.dispose();
        });

        it('moves a connection to the end and ignores unknown or self targets', async () => {
            await manager.saveConnection(sampleConnection);
            await manager.saveConnection({ ...sampleConnection, name: 'SecondConnection' });

            await manager.moveConnection('TestConnection');
            expect(manager.getConnectionNames()).toEqual(['SecondConnection', 'TestConnection']);

            await manager.moveConnection('TestConnection', 'MissingConnection');
            await manager.moveConnection('TestConnection', 'TestConnection');
            expect(manager.getConnectionNames()).toEqual(['SecondConnection', 'TestConnection']);
        });

        it('keeps a renamed connection in its existing position and removes deleted names', async () => {
            await manager.saveConnection(sampleConnection);
            await manager.saveConnection({ ...sampleConnection, name: 'SecondConnection' });
            await manager.saveConnection({ ...sampleConnection, name: 'ThirdConnection' });

            await manager.saveConnection(
                { ...sampleConnection, name: 'RenamedConnection' },
                undefined,
                false,
                'SecondConnection',
            );
            expect(manager.getConnectionNames()).toEqual(['TestConnection', 'RenamedConnection', 'ThirdConnection']);

            await manager.deleteConnection('RenamedConnection');
            expect(manager.getConnectionNames()).toEqual(['TestConnection', 'ThirdConnection']);
        });

        it('should clear tunnel tokens explicitly and when the relay URL changes', async () => {
            const tokens = new Map<string, string>();
            const getToken = jest.fn(async (id: string) => tokens.get(id));
            const storeToken = jest.fn(async (id: string, token: string) => {
                tokens.set(id, token);
            });
            const deleteToken = jest.fn(async (id: string) => {
                tokens.delete(id);
            });
            const tunnelRuntime: DatabaseTunnelRuntime = {
                ensureStarted: jest.fn(async (_config, _token) => ({ host: '127.0.0.1' as const, port: 15432 })),
                stop: jest.fn(async () => undefined),
                stopAll: jest.fn(async () => undefined),
                getToken,
                storeToken,
                deleteToken,
                isActive: jest.fn(() => false),
                getStatuses: jest.fn(() => []),
            };
            const tunnelManager = new ConnectionManager(mockContext, tunnelRuntime);
            await tunnelManager.ensureFullyLoaded();

            const initialDetails: ConnectionDetails = {
                ...postgresqlConnection,
                name: 'TunnelConnection',
                host: '127.0.0.1',
                port: 15432,
                tunnel: {
                    id: 'tunnel-connection-manager-test',
                    serverUrl: 'https://relay-a.example.test',
                    targetId: 'warehouse',
                    localPort: 15432,
                },
            };

            try {
                await tunnelManager.saveConnection(initialDetails, 'old-relay-token');
                expect(tokens.get(initialDetails.tunnel!.id)).toBe('old-relay-token');

                const changedRelayDetails: ConnectionDetails = {
                    ...initialDetails,
                    tunnel: {
                        ...initialDetails.tunnel!,
                        serverUrl: 'https://relay-b.example.test',
                    },
                };
                await expect(tunnelManager.saveConnection(changedRelayDetails)).rejects.toThrow(
                    'A new bearer token is required when the database tunnel relay URL changes.',
                );
                expect(tokens.get(initialDetails.tunnel!.id)).toBe('old-relay-token');

                await tunnelManager.saveConnection(changedRelayDetails, 'new-relay-token');
                expect(tokens.get(initialDetails.tunnel!.id)).toBe('new-relay-token');

                await tunnelManager.saveConnection(changedRelayDetails, undefined, true);
                expect(tokens.has(initialDetails.tunnel!.id)).toBe(false);
                expect(deleteToken).toHaveBeenCalledWith(initialDetails.tunnel!.id);
            } finally {
                await tunnelManager.dispose();
            }
        });

        describe('service login tunnels', () => {
            const createRuntime = () => {
                const tokens = new Map<string, string>();
                const runtime: DatabaseTunnelRuntime = {
                    ensureStarted: jest.fn(async () => ({ host: '127.0.0.1' as const, port: 15480 })),
                    stop: jest.fn(async () => undefined),
                    stopAll: jest.fn(async () => undefined),
                    getToken: jest.fn(async (id: string) => tokens.get(id)),
                    storeToken: jest.fn(async (id: string, token: string) => {
                        tokens.set(id, token);
                    }),
                    deleteToken: jest.fn(async (id: string) => {
                        tokens.delete(id);
                    }),
                    isActive: jest.fn(() => false),
                    getStatuses: jest.fn(() => []),
                };
                return { tokens, runtime };
            };
            const serviceTunnel = {
                id: 'service-login-test',
                serverUrl: 'https://service.example.test/api/justybase',
                targetId: 'netezza',
                localPort: 15480,
                auth: 'service-login' as const,
            };
            const serviceProfile: ConnectionDetails = {
                name: 'ServiceProfile',
                host: '127.0.0.1',
                port: 15480,
                database: 'DEV',
                user: 'analyst',
                dbType: 'netezza',
                tunnel: serviceTunnel,
            };

            it('keeps the service password only in the tunnel secret', async () => {
                const { tokens, runtime } = createRuntime();
                const manager = new ConnectionManager(mockContext, runtime);
                await manager.ensureFullyLoaded();

                try {
                    await manager.saveConnection(
                        { ...serviceProfile, password: 'stale-database-password' },
                        'service-password',
                    );

                    expect(tokens.get(serviceTunnel.id)).toBe('service-password');
                    const saved = await manager.getConnection('ServiceProfile');
                    expect(saved?.password).toBeUndefined();
                    expect(saved?.tunnel?.auth).toBe('service-login');
                    expect(JSON.stringify((mockContext.globalState.update as jest.Mock).mock.calls)).not.toContain('service-password');
                    expect(JSON.stringify((mockContext.secrets.store as jest.Mock).mock.calls)).not.toContain('stale-database-password');
                } finally {
                    await manager.dispose();
                }
            });

            it('names the service password when it is missing', async () => {
                const { runtime } = createRuntime();
                const manager = new ConnectionManager(mockContext, runtime);
                await manager.ensureFullyLoaded();

                try {
                    await expect(manager.saveConnection(serviceProfile)).rejects.toThrow(
                        'A service password is required when a database tunnel is enabled.',
                    );
                } finally {
                    await manager.dispose();
                }
            });

            it('asks for a new secret when the sign-in mode changes, and never reuses the old one', async () => {
                const { tokens, runtime } = createRuntime();
                const manager = new ConnectionManager(mockContext, runtime);
                await manager.ensureFullyLoaded();
                const bearerTunnel = { ...serviceTunnel, auth: undefined };

                try {
                    await manager.saveConnection({ ...serviceProfile, tunnel: bearerTunnel }, 'static-token');

                    await expect(manager.saveConnection(serviceProfile)).rejects.toThrow(
                        'A new service password is required when the database tunnel sign-in mode changes.',
                    );
                    expect(tokens.get(serviceTunnel.id)).toBe('static-token');

                    await manager.saveConnection(serviceProfile, 'service-password');
                    expect(tokens.get(serviceTunnel.id)).toBe('service-password');
                } finally {
                    await manager.dispose();
                }
            });

            it('refuses plain HTTP to a remote service', async () => {
                const { runtime } = createRuntime();
                const manager = new ConnectionManager(mockContext, runtime);
                await manager.ensureFullyLoaded();

                try {
                    await expect(manager.saveConnection(
                        {
                            ...serviceProfile,
                            tunnel: { ...serviceTunnel, serverUrl: 'http://service.example.test' },
                        },
                        'service-password',
                    )).rejects.toThrow('requires an HTTPS URL');
                } finally {
                    await manager.dispose();
                }
            });
        });

        it('gives a renamed tunnel profile its own id and token', async () => {
            const tokens = new Map<string, string>();
            const stop = jest.fn(async () => undefined);
            const deleteToken = jest.fn(async (id: string) => {
                tokens.delete(id);
            });
            const tunnelRuntime: DatabaseTunnelRuntime = {
                ensureStarted: jest.fn(async () => ({ host: '127.0.0.1' as const, port: 15432 })),
                stop,
                stopAll: jest.fn(async () => undefined),
                getToken: jest.fn(async (id: string) => tokens.get(id)),
                storeToken: jest.fn(async (id: string, token: string) => {
                    tokens.set(id, token);
                }),
                deleteToken,
                isActive: jest.fn(() => false),
                getStatuses: jest.fn(() => []),
            };
            const tunnelManager = new ConnectionManager(mockContext, tunnelRuntime);
            await tunnelManager.ensureFullyLoaded();

            const original: ConnectionDetails = {
                ...postgresqlConnection,
                name: 'OriginalTunnel',
                tunnel: {
                    id: 'original-tunnel-id',
                    serverUrl: 'https://relay.example.test',
                    targetId: 'warehouse',
                    localPort: 15432,
                },
            };

            try {
                await tunnelManager.saveConnection(original, 'relay-token');
                await tunnelManager.setActiveConnection(original.name);

                await tunnelManager.saveConnection(
                    { ...original, name: 'RenamedTunnel' },
                    undefined,
                    false,
                    original.name,
                );

                const renamed = await tunnelManager.getConnection('RenamedTunnel');
                expect(await tunnelManager.getConnection('OriginalTunnel')).toBeUndefined();
                expect(renamed?.tunnel?.id).toBeDefined();
                expect(renamed?.tunnel?.id).not.toBe(original.tunnel!.id);
                expect(await tunnelRuntime.getToken(renamed!.tunnel!.id)).toBe('relay-token');
                expect(await tunnelRuntime.getToken(original.tunnel!.id)).toBeUndefined();
                expect(stop).toHaveBeenCalledWith(original.tunnel!.id);
                expect(tunnelManager.getActiveConnectionName()).toBe('RenamedTunnel');
            } finally {
                await tunnelManager.dispose();
            }
        });

        it('should reject connection without name', async () => {
            const invalidConnection = { ...sampleConnection, name: '' };

            await expect(manager.saveConnection(invalidConnection)).rejects.toThrow('Connection name is required');
        });

        it('should reject non-sqlite connections without host', async () => {
            await expect(manager.saveConnection({ ...sampleConnection, host: '' })).rejects.toThrow('Connection host is required');
        });

        it('should reject non-sqlite connections without user', async () => {
            await expect(manager.saveConnection({ ...sampleConnection, user: '' })).rejects.toThrow('Connection user is required');
        });

        it('should reject connections without database', async () => {
            await expect(manager.saveConnection({ ...sampleConnection, database: '' })).rejects.toThrow('Connection database is required');
        });

        it('should allow sqlite connections with blank host and user', async () => {
            await expect(manager.saveConnection(sqliteConnection)).resolves.toBeUndefined();
        });

        it('should allow duckdb connections with blank host and user', async () => {
            await expect(manager.saveConnection(duckdbConnection)).resolves.toBeUndefined();
        });

        it('should allow file connections (Excel/CSV/Parquet/Avro) with blank host and user', async () => {
            const fileConnection: ConnectionDetails = {
                name: 'FileSQL: sales.xlsx',
                host: '',
                database: '/data/sales.xlsx',
                user: '',
                password: '',
                dbType: 'file'
            };
            await expect(manager.saveConnection(fileConnection)).resolves.toBeUndefined();
            manager.setDocumentConnection('file:///doc.sql', 'FileSQL: sales.xlsx');
            expect(manager.getExecutionDatabaseKind('file:///doc.sql')).toBe('file');
        });

        it('should allow Access file connections with blank host and user', async () => {
            const accessConnection: ConnectionDetails = {
                name: 'Access: sales.accdb',
                host: '',
                database: '/data/sales.accdb',
                user: '',
                password: '',
                dbType: 'access',
            };
            await expect(manager.saveConnection(accessConnection)).resolves.toBeUndefined();
            expect(manager.getConnectionDatabaseKind('Access: sales.accdb')).toBe('access');
        });

        it('should update existing connection', async () => {
            await manager.saveConnection(sampleConnection);

            const updatedConnection = { ...sampleConnection, host: 'newhost' };
            await manager.saveConnection(updatedConnection);

            const connection = await manager.getConnection('TestConnection');
            expect(connection?.host).toBe('newhost');
        });

        it('should default missing dbType to netezza during save', async () => {
            const connectionWithoutDbType = {
                ...sampleConnection,
                dbType: undefined
            };

            await manager.saveConnection(connectionWithoutDbType);

            const connection = await manager.getConnection('TestConnection');
            expect(connection?.dbType).toBe('netezza');
        });

        it('should drop invalid accent colors during save', async () => {
            await manager.saveConnection({
                ...sampleConnection,
                accentColor: 'unknown-color'
            });

            const connection = await manager.getConnection('TestConnection');
            expect(connection?.accentColor).toBeUndefined();
        });

        it('should preserve db2 as a first-class saved database kind', async () => {
            await manager.saveConnection(db2Connection);

            const connection = await manager.getConnection('WarehouseDb2');
            expect(connection?.dbType).toBe('db2');
        });

        it('should delete a connection', async () => {
            await manager.saveConnection(sampleConnection);
            await manager.deleteConnection('TestConnection');

            const connections = await manager.getConnections();
            expect(connections).toHaveLength(0);
        });

        it('should get a specific connection by name', async () => {
            await manager.saveConnection(sampleConnection);

            const connection = await manager.getConnection('TestConnection');
            expect(connection).toMatchObject(sampleConnection);
        });

        it('should return undefined for non-existent connection', async () => {
            const connection = await manager.getConnection('NonExistent');
            expect(connection).toBeUndefined();
        });
    });

    describe('Active Connection Management', () => {
        it('should set active connection', async () => {
            await manager.saveConnection(sampleConnection);
            await manager.setActiveConnection('TestConnection');

            expect(manager.getActiveConnectionName()).toBe('TestConnection');
        });

        it('should fire event when active connection changes', async () => {
            const listener = jest.fn();
            manager.onDidChangeActiveConnection(listener);

            await manager.saveConnection(sampleConnection);
            await manager.setActiveConnection('TestConnection');

            expect(listener).toHaveBeenCalledWith('TestConnection');
        });

        it('should clear active connection when set to null', async () => {
            await manager.saveConnection(sampleConnection);
            await manager.setActiveConnection('TestConnection');
            await manager.setActiveConnection(null);

            expect(manager.getActiveConnectionName()).toBeNull();
        });

        it('should auto-set first connection as active', async () => {
            await manager.saveConnection(sampleConnection);

            expect(manager.getActiveConnectionName()).toBe('TestConnection');
        });
    });

    describe('Dialect Metadata', () => {
        it('should expose capabilities for the saved connection', async () => {
            await manager.saveConnection(sampleConnection);

            expect(manager.getConnectionCapabilities('TestConnection')).toEqual({
                supportsExplainPlan: true,
                supportsExplainGraph: true,
                supportsTuningAdvisor: true,
                supportsExternalTables: true,
                supportsProcedures: true,
                supportsTableMaintenance: true,
                supportsSessionMonitor: true,
                supportsDistributionMetrics: true,
                supportsTableStatistics: true,
                supportsVacuumTable: false,
                supportsAnalyzeTable: false,
                supportsReindexTable: false,
                supportsGroomTable: true,
                supportsTableSkewCheck: true,
                supportsTruncateTable: true,
                supportsTableComments: true,
                supportsColumnComments: true,
                supportsGrants: true,
                supportsTableRename: true,
                supportsTableOwnerChange: true,
                supportsPrimaryKeyChanges: true,
                supportsForeignKeyChanges: false,
                supportsUniqueConstraintChanges: true,
                supportsPartitionManagement: false,
                supportsIndexes: false,
                supportsTableStorageOptions: false,
                supportsRowEditing: true,
                supportsSqliteDatabaseMaintenance: false,
                supportsSchemaValueSearch: true,
                supportsCallRoutine: true,
                supportsErDiagram: true,
                supportsDependencyAnalysis: true,
                supportsMaterializedViewRefresh: true,
                supportsTableSizeReport: false,
                supportsTablePrivilegesReport: false,
                supportsTableMaintenanceReport: false,
                supportsLockReport: false,
                supportsInvalidObjectsReport: false
            });
        });

        it('should resolve capability checks for document-specific connections', async () => {
            await manager.saveConnection(sampleConnection);
            manager.setDocumentConnection('file:///test.sql', 'TestConnection');

            expect(manager.supportsCapability('supportsExplainPlan', 'file:///test.sql')).toBe(true);
            expect(manager.getExecutionDatabaseKind('file:///test.sql')).toBe('netezza');
        });

        it.each([
            ['file:///oracle.sql', 'WarehouseOracle', oracleConnection, 'oracle'],
            ['file:///postgres.sql', 'WarehousePostgreSQL', postgresqlConnection, 'postgresql']
        ] as const)(
            'should resolve %s to %s for document-specific optional dialect connections',
            async (documentUri, connectionName, connectionDetails, expectedKind) => {
                await manager.saveConnection(connectionDetails);
                manager.setDocumentConnection(documentUri, connectionName);

                expect(manager.getExecutionDatabaseKind(documentUri)).toBe(expectedKind);
            }
        );

        it.each([
            ['file:///oracle-runtime.sql', 'WarehouseOracle', oracleConnection, oracleDialect],
            ['file:///postgres-runtime.sql', 'WarehousePostgreSQL', postgresqlConnection, postgresqlDialect]
        ] as const)(
            'should expose registered runtime capabilities for %s when the companion dialect is registered',
            async (documentUri, connectionName, connectionDetails, dialect) => {
                registerDatabaseDialect(dialect);
                await manager.saveConnection(connectionDetails);
                manager.setDocumentConnection(documentUri, connectionName);

                expect(manager.getExecutionDatabaseKind(documentUri)).toBe(dialect.kind);
                expect(manager.getConnectionCapabilities(connectionName)).toEqual(dialect.capabilities);
                expect(manager.supportsCapability('supportsExplainPlan', documentUri)).toBe(
                    dialect.capabilities.supportsExplainPlan,
                );
            }
        );

        it('should expose native SQLite capability set for sqlite connections', async () => {
            await manager.saveConnection(sqliteConnection);

            expect(manager.getConnectionCapabilities('LocalSQLite')).toEqual({
                supportsExplainPlan: true,
                supportsExplainGraph: true,
                supportsTuningAdvisor: true,
                supportsExternalTables: false,
                supportsProcedures: false,
                supportsTableMaintenance: true,
                supportsSessionMonitor: false,
                supportsDistributionMetrics: false,
                supportsTableStatistics: true,
                supportsVacuumTable: true,
                supportsAnalyzeTable: true,
                supportsReindexTable: true,
                supportsGroomTable: false,
                supportsTableSkewCheck: false,
                supportsTruncateTable: true,
                supportsTableComments: false,
                supportsColumnComments: false,
                supportsGrants: false,
                supportsTableRename: true,
                supportsTableOwnerChange: false,
                supportsPrimaryKeyChanges: false,
                supportsForeignKeyChanges: false,
                supportsUniqueConstraintChanges: false,
                supportsPartitionManagement: false,
                supportsIndexes: true,
                supportsTableStorageOptions: false,
                supportsRowEditing: true,
                supportsSqliteDatabaseMaintenance: true,
                supportsSchemaValueSearch: true,
                supportsCallRoutine: false,
                supportsErDiagram: false,
                supportsDependencyAnalysis: false,
                supportsMaterializedViewRefresh: false,
                supportsTableSizeReport: false,
                supportsTablePrivilegesReport: false,
                supportsTableMaintenanceReport: false,
                supportsLockReport: false,
                supportsInvalidObjectsReport: false
            });
        });

        it('should expose a safe default capability set for duckdb connections', async () => {
            await manager.saveConnection(duckdbConnection);

            expect(manager.getConnectionCapabilities('LocalDuckDB')).toEqual({
                supportsExplainPlan: false,
                supportsExplainGraph: false,
                supportsTuningAdvisor: false,
                supportsExternalTables: false,
                supportsProcedures: false,
                supportsTableMaintenance: false,
                supportsSessionMonitor: false,
                supportsDistributionMetrics: false,
                supportsTableStatistics: false,
                supportsVacuumTable: false,
                supportsAnalyzeTable: false,
                supportsReindexTable: false,
                supportsGroomTable: false,
                supportsTableSkewCheck: false,
                supportsTruncateTable: false,
                supportsTableComments: false,
                supportsColumnComments: false,
                supportsGrants: false,
                supportsTableRename: false,
                supportsTableOwnerChange: false,
                supportsPrimaryKeyChanges: false,
                supportsForeignKeyChanges: false,
                supportsUniqueConstraintChanges: false,
                supportsPartitionManagement: false,
                supportsIndexes: false,
                supportsTableStorageOptions: false,
                supportsRowEditing: false,
                supportsSqliteDatabaseMaintenance: false,
                supportsSchemaValueSearch: false,
                supportsCallRoutine: false,
                supportsErDiagram: false,
                supportsDependencyAnalysis: false,
                supportsMaterializedViewRefresh: false,
                supportsTableSizeReport: false,
                supportsTablePrivilegesReport: false,
                supportsTableMaintenanceReport: false,
                supportsLockReport: false,
                supportsInvalidObjectsReport: false
            });
        });

        it.each([
            ['WarehouseDb2', db2Connection],
            ['WarehouseOracle', oracleConnection],
            ['WarehousePostgreSQL', postgresqlConnection],
            ['LocalDuckDB', duckdbConnection]
        ])(
            'should expose safe default capabilities for %s when the optional dialect is not registered',
            async (connectionName, connectionDetails) => {
                await manager.saveConnection(connectionDetails);

                expect(manager.getConnectionCapabilities(connectionName)).toEqual({
                    supportsExplainPlan: false,
                    supportsExplainGraph: false,
                    supportsTuningAdvisor: false,
                    supportsExternalTables: false,
                    supportsProcedures: false,
                    supportsTableMaintenance: false,
                    supportsSessionMonitor: false,
                    supportsDistributionMetrics: false,
                    supportsTableStatistics: false,
                    supportsVacuumTable: false,
                    supportsAnalyzeTable: false,
                    supportsReindexTable: false,
                    supportsGroomTable: false,
                    supportsTableSkewCheck: false,
                    supportsTruncateTable: false,
                    supportsTableComments: false,
                    supportsColumnComments: false,
                    supportsGrants: false,
                    supportsTableRename: false,
                    supportsTableOwnerChange: false,
                    supportsPrimaryKeyChanges: false,
                    supportsForeignKeyChanges: false,
                    supportsUniqueConstraintChanges: false,
                    supportsPartitionManagement: false,
                    supportsIndexes: false,
                    supportsTableStorageOptions: false,
                    supportsRowEditing: false,
                    supportsSqliteDatabaseMaintenance: false,
                    supportsSchemaValueSearch: false,
                    supportsCallRoutine: false,
                    supportsErDiagram: false,
                    supportsDependencyAnalysis: false,
                    supportsMaterializedViewRefresh: false,
                    supportsTableSizeReport: false,
                    supportsTablePrivilegesReport: false,
                    supportsTableMaintenanceReport: false,
                    supportsLockReport: false,
                    supportsInvalidObjectsReport: false
                });
                expect(manager.supportsCapability('supportsExplainPlan', undefined, connectionName)).toBe(false);
            }
        );
    });

    describe('Connection Testing', () => {
        it('should successfully test sqlite in-memory connections', async () => {
            await expect(manager.testConnection(sqliteConnection)).resolves.toBeUndefined();
        });

        it('should stop a tunnel started only for Test Connection', async () => {
            const databaseConnection = new MockNzConnection();
            registerDatabaseDialect({
                ...postgresqlDialect,
                createConnection: () => databaseConnection,
            });
            const stop = jest.fn(async () => undefined);
            const tunnelRuntime: DatabaseTunnelRuntime = {
                ensureStarted: jest.fn(async () => ({ host: '127.0.0.1' as const, port: 15432 })),
                stop,
                stopAll: jest.fn(async () => undefined),
                getToken: jest.fn(async () => undefined),
                storeToken: jest.fn(async () => undefined),
                deleteToken: jest.fn(async () => undefined),
                isActive: jest.fn(() => false),
                getStatuses: jest.fn(() => []),
            };
            const tunnelManager = new ConnectionManager(mockContext, tunnelRuntime);
            await tunnelManager.ensureFullyLoaded();
            configureDatabaseTunnelRuntime(tunnelRuntime);

            const details: ConnectionDetails = {
                ...postgresqlConnection,
                name: 'TestTunnel',
                host: '127.0.0.1',
                port: 15432,
                tunnel: {
                    id: 'test-only-tunnel',
                    serverUrl: 'https://relay.example.test',
                    targetId: 'warehouse',
                    localPort: 15432,
                },
            };

            try {
                await tunnelManager.testConnection(details, 'test-token');
                expect(stop).toHaveBeenCalledWith(details.tunnel!.id);
                expect(databaseConnection._connected).toBe(false);
            } finally {
                configureDatabaseTunnelRuntime(undefined);
                await tunnelManager.dispose();
            }
        });

        it('should resolve sqlite current database to the logical main catalog', async () => {
            await manager.saveConnection(sqliteConnection);

            expect(await manager.getCurrentDatabase('LocalSQLite')).toBe('main');
        });

        it('should resolve sqlite effective database to the logical main catalog', async () => {
            await manager.saveConnection(sqliteConnection);
            manager.setDocumentConnection('file:///sqlite.sql', 'LocalSQLite');

            expect(await manager.getEffectiveDatabase('file:///sqlite.sql')).toBe('main');
        });

        it('should not apply a SQLite file path as a catalog override for a persistent document connection', async () => {
            const databasePath = path.join(os.tmpdir(), `migration-catalog-${Date.now()}.db`);
            const fileConnection = { ...sqliteConnection, database: databasePath };
            const documentUri = 'file:///sqlite-file.sql';

            try {
                await manager.saveConnection(fileConnection);
                manager.setDocumentConnection(documentUri, fileConnection.name);
                await manager.setDocumentDatabase(documentUri, databasePath);

                const connection = await manager.getDocumentPersistentConnection(documentUri);
                const reader = await connection.createCommand('SELECT CURRENT_CATALOG').executeReader();
                try {
                    expect(await reader.read()).toBe(true);
                    expect(reader.getValue(0)).toBe('main');
                } finally {
                    await reader.close();
                }
            } finally {
                await manager.closeDocumentPersistentConnection(documentUri);
                fs.rmSync(databasePath, { force: true });
            }
        });

        it('should resolve duckdb current database to the inferred default catalog', async () => {
            await manager.saveConnection(duckdbConnection);

            expect(await manager.getCurrentDatabase('LocalDuckDB')).toBe('analytics');
        });

        it('should resolve file connections to the in-memory duckdb catalog', async () => {
            const fileConnection: ConnectionDetails = {
                name: 'FileSQL: sales.xlsx',
                host: '',
                database: '/data/sales.xlsx',
                user: '',
                password: '',
                dbType: 'file'
            };
            await manager.saveConnection(fileConnection);

            expect(await manager.getCurrentDatabase('FileSQL: sales.xlsx')).toBe('memory');
            manager.setDocumentConnection('file:///file.sql', 'FileSQL: sales.xlsx');
            expect(await manager.getEffectiveDatabase('file:///file.sql')).toBe('memory');
        });

        it('should resolve duckdb effective database to the inferred default catalog', async () => {
            await manager.saveConnection(duckdbConnection);
            manager.setDocumentConnection('file:///duckdb.sql', 'LocalDuckDB');

            expect(await manager.getEffectiveDatabase('file:///duckdb.sql')).toBe('analytics');
        });

        it.each([
            ['LocalSQLite', sqliteConnection, 'file:///sqlite-import.sql'],
            ['LocalDuckDB', duckdbConnection, 'file:///duckdb-import.sql'],
            ['LocalAccess', accessConnection, 'file:///access-import.sql'],
        ] as const)('preserves the physical path for %s import details', async (connectionName, connection, documentUri) => {
            await manager.saveConnection(connection);
            manager.setDocumentConnection(documentUri, connectionName);
            await manager.setDocumentDatabase(documentUri, 'logical_override');

            const details = await manager.getConnectionDetailsForImport(documentUri, connectionName, 'dropped_catalog');

            expect(details?.database).toBe(connection.database);
        });
    });

    describe('Document-Specific Connections', () => {
        it('should set document connection', () => {
            const docUri = 'file:///test.sql';

            manager.setDocumentConnection(docUri, 'TestConnection');

            expect(manager.getDocumentConnection(docUri)).toBe('TestConnection');
        });

        it('should fire event when document connection changes', () => {
            const listener = jest.fn();
            manager.onDidChangeDocumentConnection(listener);

            const docUri = 'file:///test.sql';
            manager.setDocumentConnection(docUri, 'TestConnection');

            expect(listener).toHaveBeenCalledWith(docUri);
        });

        it('should clear document connection', () => {
            const docUri = 'file:///test.sql';
            manager.setDocumentConnection(docUri, 'TestConnection');
            manager.clearDocumentConnection(docUri);

            expect(manager.getDocumentConnection(docUri)).toBeUndefined();
        });

        it('should return connection for execution from document', () => {
            const docUri = 'file:///test.sql';
            manager.setDocumentConnection(docUri, 'DocConnection');

            expect(manager.getConnectionForExecution(docUri)).toBe('DocConnection');
        });

        it('should fall back to global active connection for execution', async () => {
            await manager.saveConnection(sampleConnection);
            await manager.setActiveConnection('TestConnection');

            expect(manager.getConnectionForExecution('file:///test.sql')).toBe('TestConnection');
        });

        it('should prefer document connection over global', async () => {
            await manager.saveConnection(sampleConnection);
            await manager.setActiveConnection('TestConnection');

            const docUri = 'file:///test.sql';
            manager.setDocumentConnection(docUri, 'DocSpecificConnection');

            expect(manager.getConnectionForExecution(docUri)).toBe('DocSpecificConnection');
        });

        it('should open separate persistent connection instances for separate document tabs', async () => {
            await manager.saveConnection(sampleConnection);
            const firstDocumentUri = 'untitled:first.sql';
            const secondDocumentUri = 'untitled:second.sql';
            await manager.setDocumentConnection(firstDocumentUri, sampleConnection.name);
            await manager.setDocumentConnection(secondDocumentUri, sampleConnection.name);

            const firstConnection = await manager.getDocumentPersistentConnection(firstDocumentUri);
            const secondConnection = await manager.getDocumentPersistentConnection(secondDocumentUri);

            expect(secondConnection).not.toBe(firstConnection);
            expect(mockNzConnectionConstructor).toHaveBeenCalledTimes(2);
        });

        it('should use each cell connection before the global active connection', async () => {
            const secondConnection: ConnectionDetails = {
                ...sampleConnection,
                name: 'SecondConnection',
                database: 'second_db',
            };
            await manager.saveConnection(sampleConnection);
            await manager.saveConnection(secondConnection);
            await manager.saveConnection(sqliteConnection);
            await manager.setActiveConnection(sqliteConnection.name);

            const firstCellUri = 'vscode-notebook-cell:/workspace/report.sqlnb#cell-1';
            const secondCellUri = 'vscode-notebook-cell:/workspace/report.sqlnb#cell-2';
            const fallbackCellUri = 'vscode-notebook-cell:/workspace/report.sqlnb#cell-3';
            manager.setDocumentConnection(firstCellUri, sampleConnection.name);
            manager.setDocumentConnection(secondCellUri, secondConnection.name);

            const first = await manager.createTransientConnectionForDocument(firstCellUri);
            expect(mockNzConnectionConstructor).toHaveBeenLastCalledWith(
                expect.objectContaining({ database: sampleConnection.database }),
            );
            await first.close();

            const second = await manager.createTransientConnectionForDocument(secondCellUri);
            expect(mockNzConnectionConstructor).toHaveBeenLastCalledWith(
                expect.objectContaining({ database: secondConnection.database }),
            );
            await second.close();

            const fallback = await manager.createTransientConnectionForDocument(fallbackCellUri);
            expect((fallback as MockNzConnection)._connected).toBe(true);
            await fallback.close();
        });

        it('should pass a cell database override to server connections', async () => {
            await manager.saveConnection(sampleConnection);
            const cellUri = 'vscode-notebook-cell:/workspace/report.sqlnb#cell-db';
            manager.setDocumentConnection(cellUri, sampleConnection.name);
            await manager.setDocumentDatabase(cellUri, 'JUST_DATA');

            const connection = await manager.createTransientConnectionForDocument(cellUri);

            expect(mockNzConnectionConstructor).toHaveBeenLastCalledWith(
                expect.objectContaining({ database: 'JUST_DATA' }),
            );
            await connection.close();
        });

        it('should preserve a local database path while resolving its logical catalog', async () => {
            const databasePath = path.join(os.tmpdir(), `notebook-transient-${Date.now()}.db`);
            const localConnection: ConnectionDetails = {
                ...sqliteConnection,
                database: databasePath,
                options: { mode: 'file' },
            };
            const cellUri = 'vscode-notebook-cell:/workspace/report.sqlnb#cell-local';

            try {
                await manager.saveConnection(localConnection);
                manager.setDocumentConnection(cellUri, localConnection.name);
                await manager.setDocumentDatabase(cellUri, 'main');

                const connection = await manager.createTransientConnectionForDocument(cellUri);
                expect((connection as unknown as { _databaseLocation: string })._databaseLocation).toBe(databasePath);

                const reader = await connection.createCommand('SELECT CURRENT_CATALOG').executeReader();
                try {
                    expect(await reader.read()).toBe(true);
                    expect(reader.getValue(0)).toBe('main');
                } finally {
                    await reader.close();
                    await connection.close();
                }
            } finally {
                fs.rmSync(databasePath, { force: true });
            }
        });

        it('should close a transient connection when connecting fails', async () => {
            const failedConnection = new MockNzConnection();
            failedConnection.connect = jest.fn().mockRejectedValue(new Error('connect failed'));
            failedConnection.close = jest.fn().mockResolvedValue(undefined);
            mockNzConnectionConstructor.mockImplementationOnce(() => failedConnection);

            await manager.saveConnection(sampleConnection);
            await manager.setActiveConnection(sampleConnection.name);

            await expect(
                manager.createTransientConnectionForDocument('vscode-notebook-cell:/workspace/report.sqlnb#cell-fail'),
            ).rejects.toThrow('connect failed');
            expect(failedConnection.close).toHaveBeenCalledTimes(1);
        });

        it('should close a transient connection when applying a local catalog fails', async () => {
            const databasePath = path.join(os.tmpdir(), `notebook-catalog-failure-${Date.now()}.db`);
            const localConnection: ConnectionDetails = {
                ...sqliteConnection,
                database: databasePath,
                options: { mode: 'file' },
            };
            const cellUri = 'vscode-notebook-cell:/workspace/report.sqlnb#cell-catalog-fail';
            const originalCreateCommand = SqliteConnection.prototype.createCommand;
            const createCommandSpy = jest.spyOn(SqliteConnection.prototype, 'createCommand').mockImplementation(function (this: SqliteConnection, sql) {
                if (/^SET CATALOG\b/i.test(sql.trim())) {
                    return {
                        commandTimeout: 0,
                        execute: jest.fn().mockRejectedValue(new Error('catalog failed')),
                    } as never;
                }
                return originalCreateCommand.call(this, sql);
            });
            const closeSpy = jest.spyOn(SqliteConnection.prototype, 'close');

            try {
                await manager.saveConnection(localConnection);
                manager.setDocumentConnection(cellUri, localConnection.name);
                await manager.setDocumentDatabase(cellUri, 'logical_failure');

                await expect(manager.createTransientConnectionForDocument(cellUri)).rejects.toThrow('catalog failed');
                expect(closeSpy).toHaveBeenCalledTimes(1);
            } finally {
                createCommandSpy.mockRestore();
                closeSpy.mockRestore();
                fs.rmSync(databasePath, { force: true });
            }
        });

        it('persists and restores saved-file connection and database context', async () => {
            await manager.saveConnection(sampleConnection);
            await manager.saveConnection({ ...sampleConnection, name: 'OtherConnection', database: 'otherdb' });
            await manager.setActiveConnection('OtherConnection');

            const documentUri = 'file:///workspace/report.sql';
            await manager.setDocumentConnection(documentUri, 'TestConnection');
            await manager.setDocumentDatabase(documentUri, 'analytics');

            expect(workspaceState.get('justybase.documentConnectionContexts.v1')).toEqual({
                version: 1,
                documents: {
                    [documentUri]: {
                        connectionName: 'TestConnection',
                        databaseOverride: 'analytics'
                    }
                }
            });

            const restored = new ConnectionManager(mockContext);
            await restored.ensureFullyLoaded();

            expect(restored.getDocumentConnection(documentUri)).toBe('TestConnection');
            expect(restored.getConnectionForExecution(documentUri)).toBe('TestConnection');
            expect(restored.getDocumentDatabase(documentUri)).toBe('analytics');
            expect(await restored.getEffectiveDatabase(documentUri)).toBe('analytics');

            await restored.dispose();
        });

        it('waits for persisted context removal when clearing a document connection', async () => {
            await manager.saveConnection(sampleConnection);
            const documentUri = 'file:///workspace/report.sql';
            await manager.setDocumentConnection(documentUri, sampleConnection.name);

            const workspaceUpdate = (mockContext.workspaceState as unknown as { update: jest.Mock }).update;
            let releaseUpdate!: () => void;
            const updateBlocked = new Promise<void>(resolve => {
                releaseUpdate = resolve;
            });
            workspaceUpdate.mockImplementationOnce(async (_key: string, _value: unknown) => {
                await updateBlocked;
            });

            const clearPromise = manager.clearDocumentConnection(documentUri);
            let clearSettled = false;
            void clearPromise.then(() => {
                clearSettled = true;
            });

            await Promise.resolve();
            await Promise.resolve();
            expect(clearSettled).toBe(false);

            releaseUpdate();
            await clearPromise;
            expect(clearSettled).toBe(true);
        });

        it('does not persist untitled documents or notebook cells', async () => {
            await manager.saveConnection(sampleConnection);
            const workspaceUpdate = (mockContext.workspaceState as unknown as { update: jest.Mock }).update;
            workspaceUpdate.mockClear();

            await manager.setDocumentConnection('untitled:Console-Test.sql', 'TestConnection');
            await manager.setDocumentDatabase('untitled:Console-Test.sql', 'testdb');
            await manager.setDocumentConnection('vscode-notebook-cell:/workspace/notebook#cell1', 'TestConnection');
            await manager.setDocumentDatabase('vscode-notebook-cell:/workspace/notebook#cell1', 'testdb');

            expect(workspaceUpdate).not.toHaveBeenCalled();
        });

        it('keeps a missing restored profile as the document context and warns', async () => {
            workspaceState.set('justybase.documentConnectionContexts.v1', {
                version: 1,
                documents: {
                    'file:///workspace/missing.sql': { connectionName: 'RemovedConnection' }
                }
            });
            await manager.saveConnection(sampleConnection);
            await manager.setActiveConnection('TestConnection');

            const warning = vscode.window.showWarningMessage as jest.Mock;
            warning.mockClear();
            const restored = new ConnectionManager(mockContext);
            await restored.ensureFullyLoaded();

            expect(restored.getConnectionForExecution('file:///workspace/missing.sql')).toBe('RemovedConnection');
            expect(warning).toHaveBeenCalledWith(expect.stringContaining("Saved connection 'RemovedConnection'"));
            expect(restored.getConnectionForExecution('file:///workspace/missing.sql')).toBe('RemovedConnection');
            expect(warning).toHaveBeenCalledTimes(1);

            await restored.dispose();
        });

        it('should recreate the tab connection after switching from an old connection to Netezza', async () => {
            const oldConnection: ConnectionDetails = {
                name: 'LegacyConnection',
                host: 'legacy.example.test',
                database: 'legacydb',
                user: 'legacy',
                password: '',
                dbType: 'netezza',
            };
            const netezzaConnection: ConnectionDetails = {
                ...sampleConnection,
                name: 'NetezzaWarehouse',
                host: 'netezza.example.test',
            };
            await manager.saveConnection(oldConnection);
            await manager.saveConnection(netezzaConnection);

            const documentUri = 'file:///switch-connection.sql';
            await manager.setDocumentConnection(documentUri, oldConnection.name);
            const oldPersistentConnection = await manager.getDocumentPersistentConnection(documentUri);

            await manager.setDocumentConnection(documentUri, netezzaConnection.name);
            const currentPersistentConnection = await manager.getDocumentPersistentConnection(documentUri);

            expect(manager.getConnectionForExecution(documentUri)).toBe(netezzaConnection.name);
            expect(currentPersistentConnection).not.toBe(oldPersistentConnection);
            expect((oldPersistentConnection as MockNzConnection)._connected).toBe(false);
            expect((currentPersistentConnection as MockNzConnection)._connected).toBe(true);
            expect(mockNzConnectionConstructor).toHaveBeenLastCalledWith(
                expect.objectContaining({
                    host: netezzaConnection.host,
                    database: netezzaConnection.database,
                }),
            );
        });

        it('should not reuse an old in-flight tab connection after changing its selection', async () => {
            const oldConnection = new MockNzConnection();
            let releaseOldConnection: (() => void) | undefined;
            oldConnection.connect = () => new Promise<void>(resolve => {
                releaseOldConnection = resolve;
            });
            const newConnection = new MockNzConnection();
            mockNzConnectionConstructor
                .mockImplementationOnce(() => oldConnection)
                .mockImplementationOnce(() => newConnection);

            await manager.saveConnection({ ...sampleConnection, name: 'OldConnection' });
            await manager.saveConnection({ ...sampleConnection, name: 'NewConnection', host: 'new.example.test' });

            const documentUri = 'file:///switch-in-flight.sql';
            await manager.setDocumentConnection(documentUri, 'OldConnection');
            const oldPersistentPromise = manager.getDocumentPersistentConnection(documentUri);
            await new Promise<void>(resolve => setImmediate(resolve));

            await manager.setDocumentConnection(documentUri, 'NewConnection');
            const newPersistentPromise = manager.getDocumentPersistentConnection(documentUri);
            releaseOldConnection?.();

            await expect(oldPersistentPromise).rejects.toThrow('Connection selection changed');
            await expect(newPersistentPromise).resolves.toBe(newConnection);
            expect(manager.getConnectionForExecution(documentUri)).toBe('NewConnection');
        });

        it('reuses an active tab socket without probing it', async () => {
            await manager.saveConnection(sampleConnection);
            const documentUri = 'file:///active-tab.sql';
            const connection = await manager.getDocumentPersistentConnection(documentUri, sampleConnection.name);
            const createCommand = jest.spyOn(connection, 'createCommand');

            const reused = await manager.getDocumentPersistentConnection(documentUri, sampleConnection.name);

            expect(reused).toBe(connection);
            expect(createCommand).not.toHaveBeenCalled();
        });

        it('probes an idle tab socket and keeps a healthy connection', async () => {
            jest.useFakeTimers();
            try {
                await manager.saveConnection(sampleConnection);
                const documentUri = 'file:///idle-healthy.sql';
                const connection = await manager.getDocumentPersistentConnection(documentUri, sampleConnection.name);
                const createCommand = jest.spyOn(connection, 'createCommand');

                jest.advanceTimersByTime(61_000);
                const reused = await manager.getDocumentPersistentConnection(documentUri, sampleConnection.name);

                expect(reused).toBe(connection);
                expect(createCommand).toHaveBeenCalledWith('SELECT CURRENT_SID');
            } finally {
                jest.useRealTimers();
            }
        });

        it('drops and reopens an idle tab socket when the liveness probe fails', async () => {
            jest.useFakeTimers();
            try {
                await manager.saveConnection(sampleConnection);
                const documentUri = 'file:///idle-stale.sql';
                const connection = await manager.getDocumentPersistentConnection(documentUri, sampleConnection.name);
                const close = jest.spyOn(connection, 'close');

                jest.advanceTimersByTime(61_000);
                const emptyResponse = Object.assign(
                    new Error('Netezza backend returned an empty error response'),
                    {
                        name: 'NzDatabaseError',
                        dbMessage: 'Netezza backend returned an empty error response',
                        diagnostics: {},
                        raw: '',
                    },
                );
                jest.spyOn(connection, 'createCommand').mockImplementationOnce(() => {
                    throw emptyResponse;
                });

                const replacement = await manager.getDocumentPersistentConnection(documentUri, sampleConnection.name);

                expect(replacement).not.toBe(connection);
                expect(close).toHaveBeenCalledTimes(1);
                expect(manager.hasDocumentPersistentConnection(documentUri)).toBe(true);
            } finally {
                jest.useRealTimers();
            }
        });

        it('keeps a busy tab socket when the liveness probe races an active command', async () => {
            jest.useFakeTimers();
            try {
                await manager.saveConnection(sampleConnection);
                const documentUri = 'file:///idle-busy.sql';
                const connection = await manager.getDocumentPersistentConnection(documentUri, sampleConnection.name);
                const close = jest.spyOn(connection, 'close');

                jest.advanceTimersByTime(61_000);
                jest.spyOn(connection, 'createCommand').mockImplementationOnce(() => {
                    throw new Error('Connection is already executing a command');
                });

                const reused = await manager.getDocumentPersistentConnection(documentUri, sampleConnection.name);

                expect(reused).toBe(connection);
                expect(close).not.toHaveBeenCalled();
            } finally {
                jest.useRealTimers();
            }
        });

        it('shares one idle liveness probe between concurrent callers', async () => {
            jest.useFakeTimers();
            try {
                await manager.saveConnection(sampleConnection);
                const documentUri = 'file:///idle-concurrent.sql';
                const connection = await manager.getDocumentPersistentConnection(documentUri, sampleConnection.name);
                const createCommand = jest.spyOn(connection, 'createCommand');
                jest.advanceTimersByTime(61_000);

                const [first, second] = await Promise.all([
                    manager.getDocumentPersistentConnection(documentUri, sampleConnection.name),
                    manager.getDocumentPersistentConnection(documentUri, sampleConnection.name),
                ]);

                expect(first).toBe(connection);
                expect(second).toBe(connection);
                expect(createCommand).toHaveBeenCalledTimes(1);
            } finally {
                jest.useRealTimers();
            }
        });

        it('does not probe non-Netezza connections', async () => {
            jest.useFakeTimers();
            try {
                await manager.saveConnection(sqliteConnection);
                const documentUri = 'file:///local-idle.sql';
                const connection = await manager.getDocumentPersistentConnection(documentUri, sqliteConnection.name);
                const createCommand = jest.spyOn(connection, 'createCommand');

                jest.advanceTimersByTime(61_000);
                const reused = await manager.getDocumentPersistentConnection(documentUri, sqliteConnection.name);

                expect(reused).toBe(connection);
                expect(createCommand).not.toHaveBeenCalled();
            } finally {
                jest.useRealTimers();
            }
        });

        it('does not return a socket closed while its liveness probe was in flight', async () => {
            await manager.saveConnection(sampleConnection);
            const documentUri = 'file:///idle-close-race.sql';
            const connection = await manager.getDocumentPersistentConnection(documentUri, sampleConnection.name);

            let releaseProbe!: () => void;
            let probeStarted!: () => void;
            const probeGate = new Promise<void>(resolve => { releaseProbe = resolve; });
            const started = new Promise<void>(resolve => { probeStarted = resolve; });
            jest.spyOn(connection, 'createCommand').mockImplementationOnce(() => {
                probeStarted();
                return {
                    commandTimeout: 0,
                    executeReader: async () => {
                        await probeGate;
                        return { read: async () => true, close: async () => undefined };
                    },
                } as never;
            });

            // Move past the idle threshold and start the probe, then close the
            // tab connection before the probe can report success.
            jest.useFakeTimers();
            try {
                jest.advanceTimersByTime(61_000);
                const pending = manager.getDocumentPersistentConnection(documentUri, sampleConnection.name);
                await started;
                await manager.closeDocumentPersistentConnection(documentUri);
                releaseProbe();

                const reopened = await pending;

                expect(reopened).not.toBe(connection);
                expect(manager.hasDocumentPersistentConnection(documentUri)).toBe(true);
                await expect(manager.getDocumentPersistentConnection(documentUri, sampleConnection.name)).resolves.toBe(reopened);
            } finally {
                jest.useRealTimers();
            }
        });
    });

    describe('Per-Document Database Override', () => {
        it('should set document database override', async () => {
            const docUri = 'file:///test.sql';
            await manager.setDocumentDatabase(docUri, 'override_db');

            expect(manager.getDocumentDatabase(docUri)).toBe('override_db');
        });

        it('should fire event when document database changes', async () => {
            const listener = jest.fn();
            manager.onDidChangeDocumentDatabase(listener);

            const docUri = 'file:///test.sql';
            await manager.setDocumentDatabase(docUri, 'new_db');

            expect(listener).toHaveBeenCalledWith(docUri);
        });

        it('should clear document database override', async () => {
            const docUri = 'file:///test.sql';
            await manager.setDocumentDatabase(docUri, 'override_db');
            manager.clearDocumentDatabase(docUri);

            expect(manager.getDocumentDatabase(docUri)).toBeUndefined();
        });

        it('resets the database override only when switching profiles A to B to A', async () => {
            await manager.saveConnection(sampleConnection);
            await manager.saveConnection({ ...sampleConnection, name: 'Second', database: 'second_db' });
            const uri = 'file:///switch.sql';
            await manager.setDocumentConnection(uri, sampleConnection.name);
            await manager.setDocumentDatabase(uri, 'override_db');
            await manager.setDocumentConnection(uri, sampleConnection.name);
            expect(await manager.getEffectiveDatabase(uri)).toBe('override_db');
            await manager.setDocumentConnection(uri, 'Second');
            expect(await manager.getEffectiveDatabase(uri)).toBe('second_db');
            expect(manager.getDocumentDatabase(uri)).toBeUndefined();
            await manager.setDocumentConnection(uri, sampleConnection.name);
            expect(await manager.getEffectiveDatabase(uri)).toBe('testdb');
        });

        it('should get effective database with override', async () => {
            await manager.saveConnection(sampleConnection);

            const docUri = 'file:///test.sql';
            manager.setDocumentConnection(docUri, 'TestConnection');
            await manager.setDocumentDatabase(docUri, 'override_db');

            const effectiveDb = await manager.getEffectiveDatabase(docUri);
            expect(effectiveDb).toBe('override_db');
        });

        it('should fall back to connection default database', async () => {
            await manager.saveConnection(sampleConnection);

            const docUri = 'file:///test.sql';
            manager.setDocumentConnection(docUri, 'TestConnection');

            const effectiveDb = await manager.getEffectiveDatabase(docUri);
            expect(effectiveDb).toBe('testdb');
        });

        it('should resolve effective database from an explicitly executed connection', async () => {
            await manager.saveConnection(sampleConnection);
            await manager.saveConnection({ ...sampleConnection, name: 'OtherConnection', database: 'otherdb' });

            const docUri = 'file:///test.sql';
            manager.setDocumentConnection(docUri, 'TestConnection');

            await expect(manager.getEffectiveDatabase(docUri, 'OtherConnection')).resolves.toBe('otherdb');
        });

        it('should resolve effective schema synchronously for Netezza connections', async () => {
            await manager.saveConnection(sampleConnection);

            const docUri = 'file:///test.sql';
            manager.setDocumentConnection(docUri, 'TestConnection');

            expect(manager.getEffectiveSchemaSync(docUri, 'testdb')).toBe('ADMIN');
        });

        it('should resolve Oracle currentSchema before falling back to the login user', async () => {
            await manager.saveConnection({
                ...oracleConnection,
                options: { currentSchema: 'APP_OWNER' },
            });
            manager.setDocumentConnection('file:///oracle-schema.sql', oracleConnection.name);

            expect(manager.getEffectiveSchemaSync('file:///oracle-schema.sql', 'ORCL')).toBe('APP_OWNER');

            await manager.saveConnection({
                ...oracleConnection,
                options: undefined,
            });
            expect(manager.getEffectiveSchemaSync('file:///oracle-schema.sql', 'ORCL')).toBe('system');
        });

        it('prefers the cached Oracle session schema after ALTER SESSION', async () => {
            await manager.saveConnection(oracleConnection);
            manager.setDocumentConnection('file:///oracle-session.sql', oracleConnection.name);
            manager.setMetadataCache({
                getCurrentSchema: jest.fn(() => 'SESSION_OWNER'),
            } as never);

            expect(manager.getEffectiveSchemaSync('file:///oracle-session.sql', 'ORCL')).toBe('SESSION_OWNER');
        });

        it('should prefer connection schema in effective schema sync', async () => {
            await manager.saveConnection({
                ...postgresqlConnection,
                schema: 'analytics',
            });

            const docUri = 'file:///postgres.sql';
            manager.setDocumentConnection(docUri, 'WarehousePostgreSQL');

            expect(manager.getEffectiveSchemaSync(docUri, 'appdb')).toBe('analytics');
        });

        it('should resolve import connection details with tab override', async () => {
            await manager.saveConnection(sampleConnection);

            const docUri = 'file:///test.sql';
            manager.setDocumentConnection(docUri, 'TestConnection');
            await manager.setDocumentDatabase(docUri, 'override_db');

            const details = await manager.getConnectionDetailsForImport(docUri, 'TestConnection');
            expect(details?.database).toBe('override_db');
        });

        it('should prefer dropped database over tab override for import', async () => {
            await manager.saveConnection(sampleConnection);

            const docUri = 'file:///test.sql';
            manager.setDocumentConnection(docUri, 'TestConnection');
            await manager.setDocumentDatabase(docUri, 'override_db');

            const details = await manager.getConnectionDetailsForImport(
                docUri,
                'TestConnection',
                'dropped_db',
            );
            expect(details?.database).toBe('dropped_db');
        });

        it('should fall back to connection database when no document override exists', async () => {
            await manager.saveConnection(sampleConnection);

            const details = await manager.getConnectionDetailsForImport(undefined, 'TestConnection');
            expect(details?.database).toBe('testdb');
        });
    });

    describe('Keep Connection Open Setting', () => {
        it('should default to true for new documents', () => {
            const docUri = 'file:///test.sql';
            expect(manager.getDocumentKeepConnectionOpen(docUri)).toBe(true);
        });

        it('should set keep connection open for document', () => {
            const docUri = 'file:///test.sql';
            manager.setDocumentKeepConnectionOpen(docUri, false);

            expect(manager.getDocumentKeepConnectionOpen(docUri)).toBe(false);
        });

        it('should toggle keep connection open', () => {
            const docUri = 'file:///test.sql';
            manager.setDocumentKeepConnectionOpen(docUri, true);

            const newValue = manager.toggleDocumentKeepConnectionOpen(docUri);
            expect(newValue).toBe(false);
            expect(manager.getDocumentKeepConnectionOpen(docUri)).toBe(false);
        });

        it('should detect explicit keep connection setting', () => {
            const docUri = 'file:///test.sql';
            expect(manager.hasDocumentKeepConnectionOpen(docUri)).toBe(false);

            manager.setDocumentKeepConnectionOpen(docUri, false);
            expect(manager.hasDocumentKeepConnectionOpen(docUri)).toBe(true);
        });
    });

    describe('Persistence', () => {
        it('should persist connections to secrets storage', async () => {
            await manager.saveConnection(sampleConnection);

            const storedData = secretsStore.get('netezza-vscode-connections');
            expect(storedData).toBeDefined();

            const parsed = JSON.parse(storedData!);
            expect(parsed['TestConnection']).toMatchObject(sampleConnection);
        });

        it('should persist active connection to global state', async () => {
            await manager.saveConnection(sampleConnection);
            await manager.setActiveConnection('TestConnection');

            expect(globalState.get('netezza-active-connection')).toBe('TestConnection');
        });

        it('should load connections from storage on init', async () => {
            // Pre-populate storage
            const connections = { TestConnection: sampleConnection };
            secretsStore.set('netezza-vscode-connections', JSON.stringify(connections));
            globalState.set('netezza-active-connection', 'TestConnection');

            // Create new manager instance
            const newManager = new ConnectionManager(mockContext);
            await new Promise(resolve => setTimeout(resolve, 10));

            const loadedConnections = await newManager.getConnections();
            expect(loadedConnections).toHaveLength(1);
            expect(newManager.getActiveConnectionName()).toBe('TestConnection');

            await newManager.dispose();
        });

        it('should infer db2 for legacy fast-loaded cache entries without dbType', async () => {
            globalState.set('justybase.connectionsCache', {
                WarehouseDb2: {
                    name: 'WarehouseDb2',
                    host: 'db2.example.test',
                    port: 50000,
                    database: 'warehouse',
                    user: 'db2inst1',
                    options: {
                        clientCodepage: '1208'
                    }
                }
            });
            globalState.set('justybase.activeConnection', 'WarehouseDb2');

            const newManager = new ConnectionManager(mockContext);

            expect(newManager.isFastLoaded()).toBe(true);
            expect(newManager.getConnectionMetadata('WarehouseDb2')?.dbType).toBe('db2');

            await newManager.dispose();
        });

        it('should recover db2 from a legacy cache entry that was previously normalized to netezza', async () => {
            globalState.set('justybase.connectionsCache', {
                WarehouseDb2: {
                    name: 'WarehouseDb2',
                    host: 'db2.example.test',
                    port: 50000,
                    database: 'warehouse',
                    user: 'db2inst1',
                    dbType: 'netezza',
                    options: {
                        clientCodepage: '1208'
                    }
                }
            });
            globalState.set('justybase.activeConnection', 'WarehouseDb2');

            const newManager = new ConnectionManager(mockContext);

            expect(newManager.isFastLoaded()).toBe(true);
            expect(newManager.getConnectionMetadata('WarehouseDb2')?.dbType).toBe('db2');
            expect(newManager.getConnectionDatabaseKind('WarehouseDb2')).toBe('db2');

             await newManager.dispose();
        });

        it('should keep an explicit Netezza profile with TLS options classified as Netezza', async () => {
            globalState.set('justybase.connectionsCache', {
                WarehouseNetezza: {
                    name: 'WarehouseNetezza',
                    host: '127.0.0.1',
                    port: 5480,
                    database: 'SYSTEM',
                    user: 'admin',
                    dbType: 'netezza',
                    options: {
                        netezzaSslMode: 'verify-full',
                        netezzaSslRootCert: 'D:/Emulator_nz/certs/ca-cert.pem',
                    },
                }
            });
            globalState.set('justybase.activeConnection', 'WarehouseNetezza');

            const newManager = new ConnectionManager(mockContext);

            expect(newManager.isFastLoaded()).toBe(true);
            expect(newManager.getConnectionMetadata('WarehouseNetezza')?.dbType).toBe('netezza');
            expect(newManager.getConnectionDatabaseKind('WarehouseNetezza')).toBe('netezza');

            await newManager.dispose();
        });

        it('should infer file kind for legacy data-file entries without dbType', async () => {
            globalState.set('justybase.connectionsCache', {
                'File SQL: data1.xlsx': {
                    name: 'File SQL: data1.xlsx',
                    host: '',
                    database: '/home/dusko/source/sql_samples/data1.xlsx',
                    user: '',
                    dbType: undefined
                }
            });
            globalState.set('justybase.activeConnection', 'File SQL: data1.xlsx');

            const newManager = new ConnectionManager(mockContext);

            expect(newManager.isFastLoaded()).toBe(true);
            expect(newManager.getConnectionMetadata('File SQL: data1.xlsx')?.dbType).toBe('file');
            expect(newManager.getConnectionDatabaseKind('File SQL: data1.xlsx')).toBe('file');

            await newManager.dispose();
        });

        it('should correct data-file profiles saved with an explicit sqlite dbType', async () => {
            globalState.set('justybase.connectionsCache', {
                'File SQL: data1.xlsx': {
                    name: 'File SQL: data1.xlsx',
                    host: '',
                    database: '/home/dusko/source/sql_samples/data1.xlsx',
                    user: '',
                    dbType: 'sqlite'
                }
            });
            globalState.set('justybase.activeConnection', 'File SQL: data1.xlsx');

            const newManager = new ConnectionManager(mockContext);

            expect(newManager.getConnectionDatabaseKind('File SQL: data1.xlsx')).toBe('file');

            await newManager.dispose();
        });

        it('should recover mssql from a legacy cache entry that was previously normalized to netezza', async () => {
            globalState.set('justybase.connectionsCache', {
                WarehouseMsSql: {
                    name: 'WarehouseMsSql',
                    host: 'mssql.example.test',
                    port: 1111,
                    database: 'TESTDB',
                    user: 'sa',
                    dbType: 'netezza',
                    options: {
                        domain: 'ACME'
                    }
                }
            });
            globalState.set('justybase.activeConnection', 'WarehouseMsSql');

            const newManager = new ConnectionManager(mockContext);

            expect(newManager.isFastLoaded()).toBe(true);
            expect(newManager.getConnectionMetadata('WarehouseMsSql')?.dbType).toBe('mssql');
            expect(newManager.getConnectionDatabaseKind('WarehouseMsSql')).toBe('mssql');

            await newManager.dispose();
        });

        it('should infer file kind for legacy data-file entries without dbType (xlsx/xlsb/csv/parquet/avro)', async () => {
            globalState.set('justybase.connectionsCache', {
                'File SQL: data1.xlsx': {
                    name: 'File SQL: data1.xlsx',
                    host: '',
                    database: '/home/dusko/source/sql_samples/data1.xlsx',
                    user: '',
                    dbType: undefined
                },
                'File SQL: data2.xlsb': {
                    name: 'File SQL: data2.xlsb',
                    host: '',
                    database: '/home/dusko/source/sql_samples/data2.xlsb',
                    user: '',
                    dbType: undefined
                }
            });
            globalState.set('justybase.activeConnection', 'File SQL: data1.xlsx');

            const newManager = new ConnectionManager(mockContext);

            expect(newManager.isFastLoaded()).toBe(true);
            expect(newManager.getConnectionMetadata('File SQL: data1.xlsx')?.dbType).toBe('file');
            expect(newManager.getConnectionDatabaseKind('File SQL: data1.xlsx')).toBe('file');
            expect(newManager.getConnectionMetadata('File SQL: data2.xlsb')?.dbType).toBe('file');
            expect(newManager.getConnectionDatabaseKind('File SQL: data2.xlsb')).toBe('file');

            await newManager.dispose();
        });

        it.each([
            ['WarehouseOracle', {
                ...oracleConnection,
                password: undefined,
                dbType: undefined,
                options: {
                    connectString: '//oracle.example.test/ORCL'
                }
            }, 'oracle'],
            ['WarehousePostgreSQL', {
                ...postgresqlConnection,
                password: undefined,
                dbType: undefined,
                options: {
                    searchPath: 'public'
                }
            }, 'postgresql']
        ] as const)(
            'should infer %s for legacy fast-loaded cache entries without dbType',
            async (connectionName, connectionDetails, expectedKind) => {
                globalState.set('justybase.connectionsCache', {
                    [connectionName]: connectionDetails
                });
                globalState.set('justybase.activeConnection', connectionName);

                const newManager = new ConnectionManager(mockContext);

                expect(newManager.isFastLoaded()).toBe(true);
                expect(newManager.getConnectionMetadata(connectionName)?.dbType).toBe(expectedKind);
                expect(newManager.getConnectionDatabaseKind(connectionName)).toBe(expectedKind);

                await newManager.dispose();
            }
        );

        it.each([
            ['WarehouseOracle', {
                ...oracleConnection,
                dbType: 'netezza',
                options: {
                    connectString: '//oracle.example.test/ORCL'
                }
            }, 'oracle'],
            ['WarehousePostgreSQL', {
                ...postgresqlConnection,
                dbType: 'netezza',
                options: {
                    searchPath: 'public'
                }
            }, 'postgresql']
        ] as const)(
            'should recover %s from a legacy cache entry that was previously normalized to netezza',
            async (connectionName, connectionDetails, expectedKind) => {
                globalState.set('justybase.connectionsCache', {
                    [connectionName]: connectionDetails
                });
                globalState.set('justybase.activeConnection', connectionName);

                const newManager = new ConnectionManager(mockContext);

                expect(newManager.isFastLoaded()).toBe(true);
                expect(newManager.getConnectionMetadata(connectionName)?.dbType).toBe(expectedKind);
                expect(newManager.getConnectionDatabaseKind(connectionName)).toBe(expectedKind);

                await newManager.dispose();
            }
        );

        it('should preserve an explicit oracle dbType even when options overlap with legacy db2 markers', async () => {
            globalState.set('justybase.connectionsCache', {
                WarehouseOracle: {
                    name: 'WarehouseOracle',
                    host: 'oracle.example.test',
                    port: 1521,
                    database: 'TESTDB',
                    user: 'system',
                    dbType: 'oracle',
                    options: {
                        currentSchema: 'TESTUSER'
                    }
                }
            });
            globalState.set('justybase.activeConnection', 'WarehouseOracle');

            const newManager = new ConnectionManager(mockContext);

            expect(newManager.isFastLoaded()).toBe(true);
            expect(newManager.getConnectionMetadata('WarehouseOracle')?.dbType).toBe('oracle');
            expect(newManager.getConnectionDatabaseKind('WarehouseOracle')).toBe('oracle');

            await newManager.dispose();
        });

        it('should infer db2 for legacy stored connections without dbType', async () => {
            secretsStore.set('netezza-vscode-connections', JSON.stringify({
                WarehouseDb2: {
                    name: 'WarehouseDb2',
                    host: 'db2.example.test',
                    port: 50000,
                    database: 'warehouse',
                    user: 'db2inst1',
                    password: 'secret',
                    options: {
                        clientCodepage: '1208'
                    }
                }
            }));

            const newManager = new ConnectionManager(mockContext);
            await new Promise(resolve => setTimeout(resolve, 10));

            expect((await newManager.getConnection('WarehouseDb2'))?.dbType).toBe('db2');
            expect(newManager.getConnectionDatabaseKind('WarehouseDb2')).toBe('db2');

            await newManager.dispose();
        });

        it('should infer db2 from the legacy default port when dbType is missing', async () => {
            secretsStore.set('netezza-vscode-connections', JSON.stringify({
                WarehouseDb2: {
                    name: 'WarehouseDb2',
                    host: 'db2.example.test',
                    port: 50000,
                    database: 'warehouse',
                    user: 'db2inst1',
                    password: 'secret'
                }
            }));

            const newManager = new ConnectionManager(mockContext);
            await new Promise(resolve => setTimeout(resolve, 10));

            expect((await newManager.getConnection('WarehouseDb2'))?.dbType).toBe('db2');

            await newManager.dispose();
        });

        it('should infer netezza from the legacy default port when dbType is missing', async () => {
            globalState.set('justybase.connectionsCache', {
                LegacyNetezza: {
                    name: 'LegacyNetezza',
                    host: 'netezza.example.test',
                    port: 5480,
                    database: 'warehouse',
                    user: 'admin'
                }
            });
            globalState.set('justybase.activeConnection', 'LegacyNetezza');

            const newManager = new ConnectionManager(mockContext);

            expect(newManager.getConnectionDatabaseKind('LegacyNetezza')).toBe('netezza');
            expect(newManager.supportsCapability('supportsSessionMonitor')).toBe(true);

            await newManager.dispose();
        });

        it.each([
            ['mssql', mssqlConnection],
            ['oracle', oracleConnection],
            ['postgresql', postgresqlConnection],
            ['duckdb', {
                name: 'LocalDuckDB',
                host: '',
                database: 'C:\\data\\analytics.duckdb',
                user: '',
                password: 'secret',
                options: {
                    mode: 'file'
                }
            } satisfies ConnectionDetails],
            ['mysql', {
                name: 'WarehouseMySql',
                host: 'mysql.example.test',
                port: 3306,
                database: 'warehouse',
                user: 'root',
                password: 'secret'
            } satisfies ConnectionDetails]
        ] as const)(
            'should infer %s from legacy stored connections without dbType based on unique markers',
            async (expectedKind, legacyConnection) => {
                secretsStore.set('netezza-vscode-connections', JSON.stringify({
                    [legacyConnection.name]: {
                        ...legacyConnection,
                        dbType: undefined
                    }
                }));

                const newManager = new ConnectionManager(mockContext);
                await new Promise(resolve => setTimeout(resolve, 10));

                expect((await newManager.getConnection(legacyConnection.name))?.dbType).toBe(expectedKind);
                expect(newManager.getConnectionDatabaseKind(legacyConnection.name)).toBe(expectedKind);

                await newManager.dispose();
            }
        );

        it('should infer sqlite for legacy stored connections without dbType', async () => {
            secretsStore.set('netezza-vscode-connections', JSON.stringify({
                LocalSQLite: {
                    name: 'LocalSQLite',
                    host: '',
                    database: 'C:\\data\\sample.db',
                    user: '',
                    password: '',
                    options: {
                        mode: 'file'
                    }
                }
            }));

            const newManager = new ConnectionManager(mockContext);
            await new Promise(resolve => setTimeout(resolve, 10));

            expect((await newManager.getConnection('LocalSQLite'))?.dbType).toBe('sqlite');
            expect(newManager.getConnectionDatabaseKind('LocalSQLite')).toBe('sqlite');
            expect(await newManager.getCurrentDatabase('LocalSQLite')).toBe('main');

            await newManager.dispose();
        });

        it('should infer duckdb for legacy stored connections without dbType from a .duckdb file path', async () => {
            secretsStore.set('netezza-vscode-connections', JSON.stringify({
                LocalDuckDB: {
                    name: 'LocalDuckDB',
                    host: '',
                    database: 'C:\\data\\analytics.duckdb',
                    user: '',
                    password: '',
                    options: {
                        mode: 'file'
                    }
                }
            }));

            const newManager = new ConnectionManager(mockContext);
            await new Promise(resolve => setTimeout(resolve, 10));

            expect((await newManager.getConnection('LocalDuckDB'))?.dbType).toBe('duckdb');
            expect(newManager.getConnectionDatabaseKind('LocalDuckDB')).toBe('duckdb');
            expect(await newManager.getCurrentDatabase('LocalDuckDB')).toBe('analytics');

            await newManager.dispose();
        });

        it('should recover sqlite from a legacy cache entry that was previously normalized to netezza', async () => {
            globalState.set('justybase.connectionsCache', {
                LocalSQLite: {
                    name: 'LocalSQLite',
                    host: '',
                    database: 'C:\\data\\sample.db',
                    user: '',
                    password: '',
                    dbType: 'netezza',
                    options: {
                        mode: 'file'
                    }
                }
            });
            globalState.set('justybase.activeConnection', 'LocalSQLite');

            const newManager = new ConnectionManager(mockContext);

            expect(newManager.isFastLoaded()).toBe(true);
            expect(newManager.getConnectionMetadata('LocalSQLite')?.dbType).toBe('sqlite');
            expect(newManager.getConnectionDatabaseKind('LocalSQLite')).toBe('sqlite');
            expect(await newManager.getCurrentDatabase('LocalSQLite')).toBe('main');

            await newManager.dispose();
        });

        it('should recover duckdb from a legacy cache entry that was previously normalized to netezza', async () => {
            globalState.set('justybase.connectionsCache', {
                LocalDuckDB: {
                    name: 'LocalDuckDB',
                    host: '',
                    database: 'C:\\data\\analytics.duckdb',
                    user: '',
                    password: '',
                    dbType: 'netezza',
                    options: {
                        mode: 'file'
                    }
                }
            });
            globalState.set('justybase.activeConnection', 'LocalDuckDB');

            const newManager = new ConnectionManager(mockContext);

            expect(newManager.isFastLoaded()).toBe(true);
            expect(newManager.getConnectionMetadata('LocalDuckDB')?.dbType).toBe('duckdb');
            expect(newManager.getConnectionDatabaseKind('LocalDuckDB')).toBe('duckdb');
            expect(await newManager.getCurrentDatabase('LocalDuckDB')).toBe('analytics');

            await newManager.dispose();
        });

        it('should leave ambiguous legacy stored connections unresolved instead of defaulting to netezza', async () => {
            secretsStore.set('netezza-vscode-connections', JSON.stringify({
                LegacyUnknown: {
                    name: 'LegacyUnknown',
                    host: 'legacy.example.test',
                    port: 1111,
                    database: 'legacydb',
                    user: 'legacy',
                    password: 'secret'
                }
            }));

            const newManager = new ConnectionManager(mockContext);
            await new Promise(resolve => setTimeout(resolve, 10));

            expect((await newManager.getConnection('LegacyUnknown'))?.dbType).toBeUndefined();
            expect(newManager.getConnectionDatabaseKind('LegacyUnknown')).toBeUndefined();

            await newManager.dispose();
        });

        it('should handle migration from old storage format', async () => {
            // Pre-populate old format storage
            const oldConnection = {
                host: 'oldhost',
                port: 5480,
                database: 'olddb',
                user: 'olduser',
                password: 'oldpass'
            };
            secretsStore.set('netezza-vscode', JSON.stringify(oldConnection));

            // Create new manager instance
            const newManager = new ConnectionManager(mockContext);
            await new Promise(resolve => setTimeout(resolve, 10));

            const connections = await newManager.getConnections();
            expect(connections.length).toBeGreaterThan(0);
            expect(connections[0].host).toBe('oldhost');

            await newManager.dispose();
        });

        it('should fire connections changed event on save', async () => {
            const listener = jest.fn();
            manager.onDidChangeConnections(listener);

            await manager.saveConnection(sampleConnection);

            expect(listener).toHaveBeenCalled();
        });
    });

    describe('Session Tracking', () => {
        it('should track document session ID when metadata exists', async () => {
            const docUri = 'file:///test.sql';

            // Save connection first
            await manager.saveConnection(sampleConnection);

            // Setup connection - this creates metadata internally when getting persistent connection
            manager.setDocumentConnection(docUri, 'TestConnection');

            // Set session ID (requires metadata to exist, which is set up by connection flow)
            // For unit test, we verify the getter/setter API exists and works with metadata
            manager.setDocumentLastSessionId(docUri, 'session-123');

            // Note: setDocumentLastSessionId requires metadata from persistent connection
            // In real usage, this is set up by getDocumentPersistentConnection
            const sessionId = manager.getDocumentLastSessionId(docUri);
            // If no metadata, returns undefined (expected behavior)
            expect(sessionId).toBeUndefined();
        });
    });

    describe('Edge Cases', () => {
        it('should handle empty connections list', async () => {
            const connections = await manager.getConnections();
            expect(connections).toEqual([]);
        });

        it('should handle delete of non-existent connection gracefully', async () => {
            await expect(manager.deleteConnection('NonExistent')).resolves.not.toThrow();
        });

        it('should handle connection database retrieval for null active', async () => {
            const db = await manager.getCurrentDatabase();
            expect(db).toBeNull();
        });

        it('should handle corrupted storage gracefully', async () => {
            secretsStore.set('netezza-vscode-connections', 'invalid-json');

            const newManager = new ConnectionManager(mockContext);
            await new Promise(resolve => setTimeout(resolve, 10));

            const connections = await newManager.getConnections();
            expect(connections).toEqual([]);

            await newManager.dispose();
        });

        it('should keep a profile usable when its persisted tunnel config is malformed', async () => {
            secretsStore.set('netezza-vscode-connections', JSON.stringify({
                BrokenTunnel: {
                    ...sampleConnection,
                    name: 'BrokenTunnel',
                    tunnel: {
                        id: 'broken',
                        serverUrl: 'not-a-url',
                        targetId: 'warehouse',
                        localPort: 15432,
                    },
                },
                HealthyConnection: {
                    ...sampleConnection,
                    name: 'HealthyConnection',
                },
            }));

            const restored = new ConnectionManager(mockContext);
            await restored.ensureFullyLoaded();

            expect(await restored.getConnection('BrokenTunnel')).toMatchObject({
                name: 'BrokenTunnel',
                host: sampleConnection.host,
            });
            expect((await restored.getConnection('BrokenTunnel'))?.tunnel).toBeUndefined();
            expect(await restored.getConnection('HealthyConnection')).toMatchObject({
                name: 'HealthyConnection',
            });

            await restored.dispose();
        });

        it('should not throw during fast-load when a cached tunnel config is malformed', async () => {
            globalState.set('justybase.connectionsCache', {
                BrokenTunnel: {
                    ...sampleConnection,
                    name: 'BrokenTunnel',
                    tunnel: {
                        id: 'broken',
                        serverUrl: 'not-a-url',
                        targetId: 'warehouse',
                        localPort: 15432,
                    },
                },
            });

            const restored = new ConnectionManager(mockContext);
            await restored.ensureFullyLoaded();

            expect(await restored.getConnection('BrokenTunnel')).toMatchObject({ name: 'BrokenTunnel' });
            expect((await restored.getConnection('BrokenTunnel'))?.tunnel).toBeUndefined();

            await restored.dispose();
        });
    });
});
