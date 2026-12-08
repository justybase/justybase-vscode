jest.mock('vscode');

import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { SettingsView, validateJsonSettingValue } from '../views/settingsView';

describe('SettingsView webview shell', () => {
    beforeEach(() => {
        (SettingsView as unknown as { currentPanel?: { dispose(): void } }).currentPanel?.dispose();
        jest.clearAllMocks();
    });

    it('uses external media assets and a nonce-protected CSP', () => {
        const WebviewPanelMock = (vscode as unknown as {
            WebviewPanel: new () => vscode.WebviewPanel;
        }).WebviewPanel;
        const panel = new WebviewPanelMock();
        (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panel);
        const context = {
            extensionUri: vscode.Uri.file('/extension'),
            extensionPath: '/extension'
        } as vscode.ExtensionContext;

        SettingsView.createOrShow(context.extensionUri, context);

        expect(panel.webview.html).toContain('media/settingsView.css');
        expect(panel.webview.html).toContain('media/settingsView.js');
        expect(panel.webview.html).toContain("id=\"settingsConfig\"");
        expect(panel.webview.html).toMatch(/script-src mock-csp-source 'nonce-[A-Za-z0-9]+'/);
        expect(panel.webview.html).not.toContain('<style>');
        expect(panel.webview.html).toContain('type="module" src="webview-uri:///extension/media/settingsView.js"');
        expect(panel.webview.html).toContain('"id":"mcp-connection-name"');
        expect(panel.webview.html).toContain('"type":"select"');

        const settingsScript = fs.readFileSync(path.join(__dirname, '../../media/settingsView.js'), 'utf8');
        expect(settingsScript).toContain("'mcp': '<svg");
        expect(settingsScript).toContain('function renderMcpStatus()');
    });

    it('validates AI tool access updates from the webview', async () => {
        const WebviewPanelMock = (vscode as unknown as {
            WebviewPanel: new () => vscode.WebviewPanel;
        }).WebviewPanel;
        const panel = new WebviewPanelMock();
        (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panel);
        const context = {
            extensionUri: vscode.Uri.file('/extension'),
            extensionPath: '/extension'
        } as vscode.ExtensionContext;
        (vscode.workspace.getConfiguration as jest.Mock).mockReturnValue({
            get: jest.fn((_key: string, defaultValue?: unknown) => defaultValue),
            inspect: jest.fn(),
            update: jest.fn().mockResolvedValue(undefined)
        });

        SettingsView.createOrShow(context.extensionUri, context);

        const handler = (panel.webview.onDidReceiveMessage as jest.Mock).mock.calls[0]?.[0] as
            (message: unknown) => Promise<void>;
        expect(typeof handler).toBe('function');

        await handler({
            command: 'updateSetting',
            key: 'ai.tools',
            value: {
                copilot: { access: 'read-write', overrides: { execute_sql: 'read' } },
                writableConnections: ['Dev']
            }
        });
        expect(panel.webview.postMessage).toHaveBeenCalledWith(expect.objectContaining({
            command: 'settingUpdated',
            key: 'ai.tools',
            success: true
        }));

        await handler({
            command: 'updateSetting',
            key: 'ai.tools',
            value: { copilot: { overrides: { unknown_tool: 'off' } } }
        });
        expect(panel.webview.postMessage).toHaveBeenCalledWith(expect.objectContaining({
            command: 'settingUpdated',
            key: 'ai.tools',
            success: false
        }));
    });

    it('styles text settings with theme-aware input colors', () => {
        const css = fs.readFileSync(path.join(__dirname, '../../media/settingsView.css'), 'utf8');

        expect(css).toMatch(/\.text-input\s*\{[\s\S]*background:\s*var\(--bg-input\)/);
        expect(css).toMatch(/\.text-input\s*\{[\s\S]*color:\s*var\(--fg\)/);
    });

    it('derives panel accents and surfaces from VS Code theme variables', () => {
        const css = fs.readFileSync(path.join(__dirname, '../../media/settingsView.css'), 'utf8');

        expect(css).toContain('color-scheme: light dark;');
        expect(css).toMatch(/--accent:\s*var\(--vscode-focusBorder/);
        expect(css).toMatch(/--danger:\s*var\(--vscode-errorForeground/);
        expect(css).toMatch(/--bg-sidebar:\s*var\(--vscode-sideBar-background/);
        expect(css).toMatch(/--bg-card-hover:\s*var\(--vscode-list-hoverBackground/);
        expect(css).toContain('@media (prefers-reduced-motion: reduce)');
        expect(css).not.toContain('rgba(255,255,255,0.03)');
    });

    it('keeps the custom settings registry in parity with the extension manifest', () => {
        const WebviewPanelMock = (vscode as unknown as {
            WebviewPanel: new () => vscode.WebviewPanel;
        }).WebviewPanel;
        const panel = new WebviewPanelMock();
        (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panel);
        const context = {
            extensionUri: vscode.Uri.file('/extension'),
            extensionPath: '/extension'
        } as vscode.ExtensionContext;

        SettingsView.createOrShow(context.extensionUri, context);

        const configMatch = panel.webview.html.match(
            /<script id="settingsConfig" type="application\/json">([\s\S]*?)<\/script>/
        );
        expect(configMatch).not.toBeNull();
        const config = JSON.parse(configMatch?.[1] ?? '{}') as {
            sections: { id: string; settings: { configKey?: string; action?: string }[] }[];
        };
        expect(config.sections.length).toBeGreaterThan(0);
        expect(config.sections.every(section => section.settings.length > 0)).toBe(true);

        const configuredKeys = new Set(
            config.sections.flatMap(section =>
                section.settings
                    .map(setting => setting.configKey)
                    .filter((key): key is string => Boolean(key))
            )
        );
        const manifestKeys = Object.keys(
            (require('../../package.json') as {
                contributes: { configuration: { properties: Record<string, unknown> } };
            }).contributes.configuration.properties
        ).map(key => key.replace(/^justybase\./, ''));
        expect(configuredKeys).toEqual(new Set(manifestKeys));
        const joinKnowledge = config.sections.find(section => section.id === 'join-knowledge');
        expect(joinKnowledge?.settings.some(setting => setting.action === 'openJoinKnowledge')).toBe(true);
        expect(joinKnowledge?.settings.map(setting => setting.configKey).filter(Boolean)).toEqual(
            expect.arrayContaining([
                'sql.joinNameHeuristics',
                'sql.joinKnowledgeIndex',
                'sql.joinKnowledgeIndexGitWindowDays',
                'sql.personalizeFromObjects',
                'sql.joinRelations',
            ])
        );
    });

    it('ships documented JOIN examples for the JSON settings', () => {
        const WebviewPanelMock = (vscode as unknown as {
            WebviewPanel: new () => vscode.WebviewPanel;
        }).WebviewPanel;
        const panel = new WebviewPanelMock();
        (vscode.window.createWebviewPanel as jest.Mock).mockReturnValue(panel);
        const context = {
            extensionUri: vscode.Uri.file('/extension'),
            extensionPath: '/extension'
        } as vscode.ExtensionContext;

        SettingsView.createOrShow(context.extensionUri, context);

        const configMatch = panel.webview.html.match(
            /<script id="settingsConfig" type="application\/json">([\s\S]*?)<\/script>/
        );
        const config = JSON.parse(configMatch?.[1] ?? '{}') as {
            sections: {
                settings: {
                    configKey?: string;
                    jsonKind?: string;
                    jsonExample?: ({ columns?: unknown[] } & Record<string, unknown>)[];
                }[];
            }[];
        };
        const settings = config.sections.flatMap(section => section.settings);

        const relations = settings.find(setting => setting.configKey === 'sql.joinRelations');
        expect(relations?.jsonKind).toBe('objectArray');
        expect(relations?.jsonExample).toHaveLength(1);
        expect(relations?.jsonExample?.[0]).toMatchObject({
            left: { database: 'ANALYTICS', schema: 'PUBLIC', table: 'CUSTOMER' },
            right: { database: 'ANALYTICS', schema: 'PUBLIC', table: 'ORDERS' }
        });
        expect(relations?.jsonExample?.[0]?.columns).toHaveLength(2);
        expect(() => validateJsonSettingValue(relations?.jsonExample, 'objectArray')).not.toThrow();

        const aliases = settings.find(setting => setting.configKey === 'sql.joinAliases');
        expect(aliases?.jsonKind).toBe('objectArray');
        expect(aliases?.jsonExample?.[0]).toMatchObject({
            table: { schema: 'PUBLIC', table: 'ORDERS' },
            alias: 'ord'
        });
        expect(() => validateJsonSettingValue(aliases?.jsonExample, 'objectArray')).not.toThrow();
    });

    it('validates JSON-backed setting values before configuration updates', () => {
        expect(() => validateJsonSettingValue(['--flag', 'value'], 'array')).not.toThrow();
        expect(() => validateJsonSettingValue([{ table: { schema: 'ADMIN', table: 'ORDERS' }, alias: 'O' }], 'objectArray')).not.toThrow();
        expect(() => validateJsonSettingValue({ NZ001: 'warning' }, 'severityMap')).not.toThrow();
        expect(() => validateJsonSettingValue(['--flag', 42], 'array')).toThrow(/array of strings/);
        expect(() => validateJsonSettingValue([{ table: 'ORDERS' }, null], 'objectArray')).toThrow(/array of objects/);
        expect(() => validateJsonSettingValue({ NZ001: 'verbose' }, 'severityMap')).toThrow(/error, warning/);
        expect(() => validateJsonSettingValue([], 'severityMap')).toThrow(/JSON object/);
    });
});
