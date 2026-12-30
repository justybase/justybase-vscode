jest.unmock('chevrotain');

import type { CancellationToken, Connection, TextDocuments } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { DocumentParseSession, DocumentValidationSession } from '../../sqlParser';
import type { MetadataBridge } from '../../server/metadataBridge';
import type { LspCompletionEngine } from '../../server/completionEngine';
import type { LspInlayHintEngine } from '../../server/inlayHintEngine';
import { registerCompletionHandler } from '../../server/handlers/completionHandler';
import { createDiagnosticsHandler } from '../../server/handlers/diagnosticsHandler';
import {
    createLspHoverDependencies,
    formatObjectPath,
    registerHoverHandler,
} from '../../server/handlers/hoverHandler';
import { registerInlayHintHandler, requestInlayHintRefresh } from '../../server/handlers/inlayHintHandler';
import { provideHover } from '../../server/hoverEngine';

jest.mock('../../server/hoverEngine', () => ({
    provideHover: jest.fn(async () => ({
        contents: { kind: 'markdown', value: '**column** `EMAIL`' },
    })),
}));

jest.mock('../../server/handlers/symbolHandlers', () => {
    const actual = jest.requireActual<typeof import('../../server/handlers/symbolHandlers')>(
        '../../server/handlers/symbolHandlers',
    );
    return {
        ...actual,
        columnParseFromSession: jest.fn(() => undefined),
        resolveColumnIdentityWithMetadata: jest.fn(async () => null),
    };
});

const provideHoverMock = provideHover as unknown as jest.Mock;

const context = {
    connectionName: 'test',
    effectiveDatabase: 'JUST_DATA',
    effectiveSchema: 'SALES',
    databaseKind: 'netezza' as const,
};

interface FakeConnection {
    onCompletion: jest.Mock;
    onHover: jest.Mock;
    sendDiagnostics: jest.Mock;
    sendNotification: jest.Mock;
    console: { log: jest.Mock; error: jest.Mock; warn: jest.Mock };
    workspace: { getConfiguration: jest.Mock };
    languages: { inlayHint: { on: jest.Mock; refresh: jest.Mock } };
}

function fakeConnection(): FakeConnection {
    return {
        onCompletion: jest.fn(),
        onHover: jest.fn(),
        sendDiagnostics: jest.fn(),
        sendNotification: jest.fn().mockResolvedValue(undefined),
        console: { log: jest.fn(), error: jest.fn(), warn: jest.fn() },
        workspace: { getConfiguration: jest.fn().mockResolvedValue(null) },
        languages: { inlayHint: { on: jest.fn(), refresh: jest.fn().mockResolvedValue(undefined) } },
    };
}

function documentsWith(document: TextDocument | undefined) {
    return { get: jest.fn(() => document) } as unknown as TextDocuments<TextDocument>;
}

const token: CancellationToken = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose: () => undefined }) };
const cancelledToken: CancellationToken = { ...token, isCancellationRequested: true };

function sqlDocument(uri = 'file:///test.sql', text = 'SELECT 1', version = 1): TextDocument {
    return TextDocument.create(uri, 'sql', version, text);
}

async function settle(ms = 550): Promise<void> {
    await jest.advanceTimersByTimeAsync(ms);
    await drain();
}

async function drain(): Promise<void> {
    for (let index = 0; index < 20; index += 1) {
        await Promise.resolve();
    }
    await jest.advanceTimersByTimeAsync(0);
    for (let index = 0; index < 20; index += 1) {
        await Promise.resolve();
    }
}

