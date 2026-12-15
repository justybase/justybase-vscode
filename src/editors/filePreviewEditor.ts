import * as vscode from 'vscode';
import * as path from 'path';
import { isWebviewCommandMessage } from '../contracts/webviews';
import * as fs from 'fs';
import { readParquetFile } from '../export/parquetHyparquet';
import {
    detectDelimitedTextDelimiter,
    detectSourceEncoding,
    readDelimitedRecords,
    readDelimitedTextPrefix,
} from '../import/dataImporter';
import type { ConnectionManager } from '../core/connectionManager';
import {
    DataWorkspaceService,
    defaultDataWorkspaceTableName,
    isDataWorkspaceProfile,
    parseDataWorkspace,
} from '../services/dataWorkspaceService';

interface ExcelReaderWithInit {
    open(path: string): Promise<void>;
    read(): boolean | Promise<boolean>;
    close(): Promise<void>;
    fieldCount: number;
    getValue(i: number): unknown;
    getSheetNames?(): string[];
    selectSheet?(nameOrIndex: string | number): Promise<void>;
    _currentRow?: unknown[];
}

// spreadsheet-tasks 3.x yields an empty _currentRow for every missing row position,
// including leading gaps. Earlier releases never yielded those positions, so they are
// skipped here to keep the preview's header and row counts unchanged.
async function readNextExcelRecord(reader: ExcelReaderWithInit): Promise<boolean> {
    while (await reader.read()) {
        if (!Array.isArray(reader._currentRow) || reader._currentRow.length > 0) return true;
    }
    return false;
}

export interface ColumnInfo {
    name: string;
    type?: string;
    scale?: number;
}

export interface FilePreviewData {
    columns: ColumnInfo[];
    rows: unknown[][];
    totalRows: number;
    limitReached: boolean;
    /** True when the sheet has more columns than `justybase.filePreview.maxColumns`. */
    columnsTruncated?: boolean;
    /** True once the whole sheet has been read; false while the background stream is filling it. */
    done?: boolean;
    /** Actual worksheet name in the workbook (the display label may be the format for one-sheet files). */
    sourceSheetName?: string;
    filePath: string;
    fileSizeBytes: number;
    formatLabel: string;
    /** Raw first row of the file (spreadsheet view shows it as data row 1). */
    headerRow?: unknown[];
}

const SPREADSHEET_EXTENSIONS = new Set(['.xlsx', '.xlsb', '.csv', '.tsv', '.tab']);

/**
 * The spreadsheet view shows this many rows immediately, then the host streams the rest in
 * `STREAM_CHUNK_ROWS` chunks; the webview virtualises rendering, so rows are not capped.
 */
export const INITIAL_SPREADSHEET_ROWS = 2000;
const STREAM_CHUNK_ROWS = 2000;
/** Default column ceiling for the spreadsheet preview; configurable through `maxColumns`. */
const DEFAULT_MAX_COLUMNS = 512;
/** Excel's own column limit, used to clamp the setting. */
const EXCEL_MAX_COLUMNS = 16384;

/** One worksheet read from an Excel file, already bounded for the preview. */
export interface ExcelSheetPreview {
    rows: unknown[][];
    headerRow?: unknown[];
    /** Data rows included in the preview (the header row is not counted). */
    totalRows: number;
    limitReached: boolean;
    columnsTruncated: boolean;
    cellsUsed: number;
}

/** Excel values are JSON-serialized into the webview; dates get a stable ISO representation. */
function convertExcelValue(value: unknown): unknown {
    if (value === null || value === undefined) {
        return null;
    }
    return value instanceof Date ? value.toISOString() : value;
}

/** Drops trailing empty cells so a sparse row does not inflate the preview width. */
function trimTrailingEmptyCells(row: unknown[]): unknown[] {
    let end = row.length;
    while (end > 0) {
        const value = row[end - 1];
        if (value !== null && value !== undefined && value !== '') {
            break;
        }
        end--;
    }
    if (end < row.length) {
        row.length = end;
    }
    return row;
}

/**
 * Reads one worksheet only until the preview limits are reached. The previous implementation kept
 * reading the whole sheet just to count its rows, which made a large XLSB look like it would never open.
 */
export async function readExcelSheetPreview(
    reader: ExcelReaderWithInit,
    maxRows: number,
    maxColumns: number,
    cellBudget: number,
): Promise<ExcelSheetPreview> {
    const rows: unknown[][] = [];
    let headerRow: unknown[] | undefined;
    let limitReached = false;
    let columnsTruncated = false;
    let cellsUsed = 0;

    while (await readNextExcelRecord(reader)) {
        if (headerRow !== undefined && rows.length >= maxRows) {
            limitReached = true;
            break;
        }

        const width = Math.max(0, Math.min(reader.fieldCount, maxColumns));
        if (reader.fieldCount > maxColumns) {
            columnsTruncated = true;
        }
        const cells = Math.max(width, 1);
        // The header row is always kept so the sheet still has a shape; data rows respect the budget.
        if (headerRow !== undefined && cellsUsed + cells > cellBudget) {
            limitReached = true;
            break;
        }

        const row: unknown[] = [];
        for (let i = 0; i < width; i++) {
            row.push(convertExcelValue(reader.getValue(i)));
        }
        trimTrailingEmptyCells(row);
        cellsUsed += cells;

        if (headerRow === undefined) {
            headerRow = row;
        } else {
            rows.push(row);
        }
    }

    return {
        rows,
        headerRow,
        totalRows: rows.length,
        limitReached,
        columnsTruncated,
        cellsUsed,
    };
}

/**
 * Streams the remaining data rows of one already-selected Excel sheet. The first `alreadyLoaded`
 * data rows (and the header) are skipped, so the same sheet can be continued after the initial page.
 */
