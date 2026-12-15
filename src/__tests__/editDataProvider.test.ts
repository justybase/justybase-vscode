/**
 * Unit tests for EditDataProvider
 * Tests the EditDataProvider class for table data editing functionality
 */

import * as vscode from 'vscode';
import { EditDataProvider, EditDataItem, cachedColumnsToWebviewFormat } from '../views/editDataProvider';
import { ConnectionManager } from '../core/connectionManager';
import { createDatabaseCapabilities } from '../contracts/database';

// Mock dependencies
jest.mock('../core/queryRunner', () => ({
    runQuery: jest.fn(),
    runQueryRaw: jest.fn(),
    runQueriesSequentially: jest.fn(),
    queryResultToRows: jest.fn(result => {
        if (!result || !result.data) return [];
        return result.data.map((row: unknown[]) => {
            const obj: Record<string, unknown> = {};
            if (result.columns) {
                result.columns.forEach((col: { name: string }, i: number) => {
                    obj[col.name] = row[i];
                });
            }
            return obj;
        });
    })
}));

jest.mock('../providers/tableMetadataProvider', () => ({
    getTableMetadata: jest.fn(),
    fetchTableColumnsWithFallback: jest.fn(),
    toWebviewFormat: jest.fn(columns => columns)
}));

import { runQuery, runQueryRaw, runQueriesSequentially } from '../core/queryRunner';
import { getTableMetadata, fetchTableColumnsWithFallback } from '../providers/tableMetadataProvider';