describe('completionHandler', () => {
    it('returns no items when the document is not open', async () => {
        const connection = fakeConnection();
        const engine = { provideCompletionItems: jest.fn() } as unknown as LspCompletionEngine;
        registerCompletionHandler({
            connection: connection as unknown as Connection,
            documents: documentsWith(undefined),
            completionEngine: engine,
        });

        const handler = connection.onCompletion.mock.calls[0][0] as (...args: unknown[]) => Promise<unknown>;
        await expect(handler({ textDocument: { uri: 'file:///missing.sql' }, position: { line: 0, character: 0 } }, token))
            .resolves.toEqual([]);
        expect(engine.provideCompletionItems).not.toHaveBeenCalled();
    });

    it('forwards position and trigger kind to the engine', async () => {
        const connection = fakeConnection();
        const items = [{ label: 'CUSTOMER_ID' }];
        const engine = {
            provideCompletionItems: jest.fn().mockResolvedValue(items),
        } as unknown as LspCompletionEngine;
        const document = sqlDocument();
        registerCompletionHandler({
            connection: connection as unknown as Connection,
            documents: documentsWith(document),
            completionEngine: engine,
        });

        const handler = connection.onCompletion.mock.calls[0][0] as (...args: unknown[]) => Promise<unknown>;
        const result = await handler({
            textDocument: { uri: document.uri },
            position: { line: 0, character: 7 },
            context: { triggerKind: 2, triggerCharacter: '.' },
        }, token);

        expect(result).toBe(items);
        expect(engine.provideCompletionItems).toHaveBeenCalledWith(document, { line: 0, character: 7 }, 2);
    });

    it('falls back to an empty list when the engine throws', async () => {
        const connection = fakeConnection();
        const engine = {
            provideCompletionItems: jest.fn().mockRejectedValue(new Error('boom')),
        } as unknown as LspCompletionEngine;
        const document = sqlDocument();
        registerCompletionHandler({
            connection: connection as unknown as Connection,
            documents: documentsWith(document),
            completionEngine: engine,
        });

        const handler = connection.onCompletion.mock.calls[0][0] as (...args: unknown[]) => Promise<unknown>;
        await expect(handler({ textDocument: { uri: document.uri }, position: { line: 0, character: 0 } }, token))
            .resolves.toEqual([]);
        expect(connection.console.error).toHaveBeenCalledWith(expect.stringContaining('boom'));
    });

    it('does not call the engine when the request is already cancelled', async () => {
        const connection = fakeConnection();
        const engine = { provideCompletionItems: jest.fn() } as unknown as LspCompletionEngine;
        const document = sqlDocument();
        registerCompletionHandler({
            connection: connection as unknown as Connection,
            documents: documentsWith(document),
            completionEngine: engine,
        });

        const handler = connection.onCompletion.mock.calls[0][0] as (...args: unknown[]) => Promise<unknown>;
        await expect(handler({ textDocument: { uri: document.uri }, position: { line: 0, character: 0 } }, cancelledToken))
            .resolves.toEqual([]);
        expect(engine.provideCompletionItems).not.toHaveBeenCalled();
    });
});

