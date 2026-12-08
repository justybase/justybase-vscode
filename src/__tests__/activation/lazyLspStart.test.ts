import * as vscode from 'vscode';
import {
    isSqlLanguageDocument,
    requestSqlLanguageClientStart,
    scheduleSqlLanguageClientStart,
} from '../../activation/lazyLspStart';

type OpenDocumentListener = (document: vscode.TextDocument) => void;
type ActiveEditorListener = (editor: vscode.TextEditor | undefined) => void;

function makeDocument(languageId: string, scheme = 'file'): vscode.TextDocument {
    return {
        languageId,
        uri: { scheme, toString: () => `${scheme}:///query.sql` },
    } as unknown as vscode.TextDocument;
}

function makeEditor(document: vscode.TextDocument): vscode.TextEditor {
    return { document } as unknown as vscode.TextEditor;
}

function makeContext(): vscode.ExtensionContext {
    return { subscriptions: [] } as unknown as vscode.ExtensionContext;
}

describe('activation/lazyLspStart', () => {
    let contexts: vscode.ExtensionContext[];
    let openListener: OpenDocumentListener | undefined;
    let activeEditorListener: ActiveEditorListener | undefined;

    beforeEach(() => {
        jest.clearAllMocks();
        contexts = [];
        openListener = undefined;
        activeEditorListener = undefined;
        const workspace = vscode.workspace as unknown as {
            textDocuments: vscode.TextDocument[];
            onDidOpenTextDocument: jest.Mock;
        };
        workspace.textDocuments = [];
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
        for (const context of contexts) {
            for (const subscription of context.subscriptions) {
                subscription.dispose();
            }
        }
    });

    it('recognizes SQL documents and rejects unrelated files', () => {
        expect(isSqlLanguageDocument(makeDocument('sql'))).toBe(true);
        expect(isSqlLanguageDocument(makeDocument('netezza-sql'))).toBe(true);
        expect(isSqlLanguageDocument(makeDocument('mssql', 'untitled'))).toBe(true);
        expect(isSqlLanguageDocument(makeDocument('markdown'))).toBe(false);
        expect(isSqlLanguageDocument(makeDocument('sql', 'git'))).toBe(false);
    });

    it('does not start the language server when no SQL document exists', () => {
        const start = jest.fn().mockResolvedValue(undefined);
        const context = makeContext();
        contexts.push(context);

        scheduleSqlLanguageClientStart(
            context,
            {} as never,
            {} as never,
            { start },
        );

        expect(start).not.toHaveBeenCalled();
        expect(openListener).toBeDefined();
    });

    it('starts once when the first SQL document opens', () => {
        const start = jest.fn().mockResolvedValue(undefined);
        const context = makeContext();
        contexts.push(context);

        scheduleSqlLanguageClientStart(
            context,
            {} as never,
            {} as never,
            { start },
        );

        openListener?.(makeDocument('markdown'));
        expect(start).not.toHaveBeenCalled();
        openListener?.(makeDocument('sql'));
        openListener?.(makeDocument('sql'));
        expect(start).toHaveBeenCalledTimes(1);
    });

    it('starts immediately when activation finds an open SQL document', () => {
        const start = jest.fn().mockResolvedValue(undefined);
        (vscode.workspace as unknown as { textDocuments: vscode.TextDocument[] }).textDocuments = [
            makeDocument('mssql'),
        ];
        const context = makeContext();
        contexts.push(context);

        scheduleSqlLanguageClientStart(
            context,
            {} as never,
            {} as never,
            { start },
        );

        expect(start).toHaveBeenCalledTimes(1);
    });

    it('starts when a SQL editor becomes active', () => {
        const start = jest.fn().mockResolvedValue(undefined);
        const context = makeContext();
        contexts.push(context);

        scheduleSqlLanguageClientStart(
            context,
            {} as never,
            {} as never,
            { start },
        );

        activeEditorListener?.(makeEditor(makeDocument('markdown')));
        expect(start).not.toHaveBeenCalled();
        activeEditorListener?.(makeEditor(makeDocument('netezza-sql', 'untitled')));
        expect(start).toHaveBeenCalledTimes(1);
    });

    it('starts on the first SQL command before any editor is opened', () => {
        const start = jest.fn().mockResolvedValue(undefined);
        const context = makeContext();
        contexts.push(context);

        scheduleSqlLanguageClientStart(
            context,
            {} as never,
            {} as never,
            { start },
        );

        requestSqlLanguageClientStart();
        expect(start).toHaveBeenCalledTimes(1);
    });

    it('ignores triggers after the scheduler is disposed', () => {
        const start = jest.fn().mockResolvedValue(undefined);
        const context = makeContext();
        contexts.push(context);

        scheduleSqlLanguageClientStart(
            context,
            {} as never,
            {} as never,
            { start },
        );

        for (const subscription of context.subscriptions) {
            subscription.dispose();
        }
        openListener?.(makeDocument('sql'));
        requestSqlLanguageClientStart();
        expect(start).not.toHaveBeenCalled();
    });
});
