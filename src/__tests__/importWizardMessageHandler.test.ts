/**
 * Focused tests for ImportWizardMessageHandler trust/state boundaries.
 *
 * The full wizard flow needs a live service; these tests cover the host
 * boundary contract: malformed or out-of-order messages must surface as an
 * executionFailed outbound message instead of rejecting as an unhandled
 * promise.
 */

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { ImportWizardMessageHandler } from '../views/importWizardMessageHandler';

describe('ImportWizardMessageHandler', () => {
    function createHandler(): {
        handler: ImportWizardMessageHandler;
        postMessage: jest.Mock;
    } {
        const postMessage = jest.fn().mockResolvedValue(true);
        const handler = new ImportWizardMessageHandler({
            context: {} as never,
            service: {} as never,
            connectionManager: {} as never,
            catalogService: {} as never,
            postMessage,
        });
        return { handler, postMessage };
    }

    it('surfaces a session error as executionFailed instead of rejecting', async () => {
        const { handler, postMessage } = createHandler();

        await expect(
            handler.handleMessage({ type: 'setPreviewRowCount', previewRowCount: 5 }),
        ).resolves.toBeUndefined();

        expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'executionFailed' }));
    });

    it('routes setSheet to the session service and reposts the updated state', async () => {
        const metadataCache = {
            onDidInvalidate: jest.fn(() => ({ dispose: jest.fn() })),
            onDidExternalRefresh: jest.fn(() => ({ dispose: jest.fn() })),
        };
        const postMessage = jest.fn().mockResolvedValue(true);
        const state = {
            id: 'session-1',
            targetTable: 'public.orders',
            targetLocation: { database: 'DWH' },
            sheetName: 'Second',
            issues: [],
            warnings: [],
            hasValidationErrors: false,
            executionPlan: { mode: 'direct', createTableSql: '', warnings: [] },
        };
        const setSheet = jest.fn().mockResolvedValue(state);
        const startBackgroundValidation = jest.fn();
        const service = {
            createSession: jest.fn().mockResolvedValue(state),
            setTargetCatalog: jest.fn().mockResolvedValue(undefined),
            getSessionState: jest.fn().mockReturnValue(state),
            setSheet,
            startBackgroundValidation,
            disposeSession: jest.fn(),
        };
        const connectionManager = {
            getConnectionNames: jest.fn().mockReturnValue([]),
            getConnection: jest.fn().mockResolvedValue(undefined),
            getMetadataCache: jest.fn().mockReturnValue(metadataCache),
        };
        const catalogService = {
            loadCatalog: jest.fn().mockResolvedValue({ availableDatabases: [], availableSchemas: [] }),
        };
        const handler = new ImportWizardMessageHandler({
            context: {} as never,
            service: service as never,
            connectionManager: connectionManager as never,
            catalogService: catalogService as never,
            postMessage,
        });

        await handler.initialize({
            filePath: '/tmp/orders.xlsx',
            targetTable: 'public.orders',
            connectionDetails: { database: 'DWH' } as never,
            previewRowCount: 2,
            validationSampleSize: 10,
            connectionName: 'WAREHOUSE',
        });
        postMessage.mockClear();

        await handler.handleMessage({ type: 'setSheet', sheetName: 'Second' });

        expect(setSheet).toHaveBeenCalledWith('session-1', 'Second');
        expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'previewUpdated' }));
        expect(startBackgroundValidation).toHaveBeenCalledWith(
            'session-1',
            expect.any(Number),
            expect.any(Function),
        );

        handler.dispose();
    });

    it('loads and applies target columns when switching to an existing-table import', async () => {
        const postMessage = jest.fn().mockResolvedValue(true);
        const state = {
            id: 'session-existing',
            targetTable: 'ADMIN.TARGET',
            targetLocation: { schema: 'ADMIN', tableName: 'TARGET' },
            createTable: true,
            canMapExistingTableColumns: true,
            existingTable: { status: 'idle', columns: [] },
            columns: [],
            issues: [],
            warnings: [],
            hasValidationErrors: false,
            executionPlan: { mode: 'direct', createTableSql: '', warnings: [] },
        };
        const beginTargetColumnLoad = jest.fn(async () => {
            state.existingTable = { status: 'loading', columns: [] };
            return state;
        });
        const setTargetColumns = jest.fn(async (_id: string, _table: string, columns: unknown[]) => {
            state.existingTable = { status: 'ready', columns: columns as never };
            return state;
        });
        const service = {
            createSession: jest.fn().mockResolvedValue(state),
            setTargetCatalog: jest.fn().mockResolvedValue(undefined),
            getSessionState: jest.fn().mockReturnValue(state),
            setCreateTable: jest.fn(async (_id: string, createTable: boolean) => {
                state.createTable = createTable;
                return state;
            }),
            beginTargetColumnLoad,
            setTargetColumns,
            startBackgroundValidation: jest.fn(),
            disposeSession: jest.fn(),
        };
        const connectionManager = {
            getConnectionNames: jest.fn().mockReturnValue([]),
            getConnection: jest.fn().mockResolvedValue(undefined),
            getMetadataCache: jest.fn().mockReturnValue(undefined),
        };
        const catalogService = {
            loadCatalog: jest.fn().mockResolvedValue({ availableDatabases: [], availableSchemas: [] }),
            loadTableColumns: jest.fn().mockResolvedValue([
                { name: 'ID', dataType: 'BIGINT', nullable: false, hasDefault: false },
            ]),
        };
        const handler = new ImportWizardMessageHandler({
            context: {} as never,
            service: service as never,
            connectionManager: connectionManager as never,
            catalogService: catalogService as never,
            postMessage,
        });

        await handler.initialize({
            filePath: '/tmp/orders.csv',
            targetTable: 'ADMIN.TARGET',
            connectionDetails: { database: 'SYSTEM' } as never,
            previewRowCount: 2,
            validationSampleSize: 10,
            connectionName: 'NZ',
        });
        postMessage.mockClear();

        await handler.handleMessage({ type: 'setCreateTable', createTable: false });

        expect(beginTargetColumnLoad).toHaveBeenCalledWith('session-existing', 'ADMIN.TARGET');
        expect(catalogService.loadTableColumns).toHaveBeenCalledWith(
            'NZ',
            undefined,
            'ADMIN',
            'TARGET',
        );
        expect(setTargetColumns).toHaveBeenCalledWith(
            'session-existing',
            'ADMIN.TARGET',
            expect.arrayContaining([
                expect.objectContaining({ name: 'ID', dataType: 'BIGINT' }),
            ]),
        );
        expect(service.startBackgroundValidation).toHaveBeenCalled();

        handler.dispose();
    });

    it('reloads target columns, maps a column, and updates the invalid-row mode', async () => {
        const postMessage = jest.fn().mockResolvedValue(true);
        const state = {
            id: 'session-existing',
            targetTable: 'ADMIN.TARGET',
            targetLocation: { schema: 'ADMIN', tableName: 'TARGET' },
            createTable: true,
            canMapExistingTableColumns: true,
            existingTable: { status: 'ready', columns: [] },
            columns: [],
            issues: [],
            warnings: [],
            hasValidationErrors: false,
            executionPlan: { mode: 'direct', createTableSql: '', warnings: [] },
        };
        const targetColumns = [
            { name: 'ID', dataType: 'BIGINT', nullable: false, hasDefault: false },
        ];
        const beginTargetColumnLoad = jest.fn(async () => state);
        const setTargetColumns = jest.fn(async () => state);
        const mapColumnToTarget = jest.fn(async () => state);
        const setInvalidRowMode = jest.fn(async () => state);
        const startBackgroundValidation = jest.fn();
        const service = {
            createSession: jest.fn().mockResolvedValue(state),
            setTargetCatalog: jest.fn().mockResolvedValue(undefined),
            getSessionState: jest.fn().mockReturnValue(state),
            beginTargetColumnLoad,
            setTargetColumns,
            mapColumnToTarget,
            setInvalidRowMode,
            startBackgroundValidation,
            disposeSession: jest.fn(),
        };
        const connectionManager = {
            getConnectionNames: jest.fn().mockReturnValue([]),
            getConnection: jest.fn().mockResolvedValue(undefined),
            getMetadataCache: jest.fn().mockReturnValue(undefined),
        };
        const catalogService = {
            loadCatalog: jest.fn().mockResolvedValue({ availableDatabases: [], availableSchemas: [] }),
            loadTableColumns: jest.fn().mockResolvedValue(targetColumns),
        };
        const handler = new ImportWizardMessageHandler({
            context: {} as never,
            service: service as never,
            connectionManager: connectionManager as never,
            catalogService: catalogService as never,
            postMessage,
        });

        await handler.initialize({
            filePath: '/tmp/orders.csv',
            targetTable: 'ADMIN.TARGET',
            connectionDetails: { database: 'SYSTEM' } as never,
            previewRowCount: 2,
            validationSampleSize: 10,
            connectionName: 'NZ',
        });
        state.createTable = false;
        jest.clearAllMocks();

        await handler.handleMessage({ type: 'reloadTargetColumns' });
        expect(beginTargetColumnLoad).toHaveBeenCalledWith('session-existing', 'ADMIN.TARGET');
        expect(catalogService.loadTableColumns).toHaveBeenCalledWith(
            'NZ',
            undefined,
            'ADMIN',
            'TARGET',
        );
        expect(setTargetColumns).toHaveBeenCalledWith(
            'session-existing',
            'ADMIN.TARGET',
            targetColumns,
        );
        expect(startBackgroundValidation).toHaveBeenCalled();

        await handler.handleMessage({
            type: 'mapColumnToTarget',
            sourceIndex: 0,
            targetName: 'ID',
        });
        expect(mapColumnToTarget).toHaveBeenCalledWith('session-existing', 0, 'ID');

        await handler.handleMessage({ type: 'setInvalidRowMode', mode: 'skip' });
        expect(setInvalidRowMode).toHaveBeenCalledWith('session-existing', 'skip');

        handler.dispose();
    });

    it('passes a catalog load failure to the session and still validates', async () => {
        const postMessage = jest.fn().mockResolvedValue(true);
        const state = {
            id: 'session-existing',
            targetTable: 'ADMIN.TARGET',
            targetLocation: { schema: 'ADMIN', tableName: 'TARGET' },
            createTable: true,
            canMapExistingTableColumns: true,
            existingTable: { status: 'ready', columns: [] },
            columns: [],
            issues: [],
            warnings: [],
            hasValidationErrors: false,
            executionPlan: { mode: 'direct', createTableSql: '', warnings: [] },
        };
        const setTargetColumns = jest.fn(async () => state);
        const service = {
            createSession: jest.fn().mockResolvedValue(state),
            setTargetCatalog: jest.fn().mockResolvedValue(undefined),
            getSessionState: jest.fn().mockReturnValue(state),
            beginTargetColumnLoad: jest.fn(async () => state),
            setTargetColumns,
            startBackgroundValidation: jest.fn(),
            disposeSession: jest.fn(),
        };
        const connectionManager = {
            getConnectionNames: jest.fn().mockReturnValue([]),
            getConnection: jest.fn().mockResolvedValue(undefined),
            getMetadataCache: jest.fn().mockReturnValue(undefined),
        };
        const catalogService = {
            loadCatalog: jest.fn().mockResolvedValue({ availableDatabases: [], availableSchemas: [] }),
            loadTableColumns: jest.fn().mockRejectedValue(new Error('metadata unavailable')),
        };
        const handler = new ImportWizardMessageHandler({
            context: {} as never,
            service: service as never,
            connectionManager: connectionManager as never,
            catalogService: catalogService as never,
            postMessage,
        });

        await handler.initialize({
            filePath: '/tmp/orders.csv',
            targetTable: 'ADMIN.TARGET',
            connectionDetails: { database: 'SYSTEM' } as never,
            previewRowCount: 2,
            validationSampleSize: 10,
            connectionName: 'NZ',
        });
        state.createTable = false;
        jest.clearAllMocks();

        await handler.handleMessage({ type: 'reloadTargetColumns' });

        expect(setTargetColumns).toHaveBeenCalledWith(
            'session-existing',
            'ADMIN.TARGET',
            [],
            'metadata unavailable',
        );
        expect(service.startBackgroundValidation).toHaveBeenCalled();

        handler.dispose();
    });

    it('does not load target columns while creating a new table or without a table name', async () => {
        const state = {
            id: 'session-existing',
            targetTable: 'ADMIN.TARGET',
            targetLocation: { schema: 'ADMIN', tableName: 'TARGET' },
            createTable: true,
            canMapExistingTableColumns: true,
            existingTable: { status: 'idle', columns: [] },
            columns: [],
            issues: [],
            warnings: [],
            hasValidationErrors: false,
            executionPlan: { mode: 'direct', createTableSql: '', warnings: [] },
        };
        const beginTargetColumnLoad = jest.fn(async () => state);
        const service = {
            createSession: jest.fn().mockResolvedValue(state),
            setTargetCatalog: jest.fn().mockResolvedValue(undefined),
            getSessionState: jest.fn().mockReturnValue(state),
            beginTargetColumnLoad,
            startBackgroundValidation: jest.fn(),
            disposeSession: jest.fn(),
        };
        const connectionManager = {
            getConnectionNames: jest.fn().mockReturnValue([]),
            getConnection: jest.fn().mockResolvedValue(undefined),
            getMetadataCache: jest.fn().mockReturnValue(undefined),
        };
        const catalogService = {
            loadCatalog: jest.fn().mockResolvedValue({ availableDatabases: [], availableSchemas: [] }),
            loadTableColumns: jest.fn(),
        };
        const handler = new ImportWizardMessageHandler({
            context: {} as never,
            service: service as never,
            connectionManager: connectionManager as never,
            catalogService: catalogService as never,
            postMessage: jest.fn().mockResolvedValue(true),
        });

        await handler.initialize({
            filePath: '/tmp/orders.csv',
            targetTable: 'ADMIN.TARGET',
            connectionDetails: { database: 'SYSTEM' } as never,
            previewRowCount: 2,
            validationSampleSize: 10,
            connectionName: 'NZ',
        });
        jest.clearAllMocks();

        await handler.handleMessage({ type: 'reloadTargetColumns' });
        expect(beginTargetColumnLoad).not.toHaveBeenCalled();

        state.createTable = false;
        state.targetLocation.tableName = '';
        await handler.handleMessage({ type: 'reloadTargetColumns' });
        expect(beginTargetColumnLoad).not.toHaveBeenCalled();
        expect(catalogService.loadTableColumns).not.toHaveBeenCalled();

        handler.dispose();
    });

    it('reloads target columns when the destination location changes', async () => {
        const state = {
            id: 'session-existing',
            targetTable: 'ADMIN.TARGET',
            targetLocation: { schema: 'ADMIN', tableName: 'TARGET' },
            createTable: true,
            canMapExistingTableColumns: true,
            existingTable: { status: 'ready', columns: [] },
            columns: [],
            issues: [],
            warnings: [],
            hasValidationErrors: false,
            executionPlan: { mode: 'direct', createTableSql: '', warnings: [] },
        };
        const beginTargetColumnLoad = jest.fn(async () => state);
        const service = {
            createSession: jest.fn().mockResolvedValue(state),
            setTargetCatalog: jest.fn().mockResolvedValue(undefined),
            getSessionState: jest.fn().mockReturnValue(state),
            setTargetDatabase: jest.fn(async () => state),
            setTargetSchema: jest.fn(async () => state),
            setTargetTableName: jest.fn(async () => state),
            updateAvailableSchemas: jest.fn(async () => state),
            beginTargetColumnLoad,
            setTargetColumns: jest.fn(async () => state),
            startBackgroundValidation: jest.fn(),
            disposeSession: jest.fn(),
        };
        const connectionManager = {
            getConnectionNames: jest.fn().mockReturnValue([]),
            getConnection: jest.fn().mockResolvedValue(undefined),
            getMetadataCache: jest.fn().mockReturnValue(undefined),
        };
        const catalogService = {
            loadCatalog: jest.fn().mockResolvedValue({ availableDatabases: ['SYSTEM'], availableSchemas: ['ADMIN'] }),
            loadTableColumns: jest.fn().mockResolvedValue([]),
        };
        const handler = new ImportWizardMessageHandler({
            context: {} as never,
            service: service as never,
            connectionManager: connectionManager as never,
            catalogService: catalogService as never,
            postMessage: jest.fn().mockResolvedValue(true),
        });

        await handler.initialize({
            filePath: '/tmp/orders.csv',
            targetTable: 'ADMIN.TARGET',
            connectionDetails: { database: 'SYSTEM' } as never,
            previewRowCount: 2,
            validationSampleSize: 10,
            connectionName: 'NZ',
        });
        state.createTable = false;
        jest.clearAllMocks();

        await handler.handleMessage({ type: 'setTargetDatabase', database: 'SYSTEM' });
        await handler.handleMessage({ type: 'setTargetSchema', schema: 'ADMIN' });
        await handler.handleMessage({ type: 'setTargetTableName', tableName: 'TARGET' });

        expect(service.setTargetDatabase).toHaveBeenCalledWith('session-existing', 'SYSTEM');
        expect(service.setTargetSchema).toHaveBeenCalledWith('session-existing', 'ADMIN');
        expect(service.setTargetTableName).toHaveBeenCalledWith('session-existing', 'TARGET');
        expect(beginTargetColumnLoad).toHaveBeenCalledTimes(3);

        handler.dispose();
    });

    it('refreshes the target catalog when metadata for the active connection changes', async () => {
        let invalidateListener: ((connectionName?: string) => void) | undefined;
        const metadataCache = {
            onDidInvalidate: jest.fn((listener: (connectionName?: string) => void) => {
                invalidateListener = listener;
                return { dispose: jest.fn() };
            }),
            onDidExternalRefresh: jest.fn(() => ({ dispose: jest.fn() })),
        };
        const postMessage = jest.fn().mockResolvedValue(true);
        const updateAvailableSchemas = jest.fn().mockResolvedValue(undefined);
        const state = { id: 'session-1', targetTable: 'public.orders', targetLocation: { database: 'DWH' } };
        const service = {
            createSession: jest.fn().mockResolvedValue(state),
            setTargetCatalog: jest.fn().mockResolvedValue(undefined),
            getSessionState: jest.fn().mockReturnValue(state),
            updateAvailableSchemas,
            disposeSession: jest.fn(),
        };
        const connectionManager = {
            getConnectionNames: jest.fn().mockReturnValue([]),
            getConnection: jest.fn().mockResolvedValue(undefined),
            getMetadataCache: jest.fn().mockReturnValue(metadataCache),
        };
        const catalogService = {
            loadCatalog: jest.fn().mockResolvedValue({ availableDatabases: [], availableSchemas: [] }),
        };
        const handler = new ImportWizardMessageHandler({
            context: {} as never,
            service: service as never,
            connectionManager: connectionManager as never,
            catalogService: catalogService as never,
            postMessage,
        });

        await handler.initialize({
            filePath: '/tmp/orders.csv',
            targetTable: 'public.orders',
            connectionDetails: { database: 'DWH' } as never,
            previewRowCount: 2,
            validationSampleSize: 10,
            connectionName: 'WAREHOUSE',
        });

        postMessage.mockClear();
        updateAvailableSchemas.mockClear();
        expect(invalidateListener).toBeDefined();

        invalidateListener!('WAREHOUSE');
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(updateAvailableSchemas).toHaveBeenCalled();
        expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'previewUpdated' }));

        updateAvailableSchemas.mockClear();
        invalidateListener!('OTHER_CONNECTION');
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(updateAvailableSchemas).not.toHaveBeenCalled();

        handler.dispose();
    });

    function createWizardService(): {
        service: Record<string, jest.Mock>;
        startBackgroundValidation: jest.Mock;
        postMessage: jest.Mock;
    } {
        const state = {
            id: 'session-1',
            targetTable: 'public.orders',
            targetLocation: { database: 'DWH' },
            issues: [],
            warnings: [],
            hasValidationErrors: false,
            executionPlan: { mode: 'direct', createTableSql: '', warnings: [] },
        };
        const startBackgroundValidation = jest.fn();
        const postMessage = jest.fn().mockResolvedValue(true);
        const service = {
            createSession: jest.fn().mockResolvedValue(state),
            setTargetCatalog: jest.fn().mockResolvedValue(undefined),
            getSessionState: jest.fn().mockReturnValue(state),
            postMessage,
            startBackgroundValidation,
            setColumnType: jest.fn().mockResolvedValue(state),
            setHasHeaders: jest.fn().mockResolvedValue(state),
            executeImport: jest.fn().mockResolvedValue({ success: true, message: 'ok' }),
            disposeSession: jest.fn(),
        };
        return { service, startBackgroundValidation, postMessage };
    }

    it('skips background validation when the setting is disabled', async () => {
        const { service, startBackgroundValidation, postMessage } = createWizardService();
        const connectionManager = {
            getConnectionNames: jest.fn().mockReturnValue([]),
            getConnection: jest.fn().mockResolvedValue(undefined),
            getMetadataCache: jest.fn().mockReturnValue({ onDidInvalidate: jest.fn(() => ({ dispose: jest.fn() })), onDidExternalRefresh: jest.fn(() => ({ dispose: jest.fn() })) }),
        };
        const catalogService = {
            loadCatalog: jest.fn().mockResolvedValue({ availableDatabases: [], availableSchemas: [] }),
        };
        const handler = new ImportWizardMessageHandler({
            context: {} as never,
            service: service as never,
            connectionManager: connectionManager as never,
            catalogService: catalogService as never,
            postMessage,
        });

        const getConfigurationMock = vscode.workspace.getConfiguration as jest.Mock;
        const original = getConfigurationMock.getMockImplementation();
        getConfigurationMock.mockReturnValue({
            get: jest.fn((key: string, defaultValue?: unknown) => (
                key === 'importWizard.backgroundValidationEnabled' ? false : defaultValue
            )),
        });

        try {
            await handler.initialize({
                filePath: '/tmp/orders.csv',
                targetTable: 'public.orders',
                connectionDetails: { database: 'DWH' } as never,
                previewRowCount: 2,
                validationSampleSize: 10,
                connectionName: 'WAREHOUSE',
            });
            await handler.handleMessage({ type: 'setSheet', sheetName: 'Second' });

            expect(startBackgroundValidation).not.toHaveBeenCalled();
        } finally {
            if (original) {
                getConfigurationMock.mockImplementation(original);
            } else {
                getConfigurationMock.mockReset();
            }
            handler.dispose();
        }
    });

    it('starts validation from the ready and column-type messages', async () => {
        const { service, startBackgroundValidation, postMessage } = createWizardService();
        const connectionManager = {
            getConnectionNames: jest.fn().mockReturnValue([]),
            getConnection: jest.fn().mockResolvedValue(undefined),
            getMetadataCache: jest.fn().mockReturnValue({ onDidInvalidate: jest.fn(() => ({ dispose: jest.fn() })), onDidExternalRefresh: jest.fn(() => ({ dispose: jest.fn() })) }),
        };
        const catalogService = {
            loadCatalog: jest.fn().mockResolvedValue({ availableDatabases: [], availableSchemas: [] }),
        };
        const handler = new ImportWizardMessageHandler({
            context: {} as never,
            service: service as never,
            connectionManager: connectionManager as never,
            catalogService: catalogService as never,
            postMessage,
        });

        try {
            await handler.initialize({
                filePath: '/tmp/orders.csv',
                targetTable: 'public.orders',
                connectionDetails: { database: 'DWH' } as never,
                previewRowCount: 2,
                validationSampleSize: 10,
                connectionName: 'WAREHOUSE',
            });

            await handler.handleMessage({ type: 'ready' });
            expect(startBackgroundValidation).toHaveBeenCalledWith('session-1', expect.any(Number), expect.any(Function));

            startBackgroundValidation.mockClear();
            await handler.handleMessage({ type: 'setColumnType', sourceIndex: 0, selectedType: 'DATE' });
            expect(startBackgroundValidation).toHaveBeenCalledWith('session-1', expect.any(Number), expect.any(Function));

            startBackgroundValidation.mockClear();
            await handler.handleMessage({ type: 'startBackgroundValidation', backgroundValidationSampleSize: 250 });
            expect(startBackgroundValidation).toHaveBeenCalledWith('session-1', 250, expect.any(Function));
        } finally {
            handler.dispose();
        }
    });

    it('imports despite validation errors when the user confirms', async () => {
        const { service, postMessage } = createWizardService();
        const state = service.getSessionState();
        state.hasValidationErrors = true;
        state.issues = [{ rowIndex: 0, columnIndex: 0, sourceIndex: 0, severity: 'error', message: 'bad', value: 'x' }];
        const connectionManager = {
            getConnectionNames: jest.fn().mockReturnValue([]),
            getConnection: jest.fn().mockResolvedValue(undefined),
            getMetadataCache: jest.fn().mockReturnValue({ onDidInvalidate: jest.fn(() => ({ dispose: jest.fn() })), onDidExternalRefresh: jest.fn(() => ({ dispose: jest.fn() })) }),
        };
        const catalogService = {
            loadCatalog: jest.fn().mockResolvedValue({ availableDatabases: [], availableSchemas: [] }),
        };
        const handler = new ImportWizardMessageHandler({
            context: {} as never,
            service: service as never,
            connectionManager: connectionManager as never,
            catalogService: catalogService as never,
            postMessage,
        });

        const withProgress = jest.fn(async (_options: unknown, callback: (progress: { report: jest.Mock }, token: { isCancellationRequested: boolean }) => Promise<unknown>) =>
            callback({ report: jest.fn() }, { isCancellationRequested: false }));
        (vscode.window as unknown as { withProgress: jest.Mock }).withProgress = withProgress;
        (vscode.window.showWarningMessage as jest.Mock).mockResolvedValue('Import Anyway');

        try {
            await handler.initialize({
                filePath: '/tmp/orders.csv',
                targetTable: 'public.orders',
                connectionDetails: { database: 'DWH' } as never,
                previewRowCount: 2,
                validationSampleSize: 10,
                connectionName: 'WAREHOUSE',
            });

            await handler.handleMessage({ type: 'executeImport' });

            expect(service.executeImport).toHaveBeenCalledWith(
                'session-1',
                expect.any(Function),
                expect.any(Function),
                { ignoreValidationErrors: true },
            );
            expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'executionFinished' }));
        } finally {
            handler.dispose();
        }
    });

    it('cancels the import when validation errors are not confirmed', async () => {
        const { service, postMessage } = createWizardService();
        const state = service.getSessionState();
        state.hasValidationErrors = true;
        state.issues = [{ rowIndex: 0, columnIndex: 0, sourceIndex: 0, severity: 'error', message: 'bad', value: 'x' }];
        const connectionManager = {
            getConnectionNames: jest.fn().mockReturnValue([]),
            getConnection: jest.fn().mockResolvedValue(undefined),
            getMetadataCache: jest.fn().mockReturnValue({ onDidInvalidate: jest.fn(() => ({ dispose: jest.fn() })), onDidExternalRefresh: jest.fn(() => ({ dispose: jest.fn() })) }),
        };
        const catalogService = {
            loadCatalog: jest.fn().mockResolvedValue({ availableDatabases: [], availableSchemas: [] }),
        };
        const handler = new ImportWizardMessageHandler({
            context: {} as never,
            service: service as never,
            connectionManager: connectionManager as never,
            catalogService: catalogService as never,
            postMessage,
        });

        (vscode.window.showWarningMessage as jest.Mock).mockResolvedValue(undefined);

        try {
            await handler.initialize({
                filePath: '/tmp/orders.csv',
                targetTable: 'public.orders',
                connectionDetails: { database: 'DWH' } as never,
                previewRowCount: 2,
                validationSampleSize: 10,
                connectionName: 'WAREHOUSE',
            });

            await handler.handleMessage({ type: 'executeImport' });

            expect(service.executeImport).not.toHaveBeenCalled();
            expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({
                type: 'executionFinished',
                result: expect.objectContaining({ success: false }),
            }));
        } finally {
            handler.dispose();
        }
    });

    function createHandlerWithService(
        service: Record<string, jest.Mock>,
        postMessage: jest.Mock,
        onClose?: () => void,
    ): ImportWizardMessageHandler {
        const connectionManager = {
            getConnectionNames: jest.fn().mockReturnValue([]),
            getConnection: jest.fn().mockResolvedValue(undefined),
            getMetadataCache: jest.fn().mockReturnValue({ onDidInvalidate: jest.fn(() => ({ dispose: jest.fn() })), onDidExternalRefresh: jest.fn(() => ({ dispose: jest.fn() })) }),
        };
        const catalogService = {
            loadCatalog: jest.fn().mockResolvedValue({ availableDatabases: [], availableSchemas: [] }),
        };
        return new ImportWizardMessageHandler({
            context: {} as never,
            service: service as never,
            connectionManager: connectionManager as never,
            catalogService: catalogService as never,
            postMessage,
            onClose,
        });
    }

    function createHandlerWithStorage(
        service: Record<string, jest.Mock>,
        postMessage: jest.Mock,
        storageDirectory: string,
    ): ImportWizardMessageHandler {
        const connectionManager = {
            getConnectionNames: jest.fn().mockReturnValue([]),
            getConnection: jest.fn().mockResolvedValue(undefined),
            getMetadataCache: jest.fn().mockReturnValue({
                onDidInvalidate: jest.fn(() => ({ dispose: jest.fn() })),
                onDidExternalRefresh: jest.fn(() => ({ dispose: jest.fn() })),
            }),
        };
        const catalogService = {
            loadCatalog: jest.fn().mockResolvedValue({ availableDatabases: [], availableSchemas: [] }),
        };
        return new ImportWizardMessageHandler({
            context: { globalStorageUri: { fsPath: storageDirectory } } as never,
            service: service as never,
            connectionManager: connectionManager as never,
            catalogService: catalogService as never,
            postMessage,
        });
    }

    function createPickerOptions() {
        return {
            filePath: '',
            targetTable: '',
            connectionDetails: { database: 'DWH' } as never,
            previewRowCount: 2,
            validationSampleSize: 10,
        };
    }

    function createPickerService() {
        const state = {
            id: 'session-1',
            targetTable: 'CLIPBOARD_IMPORT',
            targetLocation: { database: 'DWH' },
            issues: [],
            warnings: [],
            hasValidationErrors: false,
            executionPlan: { mode: 'direct', createTableSql: '', warnings: [] },
        };
        const postMessage = jest.fn().mockResolvedValue(true);
        const service = {
            createSession: jest.fn().mockResolvedValue(state),
            getSessionState: jest.fn().mockReturnValue(state),
            setTargetCatalog: jest.fn().mockResolvedValue(undefined),
            startBackgroundValidation: jest.fn(),
            disposeSession: jest.fn(),
        };
        return { service, postMessage };
    }

    async function initializeWizard(handler: ImportWizardMessageHandler): Promise<void> {
        await handler.initialize({
            filePath: '/tmp/orders.csv',
            targetTable: 'public.orders',
            connectionDetails: { database: 'DWH' } as never,
            previewRowCount: 2,
            validationSampleSize: 10,
            connectionName: 'WAREHOUSE',
        });
    }

    it('skips validation silently when called before a session exists', async () => {
        const { service, startBackgroundValidation, postMessage } = createWizardService();
        const handler = createHandlerWithService(service, postMessage);

        await handler.handleMessage({ type: 'startBackgroundValidation' });
        expect(startBackgroundValidation).not.toHaveBeenCalled();

        handler.dispose();
    });

    it('restarts background validation on setHasHeaders and re-initialize', async () => {
        const { service, startBackgroundValidation, postMessage } = createWizardService();
        const handler = createHandlerWithService(service, postMessage);

        try {
            await initializeWizard(handler);
            await handler.handleMessage({ type: 'ready' });
            startBackgroundValidation.mockClear();

            await handler.handleMessage({ type: 'setHasHeaders', hasHeaders: false });
            expect(startBackgroundValidation).toHaveBeenCalledTimes(1);

            startBackgroundValidation.mockClear();
            await initializeWizard(handler);
            expect(startBackgroundValidation).toHaveBeenCalledTimes(1);
        } finally {
            handler.dispose();
        }
    });

    it('runs an import without validation errors and evaluates the cancellation predicate', async () => {
        const { service, postMessage } = createWizardService();
        const observedCancellation: boolean[] = [];
        service.executeImport.mockImplementation(async (_id: string, _progress: unknown, isCancelled: () => boolean) => {
            observedCancellation.push(isCancelled());
            return { success: true, message: 'ok' };
        });
        const handler = createHandlerWithService(service, postMessage);

        const withProgress = jest.fn(async (_options: unknown, callback: (progress: { report: jest.Mock }, token: { isCancellationRequested: boolean }) => Promise<unknown>) =>
            callback({ report: jest.fn() }, { isCancellationRequested: false }));
        (vscode.window as unknown as { withProgress: jest.Mock }).withProgress = withProgress;

        try {
            await initializeWizard(handler);
            await handler.handleMessage({ type: 'executeImport' });

            expect(service.executeImport).toHaveBeenCalledTimes(1);
            expect(observedCancellation).toEqual([false]);
            expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'executionFinished' }));
        } finally {
            handler.dispose();
        }
    });

    it('reports external transfer, database processing, and load status progress', async () => {
        const { service, postMessage } = createWizardService();
        service.executeImport.mockImplementation(async (
            _id: string,
            onProgress: (
                message: string,
                increment?: number,
                logToOutput?: boolean,
                detail?: { loadStatus?: Record<string, unknown>; bytesRead?: number; bytesTotal?: number },
            ) => void,
        ) => {
            onProgress('Executing CREATE TABLE with EXTERNAL data...');
            onProgress('Importing: 42% complete (420 / 1,000 rows)', undefined, false, {
                bytesRead: 2048,
                bytesTotal: 4096,
            });
            onProgress('Importing: 100% complete (1,000 / 1,000 rows)');
            onProgress('Load status update', undefined, false, {
                loadStatus: {
                    planId: 24,
                    rowsInserted: 84373,
                    rowsRejected: 0,
                    bytesDownloaded: 5399020,
                },
            });
            return { success: true, message: 'ok' };
        });
        const handler = createHandlerWithService(service, postMessage);

        const withProgress = jest.fn(async (_options: unknown, callback: (progress: { report: jest.Mock }, token: { isCancellationRequested: boolean }) => Promise<unknown>) =>
            callback({ report: jest.fn() }, { isCancellationRequested: false }));
        (vscode.window as unknown as { withProgress: jest.Mock }).withProgress = withProgress;

        try {
            await initializeWizard(handler);
            await handler.handleMessage({ type: 'executeImport' });

            const progressMessages = postMessage.mock.calls
                .map(call => call[0])
                .filter(message => message.type === 'executionProgress');
            expect(progressMessages).toEqual(expect.arrayContaining([
                expect.objectContaining({
                    progress: expect.objectContaining({
                        phase: 'transfer',
                        percent: 42,
                        rowsProcessed: 420,
                        totalRows: 1000,
                        bytesRead: 2048,
                        bytesTotal: 4096,
                    }),
                }),
                expect.objectContaining({
                    progress: expect.objectContaining({ phase: 'processing', percent: 100 }),
                }),
                expect.objectContaining({
                    progress: expect.objectContaining({
                        phase: 'processing',
                        percent: 100,
                        rowsProcessed: 1000,
                        totalRows: 1000,
                        bytesRead: 2048,
                        loadStatus: expect.objectContaining({
                            planId: 24,
                            rowsInserted: 84373,
                            bytesDownloaded: 5399020,
                        }),
                    }),
                }),
            ]));
        } finally {
            handler.dispose();
        }
    });

    it('keeps transfer rows and load status in the same progress update', async () => {
        const { service, postMessage } = createWizardService();
        service.executeImport.mockImplementation(async (
            _id: string,
            onProgress: (
                message: string,
                increment?: number,
                logToOutput?: boolean,
                detail?: { loadStatus?: Record<string, unknown>; bytesRead?: number; bytesTotal?: number },
            ) => void,
        ) => {
            onProgress('Executing CREATE TABLE with EXTERNAL data...');
            onProgress('Importing: 10% complete (100 / 1,000 rows)', undefined, false, {
                bytesRead: 1024,
                bytesTotal: 4096,
            });
            onProgress('Load status update', undefined, false, {
                loadStatus: {
                    planId: 7,
                    rowsInserted: 90,
                    rowsRejected: 0,
                    bytesDownloaded: 2048,
                    bytesProcessed: 1024,
                },
            });
            onProgress('Importing: 20% complete (200 / 1,000 rows)', undefined, false, {
                bytesRead: 2048,
                bytesTotal: 4096,
            });
            return { success: true, message: 'ok' };
        });
        const handler = createHandlerWithService(service, postMessage);

        const withProgress = jest.fn(async (_options: unknown, callback: (progress: { report: jest.Mock }, token: { isCancellationRequested: boolean }) => Promise<unknown>) =>
            callback({ report: jest.fn() }, { isCancellationRequested: false }));
        (vscode.window as unknown as { withProgress: jest.Mock }).withProgress = withProgress;

        try {
            await initializeWizard(handler);
            await handler.handleMessage({ type: 'executeImport' });

            const progressMessages = postMessage.mock.calls
                .map(call => call[0])
                .filter(message => message.type === 'executionProgress');
            const lastProgress = progressMessages[progressMessages.length - 1]?.progress;
            expect(lastProgress).toEqual(expect.objectContaining({
                phase: 'transfer',
                percent: 20,
                rowsProcessed: 200,
                totalRows: 1000,
                bytesRead: 2048,
                bytesTotal: 4096,
                loadStatus: expect.objectContaining({
                    planId: 7,
                    rowsInserted: 90,
                    bytesDownloaded: 2048,
                }),
            }));
        } finally {
            handler.dispose();
        }
    });

    it('shows the active preparation substep instead of a generic label', async () => {
        const { service, postMessage } = createWizardService();
        service.executeImport.mockImplementation(async (
            _id: string,
            onProgress: (message: string) => void,
        ) => {
            onProgress('Analyzing data types...');
            onProgress('Connecting to database...');
            onProgress('Creating target table...');
            return { success: true, message: 'ok' };
        });
        const handler = createHandlerWithService(service, postMessage);

        const withProgress = jest.fn(async (_options: unknown, callback: (progress: { report: jest.Mock }, token: { isCancellationRequested: boolean }) => Promise<unknown>) =>
            callback({ report: jest.fn() }, { isCancellationRequested: false }));
        (vscode.window as unknown as { withProgress: jest.Mock }).withProgress = withProgress;

        try {
            await initializeWizard(handler);
            await handler.handleMessage({ type: 'executeImport' });

            const progressMessages = postMessage.mock.calls
                .map(call => call[0])
                .filter(message => message.type === 'executionProgress');
            expect(progressMessages).toEqual(expect.arrayContaining([
                expect.objectContaining({
                    progress: expect.objectContaining({ phase: 'preparing', message: 'Analyzing column types…' }),
                }),
                expect.objectContaining({
                    progress: expect.objectContaining({ phase: 'preparing', message: 'Connecting to the database…' }),
                }),
                expect.objectContaining({
                    progress: expect.objectContaining({ phase: 'preparing', message: 'Creating the target table…' }),
                }),
            ]));
        } finally {
            handler.dispose();
        }
    });

    it('uses the configured background validation sample size', async () => {
        const { service, startBackgroundValidation, postMessage } = createWizardService();
        const connectionManager = {
            getConnectionNames: jest.fn().mockReturnValue([]),
            getConnection: jest.fn().mockResolvedValue(undefined),
            getMetadataCache: jest.fn().mockReturnValue({ onDidInvalidate: jest.fn(() => ({ dispose: jest.fn() })), onDidExternalRefresh: jest.fn(() => ({ dispose: jest.fn() })) }),
        };
        const catalogService = {
            loadCatalog: jest.fn().mockResolvedValue({ availableDatabases: [], availableSchemas: [] }),
        };
        const handler = new ImportWizardMessageHandler({
            context: {} as never,
            service: service as never,
            connectionManager: connectionManager as never,
            catalogService: catalogService as never,
            postMessage,
        });

        const getConfigurationMock = vscode.workspace.getConfiguration as jest.Mock;
        const original = getConfigurationMock.getMockImplementation();
        getConfigurationMock.mockReturnValue({
            get: jest.fn((key: string, defaultValue?: unknown) => (
                key === 'importWizard.backgroundValidationSampleSize' ? 1234 : defaultValue
            )),
        });

        try {
            await handler.initialize({
                filePath: '/tmp/orders.csv',
                targetTable: 'public.orders',
                connectionDetails: { database: 'DWH' } as never,
                previewRowCount: 2,
                validationSampleSize: 10,
                connectionName: 'WAREHOUSE',
            });
            await handler.handleMessage({ type: 'ready' });

            expect(startBackgroundValidation).toHaveBeenCalledWith(
                'session-1',
                1234,
                expect.any(Function),
            );
        } finally {
            if (original) {
                getConfigurationMock.mockImplementation(original);
            } else {
                getConfigurationMock.mockReset();
            }
            handler.dispose();
        }
    });

    it('posts the source picker before a session exists', async () => {
        const { service, postMessage } = createPickerService();
        const handler = createHandlerWithService(service, postMessage);

        await handler.initializeSourcePicker(createPickerOptions());
        await handler.handleMessage({ type: 'ready' });

        expect(postMessage).toHaveBeenCalledWith({
            type: 'sourcePickerReady',
            maxUploadMb: 100,
            maxClipboardMb: 20,
        });
        expect(service.createSession).not.toHaveBeenCalled();

        handler.dispose();
    });

    it('uses clipboard text supplied by the picker instead of the system clipboard', async () => {
        const storage = await fs.mkdtemp(path.join(os.tmpdir(), 'import-picker-clipboard-'));
        const { service, postMessage } = createPickerService();
        const handler = createHandlerWithStorage(service, postMessage, storage);

        try {
            await handler.initializeSourcePicker(createPickerOptions());
            await handler.handleMessage({ type: 'requestClipboardSource', text: 'id\tname\n1\tAda' });

            expect(service.createSession).toHaveBeenCalledWith(expect.objectContaining({
                sourceKind: 'clipboard',
                targetTable: 'CLIPBOARD_IMPORT',
                filePath: expect.stringContaining('clipboard.txt'),
            }));
            const options = service.createSession.mock.calls[0][0] as { filePath: string };
            await expect(fs.readFile(options.filePath, 'utf8')).resolves.toBe('id\tname\n1\tAda');
        } finally {
            handler.dispose();
            await fs.rm(storage, { recursive: true, force: true });
        }
    });

    it('writes a dropped file to a temporary source and opens a session', async () => {
        const storage = await fs.mkdtemp(path.join(os.tmpdir(), 'import-picker-drop-'));
        const { service, postMessage } = createPickerService();
        const handler = createHandlerWithStorage(service, postMessage, storage);
        const csv = 'id,name\n1,Ada';

        try {
            await handler.initializeSourcePicker(createPickerOptions());
            await handler.handleMessage({
                type: 'beginDroppedFile',
                uploadId: 'upload-1',
                name: 'orders.csv',
                size: Buffer.byteLength(csv),
            });
            await handler.handleMessage({
                type: 'droppedFileChunk',
                uploadId: 'upload-1',
                dataBase64: Buffer.from(csv).toString('base64'),
            });
            await handler.handleMessage({ type: 'finishDroppedFile', uploadId: 'upload-1' });

            expect(service.createSession).toHaveBeenCalledWith(expect.objectContaining({
                sourceKind: 'file',
                sourceName: 'orders.csv',
                targetTable: 'ORDERS',
                filePath: expect.stringContaining('import-drops'),
            }));
            const options = service.createSession.mock.calls[0][0] as { filePath: string };
            await expect(fs.readFile(options.filePath, 'utf8')).resolves.toBe(csv);
        } finally {
            handler.dispose();
            await fs.rm(storage, { recursive: true, force: true });
        }
    });

    it('rejects malformed messages and malformed dropped-file chunks without allocating', async () => {
        const { service, postMessage } = createPickerService();
        const handler = createHandlerWithService(service, postMessage);

        for (const malformed of [undefined, null, 42, 'ready', [], {}, { type: 42 }]) {
            postMessage.mockClear();
            await expect(handler.handleMessage(malformed)).resolves.toBeUndefined();
            expect(postMessage).toHaveBeenCalledWith({
                type: 'executionFailed',
                message: 'Malformed import wizard message.',
            });
        }

        postMessage.mockClear();
        await handler.handleMessage({
            type: 'beginDroppedFile',
            uploadId: 'upload-1',
            name: '../evil.csv',
            size: 10,
        });
        expect(postMessage).toHaveBeenCalledWith({
            type: 'executionFailed',
            message: 'The dropped file name is invalid.',
        });

        postMessage.mockClear();
        await handler.handleMessage({
            type: 'beginDroppedFile',
            uploadId: 'upload-2',
            name: 'orders.csv',
            size: 8,
        });
        await handler.handleMessage({
            type: 'droppedFileChunk',
            uploadId: 'upload-2',
            dataBase64: 'not base64!',
        });
        expect(postMessage).toHaveBeenCalledWith({
            type: 'executionFailed',
            message: 'Invalid or oversized dropped file chunk.',
        });

        postMessage.mockClear();
        await handler.handleMessage({
            type: 'beginDroppedFile',
            uploadId: 'upload-3',
            name: 'orders.csv',
            size: 4,
        });
        // 8 decoded bytes for a file that declared 4.
        await handler.handleMessage({
            type: 'droppedFileChunk',
            uploadId: 'upload-3',
            dataBase64: Buffer.from('12345678').toString('base64'),
        });
        expect(postMessage).toHaveBeenCalledWith({
            type: 'executionFailed',
            message: 'The dropped file exceeded its declared size.',
        });

        await expect(handler.handleMessage({
            type: 'beginDroppedFile',
            uploadId: 'upload-4',
            name: 'orders.csv',
            size: 1.5,
        })).resolves.toBeUndefined();
        expect(service.createSession).not.toHaveBeenCalled();

        handler.dispose();
    });

    it('rejects a dropped file above the upload limit', async () => {
        const { service, postMessage } = createPickerService();
        const handler = createHandlerWithService(service, postMessage);

        await handler.handleMessage({
            type: 'beginDroppedFile',
            uploadId: 'upload-big',
            name: 'big.xlsx',
            size: 101 * 1024 * 1024,
        });

        expect(postMessage).toHaveBeenCalledWith({
            type: 'executionFailed',
            message: 'File is larger than the 100 MB import limit.',
        });
        expect(service.createSession).not.toHaveBeenCalled();

        handler.dispose();
    });

    it('posts the system clipboard text for the clipboard tab preview', async () => {
        const { service, postMessage } = createPickerService();
        const handler = createHandlerWithService(service, postMessage);
        (vscode.env.clipboard.readText as jest.Mock).mockResolvedValueOnce('id\tname\n1\tAda');

        await handler.handleMessage({ type: 'requestClipboardPreview' });

        expect(postMessage).toHaveBeenCalledWith({
            type: 'clipboardText',
            text: 'id\tname\n1\tAda',
        });

        handler.dispose();
    });

    it('copies a column-qualified verification query for the imported table and closes the wizard', async () => {
        const { service, postMessage } = createWizardService();
        const state = service.getSessionState();
        state.databaseKind = 'netezza';
        state.targetTable = 'JUST_DATA.ADMIN.TARGET';
        state.targetLocation = { database: 'JUST_DATA', schema: 'ADMIN', tableName: 'TARGET' };
        state.columns = [
            { sourceIndex: 0, targetName: 'ID', included: true, order: 0 },
            { sourceIndex: 1, targetName: 'CUSTOMER_NAME', included: true, order: 1 },
            { sourceIndex: 2, targetName: 'IGNORED', included: false, order: 2 },
        ];
        const onClose = jest.fn();
        const handler = createHandlerWithService(service, postMessage, onClose);

        try {
            await initializeWizard(handler);
            await handler.handleMessage({ type: 'executeImport' });
            await handler.handleMessage({ type: 'copyImportedTableSqlAndClose' });

            expect(vscode.env.clipboard.writeText).toHaveBeenCalledWith(
                'SELECT T1.ID, T1.CUSTOMER_NAME\nFROM JUST_DATA.ADMIN.TARGET AS T1;\n',
            );
            expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
                'Verification SQL for JUST_DATA.ADMIN.TARGET copied to clipboard.',
            );
            expect(onClose).toHaveBeenCalledTimes(1);
        } finally {
            handler.dispose();
        }
    });

    it('omits AS for the Oracle table alias', async () => {
        const { service, postMessage } = createWizardService();
        const state = service.getSessionState();
        state.databaseKind = 'oracle';
        state.targetTable = 'ADMIN.TARGET';
        state.targetLocation = { schema: 'ADMIN', tableName: 'TARGET' };
        state.columns = [
            { sourceIndex: 0, targetName: 'ID', included: true, order: 0 },
        ];
        const handler = createHandlerWithService(service, postMessage);

        try {
            await initializeWizard(handler);
            await handler.handleMessage({ type: 'executeImport' });
            await handler.handleMessage({ type: 'copyImportedTableSqlAndClose' });

            expect(vscode.env.clipboard.writeText).toHaveBeenCalledWith(
                'SELECT T1.ID\nFROM ADMIN.TARGET T1;\n',
            );
        } finally {
            handler.dispose();
        }
    });
});
