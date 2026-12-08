import * as vscode from 'vscode';
import type { ConnectionManager } from '../core/connectionManager';
import type { MetadataCache } from '../metadataCache';
import { tryGetLogger } from '../utils/logger';
import { isSqlAuthoringLanguageId } from '../utils/sqlLanguage';
import { startSqlLanguageClient } from './lspRegistration';

const LSP_DOCUMENT_SCHEMES = new Set(['file', 'untitled', 'vscode-notebook-cell']);

export interface LazySqlLanguageClientOptions {
    /** Test seam; production uses the real language client starter. */
    start?: typeof startSqlLanguageClient;
}

interface ActiveStarter {
    startNow(): void;
}

let activeStarter: ActiveStarter | undefined;

/** True when the document can be served by the SQL language server. */
export function isSqlLanguageDocument(
    document: Pick<vscode.TextDocument, 'languageId' | 'uri'>,
): boolean {
    return isSqlAuthoringLanguageId(document.languageId) && LSP_DOCUMENT_SCHEMES.has(document.uri.scheme);
}

/**
 * Starts the SQL language server on the first SQL command when no editor was
 * opened first. The scheduler remains the single owner of the start request.
 */
export function requestSqlLanguageClientStart(): void {
    activeStarter?.startNow();
}

/**
 * Starts the SQL language server only when a SQL document or SQL notebook
 * cell is opened or activated. Without SQL the extension host never spawns the
 * language server process, saving its CPU and memory at startup.
 */
export function scheduleSqlLanguageClientStart(
    context: vscode.ExtensionContext,
    metadataCache: MetadataCache,
    connectionManager: ConnectionManager,
    options: LazySqlLanguageClientOptions = {},
): void {
    const start = options.start ?? startSqlLanguageClient;
    let started = false;
    let disposed = false;
    let listeners: vscode.Disposable[] = [];

    const disposeListeners = (): void => {
        const current = listeners;
        listeners = [];
        for (const listener of current) {
            listener.dispose();
        }
    };

    const startOnce = (): void => {
        if (started || disposed) {
            return;
        }
        started = true;
        disposeListeners();
        if (activeStarter === starter) {
            activeStarter = undefined;
        }
        void start(context, metadataCache, connectionManager).catch((error: unknown) => {
            const message = error instanceof Error ? error.message : String(error);
            tryGetLogger()?.warn(`Netezza extension: SQL language server failed to start: ${message}`);
        });
    };

    const starter: ActiveStarter = { startNow: startOnce };
    activeStarter = starter;

    const activeDocument = vscode.window.activeTextEditor?.document;
    const hasOpenSqlDocument = (activeDocument && isSqlLanguageDocument(activeDocument))
        || vscode.workspace.textDocuments.some(document => isSqlLanguageDocument(document));

    if (hasOpenSqlDocument) {
        startOnce();
        return;
    }

    listeners = [
        vscode.workspace.onDidOpenTextDocument(document => {
            if (isSqlLanguageDocument(document)) {
                startOnce();
            }
        }),
        vscode.window.onDidChangeActiveTextEditor(editor => {
            if (editor && isSqlLanguageDocument(editor.document)) {
                startOnce();
            }
        }),
    ];

    context.subscriptions.push({
        dispose: () => {
            disposed = true;
            disposeListeners();
            if (activeStarter === starter) {
                activeStarter = undefined;
            }
        },
    });
}