describe('EditDataProvider', () => {
    let mockContext: vscode.ExtensionContext;
    let mockConnectionManager: jest.Mocked<ConnectionManager>;
    let mockPanel: jest.Mocked<vscode.WebviewPanel>;
    let mockWebview: jest.Mocked<vscode.Webview>;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let messageHandler: ((message: any) => Promise<void>) | undefined;
    let disposeHandler: (() => void) | undefined;

    const sampleItem: EditDataItem = {
        label: 'users',
        dbName: 'testdb',
        schema: 'public',
        connectionName: 'TestConnection'
    };

    const flushAsync = async (): Promise<void> => {
        await new Promise(resolve => setTimeout(resolve, 0));
        await new Promise(resolve => setTimeout(resolve, 0));
    };

    /**
     * The panel defers its first query until the webview signals `ready`, so
     * tests must drive the same handshake instead of assuming an eager load.
     */
    const signalReady = async (): Promise<void> => {
        await messageHandler!({ command: 'ready' });
        await flushAsync();
    };

    beforeEach(() => {
        // Reset mocks
        jest.clearAllMocks();
        messageHandler = undefined;
        disposeHandler = undefined;

        // Create mock webview
        mockWebview = {
            html: '',
            onDidReceiveMessage: jest.fn(handler => {
                messageHandler = handler;
                return { dispose: jest.fn() };
            }),
            postMessage: jest.fn().mockResolvedValue(true),
            asWebviewUri: jest.fn(uri => ({ toString: () => `mock-uri://${uri.fsPath}` })),
            cspSource: 'mock-csp-source'
        } as unknown as jest.Mocked<vscode.Webview>;

        // Create mock panel
        mockPanel = {
            webview: mockWebview,
            dispose: jest.fn(),
            onDidDispose: jest.fn(handler => {
                disposeHandler = handler;
                return { dispose: jest.fn() };
            }),
            reveal: jest.fn()
        } as unknown as jest.Mocked<vscode.WebviewPanel>;

        // Mock createWebviewPanel
        (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(mockPanel);

        // Create mock context
        mockContext = {
            extensionUri: { fsPath: '/test', toString: () => 'file:///test' } as vscode.Uri,
            globalState: {
                get: jest.fn(),
                update: jest.fn()
            },
            subscriptions: []
        } as unknown as vscode.ExtensionContext;

        // Create mock connection manager
        mockConnectionManager = {
            getConnection: jest.fn(),
            setDocumentConnection: jest.fn(),
            getConnectionDatabaseKind: jest.fn(() => 'netezza'),
            getConnectionCapabilities: jest.fn(() => createDatabaseCapabilities({ supportsRowEditing: true })),
        } as unknown as jest.Mocked<ConnectionManager>;

        (fetchTableColumnsWithFallback as jest.Mock).mockResolvedValue([]);
    });

    describe('createOrShow', () => {
        it('should create webview panel with correct configuration', async () => {
            await EditDataProvider.createOrShow(
                mockContext.extensionUri,
                sampleItem,
                mockContext,
                mockConnectionManager
            );

            expect(vscode.window.createWebviewPanel).toHaveBeenCalledWith(
                'netezza.editData',
                'Edit: users',
                vscode.ViewColumn.One,
                expect.objectContaining({
                    enableScripts: true,
                    retainContextWhenHidden: true
                })
            );
        });

        it('should show error for invalid item', async () => {
            const invalidItem = { ...sampleItem, label: '' };

            await EditDataProvider.createOrShow(
                mockContext.extensionUri,
                invalidItem,
                mockContext,
                mockConnectionManager
            );

            expect(vscode.window.showErrorMessage).toHaveBeenCalledWith('Invalid table selection');
        });

        it('loads data after the webview signals ready', async () => {
            const mockData = {
                columns: [{ name: 'ID' }, { name: 'NAME' }],
                data: [
                    [1, 'John'],
                    [2, 'Jane']
                ]
            };
            (runQueryRaw as jest.Mock).mockResolvedValue(mockData);
            (getTableMetadata as jest.Mock).mockResolvedValue({
                columns: [{ ATTNAME: 'ID' }, { ATTNAME: 'NAME' }],
                tableComment: 'Test table'
            });

            await EditDataProvider.createOrShow(
                mockContext.extensionUri,
                sampleItem,
                mockContext,
                mockConnectionManager
            );

            // Nothing is queried until the webview asks for its first load.
            expect(runQueryRaw).not.toHaveBeenCalled();
            await signalReady();

            expect(runQueryRaw).toHaveBeenCalled();
            expect(getTableMetadata).toHaveBeenCalled();
        });

        it('should set up message handlers', async () => {
            await EditDataProvider.createOrShow(
                mockContext.extensionUri,
                sampleItem,
                mockContext,
                mockConnectionManager
            );

            expect(mockWebview.onDidReceiveMessage).toHaveBeenCalled();
        });

        it('should include correct CSP nonce in HTML', async () => {
            await EditDataProvider.createOrShow(
                mockContext.extensionUri,
                sampleItem,
                mockContext,
                mockConnectionManager
            );

            const html = mockWebview.html;
            expect(html).toContain('nonce-');
            expect(html).toContain('Content-Security-Policy');
        });
    });

    describe('Message Handlers', () => {
        beforeEach(async () => {
            const mockData = {
                columns: [{ name: 'ROWID' }, { name: 'NAME' }],
                data: [
                    [1, 'John'],
                    [2, 'Jane']
                ]
            };
            (runQueryRaw as jest.Mock).mockResolvedValue(mockData);
            (getTableMetadata as jest.Mock).mockResolvedValue({
                columns: [{ ATTNAME: 'ROWID' }, { ATTNAME: 'NAME' }],
                tableComment: ''
            });

            await EditDataProvider.createOrShow(
                mockContext.extensionUri,
                sampleItem,
                mockContext,
                mockConnectionManager
            );

            // Initial load happens through the webview `ready` handshake.
            await signalReady();
        });

        it('should handle refresh command', async () => {
            if (messageHandler) {
                await messageHandler({
                    command: 'refresh',
                    whereClause: 'ID > 0',
                    columns: 'ID, NAME'
                });

                expect(runQueryRaw).toHaveBeenCalledTimes(2); // Once on create, once on refresh
            }
        });

        it('should handle updateTableComment command', async () => {
            if (messageHandler) {
                await messageHandler({
                    command: 'updateTableComment',
                    comment: 'New comment'
                });

                expect(vscode.window.showInformationMessage).toHaveBeenCalledWith('Table comment updated');
            }
        });

        it('should handle updateColumnComment command', async () => {
            if (messageHandler) {
                await messageHandler({
                    command: 'updateColumnComment',
                    column: 'NAME',
                    comment: 'Column comment'
                });

                expect(vscode.window.showInformationMessage).toHaveBeenCalledWith('Column comment updated');
            }
        });

        it('should handle addColumn command', async () => {
            if (messageHandler) {
                await messageHandler({
                    command: 'addColumn',
                    name: 'AGE',
                    type: 'INTEGER'
                });

                expect(vscode.window.showInformationMessage).toHaveBeenCalledWith('Column AGE added');
            }
        });

        it('should handle dropColumn command', async () => {
            if (messageHandler) {
                await messageHandler({
                    command: 'dropColumn',
                    column: 'AGE'
                });

                expect(vscode.window.showInformationMessage).toHaveBeenCalledWith('Column AGE dropped');
            }
        });

        it('disposes the panel when the webview requests a close', async () => {
            await messageHandler!({ command: 'closePanel' });
            expect(mockPanel.dispose).toHaveBeenCalled();
        });

        it('rejects a column name containing SQL metacharacters', async () => {
            await messageHandler!({
                command: 'addColumn',
                name: 'AGE; DROP TABLE x',
                type: 'INTEGER',
            });

            expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(expect.stringContaining('Invalid column name'));
            expect(runQuery).not.toHaveBeenCalled();
        });

        it('rejects a column type containing SQL metacharacters', async () => {
            await messageHandler!({
                command: 'addColumn',
                name: 'AGE',
                type: 'INTEGER; DROP TABLE x',
            });

            expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(expect.stringContaining('Invalid column type'));
            expect(runQuery).not.toHaveBeenCalled();
        });

        it('rejects an invalid drop column name', async () => {
            await messageHandler!({
                command: 'dropColumn',
                column: 'AGE--',
            });

            expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(expect.stringContaining('Invalid column name'));
            expect(runQuery).not.toHaveBeenCalled();
        });

        it('ignores malformed webview messages without rejecting', async () => {
            const malformed: unknown[] = [
                undefined,
                null,
                42,
                'ready',
                [],
                {},
                { command: 7 },
                { command: 'save', changes: 'not-an-object' },
                { command: 'previewSql', changes: [] },
                { command: 'addColumn', name: 'AGE', type: 123 },
                { command: 'updateTableComment', comment: { text: 'x' } },
                { command: 'openSqlInEditor', sql: 5 },
                { command: 'copyText', text: 5 },
            ];
            for (const message of malformed) {
                await expect(messageHandler!(message as never)).resolves.toBeUndefined();
            }
            expect(runQueriesSequentially).not.toHaveBeenCalled();
            expect(runQuery).not.toHaveBeenCalled();
        });

        it('rejects malformed save payload entries before building DML', async () => {
            await messageHandler!({
                command: 'save',
                changes: {
                    updates: [
                        { rowId: 1, changes: 'not-an-object' },
                    ],
                },
            } as never);

            expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
                expect.stringContaining('update changes must be an object')
            );
            expect(runQueriesSequentially).not.toHaveBeenCalled();

            await messageHandler!({
                command: 'save',
                changes: {
                    deletes: { 0: 1 },
                },
            } as never);
            expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
                expect.stringContaining('deletes must be an array')
            );
            expect(runQueriesSequentially).not.toHaveBeenCalled();
        });

        it('should handle error command', async () => {
            if (messageHandler) {
                await messageHandler({
                    command: 'error',
                    text: 'Test error'
                });

                expect(vscode.window.showErrorMessage).toHaveBeenCalledWith('Test error');
            }
        });

        it('should handle info command', async () => {
            if (messageHandler) {
                await messageHandler({
                    command: 'info',
                    text: 'Test info'
                });

                expect(vscode.window.showInformationMessage).toHaveBeenCalledWith('Test info');
            }
        });
    });

    describe('Save Changes Handler', () => {
        beforeEach(async () => {
            const mockData = {
                columns: [{ name: 'ROWID' }, { name: 'NAME' }],
                data: [[1, 'John']]
            };
            (runQueryRaw as jest.Mock).mockResolvedValue(mockData);
            (getTableMetadata as jest.Mock).mockResolvedValue({
                columns: [{ ATTNAME: 'ROWID' }, { ATTNAME: 'NAME' }],
                tableComment: ''
            });

            await EditDataProvider.createOrShow(
                mockContext.extensionUri,
                sampleItem,
                mockContext,
                mockConnectionManager
            );

            await new Promise(resolve => setTimeout(resolve, 10));
        });

        it('should process updates', async () => {
            if (messageHandler) {
                await messageHandler({
                    command: 'save',
                    changes: {
                        updates: [{ rowId: 1, changes: { NAME: 'Updated' } }]
                    },
                    whereClause: '',
                    columns: ''
                });

                expect(runQueriesSequentially).toHaveBeenCalled();
            }
        });

        it('should process deletes', async () => {
            if (messageHandler) {
                await messageHandler({
                    command: 'save',
                    changes: {
                        deletes: [1, 2]
                    },
                    whereClause: '',
                    columns: ''
                });

                expect(runQueriesSequentially).toHaveBeenCalled();
            }
        });

        it('should process inserts', async () => {
            if (messageHandler) {
                await messageHandler({
                    command: 'save',
                    changes: {
                        inserts: [{ NAME: 'New User' }]
                    },
                    whereClause: '',
                    columns: ''
                });

                expect(runQueriesSequentially).toHaveBeenCalled();
            }
        });

        it('should show message when no changes', async () => {
            if (messageHandler) {
                await messageHandler({
                    command: 'save',
                    changes: {},
                    whereClause: '',
                    columns: ''
                });

                expect(vscode.window.showInformationMessage).toHaveBeenCalledWith('No changes to save.');
            }
        });

        it('should wrap operations in transaction', async () => {
            if (messageHandler) {
                await messageHandler({
                    command: 'save',
                    changes: {
                        updates: [{ rowId: 1, changes: { NAME: 'Updated' } }]
                    },
                    whereClause: '',
                    columns: ''
                });

                const batch = (runQueriesSequentially as jest.Mock).mock.calls[0][1];
                expect(batch[0]).toBe('BEGIN');
                expect(batch[batch.length - 1]).toBe('COMMIT');
            }
        });
    });

    describe('Query Building', () => {
        it('should include ROWID in select list', async () => {
            const mockData = {
                columns: [{ name: 'ROWID' }, { name: 'NAME' }],
                data: []
            };
            (runQueryRaw as jest.Mock).mockResolvedValue(mockData);
            (getTableMetadata as jest.Mock).mockResolvedValue({
                columns: [{ ATTNAME: 'NAME' }],
                tableComment: ''
            });

            await EditDataProvider.createOrShow(
                mockContext.extensionUri,
                sampleItem,
                mockContext,
                mockConnectionManager
            );

            await signalReady();

            const query = (runQueryRaw as jest.Mock).mock.calls[0][1];
            expect(query).toContain('ROWID');
            expect(query).toContain('LIMIT 50000');
        });

        it('loads PostgreSQL tables without ROWID and opens the panel read-only', async () => {
            (mockConnectionManager.getConnectionDatabaseKind as jest.Mock).mockReturnValue('postgresql');
            (mockConnectionManager.getConnectionCapabilities as jest.Mock)
                .mockReturnValue(createDatabaseCapabilities());
            (runQueryRaw as jest.Mock).mockResolvedValue({
                columns: [{ name: 'ID' }, { name: 'NAME' }],
                data: [[1, 'John']],
            });
            (getTableMetadata as jest.Mock).mockResolvedValue({
                columns: [{ ATTNAME: 'ID' }, { ATTNAME: 'NAME' }],
                tableComment: '',
            });

            await EditDataProvider.createOrShow(
                mockContext.extensionUri,
                sampleItem,
                mockContext,
                mockConnectionManager
            );
            await signalReady();

            const selectCall = (runQueryRaw as jest.Mock).mock.calls
                .find(call => String(call[1] ?? call[0]).startsWith('SELECT'));
            expect(selectCall?.[1]).toBe('SELECT * FROM public.users LIMIT 50000');

            const setData = (mockWebview.postMessage as jest.Mock).mock.calls
                .map(call => call[0])
                .find(message => message.command === 'setData');
            expect(setData).toEqual(expect.objectContaining({
                columns: ['ID', 'NAME'],
                readOnly: true,
            }));
        });

        it('edits PostgreSQL tables through their primary key', async () => {
            (mockConnectionManager.getConnectionDatabaseKind as jest.Mock).mockReturnValue('postgresql');
            (mockConnectionManager.getConnectionCapabilities as jest.Mock)
                .mockReturnValue(createDatabaseCapabilities({ supportsPrimaryKeyRowEditing: true }));
            (fetchTableColumnsWithFallback as jest.Mock).mockResolvedValue([
                { attname: 'id', formatType: 'integer', isNotNull: true, colDefault: null, description: '', isPk: true, isFk: false },
                { attname: 'name', formatType: 'text', isNotNull: false, colDefault: null, description: '', isPk: false, isFk: false },
            ]);
            (runQueryRaw as jest.Mock).mockResolvedValue({
                columns: [{ name: 'ROWID' }, { name: 'id' }, { name: 'name' }],
                data: [['["1"]', 1, 'John']],
            });
            (getTableMetadata as jest.Mock).mockResolvedValue({
                columns: [{ ATTNAME: 'id' }, { ATTNAME: 'name' }],
                tableComment: '',
            });

            await EditDataProvider.createOrShow(
                mockContext.extensionUri,
                sampleItem,
                mockContext,
                mockConnectionManager
            );
            await signalReady();

            const selectCall = (runQueryRaw as jest.Mock).mock.calls
                .find(call => String(call[1] ?? call[0]).startsWith('SELECT'));
            expect(selectCall?.[1]).toBe(
                'SELECT pg_catalog.jsonb_build_array(id::text)::text AS "ROWID", * FROM public.users ORDER BY id LIMIT 50000',
            );

            const setData = (mockWebview.postMessage as jest.Mock).mock.calls
                .map(call => call[0])
                .find(message => message.command === 'setData');
            expect(setData).toEqual(expect.objectContaining({ readOnly: false }));

            await messageHandler!({
                command: 'save',
                changes: {
                    updates: [{ rowId: '["1"]', changes: { name: 'Jane' } }],
                    deletes: ['["2"]'],
                },
            });

            const batch = (runQueriesSequentially as jest.Mock).mock.calls[0][1];
            expect(batch).toEqual([
                'BEGIN',
                `DELETE FROM public.users WHERE id = '2'`,
                `UPDATE public.users SET name = 'Jane' WHERE id = '1'`,
                'COMMIT',
            ]);
        });

        it('keeps PostgreSQL tables without a primary key read-only', async () => {
            (mockConnectionManager.getConnectionDatabaseKind as jest.Mock).mockReturnValue('postgresql');
            (mockConnectionManager.getConnectionCapabilities as jest.Mock)
                .mockReturnValue(createDatabaseCapabilities({ supportsPrimaryKeyRowEditing: true }));
            (fetchTableColumnsWithFallback as jest.Mock).mockResolvedValue([
                { attname: 'id', formatType: 'integer', isNotNull: true, colDefault: null, description: '', isPk: false, isFk: false },
            ]);
            (runQueryRaw as jest.Mock).mockResolvedValue({
                columns: [{ name: 'id' }],
                data: [[1]],
            });
            (getTableMetadata as jest.Mock).mockResolvedValue({
                columns: [{ ATTNAME: 'id' }],
                tableComment: '',
            });

            await EditDataProvider.createOrShow(
                mockContext.extensionUri,
                sampleItem,
                mockContext,
                mockConnectionManager
            );
            await signalReady();

            const selectCall = (runQueryRaw as jest.Mock).mock.calls
                .find(call => String(call[1] ?? call[0]).startsWith('SELECT'));
            expect(selectCall?.[1]).toBe('SELECT * FROM public.users LIMIT 50000');

            const setData = (mockWebview.postMessage as jest.Mock).mock.calls
                .map(call => call[0])
                .find(message => message.command === 'setData');
            expect(setData).toEqual(expect.objectContaining({ readOnly: true }));
        });

        it('rejects PostgreSQL saves instead of issuing ROWID DML', async () => {
            (mockConnectionManager.getConnectionDatabaseKind as jest.Mock).mockReturnValue('postgresql');
            (mockConnectionManager.getConnectionCapabilities as jest.Mock)
                .mockReturnValue(createDatabaseCapabilities());
            (runQueryRaw as jest.Mock).mockResolvedValue({ columns: [{ name: 'ID' }], data: [[1]] });
            (getTableMetadata as jest.Mock).mockResolvedValue({ columns: [], tableComment: '' });

            await EditDataProvider.createOrShow(
                mockContext.extensionUri,
                sampleItem,
                mockContext,
                mockConnectionManager
            );
            await signalReady();

            await messageHandler!({ command: 'save', changes: { deletes: [1] } });

            expect(runQueriesSequentially).not.toHaveBeenCalled();
            expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
                expect.stringContaining('is read-only in this panel'),
            );
        });

        it('falls back to a read-only projection when a SQLite table has no ROWID', async () => {
            (mockConnectionManager.getConnectionDatabaseKind as jest.Mock).mockReturnValue('sqlite');
            (mockConnectionManager.getConnectionCapabilities as jest.Mock)
                .mockReturnValue(createDatabaseCapabilities({ supportsRowEditing: true }));
            (runQueryRaw as jest.Mock)
                .mockRejectedValueOnce(new Error('no such column: ROWID'))
                .mockResolvedValue({ columns: [{ name: 'ID' }], data: [[1]] });
            (getTableMetadata as jest.Mock).mockResolvedValue({
                columns: [{ ATTNAME: 'ID' }],
                tableComment: '',
            });

            await EditDataProvider.createOrShow(
                mockContext.extensionUri,
                { ...sampleItem, dbName: 'main', schema: '' },
                mockContext,
                mockConnectionManager
            );
            await signalReady();

            const selects = (runQueryRaw as jest.Mock).mock.calls
                .map(call => String(call[1] ?? call[0]))
                .filter(sql => sql.startsWith('SELECT'));
            expect(selects).toEqual([
                'SELECT ROWID AS ROWID, * FROM main.users ORDER BY ROWID LIMIT 50000',
                'SELECT * FROM main.users LIMIT 50000',
            ]);

            const setData = (mockWebview.postMessage as jest.Mock).mock.calls
                .map(call => call[0])
                .find(message => message.command === 'setData');
            expect(setData).toEqual(expect.objectContaining({ readOnly: true }));
        });

        it('should handle WHERE clause with prefix', async () => {
            if (messageHandler) {
                await messageHandler({
                    command: 'refresh',
                    whereClause: 'WHERE ID > 10',
                    columns: ''
                });

                const query = (runQueryRaw as jest.Mock).mock.calls[1][1];
                expect(query).toContain('WHERE ID > 10');
            }
        });

        it('should handle WHERE clause without prefix', async () => {
            if (messageHandler) {
                await messageHandler({
                    command: 'refresh',
                    whereClause: 'ID > 10',
                    columns: ''
                });

                const query = (runQueryRaw as jest.Mock).mock.calls[1][1];
                expect(query).toContain('WHERE ID > 10');
            }
        });
    });

    describe('Error Handling', () => {
        it('should handle data load errors', async () => {
            (runQueryRaw as jest.Mock).mockRejectedValue(new Error('Database error'));

            await EditDataProvider.createOrShow(
                mockContext.extensionUri,
                sampleItem,
                mockContext,
                mockConnectionManager
            );

            await signalReady();

            expect(vscode.window.showErrorMessage).toHaveBeenCalled();
        });

        it('should show error message to webview on load failure', async () => {
            (runQueryRaw as jest.Mock).mockRejectedValue(new Error('Database error'));

            await EditDataProvider.createOrShow(
                mockContext.extensionUri,
                sampleItem,
                mockContext,
                mockConnectionManager
            );

            await signalReady();

            expect(mockWebview.postMessage).toHaveBeenCalledWith(
                expect.objectContaining({
                    command: 'setError'
                })
            );
        });

        it('should handle save errors', async () => {
            if (messageHandler) {
                (runQueriesSequentially as jest.Mock).mockRejectedValue(new Error('Save failed'));

                await messageHandler({
                    command: 'save',
                    changes: {
                        updates: [{ rowId: 1, changes: { NAME: 'Updated' } }]
                    },
                    whereClause: '',
                    columns: ''
                });

                expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(expect.stringContaining('Failed to save'));
            }
        });
    });

    describe('Lifecycle and recovery', () => {
        const flush = async (): Promise<void> => {
            await new Promise(resolve => setTimeout(resolve, 0));
            await new Promise(resolve => setTimeout(resolve, 0));
        };

        it('discards stale load results when a newer load starts', async () => {
            const deferreds: Array<(value: unknown) => void> = [];
            (runQueryRaw as jest.Mock).mockImplementation(() => new Promise(resolve => { deferreds.push(resolve); }));
            (getTableMetadata as jest.Mock).mockResolvedValue({ columns: [], tableComment: '' });

            await EditDataProvider.createOrShow(
                mockContext.extensionUri,
                sampleItem,
                mockContext,
                mockConnectionManager
            );
            expect(deferreds).toHaveLength(0);

            void messageHandler!({ command: 'ready' });
            await flush();
            expect(deferreds).toHaveLength(1);

            void messageHandler!({ command: 'refresh', whereClause: '', columns: '' });
            await flush();
            expect(deferreds).toHaveLength(2);

            // The newer load resolves first, the older one afterwards.
            deferreds[1]({ columns: [{ name: 'ID' }], data: [[2]] });
            await flush();
            deferreds[0]({ columns: [{ name: 'ID' }], data: [[1]] });
            await flush();

            const setDataCalls = (mockWebview.postMessage as jest.Mock).mock.calls.filter(([message]) => message.command === 'setData');
            expect(setDataCalls).toHaveLength(1);
            expect(setDataCalls[0][0].data).toEqual([{ ID: 2 }]);
        });

        it('stops posting to the webview after the panel is disposed', async () => {
            let resolveData!: (value: unknown) => void;
            (runQueryRaw as jest.Mock).mockReturnValue(new Promise(resolve => { resolveData = resolve; }));
            (getTableMetadata as jest.Mock).mockResolvedValue({ columns: [], tableComment: '' });

            await EditDataProvider.createOrShow(
                mockContext.extensionUri,
                sampleItem,
                mockContext,
                mockConnectionManager
            );
            // Start the first load so it is in flight when the panel is disposed.
            void messageHandler!({ command: 'ready' });
            await flush();
            expect(disposeHandler).toBeDefined();
            disposeHandler!();

            const callsBefore = (mockWebview.postMessage as jest.Mock).mock.calls.length;
            resolveData({ columns: [{ name: 'ID' }], data: [[1]] });
            await flush();

            const afterDispose = (mockWebview.postMessage as jest.Mock).mock.calls
                .slice(callsBefore)
                .map(([message]) => message.command);
            expect(afterDispose).not.toContain('setData');
            expect(afterDispose).not.toContain('setError');
            expect(afterDispose).not.toContain('setLoading');
        });

        it('rejects an overlapping save while one is in flight', async () => {
            (runQueryRaw as jest.Mock).mockResolvedValue({ columns: [{ name: 'ROWID' }], data: [[1]] });
            (getTableMetadata as jest.Mock).mockResolvedValue({ columns: [], tableComment: '' });
            await EditDataProvider.createOrShow(
                mockContext.extensionUri,
                sampleItem,
                mockContext,
                mockConnectionManager
            );
            await flush();

            let resolveSave!: (value: unknown) => void;
            (runQueriesSequentially as jest.Mock).mockReturnValue(new Promise(resolve => { resolveSave = resolve; }));

            const saveMessage = { command: 'save', changes: { deletes: [1] }, whereClause: '', columns: '' };
            void messageHandler!(saveMessage);
            void messageHandler!(saveMessage);
            await flush();

            expect(runQueriesSequentially).toHaveBeenCalledTimes(1);
            expect(vscode.window.showInformationMessage).toHaveBeenCalledWith('A save is already in progress.');

            resolveSave([]);
            await flush();
        });

        it('attempts a rollback when the save batch fails', async () => {
            (runQueryRaw as jest.Mock).mockResolvedValue({ columns: [{ name: 'ROWID' }], data: [[1]] });
            (getTableMetadata as jest.Mock).mockResolvedValue({ columns: [], tableComment: '' });
            await EditDataProvider.createOrShow(
                mockContext.extensionUri,
                sampleItem,
                mockContext,
                mockConnectionManager
            );
            await flush();
            (runQueryRaw as jest.Mock).mockClear();

            (runQueriesSequentially as jest.Mock).mockRejectedValue(new Error('boom'));
            await messageHandler!({ command: 'save', changes: { deletes: [1] }, whereClause: '', columns: '' });

            expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(expect.stringContaining('Failed to save'));
            const rollback = (runQueryRaw as jest.Mock).mock.calls.some(call => call[1] === 'ROLLBACK');
            expect(rollback).toBe(true);
        });
    });

    describe('Data editor workflow', () => {
        const flush = async (): Promise<void> => {
            await new Promise(resolve => setTimeout(resolve, 0));
            await new Promise(resolve => setTimeout(resolve, 0));
        };

        const openPanel = async (): Promise<void> => {
            (runQueryRaw as jest.Mock).mockResolvedValue({
                columns: [{ name: 'ROWID' }, { name: 'NAME' }, { name: 'AMOUNT' }],
                data: [[1, 'John', 5]],
            });
            (getTableMetadata as jest.Mock).mockResolvedValue({ columns: [], tableComment: '' });
            await EditDataProvider.createOrShow(mockContext.extensionUri, sampleItem, mockContext, mockConnectionManager);
            await messageHandler!({ command: 'ready' });
            await flush();
        };

        const postedCommands = (): Array<{ command: string; [key: string]: unknown }> =>
            (mockWebview.postMessage as jest.Mock).mock.calls.map(call => call[0]);

        it('runs the save batch on the panel connection, not the active one', async () => {
            await openPanel();
            (runQueriesSequentially as jest.Mock).mockResolvedValue([]);
            await messageHandler!({ command: 'save', changes: { updates: [{ rowId: 1, changes: { NAME: 'X' } }] } });

            const call = (runQueriesSequentially as jest.Mock).mock.calls[0];
            expect(call[call.length - 1]).toEqual({ connectionName: 'TestConnection' });
            expect(call[1]).toEqual([
                'BEGIN',
                "UPDATE testdb.public.users SET NAME = 'X' WHERE ROWID = 1",
                'COMMIT',
            ]);
        });

        it('keeps pending edits on a failed save instead of reloading', async () => {
            await openPanel();
            (runQueryRaw as jest.Mock).mockClear();
            (runQueriesSequentially as jest.Mock).mockRejectedValue(new Error('constraint violated'));

            await messageHandler!({ command: 'save', changes: { deletes: [1] } });
            await flush();

            const loads = (runQueryRaw as jest.Mock).mock.calls.filter(call => String(call[1]).startsWith('SELECT'));
            expect(loads).toHaveLength(0);
            expect(postedCommands()).toContainEqual({ command: 'saveFailed', text: 'constraint violated' });
        });

        it('reloads with the same filter and sort after a successful save', async () => {
            await openPanel();
            (runQueryRaw as jest.Mock).mockClear();
            (runQueriesSequentially as jest.Mock).mockResolvedValue([]);

            await messageHandler!({ command: 'save', changes: { deletes: [1] }, whereClause: 'ID > 1', orderBy: 'ORDER BY NAME DESC' });
            await flush();

            const query = String((runQueryRaw as jest.Mock).mock.calls[0][1]);
            expect(query).toContain('WHERE ID > 1');
            expect(query).toContain('ORDER BY NAME DESC LIMIT 50000');
        });

        it('rejects a non-numeric ROWID before building SQL', async () => {
            await openPanel();
            await messageHandler!({ command: 'save', changes: { deletes: ['1); DROP TABLE users; --'] } });

            expect(runQueriesSequentially).not.toHaveBeenCalled();
            expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(expect.stringContaining('Invalid ROWID'));
        });

        it('rejects a column that was not part of the loaded projection', async () => {
            await openPanel();
            await messageHandler!({ command: 'save', changes: { updates: [{ rowId: 1, changes: { 'NAME = 1; --': 'x' } }] } });

            expect(runQueriesSequentially).not.toHaveBeenCalled();
            expect(postedCommands()).toContainEqual(expect.objectContaining({ command: 'saveFailed' }));
        });

        it('previews the exact statements a save would run', async () => {
            await openPanel();
            await messageHandler!({
                command: 'previewSql',
                changes: {
                    deletes: [1],
                    updates: [{ rowId: 1, changes: { AMOUNT: 7.5 } }],
                    inserts: [{ NAME: "O'Hara" }],
                },
            });

            expect(postedCommands()).toContainEqual({
                command: 'sqlPreview',
                statements: [
                    'DELETE FROM testdb.public.users WHERE ROWID IN (1)',
                    'UPDATE testdb.public.users SET AMOUNT = 7.5 WHERE ROWID = 1',
                    "INSERT INTO testdb.public.users (NAME) VALUES ('O''Hara')",
                ],
            });
            expect(runQueriesSequentially).not.toHaveBeenCalled();
        });

        it('sends load details for the status bar', async () => {
            await openPanel();
            const setData = postedCommands().find(message => message.command === 'setData');
            expect(setData).toEqual(expect.objectContaining({
                columns: ['ROWID', 'NAME', 'AMOUNT'],
                info: expect.objectContaining({ rowLimit: 50000, tableName: 'testdb.public.users', connectionName: 'TestConnection' }),
            }));
        });

        it('escapes the table identity in the panel markup', async () => {
            await EditDataProvider.createOrShow(
                mockContext.extensionUri,
                { ...sampleItem, label: '<img src=x onerror=alert(1)>' },
                mockContext,
                mockConnectionManager,
            );
            expect(mockWebview.html).not.toContain('<img src=x');
            expect(mockWebview.html).toContain('&lt;img src=x onerror=alert(1)&gt;');
        });
    });

    describe('Object details cache-first structure', () => {
        const flush = async (): Promise<void> => {
            await new Promise(resolve => setTimeout(resolve, 0));
            await new Promise(resolve => setTimeout(resolve, 0));
        };

        const cachedColumns = [
            {
                ATTNAME: 'ID',
                FORMAT_TYPE: 'INTEGER',
                isNotNull: true,
                colDefault: null,
                documentation: 'Primary key',
                isPk: true,
                isFk: false,
                isDistributionKey: true,
            },
        ];

        const installCachedTable = (): void => {
            const cache = {
                getColumns: jest.fn(() => cachedColumns),
                getTablesAllSchemas: jest.fn(() => [
                    { TABLENAME: 'USERS', SCHEMA: 'PUBLIC', DESCRIPTION: 'Cached table comment' },
                ]),
                isNetezzaConnection: jest.fn(() => false),
            };
            (mockConnectionManager as unknown as { getMetadataCache: jest.Mock }).getMetadataCache =
                jest.fn(() => cache);
        };

        const postedCommands = (): Array<{ command: string; [key: string]: unknown }> =>
            (mockWebview.postMessage as jest.Mock).mock.calls.map(call => call[0]);

        const openObjectDetails = async (): Promise<void> => {
            await EditDataProvider.createOrShow(
                mockContext.extensionUri,
                sampleItem,
                mockContext,
                mockConnectionManager,
                { initialTab: 'structure' },
            );
            await signalReady();
        };

        it('renders the cached structure before any data query', async () => {
            installCachedTable();
            (getTableMetadata as jest.Mock).mockResolvedValue({ columns: [], tableComment: 'Live comment' });

            await openObjectDetails();

            const cachedPayload = postedCommands().find(
                message => message.command === 'setMetadata' && message.source === 'cache',
            );
            expect(cachedPayload).toBeDefined();
            expect(cachedPayload?.metadata).toEqual({
                tableComment: 'Cached table comment',
                columns: [{
                    ATTNAME: 'ID',
                    FORMAT_TYPE: 'INTEGER',
                    IS_NOT_NULL: 1,
                    COLDEFAULT: null,
                    DESCRIPTION: 'Primary key',
                    IS_PK: 1,
                    IS_FK: 0,
                    IS_DISTRIBUTION_KEY: 1,
                }],
                objectKind: 'table',
            });
            expect(runQueryRaw).not.toHaveBeenCalled();
            expect(postedCommands().some(
                message => message.command === 'setMetadata' && message.source === 'live',
            )).toBe(true);
        });

        it('loads rows only when the Data tab requests them', async () => {
            installCachedTable();
            (getTableMetadata as jest.Mock).mockResolvedValue({ columns: [], tableComment: '' });
            (runQueryRaw as jest.Mock).mockResolvedValue({
                columns: [{ name: 'ID' }],
                data: [[1]],
            });

            await openObjectDetails();
            expect(runQueryRaw).not.toHaveBeenCalled();

            await messageHandler!({ command: 'requestData' });
            await flush();
            expect(runQueryRaw).toHaveBeenCalledTimes(1);
            expect(postedCommands().some(message => message.command === 'setData')).toBe(true);

            await messageHandler!({ command: 'requestData' });
            await flush();
            expect(runQueryRaw).toHaveBeenCalledTimes(1);
        });

        it('bundles the cached structure with row data so grid columns keep their types', async () => {
            installCachedTable();
            // Keep the live read pending so the cache payload is the newest one.
            (getTableMetadata as jest.Mock).mockReturnValue(new Promise(() => undefined));
            (runQueryRaw as jest.Mock).mockResolvedValue({
                columns: [{ name: 'ID' }],
                data: [[1]],
            });

            await openObjectDetails();
            await messageHandler!({ command: 'requestData' });
            await flush();

            const setData = postedCommands().find(message => message.command === 'setData');
            expect(setData?.metadata).toEqual(expect.objectContaining({
                columns: [expect.objectContaining({
                    ATTNAME: 'ID',
                    FORMAT_TYPE: 'INTEGER',
                    IS_PK: 1,
                })],
            }));
        });

        it('keeps the cached structure when the live refresh fails', async () => {
            installCachedTable();
            (getTableMetadata as jest.Mock).mockRejectedValue(new Error('catalog offline'));

            await openObjectDetails();

            const metadataMessages = postedCommands().filter(message => message.command === 'setMetadata');
            expect(metadataMessages).toHaveLength(1);
            expect(metadataMessages[0].source).toBe('cache');
        });

        it('maps cached column metadata onto the webview payload', () => {
            expect(cachedColumnsToWebviewFormat([
                { ATTNAME: 'NAME', FORMAT_TYPE: 'VARCHAR(10)', documentation: 'Display name' },
                { ATTNAME: 'AMOUNT', FORMAT_TYPE: 'NUMERIC(10,2)', colDefault: '0', isNotNull: false },
            ])).toEqual([
                {
                    ATTNAME: 'NAME',
                    FORMAT_TYPE: 'VARCHAR(10)',
                    IS_NOT_NULL: 0,
                    COLDEFAULT: null,
                    DESCRIPTION: 'Display name',
                    IS_PK: 0,
                    IS_FK: 0,
                    IS_DISTRIBUTION_KEY: 0,
                },
                {
                    ATTNAME: 'AMOUNT',
                    FORMAT_TYPE: 'NUMERIC(10,2)',
                    IS_NOT_NULL: 0,
                    COLDEFAULT: '0',
                    DESCRIPTION: '',
                    IS_PK: 0,
                    IS_FK: 0,
                    IS_DISTRIBUTION_KEY: 0,
                },
            ]);
        });
    });
});