export async function streamExcelSheetRows(
    reader: ExcelReaderWithInit,
    alreadyLoaded: number,
    maxColumns: number,
    onChunk: (rows: unknown[][], done: boolean, columnsTruncated: boolean) => void,
    isCancelled: () => boolean = () => false,
): Promise<void> {
    let skip = 1 + Math.max(0, alreadyLoaded);
    while (skip > 0) {
        if (isCancelled() || !(await readNextExcelRecord(reader))) {
            onChunk([], true, reader.fieldCount > maxColumns);
            return;
        }
        skip--;
    }

    let columnsTruncated = reader.fieldCount > maxColumns;
    let buffer: unknown[][] = [];
    while (await readNextExcelRecord(reader)) {
        if (isCancelled()) {
            return;
        }
        const width = Math.max(0, Math.min(reader.fieldCount, maxColumns));
        if (reader.fieldCount > maxColumns) {
            columnsTruncated = true;
        }
        const row: unknown[] = [];
        for (let i = 0; i < width; i++) {
            row.push(convertExcelValue(reader.getValue(i)));
        }
        trimTrailingEmptyCells(row);
        buffer.push(row);
        if (buffer.length >= STREAM_CHUNK_ROWS) {
            onChunk(buffer, false, columnsTruncated);
            buffer = [];
            await new Promise<void>(resolve => setImmediate(resolve));
        }
    }
    onChunk(buffer, true, columnsTruncated);
}

/** Streams the remaining records of a delimited file after the header and the already-loaded rows. */
export async function streamDelimitedRows(
    filePath: string,
    delimiter: string,
    encoding: BufferEncoding,
    alreadyLoaded: number,
    maxColumns: number,
    onChunk: (rows: unknown[][], done: boolean, columnsTruncated: boolean) => void,
    isCancelled: () => boolean = () => false,
): Promise<void> {
    let headerSkipped = false;
    let skip = Math.max(0, alreadyLoaded);
    let columnsTruncated = false;
    let buffer: unknown[][] = [];

    for await (const rawRecord of readDelimitedRecords(filePath, delimiter, undefined, encoding)) {
        if (isCancelled()) {
            return;
        }
        if (!headerSkipped) {
            if (rawRecord.length === 1 && !rawRecord[0].trim()) {
                continue;
            }
            headerSkipped = true;
            continue;
        }
        if (rawRecord.length === 1 && !rawRecord[0].trim()) {
            continue;
        }
        if (skip > 0) {
            skip--;
            continue;
        }
        if (rawRecord.length > maxColumns) {
            columnsTruncated = true;
        }
        const record = rawRecord.length > maxColumns ? rawRecord.slice(0, maxColumns) : rawRecord;
        buffer.push(record.map(value => (value === null || value === undefined ? null : value)));
        if (buffer.length >= STREAM_CHUNK_ROWS) {
            onChunk(buffer, false, columnsTruncated);
            buffer = [];
            await new Promise<void>(resolve => setImmediate(resolve));
        }
    }
    onChunk(buffer, true, columnsTruncated);
}

/** Excel column label for a zero-based index: 0 → A, 25 → Z, 26 → AA. */
export function columnLetter(index: number): string {
    let n = index + 1;
    let label = '';
    while (n > 0) {
        const rem = (n - 1) % 26;
        label = String.fromCharCode(65 + rem) + label;
        n = Math.floor((n - 1) / 26);
    }
    return label;
}

/**
 * Spreadsheet presentation: column letters as headers and the file's first row as data row 1,
 * matching how Excel shows the same file. Export and workspace actions still use the raw data.
 */
export function toSpreadsheetGrid(data: FilePreviewData): { columns: ColumnInfo[]; rows: unknown[][] } {
    let width = data.headerRow?.length ?? 0;
    for (const row of data.rows) {
        if (row.length > width) width = row.length;
    }
    width = Math.max(width, 1);

    const pad = (row: unknown[]): unknown[] => row.length === width
        ? row
        : [...row, ...new Array<null>(width - row.length).fill(null)];
    const dataRows = data.rows.map(pad);
    const rows = data.headerRow ? [pad(data.headerRow), ...dataRows] : dataRows;
    const columns = Array.from({ length: width }, (_, i) => ({ name: columnLetter(i) }));
    return { columns, rows };
}

export class FilePreviewEditor implements vscode.CustomReadonlyEditorProvider {
    public static readonly viewType = 'netezza.filePreview';
    private static readonly _visiblePanels = new Set<vscode.WebviewPanel>();

    private static readonly _previewOwnedContextKeys = new Set([
        'netezza.resultsHasSelection',
        'netezza.resultsCopyPrimed',
    ]);

    private static _updateContextKeys(filePath?: string): void {
        const isOpen = FilePreviewEditor._visiblePanels.size > 0;
        void vscode.commands.executeCommand('setContext', 'netezza.filePreviewOpen', isOpen);
        const ext = filePath ? path.extname(filePath).toLowerCase() : '';
        void vscode.commands.executeCommand('setContext', 'netezza.filePreviewExtname', ext);
    }

    constructor(
        private readonly _extensionUri: vscode.Uri,
        private readonly _context: vscode.ExtensionContext,
        private readonly _connectionManager: ConnectionManager,
    ) { }

    openCustomDocument(
        uri: vscode.Uri,
        _openContext: vscode.CustomDocumentOpenContext,
        _token: vscode.CancellationToken
    ): vscode.CustomDocument {
        return { uri, dispose: () => { } };
    }

