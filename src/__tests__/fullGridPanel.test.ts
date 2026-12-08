import * as vscode from 'vscode';
import { decode } from '@msgpack/msgpack';
import { buildFullGridHtml, FullGridPanel } from '../notebook/fullGridPanel';
import { ExportManager } from '../export/exportManager';

function createPanel(): vscode.WebviewPanel {
    return {
        webview: {
            cspSource: 'mock-csp',
            asWebviewUri: jest.fn((uri: unknown) => uri),
        },
    } as unknown as vscode.WebviewPanel;
}

describe('buildFullGridHtml', () => {
    it('loads the shared virtualized result grid instead of embedding every row in the shell', () => {
        const html = buildFullGridHtml(createPanel(), vscode.Uri.file('/test-extension'), {
            sql: 'SELECT * FROM PEOPLE',
            limitReached: false,
            recordsAffected: undefined,
        });

        expect(html).toContain('sharedResultPanel.js');
        expect(html).toContain('SELECT * FROM PEOPLE');
        expect(html).toContain('full-grid-shell');
        expect(html).toContain('sharedResultGrid.css');
        expect(html).toContain('data-justybase-host-actions="insertCellContent"');
        expect(html).toContain('<script type="module"');
        expect(html).toContain('worker-src mock-csp blob:');
        expect(html).not.toContain('const ROWS =');
        expect(html).not.toContain('function renderTable()');
    });

    it('escapes the SQL preview', () => {
        const html = buildFullGridHtml(
            createPanel(),
            vscode.Uri.file('/test-extension'),
            {
                sql: 'SELECT "</script><img src=x onerror=alert(1)>" FROM PEOPLE',
                limitReached: false,
                recordsAffected: undefined,
            },
        );

        expect(html).not.toContain('</script><img');
        expect(html).toContain('&lt;/script&gt;&lt;img');
    });

    it('hydrates the shared panel with msgpack rows on ready', async () => {
        const postMessage = jest.fn().mockResolvedValue(true);
        let receive: ((message: unknown) => void) | undefined;
        const panel = {
            webview: {
                cspSource: 'mock-csp',
                asWebviewUri: jest.fn((uri: unknown) => uri),
                html: '',
                postMessage,
                onDidReceiveMessage: jest.fn((handler: (message: unknown) => void) => {
                    receive = handler;
                }),
            },
            reveal: jest.fn(),
        };
        (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panel);

        const rows = [[1, 'Ada'], [2, 'Lin']];
        new FullGridPanel(vscode.Uri.file('/test-extension'), {
            columns: ['ID', 'NAME'],
            rows,
            totalRows: rows.length,
            limitReached: false,
            recordsAffected: undefined,
            sql: 'SELECT * FROM PEOPLE',
        });

        expect(receive).toBeDefined();
        receive?.({ command: 'ready' });
        expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ command: 'hydrate' }));

        const message = postMessage.mock.calls[0][0] as { data: { resultSetsMsgPack: Uint8Array } };
        const decoded = decode(message.data.resultSetsMsgPack) as Array<{ data: unknown[][]; columns: Array<{ name: string; key: string }> }>;
        expect(decoded[0].columns.map(column => column.name)).toEqual(['ID', 'NAME']);
        expect(decoded[0].columns.map(column => column.key)).toEqual(['ID', 'NAME']);
        expect(decoded[0].data).toEqual(rows);
    });

    it('gives duplicate result columns distinct grid keys without renaming them', async () => {
        const postMessage = jest.fn().mockResolvedValue(true);
        let receive: ((message: unknown) => void) | undefined;
        const panel = {
            webview: {
                cspSource: 'mock-csp',
                asWebviewUri: jest.fn((uri: unknown) => uri),
                html: '',
                postMessage,
                onDidReceiveMessage: jest.fn((handler: (message: unknown) => void) => {
                    receive = handler;
                }),
            },
            reveal: jest.fn(),
        };
        (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panel);

        new FullGridPanel(vscode.Uri.file('/test-extension'), {
            columns: ['ID', 'ID'],
            rows: [[1, 2]],
            totalRows: 1,
            limitReached: false,
            recordsAffected: undefined,
            sql: 'SELECT a.ID, b.ID FROM A a JOIN B b ON a.ID = b.ID',
        });
        receive?.({ command: 'ready' });

        const message = postMessage.mock.calls[0][0] as { data: { resultSetsMsgPack: Uint8Array } };
        const decoded = decode(message.data.resultSetsMsgPack) as Array<{ columns: Array<{ name: string; key: string }> }>;
        expect(decoded[0].columns.map(column => column.name)).toEqual(['ID', 'ID']);
        expect(decoded[0].columns[0].key).toBe('ID');
        expect(decoded[0].columns[1].key).not.toBe(decoded[0].columns[0].key);
    });

    it('reports failed panel actions instead of leaving an unhandled rejection', async () => {
        let receive: ((message: unknown) => void) | undefined;
        const panel = {
            webview: {
                cspSource: 'mock-csp',
                asWebviewUri: jest.fn((uri: unknown) => uri),
                html: '',
                postMessage: jest.fn().mockResolvedValue(true),
                onDidReceiveMessage: jest.fn((handler: (message: unknown) => void) => {
                    receive = handler;
                }),
            },
            reveal: jest.fn(),
        };
        (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panel);
        const failure = jest.spyOn(ExportManager.prototype, 'initiateExportWithSelection').mockRejectedValue(new Error('export unavailable'));
        const showError = jest.spyOn(vscode.window, 'showErrorMessage').mockResolvedValue(undefined as never);

        try {
            new FullGridPanel(vscode.Uri.file('/test-extension'), {
                columns: ['ID'],
                rows: [[1]],
                totalRows: 1,
                limitReached: false,
                recordsAffected: undefined,
                sql: 'SELECT 1',
            });
            receive?.({ command: 'initiateExportWithSelection', data: {}, format: 'csv', destination: 'file' });
            await new Promise(resolve => setTimeout(resolve, 0));

            expect(showError).toHaveBeenCalledWith(expect.stringContaining('export unavailable'));
        } finally {
            failure.mockRestore();
            showError.mockRestore();
        }
    });

    it('inserts a copied cell value into the active editor', async () => {
        let receive: ((message: unknown) => void) | undefined;
        const panel = {
            webview: {
                cspSource: 'mock-csp',
                asWebviewUri: jest.fn((uri: unknown) => uri),
                html: '',
                postMessage: jest.fn().mockResolvedValue(true),
                onDidReceiveMessage: jest.fn((handler: (message: unknown) => void) => {
                    receive = handler;
                }),
            },
            reveal: jest.fn(),
        };
        (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panel);
        const insert = jest.fn();
        const position = new vscode.Position(0, 0);
        const editor = {
            document: { uri: vscode.Uri.file('/active.sql') },
            selection: new vscode.Selection(position, position),
            edit: jest.fn((callback: (builder: { insert: jest.Mock }) => void) => {
                callback({ insert });
                return Promise.resolve(true);
            }),
        };
        (vscode.window as typeof vscode.window & { activeTextEditor: unknown }).activeTextEditor =
            editor as unknown as vscode.TextEditor;

        try {
            new FullGridPanel(vscode.Uri.file('/test-extension'), {
                columns: ['NAME'],
                rows: [['Ada']],
                totalRows: 1,
                limitReached: false,
                recordsAffected: undefined,
                sql: 'SELECT NAME FROM PEOPLE',
            });
            receive?.({ command: 'insertCellContent', text: 'Ada', dataType: 'VARCHAR' });
            await new Promise(resolve => setTimeout(resolve, 0));

            expect(insert).toHaveBeenCalledWith(position, "'Ada'");
            expect(editor.selection.active).toBeInstanceOf(vscode.Position);
            expect(vscode.window.showTextDocument).toHaveBeenCalledWith(editor.document);
        } finally {
            (vscode.window as typeof vscode.window & { activeTextEditor: unknown }).activeTextEditor = undefined;
        }
    });

    it('opens Excel actions and keeps copy-as-excel as a clipboard export', async () => {
        let receive: ((message: unknown) => void) | undefined;
        const panel = {
            webview: {
                cspSource: 'mock-csp',
                asWebviewUri: jest.fn((uri: unknown) => uri),
                html: '',
                postMessage: jest.fn().mockResolvedValue(true),
                onDidReceiveMessage: jest.fn((handler: (message: unknown) => void) => {
                    receive = handler;
                }),
            },
            reveal: jest.fn(),
        };
        (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panel);
        const exportSpy = jest.spyOn(ExportManager.prototype, 'initiateExportWithSelection').mockResolvedValue(undefined);

        try {
            new FullGridPanel(vscode.Uri.file('/test-extension'), {
                columns: ['ID'],
                rows: [[1], [2]],
                totalRows: 2,
                limitReached: false,
                recordsAffected: undefined,
                sql: 'SELECT ID FROM PEOPLE',
            });
            receive?.({ command: 'openInExcelXlsx', data: { results: [{ rowIndices: [1], columnIds: ['0'] }] } });
            await new Promise(resolve => setTimeout(resolve, 0));
            receive?.({ command: 'openInExcel', data: { results: [{ rowIndices: [0], columnIds: ['0'] }] } });
            await new Promise(resolve => setTimeout(resolve, 0));
            receive?.({ command: 'copyAsExcel', data: { results: [{ rowIndices: [0], columnIds: ['0'] }] } });
            await new Promise(resolve => setTimeout(resolve, 0));

            expect(exportSpy).toHaveBeenNthCalledWith(
                1,
                expect.objectContaining({ sourceUri: 'notebook-full-grid', resultSetIndex: 0, rowIndices: [1], columnIds: ['0'] }),
                'xlsx',
                'open',
            );
            expect(exportSpy).toHaveBeenNthCalledWith(
                2,
                expect.objectContaining({ rowIndices: [0], columnIds: ['0'] }),
                'excel',
                'open',
            );
            expect(exportSpy).toHaveBeenNthCalledWith(
                3,
                expect.objectContaining({ rowIndices: [0], columnIds: ['0'] }),
                'excel',
                'temp',
            );
        } finally {
            exportSpy.mockRestore();
        }
    });

    it('reports a failed hydrate delivery instead of leaving the grid empty', async () => {
        let receive: ((message: unknown) => void) | undefined;
        const panel = {
            webview: {
                cspSource: 'mock-csp',
                asWebviewUri: jest.fn((uri: unknown) => uri),
                html: '',
                postMessage: jest.fn().mockRejectedValue(new Error('delivery failed')),
                onDidReceiveMessage: jest.fn((handler: (message: unknown) => void) => {
                    receive = handler;
                }),
            },
            reveal: jest.fn(),
        };
        (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panel);
        const showError = jest.spyOn(vscode.window, 'showErrorMessage').mockResolvedValue(undefined as never);

        try {
            new FullGridPanel(vscode.Uri.file('/test-extension'), {
                columns: ['ID'],
                rows: [[1]],
                totalRows: 1,
                limitReached: false,
                recordsAffected: undefined,
                sql: 'SELECT 1',
            });
            receive?.({ command: 'ready' });
            await new Promise(resolve => setTimeout(resolve, 0));

            expect(showError).toHaveBeenCalledWith(expect.stringContaining('delivery failed'));
        } finally {
            showError.mockRestore();
        }
    });
});
