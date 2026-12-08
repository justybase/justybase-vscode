import * as vscode from 'vscode';
import * as fs from 'fs';
import { encode } from '@msgpack/msgpack';
import { ExportManager, type ExportFormattingMetadata, type ExportMetadata } from '../export/exportManager';
import { MessagePackEncoder } from '../core/streaming/MessagePackEncoder';
import type { ResultSet } from '../types';
import { formatLegacyInsertCellContent } from '../views/insertCellContentFormatting';

export interface StashedResult {
    columns: string[];
    rows: unknown[][];
    totalRows: number;
    limitReached: boolean;
    recordsAffected: number | undefined;
    sql: string;
}

const stash = new Map<string, StashedResult>();
const cellResultMap = new Map<string, string>(); // cellUri -> resultId
const _onDidChangeCellResults = new vscode.EventEmitter<void>();
export const onDidChangeCellResults = _onDidChangeCellResults.event;

const FULL_GRID_SOURCE_ID = 'notebook-full-grid';
const FULL_GRID_RESULT_SET_ID = 'notebook-full-grid-0';

export function stashResult(id: string, result: StashedResult): void {
    stash.set(id, result);
}

export function mapCellResult(cellUri: string, resultId: string): void {
    cellResultMap.set(cellUri, resultId);
    _onDidChangeCellResults.fire();
}

export function getCellResultId(cellUri: string): string | undefined {
    return cellResultMap.get(cellUri);
}

export function getStashedResult(): Record<string, StashedResult>;
export function getStashedResult(id: string): StashedResult | undefined;
export function getStashedResult(id?: string): StashedResult | Record<string, StashedResult> | undefined {
    if (id) return stash.get(id);
    const all: Record<string, StashedResult> = {};
    for (const [k, v] of stash) all[k] = v;
    return all;
}

