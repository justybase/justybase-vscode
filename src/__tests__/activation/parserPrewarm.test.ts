import * as vscode from 'vscode';
import { scheduleParserPrewarm } from '../../activation/parserPrewarm';
import { prewarmSqlParsingRuntime } from '../../sqlParser/parsingRuntime';

jest.mock('../../sqlParser/parsingRuntime', () => ({
    prewarmSqlParsingRuntime: jest.fn(() => ({ id: 'netezza' })),
}));
const mockLogger = { info: jest.fn(), warn: jest.fn() };
jest.mock('../../utils/logger', () => ({
    tryGetLogger: jest.fn(() => mockLogger),
}));

type OpenDocumentListener = (document: vscode.TextDocument) => void;
type ActiveEditorListener = (editor: vscode.TextEditor | undefined) => void;

function makeEditor(languageId: string): vscode.TextEditor {
    return { document: makeDocument(languageId) } as unknown as vscode.TextEditor;
}

function makeDocument(languageId: string): vscode.TextDocument {
    return {
        languageId,
        uri: { toString: () => 'file:///query.sql' },
    } as unknown as vscode.TextDocument;
}

function makeContext(): vscode.ExtensionContext {
    return { subscriptions: [] } as unknown as vscode.ExtensionContext;
}

describe('activation/parserPrewarm', () => {
    let openListener: OpenDocumentListener | undefined;
    let activeEditorListener: ActiveEditorListener | undefined;

    beforeEach(() => {
        jest.useFakeTimers();
        jest.clearAllMocks();
        openListener = undefined;
        activeEditorListener = undefined;
        const workspace = vscode.workspace as unknown as { onDidOpenTextDocument: jest.Mock };
        workspace.onDidOpenTextDocument.mockImplementation((listener: OpenDocumentListener) => {
            openListener = listener;
            return { dispose: jest.fn() };
        });
        (vscode.window.onDidChangeActiveTextEditor as jest.Mock).mockImplementation(
            (listener: ActiveEditorListener) => {
                activeEditorListener = listener;
                return { dispose: jest.fn() };
            },
        );
        (vscode.window as unknown as { activeTextEditor: vscode.TextEditor | undefined }).activeTextEditor = undefined;
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it('prewarms the active SQL dialect after the quiet period', () => {
        const context = makeContext();
        const connectionManager = {
            getExecutionDatabaseKind: jest.fn(() => 'netezza'),
        } as never;
        scheduleParserPrewarm(context, connectionManager);

        openListener?.(makeDocument('markdown'));
        jest.advanceTimersByTime(300);
        expect(prewarmSqlParsingRuntime).not.toHaveBeenCalled();

        openListener?.(makeDocument('sql'));
        jest.advanceTimersByTime(300);
        expect(prewarmSqlParsingRuntime).toHaveBeenCalledWith({ databaseKind: 'netezza' });
    });

    it('cancels the pending prewarm when disposed', () => {
        const context = makeContext();
        scheduleParserPrewarm(context, {
            getExecutionDatabaseKind: jest.fn(() => 'oracle'),
        } as never);

        openListener?.(makeDocument('mssql'));
        for (const subscription of context.subscriptions) {
            subscription.dispose();
        }
        jest.advanceTimersByTime(300);

        expect(prewarmSqlParsingRuntime).not.toHaveBeenCalled();
    });

    it('prewarms the already active SQL editor', () => {
        const context = makeContext();
        (vscode.window as unknown as { activeTextEditor: vscode.TextEditor | undefined }).activeTextEditor =
            makeEditor('sql');
        scheduleParserPrewarm(context, {
            getExecutionDatabaseKind: jest.fn(() => 'postgresql'),
        } as never);

        jest.advanceTimersByTime(300);

        expect(prewarmSqlParsingRuntime).toHaveBeenCalledWith({ databaseKind: 'postgresql' });
    });

    it('can be disabled for benchmarks', () => {
        const context = makeContext();
        const previous = process.env.JUSTYBASE_PARSER_PREWARM;
        process.env.JUSTYBASE_PARSER_PREWARM = '0';
        try {
            scheduleParserPrewarm(context, {
                getExecutionDatabaseKind: jest.fn(() => 'netezza'),
            } as never);
        } finally {
            if (previous === undefined) delete process.env.JUSTYBASE_PARSER_PREWARM;
            else process.env.JUSTYBASE_PARSER_PREWARM = previous;
        }

        openListener?.(makeDocument('sql'));
        jest.advanceTimersByTime(300);

        expect(context.subscriptions).toEqual([]);
        expect(prewarmSqlParsingRuntime).not.toHaveBeenCalled();
    });

    it('restarts the quiet period on every SQL document change', () => {
        const context = makeContext();
        scheduleParserPrewarm(context, {
            getExecutionDatabaseKind: jest.fn(() => 'netezza'),
        } as never);

        openListener?.(makeDocument('sql'));
        jest.advanceTimersByTime(299);
        openListener?.(makeDocument('sql'));
        jest.advanceTimersByTime(299);
        expect(prewarmSqlParsingRuntime).not.toHaveBeenCalled();
        jest.advanceTimersByTime(1);
        expect(prewarmSqlParsingRuntime).toHaveBeenCalledTimes(1);
    });

    it('logs only when the active runtime changes and warns on failure', () => {
        const context = makeContext();
        (prewarmSqlParsingRuntime as jest.Mock)
            .mockReturnValueOnce({ id: 'netezza' })
            .mockReturnValueOnce({ id: 'netezza' })
            .mockReturnValueOnce({ id: 'oracle' })
            .mockImplementationOnce(() => {
                throw new Error('parser failed');
            });
        scheduleParserPrewarm(context, {
            getExecutionDatabaseKind: jest.fn(() => 'netezza'),
        } as never);

        openListener?.(makeDocument('sql'));
        jest.advanceTimersByTime(300);
        openListener?.(makeDocument('sql'));
        jest.advanceTimersByTime(300);
        openListener?.(makeDocument('sql'));
        jest.advanceTimersByTime(300);
        openListener?.(makeDocument('sql'));
        jest.advanceTimersByTime(300);

        expect(mockLogger.info).toHaveBeenCalledTimes(2);
        expect(mockLogger.warn).toHaveBeenCalledWith(
            'Netezza extension: parser prewarm failed: parser failed',
        );
    });

    it('ignores an empty active editor change', () => {
        const context = makeContext();
        scheduleParserPrewarm(context, {
            getExecutionDatabaseKind: jest.fn(() => 'netezza'),
        } as never);

        activeEditorListener?.(undefined);
        jest.advanceTimersByTime(300);

        expect(prewarmSqlParsingRuntime).not.toHaveBeenCalled();
    });
});