describe('inlayHintHandler', () => {
    function register(configResult: unknown, engine: LspInlayHintEngine) {
        const connection = fakeConnection();
        connection.workspace.getConfiguration.mockResolvedValue(configResult);
        const document = sqlDocument('file:///hints.sql', 'SELECT U.ID FROM DB..USERS U');
        registerInlayHintHandler({
            connection: connection as unknown as Connection,
            documents: documentsWith(document),
            inlayHintEngine: engine,
        });
        const handler = connection.languages.inlayHint.on.mock.calls[0][0] as (...args: unknown[]) => Promise<unknown>;
        return { connection, document, handler };
    }

    it('returns no hints when the document is not open', async () => {
        const connection = fakeConnection();
        const engine = { provideInlayHints: jest.fn() } as unknown as LspInlayHintEngine;
        registerInlayHintHandler({
            connection: connection as unknown as Connection,
            documents: documentsWith(undefined),
            inlayHintEngine: engine,
        });
        const handler = connection.languages.inlayHint.on.mock.calls[0][0] as (...args: unknown[]) => Promise<unknown>;
        await expect(handler({ textDocument: { uri: 'file:///missing.sql' }, range: {} }, token)).resolves.toEqual([]);
        expect(engine.provideInlayHints).not.toHaveBeenCalled();
    });

    it('honours the current setting over the legacy setting', async () => {
        const hints = [{ label: ' INT8' }];
        const engine = { provideInlayHints: jest.fn().mockResolvedValue(hints) } as unknown as LspInlayHintEngine;
        const { handler, document } = register([false, true], engine);

        await expect(handler({ textDocument: { uri: document.uri }, range: {} }, token)).resolves.toEqual([]);
        expect(engine.provideInlayHints).not.toHaveBeenCalled();
    });

    it('falls back to the legacy setting when the current setting is absent', async () => {
        const hints = [{ label: ' INT8' }];
        const engine = { provideInlayHints: jest.fn().mockResolvedValue(hints) } as unknown as LspInlayHintEngine;
        const { handler, document } = register([undefined, true], engine);

        await expect(handler({ textDocument: { uri: document.uri }, range: {} }, token)).resolves.toBe(hints);
        expect(engine.provideInlayHints).toHaveBeenCalled();
    });

    it('shows hints when configuration cannot be read', async () => {
        const hints = [{ label: ' INT8' }];
        const engine = { provideInlayHints: jest.fn().mockResolvedValue(hints) } as unknown as LspInlayHintEngine;
        const connection = fakeConnection();
        connection.workspace.getConfiguration.mockRejectedValue(new Error('no config'));
        const document = sqlDocument('file:///hints.sql', 'SELECT U.ID FROM DB..USERS U');
        registerInlayHintHandler({
            connection: connection as unknown as Connection,
            documents: documentsWith(document),
            inlayHintEngine: engine,
        });
        const handler = connection.languages.inlayHint.on.mock.calls[0][0] as (...args: unknown[]) => Promise<unknown>;

        await expect(handler({ textDocument: { uri: document.uri }, range: {} }, token)).resolves.toBe(hints);
        expect(connection.console.error).toHaveBeenCalledWith(expect.stringContaining('no config'));
    });

    it('requests a refresh and swallows refresh failures', async () => {
        const connection = fakeConnection();
        requestInlayHintRefresh(connection as unknown as Connection);
        expect(connection.languages.inlayHint.refresh).toHaveBeenCalledTimes(1);

        connection.languages.inlayHint.refresh.mockRejectedValue(new Error('gone'));
        requestInlayHintRefresh(connection as unknown as Connection);
        await Promise.resolve();
        expect(connection.languages.inlayHint.refresh).toHaveBeenCalledTimes(2);
    });
});