export function getLastStashedResult(): StashedResult | undefined {
    let last: StashedResult | undefined;
    for (const [, v] of stash) last = v;
    return last;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
    return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function asNumberArray(value: unknown): number[] | undefined {
    if (!Array.isArray(value)) return undefined;
    const numbers = value.filter((item): item is number => typeof item === 'number' && Number.isInteger(item) && item >= 0);
    return numbers.length === 0 ? undefined : numbers;
}

function asStringArray(value: unknown): string[] | undefined {
    if (!Array.isArray(value)) return undefined;
    const strings = value.filter((item): item is string => typeof item === 'string');
    return strings.length === 0 ? undefined : strings;
}

function toResultSet(result: StashedResult): ResultSet {
    return {
        columns: result.columns.map(name => ({ name })),
        data: result.rows,
        sql: result.sql,
        name: 'Results',
        limitReached: result.limitReached,
        executionTimestamp: Date.now(),
    };
}

/**
 * Result readers may return duplicate column labels for joins. The shared
 * grid keys filters/sorts by column identity, so give later duplicates a
 * stable key without changing the visible name or export headers.
 */
function toGridColumns(columns: readonly string[]): Array<{ name: string; key: string }> {
    const occurrences = new Map<string, number>();
    return columns.map((name, index) => {
        const occurrence = (occurrences.get(name) ?? 0) + 1;
        occurrences.set(name, occurrence);
        return {
            name,
            key: occurrence === 1 ? name : `${name}\u0000${index}`,
        };
    });
}

export class FullGridPanel {
    private _panel: vscode.WebviewPanel;
    private readonly _result: StashedResult;
    private readonly _exportManager: ExportManager;
    private readonly _encoder = new MessagePackEncoder();

    constructor(
        private _extensionUri: vscode.Uri,
        result: StashedResult,
    ) {
        this._result = result;
        this._panel = vscode.window.createWebviewPanel(
            'justybase.fullGrid',
            'JustyBase — Full Results Grid',
            vscode.ViewColumn.Active,
            {
                enableScripts: true,
                retainContextWhenHidden: true,
                localResourceRoots: [
                    vscode.Uri.joinPath(this._extensionUri, 'media'),
                    vscode.Uri.joinPath(this._extensionUri, 'dist', 'media'),
                ],
            },
        );
        this._exportManager = new ExportManager(new Map([[FULL_GRID_SOURCE_ID, [toResultSet(result)]]]));

        this._panel.webview.html = buildFullGridHtml(this._panel, this._extensionUri, result);
        this._panel.webview.onDidReceiveMessage((message: unknown) => {
            void this._handleMessage(message).catch((error: unknown) => {
                const text = error instanceof Error ? error.message : String(error);
                console.error('[FullGridPanel]', text);
                void vscode.window.showErrorMessage(`Full grid action failed: ${text}`);
            });
        });
    }

    public reveal(): void {
        this._panel.reveal();
    }

    private async _handleMessage(rawMessage: unknown): Promise<void> {
        if (!isRecord(rawMessage)) return;
        const command = asString(rawMessage.command);
        if (!command) return;

        switch (command) {
            case 'ready':
                await this._sendHydrate();
                return;
            case 'info':
                if (typeof rawMessage.text === 'string') {
                    void vscode.window.showInformationMessage(rawMessage.text);
                }
                return;
            case 'error':
                if (typeof rawMessage.text === 'string') {
                    console.error('[FullGridPanel]', rawMessage.text);
                    void vscode.window.showErrorMessage(rawMessage.text);
                }
                return;
            case 'copyToClipboard':
                if (typeof rawMessage.text === 'string') {
                    await vscode.env.clipboard.writeText(rawMessage.text);
                    void vscode.window.setStatusBarMessage('Copied to clipboard', 2000);
                }
                return;
            case 'insertCellContent':
                await this._insertCellContent(rawMessage);
                return;
            case 'requestResultSync':
                void vscode.window.showInformationMessage(
                    'Refresh is not available in the notebook Full Grid. Re-run the cell to refresh the result.',
                );
                return;
            case 'closeResult':
            case 'closeSource':
                this._panel.dispose();
                return;
            case 'queryLocallyDuckDB':
            case 'moveToDisk':
            case 'moveAllToDisk':
            case 'togglePin':
            case 'toggleResultPin':
                void vscode.window.showInformationMessage(
                    'This action is not available in the notebook Full Grid.',
                );
                return;
            case 'initiateExport':
            case 'handleClickExport':
                await this._promptExport();
                return;
            case 'initiateExportWithSelection':
            case 'export':
                await this._exportWithOptions(rawMessage);
                return;
            case 'openInExcel':
            case 'openInExcelXlsx':
            case 'copyAsExcel':
            case 'exportAllResultSetsToExcel':
                await this._exportExcelCommand(command, rawMessage);
                return;
            case 'exportCsv':
            case 'exportJson':
            case 'exportXml':
            case 'exportSqlInsert':
            case 'exportMarkdown':
                await this._saveTextExport(command, rawMessage);
                return;
            case 'setContext':
                return;
            default:
                return;
        }
    }

    private async _sendHydrate(): Promise<void> {
        const resultSet = {
            resultSetId: FULL_GRID_RESULT_SET_ID,
            executionTimestamp: Date.now(),
            columns: toGridColumns(this._result.columns),
            data: this._result.rows,
            totalRowCount: this._result.rows.length,
            limitReached: this._result.limitReached,
            sql: this._result.sql,
        };
        const resultSetsMsgPack = encode(this._encoder.sanitizeForMessagePack([resultSet]));
        const delivered = await this._panel.webview.postMessage({
            command: 'hydrate',
            data: {
                resultSetsMsgPack,
                activeSourceJson: JSON.stringify(FULL_GRID_SOURCE_ID),
                activeResultSetIndex: 0,
                executingSourcesJson: '[]',
                pinnedResultsJson: '[]',
                dataVersion: 1,
            },
        });
        if (delivered === false) {
            throw new Error('The Full Grid webview is not available.');
        }
    }

    private async _insertCellContent(message: Record<string, unknown>): Promise<void> {
        if (typeof message.text !== 'string') return;
        const editor = vscode.window.activeTextEditor;
        if (!editor) {
            void vscode.window.showWarningMessage('No active text editor found');
            return;
        }
        const sqlText = asString(message.sqlText);
        const dataType = asString(message.dataType);
        const value = sqlText ?? formatLegacyInsertCellContent(message.text, dataType);
        const position = editor.selection.active;
        const applied = await editor.edit(editBuilder => editBuilder.insert(position, value));
        if (!applied) {
            void vscode.window.showWarningMessage('Could not insert the cell value into the active editor.');
            return;
        }
        const nextPosition = position.translate(0, value.length);
        editor.selection = new vscode.Selection(nextPosition, nextPosition);
        await vscode.window.showTextDocument(editor.document);
    }

    private _exportMetadata(message: Record<string, unknown>): ExportMetadata {
        const data = isRecord(message.data) ? message.data : undefined;
        const results = Array.isArray(data?.results) ? data.results : [];
        const selected = isRecord(results[0]) ? results[0] : data;
        const formatting = isRecord(selected?.formatting)
            ? selected.formatting as ExportFormattingMetadata
            : undefined;
        return {
            sourceUri: FULL_GRID_SOURCE_ID,
            resultSetIndex: 0,
            rowIndices: asNumberArray(selected?.rowIndices),
            columnIds: asStringArray(selected?.columnIds),
            ...(formatting === undefined ? {} : { formatting }),
        };
    }

    private async _promptExport(): Promise<void> {
        const formatItems = [
            { label: 'Excel (XLSB)', description: 'Binary Excel Format', id: 'excel' },
            { label: 'Excel (XLSX)', description: 'Modern Excel Format', id: 'xlsx' },
            { label: 'CSV', description: 'Comma Separated Values', id: 'csv' },
            { label: 'JSON', description: 'JavaScript Object Notation', id: 'json' },
            { label: 'XML', description: 'Extensible Markup Language', id: 'xml' },
            { label: 'SQL INSERT', description: 'SQL Insert Statements', id: 'sql' },
            { label: 'Markdown', description: 'Markdown Table', id: 'markdown' },
        ];
        const selectedFormat = await vscode.window.showQuickPick(formatItems, { placeHolder: 'Select export format' });
        if (!selectedFormat) return;

        const destinationItems = [
            { label: 'Save to File', id: 'file' },
            { label: 'Copy File to Clipboard (Temp)', id: 'temp' },
            { label: 'Open File', id: 'open' },
        ];
        if (['json', 'xml', 'markdown', 'sql'].includes(selectedFormat.id)) {
            destinationItems.push({ label: 'Copy Content to Clipboard', id: 'clipboard' });
        }
        const selectedDestination = await vscode.window.showQuickPick(destinationItems, { placeHolder: 'Select destination' });
        if (!selectedDestination) return;

        await this._exportManager.initiateExportWithSelection(
            { sourceUri: FULL_GRID_SOURCE_ID, resultSetIndex: 0 },
            selectedFormat.id,
            selectedDestination.id,
        );
    }

    private async _exportWithOptions(message: Record<string, unknown>): Promise<void> {
        await this._exportManager.initiateExportWithSelection(
            this._exportMetadata(message),
            asString(message.format) ?? 'csv',
            asString(message.destination) ?? 'file',
        );
    }

    private async _exportExcelCommand(command: string, message: Record<string, unknown>): Promise<void> {
        const format = command === 'openInExcelXlsx'
            ? 'xlsx'
            : command === 'openInExcel'
                ? this._defaultExcelFormat()
                : 'excel';
        const destination = command === 'copyAsExcel'
            ? 'temp'
            : command === 'openInExcel' || command === 'openInExcelXlsx'
                ? 'open'
                : 'file';
        await this._exportManager.initiateExportWithSelection(
            this._exportMetadata(message),
            format,
            destination,
        );
    }

    private _defaultExcelFormat(): 'excel' | 'xlsx' {
        const configured = vscode.workspace
            .getConfiguration('justybase.results')
            .get<string>('defaultExcelFormat', 'xlsb');
        return configured === 'xlsx' ? 'xlsx' : 'excel';
    }

    private async _saveTextExport(command: string, message: Record<string, unknown>): Promise<void> {
        const text = typeof message.data === 'string' ? message.data : undefined;
        if (text === undefined) return;
        const formats: Record<string, { label: string; extension: string }> = {
            exportCsv: { label: 'CSV', extension: 'csv' },
            exportJson: { label: 'JSON', extension: 'json' },
            exportXml: { label: 'XML', extension: 'xml' },
            exportSqlInsert: { label: 'SQL', extension: 'sql' },
            exportMarkdown: { label: 'Markdown', extension: 'md' },
        };
        const format = formats[command];
        if (!format) return;
        const uri = await vscode.window.showSaveDialog({
            filters: { [`${format.label} Files`]: [format.extension] },
            saveLabel: `Export ${format.label}`,
        });
        if (!uri) return;
        await fs.promises.writeFile(uri.fsPath, text, 'utf8');
        void vscode.window.showInformationMessage(`Exported to ${uri.fsPath}`);
    }
}

function escapeHtml(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

export function buildFullGridHtml(
    panel: vscode.WebviewPanel,
    extensionUri: vscode.Uri,
    result: Pick<StashedResult, 'sql' | 'limitReached' | 'recordsAffected'>,
): string {
    const cspSource = panel.webview.cspSource;
    const summarySuffix = [
        result.limitReached ? 'row limit reached' : '',
        result.recordsAffected === undefined ? '' : `Records affected: ${result.recordsAffected}`,
    ].filter(Boolean).join(' · ');
    const summary = summarySuffix ? `Executed SQL · ${escapeHtml(summarySuffix)}` : 'Executed SQL';
    const styleUri = panel.webview.asWebviewUri(
        vscode.Uri.joinPath(extensionUri, 'dist', 'media', 'sharedResultGrid.css'),
    );
    const scriptUri = panel.webview.asWebviewUri(
        vscode.Uri.joinPath(extensionUri, 'dist', 'media', 'sharedResultPanel.js'),
    );

    return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src ${cspSource}; worker-src ${cspSource} blob:; connect-src ${cspSource}; style-src ${cspSource} 'unsafe-inline'; font-src ${cspSource}; img-src ${cspSource} data:;">
    <title>JustyBase Results</title>
    <link rel="stylesheet" href="${styleUri}">
    <style>
        html, body { width: 100%; height: 100%; margin: 0; padding: 0; overflow: hidden; }
        #full-grid-shell { display: flex; flex-direction: column; height: 100vh; }
        .full-grid-sql { flex: 0 0 auto; max-height: 120px; overflow: auto; border-bottom: 1px solid var(--vscode-panel-border, #444); }
        .full-grid-sql summary { cursor: pointer; padding: 4px 8px; font: 11px var(--vscode-font-family, sans-serif); color: var(--vscode-descriptionForeground, #888); }
        .full-grid-sql pre { margin: 0; padding: 0 8px 6px; font: 11px var(--vscode-editor-font-family, monospace); white-space: pre-wrap; word-break: break-all; color: var(--vscode-descriptionForeground, #888); }
        /* The shared panel normally owns the full viewport; inside this shell it fills the remaining space. */
        #full-grid-shell > #shared-ui-root { flex: 1 1 auto; min-height: 0; height: auto !important; }
    </style>
</head>
<body class="shared-ui-mode">
    <div id="full-grid-shell">
        <details class="full-grid-sql">
            <summary>${summary}</summary>
            <pre>${escapeHtml(result.sql)}</pre>
        </details>
        <div id="shared-ui-root" data-justybase-host-actions="insertCellContent" aria-live="polite"></div>
    </div>
    <script type="module" src="${scriptUri}"></script>
</body>
</html>`;
}
