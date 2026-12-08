import * as vscode from 'vscode';
import type { ConnectionManager } from '../core/connectionManager';
import { prewarmSqlParsingRuntime } from '../sqlParser/parsingRuntime';
import { tryGetLogger } from '../utils/logger';
import { isSqlAuthoringLanguageId } from '../utils/sqlLanguage';

const PREWARM_DEBOUNCE_MS = 300;

/**
 * Builds the parser for the active SQL dialect while the user is reading or
 * scrolling, so the first completion/validation does not pay the Chevrotain
 * construction cost. The timer is skipped without a SQL document and can be
 * disabled for benchmarks with JUSTYBASE_PARSER_PREWARM=0.
 */
export function scheduleParserPrewarm(
    context: vscode.ExtensionContext,
    connectionManager: ConnectionManager,
): void {
    if (process.env.JUSTYBASE_PARSER_PREWARM === '0') {
        return;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastRuntimeId: string | undefined;

    const scheduleForDocument = (document: vscode.TextDocument): void => {
        if (!isSqlAuthoringLanguageId(document.languageId)) {
            return;
        }
        if (timer) {
            clearTimeout(timer);
        }
        timer = setTimeout(() => {
            timer = undefined;
            try {
                const startedAt = performance.now();
                const runtime = prewarmSqlParsingRuntime({
                    databaseKind: connectionManager.getExecutionDatabaseKind(document.uri.toString()),
                });
                if (runtime.id !== lastRuntimeId) {
                    lastRuntimeId = runtime.id;
                    tryGetLogger()?.info(
                        `[perf] parser prewarmed for ${runtime.id} in ${(performance.now() - startedAt).toFixed(1)}ms`,
                    );
                }
            } catch (error: unknown) {
                const message = error instanceof Error ? error.message : String(error);
                tryGetLogger()?.warn(`Netezza extension: parser prewarm failed: ${message}`);
            }
        }, PREWARM_DEBOUNCE_MS);
        timer.unref?.();
    };

    const activeDocument = vscode.window.activeTextEditor?.document;
    if (activeDocument) {
        scheduleForDocument(activeDocument);
    }

    context.subscriptions.push(
        vscode.window.onDidChangeActiveTextEditor(editor => {
            if (editor) {
                scheduleForDocument(editor.document);
            }
        }),
        vscode.workspace.onDidOpenTextDocument(document => {
            scheduleForDocument(document);
        }),
        {
            dispose: () => {
                if (timer) {
                    clearTimeout(timer);
                    timer = undefined;
                }
            },
        },
    );
}