describe('hoverHandler', () => {
    function register(openDocument: TextDocument | undefined) {
        const connection = fakeConnection();
        registerHoverHandler({
            connection: connection as unknown as Connection,
            documents: documentsWith(openDocument),
            metadataBridge: { getContext: jest.fn().mockResolvedValue(context) } as unknown as MetadataBridge,
            documentParseSession: new DocumentParseSession(),
        });
        return connection.onHover.mock.calls[0][0] as (...args: unknown[]) => Promise<unknown>;
    }

    beforeEach(() => {
        provideHoverMock.mockClear();
    });

    it('returns null for an unopened document and for a cancelled request', async () => {
        const handler = register(undefined);
        await expect(handler({ textDocument: { uri: 'file:///none.sql' }, position: { line: 0, character: 0 } }, token))
            .resolves.toBeNull();

        const document = sqlDocument();
        const openHandler = register(document);
        await expect(openHandler({ textDocument: { uri: document.uri }, position: { line: 0, character: 0 } }, cancelledToken))
            .resolves.toBeNull();
        expect(provideHoverMock).not.toHaveBeenCalled();
    });

    it('delegates to the hover engine for an open document', async () => {
        const document = sqlDocument();
        const handler = register(document);
        const params = { textDocument: { uri: document.uri }, position: { line: 0, character: 7 } };
        const result = await handler(params, token);

        expect(provideHoverMock).toHaveBeenCalledWith(document, params, expect.any(Object), expect.any(Object));
        expect(result).toEqual({ contents: { kind: 'markdown', value: '**column** `EMAIL`' } });
    });

    it('formats catalog object paths', () => {
        expect(formatObjectPath('JUST_DATA', 'SALES', 'CUSTOMERS')).toBe('JUST_DATA.SALES.CUSTOMERS');
        expect(formatObjectPath('JUST_DATA', undefined, 'CUSTOMERS')).toBe('JUST_DATA..CUSTOMERS');
        expect(formatObjectPath(undefined, 'SALES', 'CUSTOMERS')).toBe('SALES.CUSTOMERS');
        expect(formatObjectPath(undefined, undefined, 'CUSTOMERS')).toBe('CUSTOMERS');
    });

    it('exposes session-backed dependency seams', async () => {
        const text = 'SELECT C.EMAIL FROM JUST_DATA.SALES.CUSTOMERS C';
        const openDocument = sqlDocument('file:///deps.sql', text);
        const session = new DocumentParseSession();
        const bridge = {
            getContext: jest.fn().mockResolvedValue(context),
        } as unknown as MetadataBridge;
        const deps = createLspHoverDependencies(
            openDocument,
            session,
            bridge,
            () => false,
        );

        expect(deps.getStatementAtPosition(text, text.indexOf('EMAIL'))).toBeDefined();
        expect(deps.getAliasBindings(text, 0, 'netezza')).toBeInstanceOf(Map);
        expect(Array.isArray(deps.getCompletionLocalDefinitions(text, text, 0, 'netezza', 5))).toBe(true);
        expect(Array.isArray(deps.getCompletionLocalDefinitions(text, text, 0, 'oracle', 5))).toBe(true);
        expect(deps.findLocalDefinition([
            { name: 'CUSTOMERS', type: 'TABLE', offset: 0 },
        ] as never, 'customers')).toBeDefined();
        expect(deps.findLocalDefinition([], 'missing')).toBeUndefined();
        expect(deps.formatObjectPath('JUST_DATA', 'SALES', 'CUSTOMERS')).toBe('JUST_DATA.SALES.CUSTOMERS');
        expect(deps.isCancellationRequested()).toBe(false);
        await expect(deps.resolveColumnIdentity!(0)).resolves.toBeNull();
        expect(bridge.getContext).toHaveBeenCalledWith(openDocument.uri);
    });

    it('degrades to empty session metadata when the parse session throws', () => {
        const text = 'SELECT C.EMAIL FROM JUST_DATA.SALES.CUSTOMERS C';
        const openDocument = sqlDocument('file:///broken.sql', text);
        const throwingSession = {
            getSemanticScope: () => {
                throw new Error('no parse');
            },
        } as unknown as DocumentParseSession;
        const deps = createLspHoverDependencies(
            openDocument,
            throwingSession,
            {} as unknown as MetadataBridge,
            () => true,
        );

        expect(deps.getAliasBindings(text, 0, 'netezza')).toEqual(new Map());
        expect(deps.getCompletionLocalDefinitions(text, text, 0, 'netezza', 0)).toEqual([]);
        expect(deps.getCompletionLocalDefinitions(text, text, 0, 'oracle', 0)).toEqual([]);
    });
});