    async resolveCustomEditor(
        document: vscode.CustomDocument,
        webviewPanel: vscode.WebviewPanel,
        _token: vscode.CancellationToken
    ): Promise<void> {
        webviewPanel.webview.options = {
            enableScripts: true,
            localResourceRoots: [
                vscode.Uri.joinPath(this._extensionUri, 'media'),
                vscode.Uri.joinPath(this._extensionUri, 'dist', 'media'),
            ],
        };

        try {
            const ext = path.extname(document.uri.fsPath).toLowerCase();
            const isSpreadsheet = SPREADSHEET_EXTENSIONS.has(ext);
            const allData = await this._readFileWithProgress(document.uri.fsPath);
            const first = allData[0];
            webviewPanel.title = `${first.formatLabel} Preview: ${path.basename(document.uri.fsPath)}`;
            webviewPanel.webview.html = this._buildHtml(webviewPanel, document.uri.fsPath, allData);

            let disposed = false;
            let streamStarted = false;
            let streamFailed = false;
            let streamCompletion: Promise<void> = Promise.resolve();

            const postToWebview = (message: unknown): void => {
                void Promise.resolve(webviewPanel.webview.postMessage(message)).catch(() => undefined);
            };

            const startStreaming = (): void => {
                if (streamStarted || !isSpreadsheet || disposed) {
                    return;
                }
                streamStarted = true;
                streamCompletion = this._streamSpreadsheet(
                    document.uri.fsPath,
                    allData,
                    (sheetIndex, rows, done, columnsTruncated) => {
                        const sheet = allData[sheetIndex];
                        if (!sheet) {
                            return;
                        }
                        if (rows.length > 0) {
                            sheet.rows.push(...rows);
                        }
                        sheet.totalRows = sheet.rows.length;
                        sheet.columnsTruncated = sheet.columnsTruncated === true || columnsTruncated;
                        sheet.done = done;
                        postToWebview({
                            command: 'sheetAppend',
                            sheetIndex,
                            rows,
                            done,
                            columnsTruncated: sheet.columnsTruncated === true,
                        });
                    },
                    () => disposed,
                ).catch(error => {
                    streamFailed = true;
                    const message = error instanceof Error ? error.message : String(error);
                    console.error('[FilePreview] Spreadsheet stream failed:', message);
                    postToWebview({ command: 'sheetStreamError', message });
                });
            };

            const waitForStream = async (): Promise<boolean> => {
                await streamCompletion;
                return !streamFailed;
            };

            FilePreviewEditor._visiblePanels.add(webviewPanel);
            FilePreviewEditor._updateContextKeys(document.uri.fsPath);

            webviewPanel.onDidChangeViewState(e => {
                if (e.webviewPanel.visible) {
                    FilePreviewEditor._visiblePanels.add(webviewPanel);
                } else {
                    FilePreviewEditor._visiblePanels.delete(webviewPanel);
                }
                FilePreviewEditor._updateContextKeys(document.uri.fsPath);
            });

            webviewPanel.onDidDispose(() => {
                disposed = true;
                FilePreviewEditor._visiblePanels.delete(webviewPanel);
                FilePreviewEditor._updateContextKeys();
            });

            webviewPanel.webview.onDidReceiveMessage(async (raw: unknown) => {
                if (!isWebviewCommandMessage<{
                    command: string;
                    text?: unknown;
                    key?: unknown;
                    value?: unknown;
                    sheetIndex?: unknown;
                }>(raw)) {
                    return;
                }
                const msg = raw;
                if (msg.command === 'ready') {
                    startStreaming();
                    return;
                }
                if (msg.command === 'info') {
                    if (typeof msg.text === 'string') {
                        vscode.window.showInformationMessage(msg.text);
                    }
                } else if (msg.command === 'error') {
                    if (typeof msg.text === 'string') {
                        console.error('[FilePreview]', msg.text);
                        vscode.window.showErrorMessage(msg.text);
                    }
                } else if (msg.command === 'setContext') {
                    if (typeof msg.key !== 'string') return;
                    // Selection/copy keys belong to the SQL Results view; forwarding them would let the
                    // global ctrl+c binding copy from that view instead of this preview.
                    if (!FilePreviewEditor._previewOwnedContextKeys.has(msg.key)) {
                        vscode.commands.executeCommand('setContext', msg.key, msg.value);
                    }
                } else if (msg.command === 'copyToClipboard') {
                    if (typeof msg.text !== 'string') return;
                    void vscode.env.clipboard.writeText(msg.text).then(() => {
                        void vscode.window.setStatusBarMessage('Copied to clipboard', 2000);
                    });
                } else if (msg.command === 'initiateExport' || msg.command === 'handleClickExport' || msg.command === 'initiateExportWithSelection') {
                    if (await waitForStream()) {
                        void this._handleExport(allData, webviewPanel);
                    }
                } else if (msg.command === 'exportCsv' || msg.command === 'exportJson' || msg.command === 'exportXml' || msg.command === 'exportSqlInsert' || msg.command === 'exportMarkdown') {
                    if (await waitForStream()) {
                        void this._handleQuickExport(allData, msg.command as string);
                    }
                } else if (msg.command === 'openInExcel') {
                    if (await waitForStream()) {
                        void this._handleExcelExport(allData, 'xlsb', webviewPanel);
                    }
                } else if (msg.command === 'openInExcelXlsx') {
                    if (await waitForStream()) {
                        void this._handleExcelExport(allData, 'xlsx', webviewPanel);
                    }
                } else if (msg.command === 'copyAsExcel') {
                    if (await waitForStream()) {
                        void this._handleExcelExport(allData, 'xlsb', webviewPanel, true);
                    }
                } else if (msg.command === 'exportAllResultSetsToExcel') {
                    if (await waitForStream()) {
                        void this._handleExcelExport(allData, 'xlsx', webviewPanel);
                    }
                } else if (msg.command === 'importSheetToDatabase') {
                    const index = Number(msg.sheetIndex);
                    const sheetName = Number.isInteger(index) ? allData[index]?.sourceSheetName : undefined;
                    void vscode.commands.executeCommand('netezza.importDataAdvanced', {
                        filePath: document.uri.fsPath,
                        sheetName,
                    });
                } else if (msg.command === 'addFileToDataWorkspace') {
                    void this._addFileToDataWorkspace(document.uri.fsPath);
                }
            });
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            webviewPanel.title = `Error: ${path.basename(document.uri.fsPath)}`;
            webviewPanel.webview.html = this._buildErrorHtml(msg, document.uri.fsPath);
        }
    }