describe('diagnosticsHandler', () => {
    beforeEach(() => {
        jest.useFakeTimers();
    });

    afterEach(() => {
        jest.useRealTimers();
        jest.clearAllMocks();
    });

    function setup(overrides: {
        getContext?: jest.Mock;
        warmValidationCache?: jest.Mock;
        limits?: { maxTextLength: number; maxLineCount: number };
    } = {}) {
        const connection = fakeConnection();
        const tableInfo = {
            exists: true,
            table: 'CUSTOMERS',
            database: 'JUST_DATA',
            schema: 'SALES',
            columnsComplete: true,
            columns: [
                { name: 'CUSTOMER_ID', type: 'INTEGER' },
                { name: 'CUSTOMER_NAME', type: 'VARCHAR(120)' },
                { name: 'EMAIL', type: 'VARCHAR(255)' },
            ],
        };
        const metadataBridge = {
            getContext: overrides.getContext ?? jest.fn().mockResolvedValue(context),
            warmValidationCache: overrides.warmValidationCache ?? jest.fn().mockResolvedValue(context),
            getValidationMetadataEpoch: jest.fn().mockReturnValue(7),
            getCachedTableInfo: jest.fn().mockResolvedValue(tableInfo),
            getTableInfo: jest.fn().mockResolvedValue(tableInfo),
            getCachedColumns: jest.fn().mockResolvedValue(tableInfo.columns),
            findCachedTableInfo: jest.fn().mockReturnValue(tableInfo),
            hasAnyTableInfo: jest.fn().mockReturnValue(true),
            hasCachedTableListForDatabase: jest.fn().mockReturnValue(true),
            getCachedQualificationProposals: jest.fn().mockReturnValue([]),
        };
        const handler = createDiagnosticsHandler({
            connection: connection as unknown as Connection,
            metadataBridge: metadataBridge as unknown as MetadataBridge,
            documentParseSession: new DocumentParseSession(),
            documentValidationSession: new DocumentValidationSession(),
            ...(overrides.limits ? { diagnosticsLimits: overrides.limits } : {}),
        });
        return { connection, metadataBridge, handler };
    }

    it('publishes diagnostics after the debounce window', async () => {
        const { connection, handler } = setup();
        const document = sqlDocument('file:///diagnostics.sql', 'SELECT 1');

        handler.scheduleDiagnostics(document);
        expect(connection.sendDiagnostics).not.toHaveBeenCalled();
        await settle();

        expect(connection.sendDiagnostics).toHaveBeenCalledTimes(1);
        expect(connection.sendDiagnostics).toHaveBeenCalledWith({
            uri: document.uri,
            diagnostics: expect.any(Array),
        });
        expect(connection.sendNotification).toHaveBeenCalledWith(
            'netezza/uxPerf',
            expect.objectContaining({ op: 'lsp.diagnostics', phase: 'end' }),
        );
    });

    it('skips the validation pipeline above the configured size limits', async () => {
        const { connection, metadataBridge, handler } = setup({
            limits: { maxTextLength: 10, maxLineCount: 10 },
        });
        const document = sqlDocument('file:///large.sql', 'SELECT 12345678901234567890');

        handler.scheduleDiagnostics(document);
        await settle();

        expect(connection.sendDiagnostics).toHaveBeenCalledWith({ uri: document.uri, diagnostics: [] });
        expect(metadataBridge.getContext).not.toHaveBeenCalled();
        expect(metadataBridge.warmValidationCache).not.toHaveBeenCalled();
    });

    it('cancels a scheduled publish', async () => {
        const { connection, handler } = setup();
        const document = sqlDocument('file:///cancelled.sql', 'SELECT 1');

        handler.scheduleDiagnostics(document);
        handler.clearScheduledDiagnostics(document.uri);
        await settle();

        expect(connection.sendDiagnostics).not.toHaveBeenCalled();
    });

    it('drops pending timers on dispose and close', async () => {
        const { connection, handler } = setup();
        const first = sqlDocument('file:///first.sql', 'SELECT 1');
        const second = sqlDocument('file:///second.sql', 'SELECT 2');

        handler.scheduleDiagnostics(first);
        handler.onDocumentClosed(first.uri);
        handler.scheduleDiagnostics(second);
        handler.dispose();
        await settle();

        expect(connection.sendDiagnostics).not.toHaveBeenCalled();
    });

    it('reports handler errors without publishing diagnostics', async () => {
        const { connection, handler } = setup({
            getContext: jest.fn().mockRejectedValue(new Error('metadata down')),
        });
        const document = sqlDocument('file:///error.sql', 'SELECT 1');

        handler.scheduleDiagnostics(document);
        await settle();

        expect(connection.sendDiagnostics).not.toHaveBeenCalled();
        expect(connection.console.error).toHaveBeenCalledWith(expect.stringContaining('metadata down'));
        expect(connection.sendNotification).toHaveBeenCalledWith(
            'netezza/uxPerf',
            expect.objectContaining({ meta: expect.objectContaining({ error: true }) }),
        );
    });

    it('keeps validating when the linter rules configuration cannot be read', async () => {
        const { connection, handler } = setup();
        connection.workspace.getConfiguration.mockRejectedValue(new Error('config down'));
        const openDocument = sqlDocument('file:///rules-error.sql', 'SELECT 1');

        handler.scheduleDiagnostics(openDocument);
        await settle();

        expect(connection.sendDiagnostics).toHaveBeenCalledWith({
            uri: openDocument.uri,
            diagnostics: expect.any(Array),
        });
        expect(connection.console.error).toHaveBeenCalledWith(expect.stringContaining('linter rules'));
    });

    it('reads the linter rule configuration as an object', async () => {
        const { connection, handler } = setup();
        connection.workspace.getConfiguration.mockResolvedValue({ NZ023: 'off' });
        const openDocument = sqlDocument('file:///rules.sql', 'SELECT 1');

        handler.scheduleDiagnostics(openDocument);
        await settle();

        expect(connection.workspace.getConfiguration).toHaveBeenCalledWith({
            scopeUri: openDocument.uri,
            section: 'justybase.linter.rules',
        });
        expect(connection.sendDiagnostics).toHaveBeenCalledWith({
            uri: openDocument.uri,
            diagnostics: expect.any(Array),
        });
    });

    it('reuses the incremental validation path on a follow-up publish', async () => {
        const { connection, handler } = setup();
        const first = sqlDocument('file:///incremental.sql', 'SELECT 1', 1);
        handler.scheduleDiagnostics(first);
        await settle();

        const second = sqlDocument('file:///incremental.sql', 'SELECT 1, 2', 2);
        handler.scheduleDiagnostics(second);
        await settle();

        expect(connection.sendDiagnostics).toHaveBeenCalledTimes(2);
    });

    it.each(['edit', 'reopen', 'oversize'])('invalidates pending diagnostics immediately on %s', async mode => {
        let finish!: (value: typeof context) => void;
        const warmValidationCache = jest.fn().mockImplementationOnce(() =>
            new Promise(resolve => { finish = resolve; })).mockResolvedValue(context);
        const { connection, handler } = setup({ warmValidationCache, limits: { maxTextLength: 20, maxLineCount: 10 } });
        const uri = 'file:///pending.sql';
        handler.scheduleDiagnostics(sqlDocument(uri, 'SELECT 1', 1));
        await settle();
        if (mode === 'reopen') handler.onDocumentClosed(uri);
        handler.scheduleDiagnostics(sqlDocument(uri, mode === 'oversize' ? 'SELECT ' + '1'.repeat(30) : 'SELECT 2', 1));
        if (mode !== 'edit') await settle();
        finish(context);
        await drain();
        expect(connection.sendDiagnostics).toHaveBeenCalledTimes(mode === 'edit' ? 0 : 1);
        handler.dispose();
    });

    it('publishes the full dangling qualifier error after typing stops', async () => {
        const { connection, handler } = setup();
        handler.scheduleDiagnostics(sqlDocument('file:///typing.sql', 'SELECT c. FROM CUSTOMERS c'));
        await settle();
        const calls = connection.sendDiagnostics.mock.calls;
        expect(calls).toHaveLength(1);
        await settle(900);
        expect(calls).toHaveLength(2);
        expect(calls[1][0].diagnostics.length).toBeGreaterThan(calls[0][0].diagnostics.length);
    });

    it('publishes deferred parser errors after a metadata context change', async () => {
        const { connection, handler, metadataBridge } = setup();
        handler.scheduleDiagnostics(sqlDocument('file:///typing.sql', 'SELECT c. FROM CUSTOMERS c'));
        await settle();
        metadataBridge.getValidationMetadataEpoch.mockReturnValue(8);
        await settle(900);
        expect(connection.sendDiagnostics).toHaveBeenCalledTimes(2);
        expect(connection.sendDiagnostics.mock.calls[1][0].diagnostics.length)
            .toBeGreaterThan(connection.sendDiagnostics.mock.calls[0][0].diagnostics.length);
    });

    it('revalidates instead of dropping diagnostics when metadata advances during a pass', async () => {
        const { connection, handler, metadataBridge } = setup();
        const document = sqlDocument('file:///metadata-race.sql', 'SELECT 1');
        let epoch = 7;
        metadataBridge.getValidationMetadataEpoch.mockImplementation(() => epoch);
        connection.workspace.getConfiguration.mockImplementationOnce(async () => {
            epoch = 8;
            return null;
        });
        handler.scheduleDiagnostics(document);
        await settle();
        expect(connection.sendDiagnostics).not.toHaveBeenCalled();
        await settle();
        expect(connection.sendDiagnostics).toHaveBeenCalledTimes(1);
        expect(connection.sendDiagnostics).toHaveBeenCalledWith({
            uri: document.uri,
            diagnostics: expect.any(Array),
        });
    });

    it('does not warm metadata for an editor closed during context lookup', async () => {
        let finish!: (value: typeof context) => void;
        const getContext = jest.fn(() => new Promise(resolve => { finish = resolve; }));
        const { connection, handler, metadataBridge } = setup({ getContext });
        const document = sqlDocument('file:///pending-context.sql', 'SELECT 1');
        handler.scheduleDiagnostics(document);
        await settle();
        handler.onDocumentClosed(document.uri);
        finish(context);
        await drain();
        expect(metadataBridge.warmValidationCache).not.toHaveBeenCalled();
        expect(connection.sendDiagnostics).not.toHaveBeenCalled();
    });

    it('tags a spelling correction with the document version that produced it', async () => {
        const { connection, handler } = setup();
        const document = sqlDocument('file:///spelling.sql', 'SELECT c.CUSTOMER_NAM FROM CUSTOMERS c', 7);
        handler.scheduleDiagnostics(document);
        await settle();
        expect(connection.sendDiagnostics.mock.calls[0][0].diagnostics).toContainEqual(
            expect.objectContaining({ code: 'SQL004', data: { suggestedFix: 'CUSTOMER_NAME', documentVersion: 7 } }),
        );
    });

    it('supersedes an older publish that resolves after a newer document version', async () => {
        const deferreds: Array<{ resolve: (value: typeof context) => void }> = [];
        const warmValidationCache = jest.fn(() => new Promise(resolve => {
            deferreds.push({ resolve: resolve as (value: typeof context) => void });
        }));
        const { connection, handler } = setup({ warmValidationCache });

        const first = sqlDocument('file:///race.sql', 'SELECT 1', 1);
        handler.scheduleDiagnostics(first);
        await jest.advanceTimersByTimeAsync(450);

        const second = sqlDocument('file:///race.sql', 'SELECT 2', 2);
        handler.scheduleDiagnostics(second);
        await jest.advanceTimersByTimeAsync(450);

        expect(deferreds).toHaveLength(2);
        deferreds[0].resolve(context);
        await drain();
        deferreds[1].resolve(context);
        await drain();

        expect(connection.sendDiagnostics).toHaveBeenCalledTimes(1);
        expect(connection.sendDiagnostics).toHaveBeenCalledWith({
            uri: second.uri,
            diagnostics: expect.any(Array),
        });
    });
});