    private async _addFileToDataWorkspace(filePath: string): Promise<void> {
        try {
            const service = new DataWorkspaceService(this._context, this._connectionManager);
            const workspaces = (await this._connectionManager.getConnections())
                .filter(connection => isDataWorkspaceProfile(connection));
            const choices = [
                {
                    label: '$(add) New Data Workspace',
                    description: 'Create a persistent local DuckDB workspace',
                    target: 'new' as const,
                },
                ...workspaces.map(connection => ({
                    label: connection.name,
                    description: 'Existing Data Workspace',
                    target: 'existing' as const,
                    connectionName: connection.name,
                })),
            ];
            const selected = await vscode.window.showQuickPick(choices, {
                placeHolder: 'Add this file to a new or existing Data Workspace',
            });
            if (!selected) return;

            let workspaceName: string;
            if (selected.target === 'new') {
                const requestedName = await vscode.window.showInputBox({
                    prompt: 'Name for the new Data Workspace',
                    value: 'Data Workspace',
                    ignoreFocusOut: true,
                });
                if (!requestedName?.trim()) return;
                const created = await service.createWorkspace(requestedName);
                workspaceName = created.name ?? requestedName.trim();
            } else {
                workspaceName = selected.connectionName ?? selected.label;
            }

            const workspace = await this._connectionManager.getConnection(workspaceName);
            const config = parseDataWorkspace(workspace?.options?.dataWorkspace);
            if (!workspace || !config || !isDataWorkspaceProfile(workspace)) {
                throw new Error(`'${workspaceName}' is not a valid Data Workspace.`);
            }
            const tableName = await vscode.window.showInputBox({
                prompt: `Local DuckDB table name for ${path.basename(filePath)}`,
                value: defaultDataWorkspaceTableName(filePath, config.sources.map(source => source.tableName)),
                ignoreFocusOut: true,
            });
            if (!tableName?.trim()) return;

            const source = await service.addFileSource(workspaceName, filePath, tableName);
            await service.refreshSource(workspaceName, source.id);
            vscode.window.showInformationMessage(`Added ${path.basename(filePath)} to Data Workspace '${workspaceName}'.`);
        } catch (error) {
            vscode.window.showErrorMessage(`Could not add file to Data Workspace: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    private async _handleExport(allData: FilePreviewData[], _panel: vscode.WebviewPanel): Promise<void> {
        const formatItems = [
            { label: 'Excel (XLSB)', description: 'Binary Excel Format', id: 'xlsb' as const },
            { label: 'Excel (XLSX)', description: 'Modern Excel Format', id: 'xlsx' as const },
            { label: 'CSV', description: 'Comma Separated Values', id: 'csv' as const },
            { label: 'JSON', description: 'JavaScript Object Notation', id: 'json' as const },
            { label: 'XML', description: 'Extensible Markup Language', id: 'xml' as const },
            { label: 'SQL INSERT', description: 'SQL Insert Statements', id: 'sql' as const },
            { label: 'Markdown', description: 'Markdown Table', id: 'markdown' as const },
            { label: 'Parquet', description: 'Apache Parquet Columnar Format', id: 'parquet' as const },
        ];

        const selectedFormat = await vscode.window.showQuickPick(formatItems, { placeHolder: 'Select export format' });
        if (!selectedFormat) return;

        const ext = selectedFormat.id === 'markdown' ? 'md' : selectedFormat.id === 'parquet' ? 'parquet' : selectedFormat.id;
        const uri = await vscode.window.showSaveDialog({
            filters: { [`${selectedFormat.label} Files`]: [ext] },
            saveLabel: `Export ${selectedFormat.label}`
        });

        if (!uri) return;

        await this._writeExport(allData, uri.fsPath, selectedFormat.id);
    }

    private async _handleQuickExport(allData: FilePreviewData[], command: string): Promise<void> {
        const formatMap: Record<string, { label: string; ext: string; format: string }> = {
            exportCsv: { label: 'CSV', ext: 'csv', format: 'csv' },
            exportJson: { label: 'JSON', ext: 'json', format: 'json' },
            exportXml: { label: 'XML', ext: 'xml', format: 'xml' },
            exportSqlInsert: { label: 'SQL', ext: 'sql', format: 'sql' },
            exportMarkdown: { label: 'Markdown', ext: 'md', format: 'markdown' },
        };

        const info = formatMap[command];
        if (!info) return;

        const uri = await vscode.window.showSaveDialog({
            filters: { [`${info.label} Files`]: [info.ext] },
            saveLabel: `Export ${info.label}`
        });

        if (!uri) return;

        await this._writeExport(allData, uri.fsPath, info.format);
    }

    private async _handleExcelExport(allData: FilePreviewData[], format: 'xlsb' | 'xlsx', _panel: vscode.WebviewPanel, copyToClipboard: boolean = false): Promise<void> {
        const ext = format;
        const uri = await vscode.window.showSaveDialog({
            filters: { [`Excel ${ext.toUpperCase()}`]: [ext] },
            saveLabel: `Export Excel ${ext.toUpperCase()}`
        });

        if (!uri) return;

        const { exportStructuredToXlsb } = await import('../export/xlsbExporter');
        const { exportStructuredToXlsx } = await import('../export/xlsxExporter');

        const items = allData.map(d => ({
            columns: d.columns,
            rows: d.rows,
            sql: '',
            name: d.formatLabel || 'Sheet',
        }));

        const exporter = format === 'xlsb' ? exportStructuredToXlsb : exportStructuredToXlsx;
        const result = await exporter(items, uri.fsPath, copyToClipboard);

        if (result.success) {
            vscode.window.showInformationMessage(`Exported to ${uri.fsPath}`);
        } else {
            vscode.window.showErrorMessage(`Export failed: ${result.message}`);
        }
    }

    private async _writeExport(allData: FilePreviewData[], outputPath: string, format: string): Promise<void> {
        const { columns, rows } = allData[0];

        switch (format) {
            case 'csv': {
                const writeStream = fs.createWriteStream(outputPath, { encoding: 'utf8' });
                writeStream.write(columns.map(c => escapeCsvValue(c.name)).join(',') + '\n');
                for (const row of rows) {
                    writeStream.write(row.map(v => escapeCsvValue(v)).join(',') + '\n');
                }
                if (allData.length > 1) {
                    for (let si = 1; si < allData.length; si++) {
                        const sheet = allData[si];
                        writeStream.write('\n-- Sheet: ' + sheet.formatLabel + ' --\n');
                        writeStream.write(sheet.columns.map(c => escapeCsvValue(c.name)).join(',') + '\n');
                        for (const row of sheet.rows) {
                            writeStream.write(row.map(v => escapeCsvValue(v)).join(',') + '\n');
                        }
                    }
                }
                await new Promise<void>((resolve, reject) => {
                    writeStream.end();
                    writeStream.on('finish', resolve);
                    writeStream.on('error', reject);
                });
                break;
            }
            case 'json': {
                let jsonData: unknown[];
                if (allData.length === 1) {
                    jsonData = rows.map(row => {
                        const obj: Record<string, unknown> = {};
                        columns.forEach((col, i) => { obj[col.name] = row[i]; });
                        return obj;
                    });
                } else {
                    jsonData = allData.map(sheet => ({
                        sheet: sheet.formatLabel,
                        data: sheet.rows.map(row => {
                            const obj: Record<string, unknown> = {};
                            sheet.columns.forEach((col, i) => { obj[col.name] = row[i]; });
                            return obj;
                        })
                    }));
                }
                fs.writeFileSync(outputPath, JSON.stringify(jsonData, null, 2), 'utf8');
                break;
            }
            case 'xml': {
                let xml = '<?xml version="1.0" encoding="UTF-8"?>\n<results>\n';
                for (const sheet of allData) {
                    if (allData.length > 1) {
                        xml += `  <sheet name="${escapeXml(sheet.formatLabel)}">\n`;
                    }
                    for (const row of sheet.rows) {
                        xml += '    <row>\n';
                        sheet.columns.forEach((col, i) => {
                            const tag = col.name.replace(/[^a-zA-Z0-9_-]/g, '_');
                            const val = row[i] === null || row[i] === undefined ? '' : escapeXml(String(row[i]));
                            xml += `      <${tag}>${val}</${tag}>\n`;
                        });
                        xml += '    </row>\n';
                    }
                    if (allData.length > 1) {
                        xml += '  </sheet>\n';
                    }
                }
                xml += '</results>';
                fs.writeFileSync(outputPath, xml, 'utf8');
                break;
            }
            case 'sql': {
                const writeStream = fs.createWriteStream(outputPath, { encoding: 'utf8' });
                for (const sheet of allData) {
                    if (allData.length > 1) {
                        writeStream.write(`-- Sheet: ${sheet.formatLabel}\n`);
                    }
                    const colNames = sheet.columns.map(c => c.name.replace(/[^a-zA-Z0-9_]/g, '') || 'COL').join(', ');
                    for (const row of sheet.rows) {
                        const values = row.map((v, i) => formatSqlValue(v, sheet.columns[i].type));
                        writeStream.write(`INSERT INTO EXPORT_TABLE (${colNames}) VALUES (${values.join(', ')});\n`);
                    }
                }
                await new Promise<void>((resolve, reject) => {
                    writeStream.end();
                    writeStream.on('finish', resolve);
                    writeStream.on('error', reject);
                });
                break;
            }
            case 'markdown': {
                const writeStream = fs.createWriteStream(outputPath, { encoding: 'utf8' });
                for (const sheet of allData) {
                    if (allData.length > 1) {
                        writeStream.write(`### ${sheet.formatLabel}\n\n`);
                    }
                    writeStream.write('| ' + sheet.columns.map(c => c.name.replace(/\|/g, '\\|')).join(' | ') + ' |\n');
                    writeStream.write('| ' + sheet.columns.map(() => '---').join(' | ') + ' |\n');
                    for (const row of sheet.rows) {
                        const vals = row.map(v => {
                            if (v === null || v === undefined) return '';
                            return String(v).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
                        });
                        writeStream.write('| ' + vals.join(' | ') + ' |\n');
                    }
                    writeStream.write('\n');
                }
                await new Promise<void>((resolve, reject) => {
                    writeStream.end();
                    writeStream.on('finish', resolve);
                    writeStream.on('error', reject);
                });
                break;
            }
            case 'parquet': {
                const { exportStructuredToParquet } = await import('../export/parquetExporter');
                const items = allData.map(d => ({
                    columns: d.columns,
                    rows: d.rows,
                    sql: '',
                    name: d.formatLabel || 'Sheet',
                }));
                await exportStructuredToParquet(items, outputPath);
                break;
            }
        }

        vscode.window.showInformationMessage(`Exported to ${outputPath}`);
    }

    private _buildHtml(webviewPanel: vscode.WebviewPanel, filePath: string, allData: FilePreviewData[]): string {
        const ext = path.extname(filePath).toLowerCase();
        if (SPREADSHEET_EXTENSIONS.has(ext)) {
            return this._buildSpreadsheetHtml(webviewPanel, filePath, allData);
        }
        const formatLabel = ext === '.parquet' ? 'Parquet'
            : ext === '.xlsx' ? 'XLSX'
                : ext === '.xlsb' ? 'XLSB'
                    : ext === '.csv' ? 'CSV'
                        : ext === '.tsv' || ext === '.tab' ? 'TSV'
                            : ext === '.json' ? 'JSON'
                                : ext === '.nzpreview' ? 'Results Preview' : 'File';

        const cspSource = webviewPanel.webview.cspSource;
        const styleUri = webviewPanel.webview.asWebviewUri(
            vscode.Uri.joinPath(this._extensionUri, 'dist', 'media', 'sharedResultGrid.css')
        );
        const mainScriptUri = webviewPanel.webview.asWebviewUri(
            vscode.Uri.joinPath(this._extensionUri, 'dist', 'media', 'sharedResultPanel.js')
        );

        const resultSetsPayload = JSON.stringify(allData.map((d, index) => ({
            resultSetId: `file-preview-${index}`,
            columns: d.columns,
            data: d.rows,
            executionTimestamp: Date.now(),
            name: d.formatLabel || 'Sheet',
            totalRowCount: d.rows.length,
            limitReached: d.limitReached,
        }))).replace(/</g, '\\u003c');

        return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src ${cspSource} 'unsafe-inline'; worker-src ${cspSource} blob:; connect-src ${cspSource}; style-src ${cspSource} 'unsafe-inline';">
    <title>${formatLabel} Preview</title>
    <link rel="stylesheet" href="${styleUri}">
</head>
<body class="shared-ui-mode">
    <div id="shared-ui-root"></div>
    <script>
        window.defaultCopyFormat = 'markdown';
        window.defaultExcelFormat = 'xlsb';
    </script>
    <script type="module" src="${mainScriptUri}"></script>
    <script>
        // Module scripts execute after parsing, so wait for them before sending
        // the initial hydrate payload to the shared panel.
        window.addEventListener('DOMContentLoaded', () => {
            window.postMessage({
                command: 'hydrate',
                data: {
                    resultSetsJson: ${JSON.stringify(resultSetsPayload)},
                    activeSourceJson: ${JSON.stringify(JSON.stringify('file-preview'))},
                    activeResultSetIndex: 0,
                    executingSourcesJson: '[]',
                    pinnedResultsJson: '[]',
                },
            }, '*');
        });
    </script>
</body>
</html>`;
    }

    /**
     * Excel-like view for XLSX, XLSB, CSV and TSV. It loads its own bundle, not the SQL result grid,
     * and receives the data as a JSON block that cannot break out of the script tag.
     */
    private _buildSpreadsheetHtml(webviewPanel: vscode.WebviewPanel, filePath: string, allData: FilePreviewData[]): string {
        const ext = path.extname(filePath).toLowerCase();
        const kind = ext === '.xlsx' ? 'XLSX' : ext === '.xlsb' ? 'XLSB' : ext === '.csv' ? 'CSV' : 'TSV';
        const cspSource = webviewPanel.webview.cspSource;
        const styleUri = webviewPanel.webview.asWebviewUri(
            vscode.Uri.joinPath(this._extensionUri, 'media', 'spreadsheetPreview.css')
        );
        const scriptUri = webviewPanel.webview.asWebviewUri(
            vscode.Uri.joinPath(this._extensionUri, 'dist', 'media', 'spreadsheetPreview.js')
        );

        const stats = fs.statSync(filePath);
        const fileSizeStr = stats.size < 1024
            ? `${stats.size} B`
            : stats.size < 1024 * 1024
                ? `${(stats.size / 1024).toFixed(1)} KB`
                : `${(stats.size / (1024 * 1024)).toFixed(2)} MB`;

        const payload = JSON.stringify({
            fileName: path.basename(filePath),
            fileInfo: fileSizeStr,
            fileKind: kind,
            canAddToWorkspace: ext === '.csv' || ext === '.xlsx',
            canImportToDatabase: ['.csv', '.tsv', '.xlsx', '.xlsb'].includes(ext),
            sheets: allData.map(d => {
                const grid = toSpreadsheetGrid(d);
                return {
                    name: d.formatLabel || 'Sheet',
                    columns: grid.columns.map(c => c.name),
                    rows: grid.rows,
                    shownRows: d.rows.length,
                    loading: d.done === false,
                    columnsTruncated: d.columnsTruncated === true,
                };
            }),
        }).replace(/</g, '\\u003c');

        return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src ${cspSource}; style-src ${cspSource} 'unsafe-inline';">
    <title>${escHtml(kind)} Preview: ${escHtml(path.basename(filePath))}</title>
    <link rel="stylesheet" href="${styleUri}">
</head>
<body>
    <div id="app"></div>
    <script id="sheet-data" type="application/json">${payload}</script>
    <script type="module" src="${scriptUri}"></script>
</body>
</html>`;
    }

    private _buildErrorHtml(errorMsg: string, filePath: string): string {
        return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';">
<title>File Preview Error</title>
<style>
body{font-family:var(--vscode-editor-font-family,Menlo,Monaco,Consolas,monospace);font-size:13px;color:var(--vscode-editor-foreground,#ccc);background:var(--vscode-editor-background,#1e1e1e);padding:20px}
h2{color:var(--vscode-errorForeground,#f14c4c);margin-bottom:8px}
p{color:var(--vscode-descriptionForeground,#888);margin-bottom:4px}
code{background:var(--vscode-textBlockQuote-background,rgba(128,128,128,0.1));padding:2px 6px;border-radius:3px}
</style>
</head>
<body>
<h2>Error Opening File</h2>
<p>Could not read: <code>${escHtml(filePath)}</code></p>
<p>${escHtml(errorMsg)}</p>
</body>
</html>`;
    }

    private _getMaxRows(): number {
        return vscode.workspace.getConfiguration('justybase.filePreview').get<number>('maxRows', 20000);
    }

    /** Large workbooks still take a moment to open; show a quiet status-bar indicator while reading. */
    private async _readFileWithProgress(filePath: string): Promise<FilePreviewData[]> {
        let isLarge = false;
        try {
            isLarge = fs.statSync(filePath).size > 1024 * 1024;
        } catch {
            // _readFile reports the real error with the file name.
        }
        if (!isLarge || typeof vscode.window.withProgress !== 'function') {
            return this._readFile(filePath);
        }
        return vscode.window.withProgress(
            {
                location: vscode.ProgressLocation.Window,
                title: `Opening ${path.basename(filePath)}…`,
            },
            () => this._readFile(filePath),
        );
    }

    private async _readFile(filePath: string): Promise<FilePreviewData[]> {
        const ext = path.extname(filePath).toLowerCase();
        const stats = await fs.promises.stat(filePath);
        const maxRows = this._getMaxRows();

        switch (ext) {
            case '.parquet':
                return [await this._readParquet(filePath, stats.size, maxRows)];
            case '.xlsx':
                return this._readExcel(filePath, stats.size, 'XLSX');
            case '.xlsb':
                return this._readExcel(filePath, stats.size, 'XLSB');
            case '.csv':
            case '.tsv':
            case '.tab':
                return [await this._readCsv(filePath, stats.size, maxRows, true)];
            case '.nzpreview':
                return [await this._readCsv(filePath, stats.size, maxRows, false)];
            default:
                throw new Error(`Unsupported file format: ${ext}`);
        }
    }

    private async _readParquet(filePath: string, fileSizeBytes: number, maxRows: number): Promise<FilePreviewData> {
        const { columns, rows, totalRows } = await readParquetFile(filePath, maxRows);

        return {
            columns,
            rows,
            totalRows,
            limitReached: totalRows > maxRows,
            filePath,
            fileSizeBytes,
            formatLabel: 'Parquet',
        };
    }

    private async _readExcel(filePath: string, fileSizeBytes: number, formatLabel: string): Promise<FilePreviewData[]> {
        const { ReaderFactory } = require('@justybase/spreadsheet-tasks');
        const reader = ReaderFactory.create(filePath);
        const maxColumns = this._getMaxColumns();

        try {
            await reader.open(filePath);

            const sheetNames: string[] = typeof reader.getSheetNames === 'function'
                ? reader.getSheetNames()
                : ['Sheet 1'];

            const results: FilePreviewData[] = [];

            for (let sheetIdx = 0; sheetIdx < sheetNames.length; sheetIdx++) {
                const sheetLabel = sheetNames.length > 1 ? sheetNames[sheetIdx] : formatLabel;
                const r = reader as ExcelReaderWithInit;
                if (sheetIdx > 0 && typeof r.selectSheet === 'function') {
                    await r.selectSheet(sheetIdx);
                }

                // Only the first page is embedded in the HTML; the rest is streamed after the webview is ready.
                const preview = await readExcelSheetPreview(
                    r,
                    INITIAL_SPREADSHEET_ROWS,
                    maxColumns,
                    Number.POSITIVE_INFINITY,
                );

                const columns: ColumnInfo[] = preview.headerRow
                    ? preview.headerRow.map((value, index) => ({
                        name: value === null || value === undefined || value === ''
                            ? `Column ${index + 1}`
                            : String(value),
                    }))
                    : preview.rows.length > 0
                        ? preview.rows[0].map((_, i) => ({ name: `Column ${i + 1}` }))
                        : [{ name: 'Column 1' }];

                results.push({
                    columns,
                    rows: preview.rows,
                    headerRow: preview.headerRow,
                    totalRows: preview.totalRows,
                    limitReached: false,
                    columnsTruncated: preview.columnsTruncated,
                    done: !preview.limitReached,
                    sourceSheetName: sheetNames[sheetIdx],
                    filePath,
                    fileSizeBytes,
                    formatLabel: sheetLabel,
                });
            }

            return results;
        } finally {
            if (reader && typeof reader.close === 'function') {
                try { await reader.close(); } catch { /* ignore */ }
            }
        }
    }

    private _getMaxColumns(): number {
        const configured = vscode.workspace.getConfiguration('justybase.filePreview').get<number>('maxColumns', DEFAULT_MAX_COLUMNS);
        if (!Number.isFinite(configured)) {
            return DEFAULT_MAX_COLUMNS;
        }
        return Math.min(EXCEL_MAX_COLUMNS, Math.max(16, Math.floor(configured)));
    }

    /** Streams the rest of the spreadsheet after the first page has been rendered by the webview. */
    private async _streamSpreadsheet(
        filePath: string,
        data: FilePreviewData[],
        onChunk: (sheetIndex: number, rows: unknown[][], done: boolean, columnsTruncated: boolean) => void,
        isCancelled: () => boolean,
    ): Promise<void> {
        const ext = path.extname(filePath).toLowerCase();
        if (ext === '.xlsx' || ext === '.xlsb') {
            await this._streamExcel(filePath, data, onChunk, isCancelled);
        } else if (ext === '.csv' || ext === '.tsv' || ext === '.tab') {
            await this._streamCsv(filePath, data, onChunk, isCancelled);
        }
    }

    private async _streamExcel(
        filePath: string,
        data: FilePreviewData[],
        onChunk: (sheetIndex: number, rows: unknown[][], done: boolean, columnsTruncated: boolean) => void,
        isCancelled: () => boolean,
    ): Promise<void> {
        const { ReaderFactory } = require('@justybase/spreadsheet-tasks');
        const reader = ReaderFactory.create(filePath);
        const maxColumns = this._getMaxColumns();

        try {
            await reader.open(filePath);
            for (let sheetIndex = 0; sheetIndex < data.length; sheetIndex++) {
                const sheet = data[sheetIndex];
                if (sheet.done) {
                    continue;
                }
                if (isCancelled()) {
                    return;
                }
                const r = reader as ExcelReaderWithInit;
                if (typeof r.selectSheet === 'function') {
                    await r.selectSheet(sheetIndex);
                }
                await streamExcelSheetRows(
                    r,
                    sheet.rows.length,
                    maxColumns,
                    (rows, done, columnsTruncated) => onChunk(sheetIndex, rows, done, columnsTruncated),
                    isCancelled,
                );
            }
        } finally {
            if (reader && typeof reader.close === 'function') {
                try { await reader.close(); } catch { /* ignore */ }
            }
        }
    }

    private async _streamCsv(
        filePath: string,
        data: FilePreviewData[],
        onChunk: (sheetIndex: number, rows: unknown[][], done: boolean, columnsTruncated: boolean) => void,
        isCancelled: () => boolean,
    ): Promise<void> {
        const sheet = data[0];
        if (!sheet || sheet.done) {
            return;
        }
        const encoding = detectSourceEncoding(filePath);
        const delimiter = this._detectFileCsvDelimiter(filePath, encoding);
        await streamDelimitedRows(
            filePath,
            delimiter,
            encoding,
            sheet.rows.length,
            this._getMaxColumns(),
            (rows, done, columnsTruncated) => onChunk(0, rows, done, columnsTruncated),
            isCancelled,
        );
    }

    private async _readCsv(filePath: string, fileSizeBytes: number, maxRows: number, streaming: boolean): Promise<FilePreviewData> {
        const encoding = detectSourceEncoding(filePath);
        const delimiter = this._detectFileCsvDelimiter(filePath, encoding);
        const maxColumns = this._getMaxColumns();
        const rowLimit = streaming
            ? INITIAL_SPREADSHEET_ROWS
            : Math.max(1, Math.floor(maxRows));

        const columns: ColumnInfo[] = [];
        const rows: unknown[][] = [];
        let totalRows = 0;
        let headerParsed = false;
        let headerRow: unknown[] | undefined;
        let done = true;
        let limitReached = false;
        let columnsTruncated = false;

        const takeColumns = (record: unknown[]): unknown[] => {
            if (record.length > maxColumns) {
                columnsTruncated = true;
                return record.slice(0, maxColumns);
            }
            return record;
        };

        for await (const rawRecord of readDelimitedRecords(filePath, delimiter, undefined, encoding)) {
            if (!headerParsed) {
                if (rawRecord.length === 1 && !rawRecord[0].trim()) {
                    continue;
                }
                headerRow = takeColumns(rawRecord);
                for (const name of headerRow) {
                    const text = name === null || name === undefined ? '' : String(name);
                    columns.push({ name: text || `Column ${columns.length + 1}` });
                }
                headerParsed = true;
                continue;
            }

            if (rawRecord.length === 1 && !rawRecord[0].trim()) {
                continue;
            }

            // Reading one row past the page is enough to know whether more data follows.
            if (rows.length >= rowLimit) {
                if (streaming) {
                    done = false;
                } else {
                    limitReached = true;
                }
                break;
            }

            const record = takeColumns(rawRecord);
            rows.push(record.map(v => (v === null || v === undefined ? null : v)));
            totalRows = rows.length;
        }

        if (!headerParsed && rows.length > 0) {
            for (let i = 0; i < rows[0].length; i++) {
                columns.push({ name: `Column ${i + 1}` });
            }
        }

        return {
            columns,
            rows,
            headerRow,
            totalRows,
            limitReached,
            columnsTruncated,
            done: streaming ? done : undefined,
            filePath,
            fileSizeBytes,
            formatLabel: 'CSV',
        };
    }

    private _detectFileCsvDelimiter(filePath: string, encoding: BufferEncoding = 'utf-8'): string {
        const fallback = path.extname(filePath).toLowerCase() === '.tsv' ? '\t' : ',';
        try {
            const prefix = readDelimitedTextPrefix(filePath, 64 * 1024, encoding);
            return detectDelimitedTextDelimiter(prefix, [';', '\t', '|', ','], fallback);
        } catch {
            return fallback;
        }
    }

}

function escHtml(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function escapeCsvValue(v: unknown): string {
    if (v === null || v === undefined) return '';
    const s = String(v);
    if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
        return '"' + s.replace(/"/g, '""') + '"';
    }
    return s;
}

function escapeXml(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function formatSqlValue(val: unknown, type?: string): string {
    if (val === null || val === undefined) return 'NULL';
    const upperType = (type || '').toUpperCase();
    if (upperType === 'BOOLEAN') return val ? 'TRUE' : 'FALSE';
    if (['INTEGER', 'BIGINT', 'SMALLINT', 'DECIMAL', 'NUMERIC', 'REAL', 'FLOAT', 'DOUBLE', 'INT'].some(t => upperType.includes(t))) {
        return String(val);
    }
    if (typeof val === 'number') return String(val);
    if (typeof val === 'boolean') return val ? 'TRUE' : 'FALSE';
    return `'${String(val).replace(/'/g, "''")}'`;
}
