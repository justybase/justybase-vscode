import * as vscode from 'vscode';
import type { LoginPanelInboundMessage, LoginPanelOutboundMessage } from '../contracts/webview';
import {
    isWebviewCommandMessage,
    isWebviewMessageRecord,
} from '../contracts/webviews';
import type {
    DatabaseConnectionFieldOption,
    DatabaseConnectionFieldSchema,
    DatabaseConnectionFormSchema,
    DatabaseConnectionOptionValue,
    DatabaseDialect,
    DatabaseKind
} from '../contracts/database';
import { resolveConnectionDatabaseKind } from '../core/connectionFactory';
import { allAvailableDialects } from '../dialects';
import { createStandardConnectionForm } from '../core/connectionFormBuilder';
import { ConnectionManager, ConnectionDetails } from '../core/connectionManager';
import {
    databaseTunnelSecretChangeMessage,
    isDatabaseTunnelRelayChanged,
    normalizeDatabaseTunnelConfig,
} from '../core/databaseTunnel';
import { getConnectionAccentOptions } from '../utils/connectionAccent';
import { getDialectIconWebviewUri } from '../utils/dialectIcons';
import { detectFileDataFormat } from '../services/fileConnectionProfileService';

interface LoginPanelDialectDefinition {
    kind: DatabaseKind;
    displayName: string;
    defaultPort?: number;
    supportsRawTcpTunnel?: boolean;
    supportsTunnelServiceLogin?: boolean;
    connectionForm: DatabaseConnectionFormSchema;
}

function buildFallbackConnectionForm(defaultPort?: number): DatabaseConnectionFormSchema {
    return createStandardConnectionForm({ defaultPort });
}

function getLoginPanelDialects(): LoginPanelDialectDefinition[] {
    // Use all available dialects for the login panel, not just registered ones
    // This allows users to see all database options even if their extensions aren't installed yet
    return allAvailableDialects.map((dialect: DatabaseDialect) => ({
        kind: dialect.kind,
        displayName: dialect.displayName,
        defaultPort: dialect.defaultPort,
        supportsRawTcpTunnel: dialect.supportsRawTcpTunnel,
        supportsTunnelServiceLogin: dialect.supportsTunnelServiceLogin,
        connectionForm: dialect.connectionForm ?? buildFallbackConnectionForm(dialect.defaultPort)
    }));
}

function escapeHtml(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function getConnectionFieldValue(
    details: Partial<ConnectionDetails>,
    field: DatabaseConnectionFieldSchema
): DatabaseConnectionOptionValue | undefined {
    if (field.storage === 'options') {
        return details.options?.[field.key];
    }

    return (details as Record<string, DatabaseConnectionOptionValue | undefined>)[field.key];
}

function renderFieldDescription(description?: string): string {
    if (!description) {
        return '';
    }

    return `<div class="form-hint">${escapeHtml(description)}</div>`;
}

function renderFieldOptions(
    options: readonly DatabaseConnectionFieldOption[] | undefined,
    selectedValue: string
): string {
    return (options ?? []).map(option => {
        const isSelected = option.value === selectedValue ? ' selected' : '';
        return `<option value="${escapeHtml(option.value)}"${isSelected}>${escapeHtml(option.label)}</option>`;
    }).join('');
}

function renderAccentOptions(selectedAccentColor?: string): string {
    const normalizedAccent = selectedAccentColor?.trim().toLowerCase() ?? '';
    const optionMarkup = getConnectionAccentOptions().map(option => {
        const isSelected = option.id === normalizedAccent ? ' selected' : '';
        return `<option value="${escapeHtml(option.id)}"${isSelected}>${escapeHtml(option.label)}</option>`;
    }).join('');

    const noneSelected = normalizedAccent.length === 0 ? ' selected' : '';
    return `<option value=""${noneSelected}>None</option>${optionMarkup}`;
}

function renderConnectionField(
    field: DatabaseConnectionFieldSchema,
    value?: DatabaseConnectionOptionValue
): string {
    const layoutClass = field.layout === 'half' ? 'field-half' : 'field-full';
    const description = renderFieldDescription(field.description);
    const valueText = value === undefined || value === null ? '' : String(value);
    const requiredMarker = field.required ? ' <span class="required-marker">*</span>' : '';

    if (field.type === 'checkbox') {
        const checked = value === true || valueText === 'true' ? ' checked' : '';
        return [
            `<div class="form-group ${layoutClass} checkbox-group">`,
            `    <label class="checkbox-label" for="${escapeHtml(field.key)}">`,
            `        <input type="checkbox" id="${escapeHtml(field.key)}"${checked}>`,
            `        <span>${escapeHtml(field.label)}${requiredMarker}</span>`,
            '    </label>',
            `    ${description}`,
            '</div>'
        ].join('\n');
    }

    const placeholder = field.placeholder ? ` placeholder="${escapeHtml(field.placeholder)}"` : '';
    const min = field.min !== undefined ? ` min="${field.min}"` : '';
    const max = field.max !== undefined ? ` max="${field.max}"` : '';
    const valueAttribute = valueText.length > 0 ? ` value="${escapeHtml(valueText)}"` : '';

    let inputMarkup: string;
    if (field.type === 'select') {
        inputMarkup = `<select id="${escapeHtml(field.key)}">${renderFieldOptions(field.options, valueText)}</select>`;
    } else if (field.type === 'file') {
        inputMarkup = [
            '<div class="file-field-row">',
            `    <input type="text" id="${escapeHtml(field.key)}"${placeholder}${valueAttribute}>`,
            `    <button type="button" class="file-browse-btn" data-field-key="${escapeHtml(field.key)}" title="Browse for a file">Browse</button>`,
            '</div>'
        ].join('\n');
    } else {
        const inputType = field.type === 'number' ? 'number' : field.type;
        inputMarkup =
            `<input type="${inputType}" id="${escapeHtml(field.key)}"${placeholder}${valueAttribute}${min}${max}>`;
    }

    return [
        `<div class="form-group ${layoutClass}">`,
        `    <label for="${escapeHtml(field.key)}">${escapeHtml(field.label)}${requiredMarker}</label>`,
        `    ${inputMarkup}`,
        `    ${description}`,
        '</div>'
    ].join('\n');
}

function renderConnectionFields(
    form: DatabaseConnectionFormSchema,
    details: Partial<ConnectionDetails> = {}
): string {
    return form.fields
        .map(field => {
            const value = getConnectionFieldValue(details, field);
            return renderConnectionField(field, value ?? field.defaultValue);
        })
        .join('\n');
}

export class LoginPanel {
    public static currentPanel: LoginPanel | undefined;
    private readonly _panel: vscode.WebviewPanel;
    private _disposables: vscode.Disposable[] = [];
    private readonly _dialects: LoginPanelDialectDefinition[];
    private readonly _defaultDialect: LoginPanelDialectDefinition;

    private constructor(
        panel: vscode.WebviewPanel,
        private extensionUri: vscode.Uri,
        private connectionManager: ConnectionManager
    ) {
        this._panel = panel;
        this._dialects = getLoginPanelDialects();
        this._defaultDialect = this._dialects[0];
        this._panel.onDidDispose(() => this.dispose(), null, this._disposables);

        this._panel.webview.onDidReceiveMessage(
            async (raw: unknown) => {
                if (!isWebviewCommandMessage<LoginPanelInboundMessage>(raw)) {
                    return;
                }
                const message = raw;
                switch (message.command) {
                    case 'save': {
                        try {
                            if (!isWebviewMessageRecord(message.data)) {
                                throw new Error('Invalid connection payload.');
                            }
                            const originalName = typeof message.originalName === 'string' ? message.originalName : undefined;
                            const passwordChanged = message.passwordChanged === true;
                            const tunnelToken = typeof message.data.tunnelToken === 'string'
                                ? message.data.tunnelToken
                                : undefined;
                            const clearTunnelToken = message.data.clearTunnelToken === true;
                            const data = await this._preserveStoredPassword(
                                this._normalizeIncomingConnection(message.data),
                                originalName,
                                passwordChanged
                            );
                            const validationError = this._validateConnectionData(data, true);
                            if (validationError) {
                                vscode.window.showErrorMessage(validationError);
                                return;
                            }
                            const tunnelTokenError = await this._validateTunnelTokenForRelayChange(
                                data,
                                originalName,
                                tunnelToken,
                            );
                            if (tunnelTokenError) {
                                vscode.window.showErrorMessage(tunnelTokenError);
                                return;
                            }

                            const renamed = Boolean(
                                originalName
                                && originalName.trim() !== data.name?.trim(),
                            );
                            if (tunnelToken !== undefined || clearTunnelToken || renamed) {
                                await this.connectionManager.saveConnection(
                                    data,
                                    tunnelToken,
                                    clearTunnelToken,
                                    renamed ? originalName : undefined,
                                );
                            } else {
                                await this.connectionManager.saveConnection(data);
                            }
                            const savedMessage = data.dbType === 'access'
                                ? `Connection '${data.name}' saved. Reconnect any open Access SQL tab for the new read/write mode.`
                                : `Connection '${data.name}' saved and activated!`;
                            vscode.window.showInformationMessage(savedMessage);
                            await this.sendConnectionsToWebview();
                            await this._postMessage({ command: 'clearTunnelTokenField' });
                        } catch (e: unknown) {
                            const errorMsg = e instanceof Error ? e.message : String(e);
                            vscode.window.showErrorMessage(`Error saving: ${errorMsg}`);
                        }
                        return;
                    }
                    case 'delete': {
                        try {
                            if (typeof message.name !== 'string' || !message.name.trim()) {
                                throw new Error('Invalid connection name.');
                            }
                            const result = await vscode.window.showWarningMessage(
                                `Are you sure you want to delete '${message.name}'?`,
                                { modal: true },
                                'Yes',
                                'No'
                            );
                            if (result === 'Yes') {
                                await this.connectionManager.deleteConnection(message.name);
                                vscode.window.showInformationMessage(`Connection '${message.name}' deleted.`);
                                await this.sendConnectionsToWebview();
                            }
                        } catch (e: unknown) {
                            const errorMsg = e instanceof Error ? e.message : String(e);
                            vscode.window.showErrorMessage(`Error deleting: ${errorMsg}`);
                        }
                        return;
                    }
                    case 'test': {
                        try {
                            if (!isWebviewMessageRecord(message.data)) {
                                throw new Error('Invalid connection payload.');
                            }
                            const originalName = typeof message.originalName === 'string' ? message.originalName : undefined;
                            const passwordChanged = message.passwordChanged === true;
                            const tunnelToken = typeof message.data.tunnelToken === 'string'
                                ? message.data.tunnelToken
                                : undefined;
                            const clearTunnelToken = message.data.clearTunnelToken === true;
                            const data = await this._preserveStoredPassword(
                                this._normalizeIncomingConnection(message.data),
                                originalName,
                                passwordChanged
                            );
                            const validationError = this._validateConnectionData(data, false);
                            if (validationError) {
                                vscode.window.showErrorMessage(validationError);
                                return;
                            }
                            const tunnelTokenError = await this._validateTunnelTokenForRelayChange(
                                data,
                                originalName,
                                tunnelToken,
                            );
                            if (tunnelTokenError) {
                                vscode.window.showErrorMessage(tunnelTokenError);
                                return;
                            }

                            vscode.window.showInformationMessage('Testing connection...');
                            if (tunnelToken !== undefined || clearTunnelToken) {
                                await this.connectionManager.testConnection(data, tunnelToken, clearTunnelToken);
                            } else {
                                await this.connectionManager.testConnection(data);
                            }
                            vscode.window.showInformationMessage('Connection successful!');
                        } catch (e: unknown) {
                            const errorMsg = e instanceof Error ? e.message : String(e);
                            vscode.window.showErrorMessage(`Connection failed: ${errorMsg}`);
                        }
                        return;
                    }
                    case 'loadConnections':
                        await this.sendConnectionsToWebview();
                        return;
                    case 'browseFile': {
                        try {
                            const isDuckDbDatabase = message.dialectKind === 'duckdb' && message.fieldKey === 'database';
                            const isPemCertificate =
                                message.fieldKey === 'netezzaSslRootCert' || message.fieldKey === 'sslRootCert';
                            const result = await vscode.window.showOpenDialog({
                                canSelectMany: false,
                                canSelectFolders: false,
                                openLabel: isDuckDbDatabase
                                    ? 'Select DuckDB Database'
                                    : isPemCertificate
                                        ? 'Select CA Certificate'
                                        : 'Select File',
                                filters: isDuckDbDatabase ? {
                                    'DuckDB databases': ['duckdb', 'db', 'ddb'],
                                    'All files': ['*'],
                                } : isPemCertificate ? {
                                    'PEM certificates': ['pem', 'crt', 'cer'],
                                    'All files': ['*'],
                                } : {
                                    'Data files': ['xlsx', 'xlsb', 'csv', 'tsv', 'parquet', 'avro'],
                                    'Access databases': ['mdb', 'accdb'],
                                    'All files': ['*'],
                                },
                            });
                            const path = result?.[0]?.fsPath;
                            await this._postMessage({
                                command: 'browseFileResult',
                                fieldKey: typeof message.fieldKey === 'string' ? message.fieldKey : 'filePath',
                                path,
                            });
                        } catch (e: unknown) {
                            const errorMsg = e instanceof Error ? e.message : String(e);
                            vscode.window.showErrorMessage(`File picker failed: ${errorMsg}`);
                        }
                        return;
                    }
                }
            },
            null,
            this._disposables
        );

        this._disposables.push(this.connectionManager.onDidChangeConnections(() => {
            void this.sendConnectionsToWebview();
        }));
        this._disposables.push(this.connectionManager.onDidChangeActiveConnection(() => {
            void this.sendConnectionsToWebview();
        }));

        this._panel.webview.html = this._getHtmlForWebview(this._panel.webview);
    }

    private _getDialectDefinition(kind?: string | DatabaseKind): LoginPanelDialectDefinition {
        const normalizedKind = resolveConnectionDatabaseKind(kind);
        return this._dialects.find(dialect => dialect.kind === normalizedKind) ?? this._defaultDialect;
    }

    private _normalizeOptions(options: ConnectionDetails['options'] | undefined): ConnectionDetails['options'] {
        if (!options) {
            return undefined;
        }

        const entries = Object.entries(options).filter(([, value]) => value !== undefined);
        return entries.length > 0 ? Object.fromEntries(entries) : undefined;
    }

    private _normalizeIncomingConnection(data: Partial<ConnectionDetails>): ConnectionDetails {
        const dialect = this._getDialectDefinition(data.dbType);
        const normalizedOptions = this._normalizeOptions(data.options);
        const filePath = (data as { filePath?: string }).filePath ?? data.database ?? '';
        if (dialect.kind === 'file' && detectFileDataFormat(filePath) === 'access' && normalizedOptions) {
            delete normalizedOptions.editable;
        }
        if (normalizedOptions && dialect.kind === 'db2') {
            const clientCodepage = typeof normalizedOptions.clientCodepage === 'string'
                ? normalizedOptions.clientCodepage.trim()
                : undefined;
            if (clientCodepage) {
                normalizedOptions.clientCodepage = clientCodepage;
                normalizedOptions.clientCodepageExplicit = true;
            } else {
                delete normalizedOptions.clientCodepage;
                delete normalizedOptions.clientCodepageExplicit;
            }
        }
        const normalizedDatabase =
            dialect.kind === 'file' || dialect.kind === 'access'
                ? filePath.trim()
                : (dialect.kind === 'sqlite' || dialect.kind === 'duckdb')
                    && normalizedOptions?.mode === 'memory'
                    && (!data.database || data.database.trim() === '')
                    ? ':memory:'
                    : data.database ?? '';

        return {
            name: data.name ?? '',
            host: data.host ?? '',
            port: typeof data.port === 'number' && Number.isFinite(data.port) ? data.port : undefined,
            database: normalizedDatabase,
            user: data.user ?? '',
            password: data.password,
            ...(normalizedOptions ? { options: normalizedOptions } : {}),
            ...(data.tunnel ? { tunnel: data.tunnel } : {}),
            // Keep the picker key so required-field validation sees the value.
            ...(dialect.kind === 'file' || dialect.kind === 'access' ? { filePath: filePath.trim() } : {}),
            dbType: dialect.kind,
            accentColor: data.accentColor
        } as ConnectionDetails & { filePath?: string };
    }

    private async _preserveStoredPassword(
        data: ConnectionDetails,
        originalName: string | undefined,
        passwordChanged: boolean
    ): Promise<ConnectionDetails> {
        if (passwordChanged || (typeof data.password === 'string' && data.password.length > 0)) {
            return data;
        }

        const candidateNames = Array.from(
            new Set(
                [originalName, data.name].filter((name): name is string => typeof name === 'string' && name.trim().length > 0)
            )
        );

        for (const candidateName of candidateNames) {
            const existing = await this.connectionManager.getConnection(candidateName);
            if (existing && existing.password !== undefined) {
                return {
                    ...data,
                    password: existing.password
                };
            }
        }

        return data;
    }

    private async _validateTunnelTokenForRelayChange(
        data: ConnectionDetails,
        originalName: string | undefined,
        tunnelToken: string | undefined,
    ): Promise<string | undefined> {
        if (!data.tunnel || !originalName || tunnelToken?.trim()) {
            return undefined;
        }

        const existing = await this.connectionManager.getConnection(originalName);
        if (existing?.tunnel && isDatabaseTunnelRelayChanged(existing.tunnel, data.tunnel)) {
            return databaseTunnelSecretChangeMessage(existing.tunnel, data.tunnel);
        }

        return undefined;
    }

    private _sanitizeConnectionForWebview(connection: ConnectionDetails): ConnectionDetails {
        const options = connection.options ? { ...connection.options } : undefined;
        if (options) {
            const clientCodepage = typeof options.clientCodepage === 'string' ? options.clientCodepage.trim() : undefined;
            const clientCodepageExplicit = options.clientCodepageExplicit === true;

            delete options.clientCodepageExplicit;

            if (resolveConnectionDatabaseKind(connection.dbType) === 'db2' && clientCodepage === '1208' && !clientCodepageExplicit) {
                delete options.clientCodepage;
            }
        }

        return {
            ...connection,
            password: undefined,
            ...(options && Object.keys(options).length > 0 ? { options } : { options: undefined })
        };
    }

    private _getNumericValidationMessage(field: DatabaseConnectionFieldSchema): string {
        if (field.min !== undefined && field.max !== undefined) {
            return `Valid ${field.label} is required (${field.min}-${field.max})`;
        }

        return `Valid ${field.label} is required`;
    }

    private _hasRequiredFieldValue(
        value: DatabaseConnectionOptionValue | undefined,
        field: DatabaseConnectionFieldSchema
    ): boolean {
        if (field.type === 'checkbox') {
            return value !== undefined;
        }

        if (typeof value === 'number') {
            return Number.isFinite(value);
        }

        if (typeof value === 'boolean') {
            return true;
        }

        return typeof value === 'string' ? value.trim().length > 0 : value !== undefined;
    }

    private _validateConnectionData(data: Partial<ConnectionDetails>, requireName: boolean): string | undefined {
        if (requireName && (!data.name || data.name.trim() === '')) {
            return 'Connection Name is required';
        }

        const dialect = this._getDialectDefinition(data.dbType);
        for (const field of dialect.connectionForm.fields) {
            const value = getConnectionFieldValue(data, field);

            if (field.type === 'number') {
                const hasNumericValue = value !== undefined && value !== null && value !== '';
                if (!hasNumericValue) {
                    if (field.required) {
                        return this._getNumericValidationMessage(field);
                    }
                    continue;
                }

                const numericValue = typeof value === 'number' ? value : Number(value);
                if (
                    !Number.isFinite(numericValue)
                    || (field.min !== undefined && numericValue < field.min)
                    || (field.max !== undefined && numericValue > field.max)
                ) {
                    return this._getNumericValidationMessage(field);
                }
                continue;
            }

            if (field.required && !this._hasRequiredFieldValue(value, field)) {
                return `${field.label} is required`;
            }
        }

        if (data.tunnel) {
            if (!dialect.supportsRawTcpTunnel) {
                return `${dialect.displayName} does not support transparent TCP tunnels`;
            }
            if (data.tunnel.auth === 'service-login' && !dialect.supportsTunnelServiceLogin) {
                return `${dialect.displayName} does not support service login through a tunnel`;
            }
            try {
                normalizeDatabaseTunnelConfig(data.tunnel);
            } catch (error: unknown) {
                return error instanceof Error ? error.message : String(error);
            }
            if (data.host?.trim() !== '127.0.0.1') {
                return 'Host must be 127.0.0.1 when a TCP tunnel is enabled';
            }
            if (data.port !== data.tunnel.localPort) {
                return 'Port must match the TCP tunnel local port';
            }
        }

        return undefined;
    }

    private async sendConnectionsToWebview() {
        const connections = (await this.connectionManager.getConnections()).map(connection =>
            this._sanitizeConnectionForWebview(connection)
        );
        const activeName = this.connectionManager.getActiveConnectionName() ?? undefined;
        await this._postMessage({ command: 'updateConnections', connections, activeName });
    }

    private _postMessage(message: LoginPanelOutboundMessage): Thenable<boolean> {
        return this._panel.webview.postMessage(message);
    }

    public static createOrShow(extensionUri: vscode.Uri, connectionManager: ConnectionManager) {
        const column = vscode.window.activeTextEditor ? vscode.window.activeTextEditor.viewColumn : undefined;

        if (LoginPanel.currentPanel) {
            LoginPanel.currentPanel._panel.reveal(column);
            return;
        }

        const panel = vscode.window.createWebviewPanel(
            'netezzaLogin',
            'Connect to Database',
            column || vscode.ViewColumn.One,
            {
                enableScripts: true,
                retainContextWhenHidden: true
            }
        );

        LoginPanel.currentPanel = new LoginPanel(panel, extensionUri, connectionManager);
    }

    public static createNew(extensionUri: vscode.Uri, connectionManager: ConnectionManager) {
        if (LoginPanel.currentPanel) {
            LoginPanel.currentPanel.dispose();
        }

        const column = vscode.window.activeTextEditor ? vscode.window.activeTextEditor.viewColumn : undefined;

        const panel = vscode.window.createWebviewPanel(
            'netezzaLogin',
            'Connect to Database',
            column || vscode.ViewColumn.One,
            {
                enableScripts: true,
                retainContextWhenHidden: true
            }
        );

        LoginPanel.currentPanel = new LoginPanel(panel, extensionUri, connectionManager);
    }

    public dispose() {
        LoginPanel.currentPanel = undefined;
        this._panel.dispose();
        while (this._disposables.length) {
            const x = this._disposables.pop();
            if (x) {
                x.dispose();
            }
        }
    }

    private _getHtmlForWebview(webview: vscode.Webview) {
        const defaultIconUri = getDialectIconWebviewUri(webview, this.extensionUri, this._defaultDialect.kind);
        const dialectIconUris = JSON.stringify(
            Object.fromEntries(
                this._dialects.map(dialect => [
                    dialect.kind,
                    String(getDialectIconWebviewUri(webview, this.extensionUri, dialect.kind))
                ])
            )
        );
        const accentOptions = JSON.stringify(getConnectionAccentOptions());
        const accentOptionsMarkup = renderAccentOptions();
        const sqliteFilePlaceholder = JSON.stringify('Existing or new SQLite file (for example C:\\data\\sample.db)');
        const duckdbFilePlaceholder = JSON.stringify('Existing or new DuckDB file (for example C:\\data\\analytics.duckdb)');
        const dialectOptions = this._dialects.map(dialect =>
            `<option value="${escapeHtml(dialect.kind)}">${escapeHtml(dialect.displayName)}</option>`
        ).join('');
        const dialectsJson = JSON.stringify(this._dialects);
        const initialFieldsHtml = renderConnectionFields(this._defaultDialect.connectionForm);

        return `<!DOCTYPE html>
        <html lang="en">
        <head>
            <meta charset="UTF-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <title>Connect to Database</title>
            <style>
                :root {
                    --container-paddding: 20px;
                    --input-padding-vertical: 6px;
                    --input-padding-horizontal: 8px;
                    --input-margin-vertical: 4px;
                    --input-margin-horizontal: 0;
                }
                body {
                    font-family: var(--vscode-font-family);
                    padding: 0;
                    margin: 0;
                    color: var(--vscode-foreground);
                    background-color: var(--vscode-editor-background);
                    display: flex;
                    height: 100vh;
                    overflow: hidden;
                }

                .sidebar {
                    width: 260px;
                    background-color: var(--vscode-sideBar-background);
                    border-right: 1px solid var(--vscode-panel-border);
                    display: flex;
                    flex-direction: column;
                    flex-shrink: 0;
                    user-select: none;
                }
                .sidebar-header {
                    padding: 10px 15px;
                    display: flex;
                    justify-content: space-between;
                    align-items: center;
                    border-bottom: 1px solid var(--vscode-panel-border);
                    background-color: var(--vscode-sideBarSectionHeader-background);
                }
                .sidebar-title {
                    font-weight: bold;
                    font-size: 11px;
                    text-transform: uppercase;
                    color: var(--vscode-sideBarTitle-foreground);
                }
                .connection-list {
                    flex: 1;
                    overflow-y: auto;
                    padding: 0;
                }
                .connection-item {
                    padding: 8px 15px;
                    cursor: pointer;
                    display: flex;
                    align-items: center;
                    border-left: 3px solid transparent;
                    color: var(--vscode-sideBar-foreground);
                }
                .connection-item:hover {
                    background-color: var(--vscode-list-hoverBackground);
                }
                .connection-item.active {
                    background-color: var(--vscode-list-activeSelectionBackground);
                    color: var(--vscode-list-activeSelectionForeground);
                    border-left-color: var(--vscode-focusBorder);
                }
                .connection-item .name {
                    flex: 1;
                    overflow: hidden;
                    text-overflow: ellipsis;
                    white-space: nowrap;
                    display: flex;
                    align-items: center;
                    gap: 8px;
                }
                .connection-item .status {
                    font-size: 0.8em;
                    margin-left: 5px;
                    opacity: 0.7;
                }
                .connection-accent,
                .accent-preview {
                    width: 14px;
                    height: 14px;
                    border-radius: 999px;
                    border: 1px solid rgba(255, 255, 255, 0.15);
                    display: inline-block;
                    flex-shrink: 0;
                }
                .accent-preview {
                    width: 18px;
                    height: 18px;
                }
                .dialect-badge {
                    display: inline-flex;
                    align-items: center;
                    padding: 2px 6px;
                    border-radius: 999px;
                    background: var(--vscode-badge-background);
                    color: var(--vscode-badge-foreground);
                    font-size: 10px;
                    line-height: 1.4;
                }

                .main {
                    flex: 1;
                    padding: 40px;
                    overflow-y: auto;
                    display: flex;
                    justify-content: center;
                    align-items: flex-start;
                }
                .form-container {
                    width: 100%;
                    max-width: 520px;
                    background-color: var(--vscode-editorWidget-background);
                    border: 1px solid var(--vscode-widget-border);
                    padding: 30px;
                    border-radius: 4px;
                    box-shadow: 0 4px 6px rgba(0, 0, 0, 0.1);
                }

                h2 {
                    margin-top: 0;
                    margin-bottom: 6px;
                    font-size: 1.4em;
                    font-weight: 500;
                    display: flex;
                    align-items: center;
                    gap: 10px;
                }
                .form-subtitle {
                    margin-bottom: 25px;
                    padding-bottom: 10px;
                    border-bottom: 1px solid var(--vscode-panel-border);
                    color: var(--vscode-descriptionForeground);
                    font-size: 12px;
                }
                .form-grid {
                    display: grid;
                    grid-template-columns: repeat(2, minmax(0, 1fr));
                    gap: 0 15px;
                }
                .form-group {
                    margin-bottom: 18px;
                }
                .field-full {
                    grid-column: 1 / -1;
                }
                .field-half {
                    grid-column: span 1;
                }
                .form-hint {
                    margin-top: 6px;
                    font-size: 12px;
                    color: var(--vscode-descriptionForeground);
                }
                .tunnel-section {
                    padding: 14px;
                    border: 1px solid var(--vscode-panel-border);
                    border-radius: 4px;
                    background: var(--vscode-textCodeBlock-background);
                }
                .tunnel-disclosure {
                    margin-top: 10px;
                }
                .tunnel-disclosure > summary {
                    color: var(--vscode-textLink-foreground);
                    cursor: pointer;
                    font-size: 12px;
                    user-select: none;
                }
                .tunnel-disclosure[open] > summary {
                    margin-bottom: 10px;
                }
                .tunnel-optional {
                    color: var(--vscode-descriptionForeground);
                    font-weight: normal;
                }
                .tunnel-title {
                    margin-bottom: 12px;
                    font-weight: 600;
                }
                .tunnel-fields {
                    display: grid;
                    grid-template-columns: repeat(2, minmax(0, 1fr));
                    gap: 0 15px;
                    margin-top: 12px;
                }
                .file-field-row {
                    display: flex;
                    align-items: center;
                    gap: 6px;
                }
                .file-field-row input {
                    flex: 1;
                    min-width: 0;
                }
                .file-browse-btn {
                    flex-shrink: 0;
                    padding: 5px 12px;
                    border: 1px solid var(--vscode-button-border, var(--vscode-panel-border));
                    border-radius: 3px;
                    background: var(--vscode-button-secondaryBackground, var(--vscode-input-background));
                    color: var(--vscode-button-secondaryForeground, var(--vscode-editor-foreground));
                    cursor: pointer;
                    font-size: 12px;
                    font-family: inherit;
                    white-space: nowrap;
                }
                .file-browse-btn:hover {
                    background: var(--vscode-button-secondaryHoverBackground, var(--vscode-list-hoverBackground));
                }
                .accent-input-row {
                    display: flex;
                    align-items: center;
                    gap: 12px;
                }
                .checkbox-group {
                    display: flex;
                    flex-direction: column;
                    justify-content: center;
                }
                .checkbox-label {
                    display: inline-flex;
                    align-items: center;
                    gap: 8px;
                    margin-bottom: 0;
                    font-weight: 600;
                    color: var(--vscode-foreground);
                }
                .checkbox-label input {
                    width: auto;
                }
                .required-marker {
                    color: var(--vscode-errorForeground);
                }

                label {
                    display: block;
                    margin-bottom: 6px;
                    font-weight: 600;
                    font-size: 12px;
                    color: var(--vscode-input-placeholderForeground);
                    display: flex;
                    align-items: center;
                    gap: 6px;
                }

                input, select {
                    width: 100%;
                    padding: 8px 10px;
                    box-sizing: border-box;
                    background: var(--vscode-input-background);
                    color: var(--vscode-input-foreground);
                    border: 1px solid var(--vscode-input-border);
                    border-radius: 2px;
                    font-family: inherit;
                    font-size: 13px;
                }
                input:focus, select:focus {
                    border-color: var(--vscode-focusBorder);
                    outline: 1px solid var(--vscode-focusBorder);
                }

                .actions {
                    margin-top: 30px;
                    display: flex;
                    gap: 12px;
                    padding-top: 20px;
                    border-top: 1px solid var(--vscode-panel-border);
                }
                button {
                    background: var(--vscode-button-background);
                    color: var(--vscode-button-foreground);
                    padding: 8px 16px;
                    border: none;
                    cursor: pointer;
                    border-radius: 2px;
                    font-size: 13px;
                    font-weight: 500;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                }
                button:hover {
                    background: var(--vscode-button-hoverBackground);
                }
                button.secondary {
                    background: var(--vscode-button-secondaryBackground);
                    color: var(--vscode-button-secondaryForeground);
                }
                button.secondary:hover {
                    background: var(--vscode-button-secondaryHoverBackground);
                }
                button.danger {
                    background: var(--vscode-errorForeground);
                    color: white;
                }
                button.icon-btn {
                    padding: 4px;
                    background: transparent;
                    color: var(--vscode-icon-foreground);
                }
                button.icon-btn:hover {
                    background: var(--vscode-toolbar-hoverBackground);
                }

                .icon-img {
                    width: 16px;
                    height: 16px;
                    object-fit: contain;
                }
                .logo-header {
                    width: 32px;
                    height: 32px;
                    margin-right: 10px;
                }
            </style>
        </head>
        <body>
            <div class="sidebar">
                <div class="sidebar-header">
                    <span class="sidebar-title">Saved Connections</span>
                    <button class="icon-btn" id="btnNew" title="New Connection">
                        <svg width="16" height="16" viewBox="0 0 16 16" xmlns="http://www.w3.org/2000/svg" fill="currentColor"><path d="M14 7v1H8v6H7V8H1V7h6V1h1v6h6z"/></svg>
                    </button>
                </div>
                <div id="connectionList" class="connection-list"></div>
            </div>

            <div class="main">
                <div class="form-container">
                    <h2 id="formTitle">
                        <img src="${defaultIconUri}" class="logo-header" />
                        New Connection
                    </h2>
                    <div id="formSubtitle" class="form-subtitle">${escapeHtml(this._defaultDialect.displayName)} connection settings</div>

                    <div class="form-group field-full">
                        <label for="name">Connection Name <span class="required-marker">*</span></label>
                        <input type="text" id="name" placeholder="Friendly name (e.g. Production)">
                    </div>

                    <div class="form-group field-full">
                        <label for="dbType">
                            Database Type
                            <img src="${defaultIconUri}" class="icon-img" id="dbTypeIcon" />
                        </label>
                        <select id="dbType">${dialectOptions}</select>
                    </div>

                    <div class="form-group field-full">
                        <label for="accentColor">Connection Accent</label>
                        <div class="accent-input-row">
                            <select id="accentColor">${accentOptionsMarkup}</select>
                            <span id="accentPreview" class="accent-preview" title="No accent"></span>
                        </div>
                        <div class="form-hint">Used for the schema connection node and SQL tab indicator badge.</div>
                    </div>

                    <div id="dialectFields" class="form-grid">${initialFieldsHtml}</div>

                    <details id="tunnelDisclosure" class="tunnel-disclosure" style="display: none;">
                        <summary>Show tunnel info <span class="tunnel-optional">(optional)</span></summary>
                        <div id="tunnelSection" class="tunnel-section">
                            <div class="tunnel-title">Connection tunnel <span class="tunnel-optional">(optional)</span></div>
                            <div class="form-hint">Optional: route this database connection through an HTTPS/WSS TCP relay.</div>
                            <label class="checkbox-label" for="tunnelEnabled">
                                <input type="checkbox" id="tunnelEnabled">
                                <span>Use HTTPS/WSS TCP tunnel</span>
                            </label>
                            <div id="tunnelFields" class="tunnel-fields">
                                <div class="form-group field-full">
                                    <label for="tunnelServerUrl">Server URL <span class="required-marker">*</span></label>
                                    <input type="url" id="tunnelServerUrl" placeholder="https://gateway.example.com">
                                    <div class="form-hint">Use the relay base URL. The target path is added automatically.</div>
                                </div>
                                <div class="form-group field-half">
                                    <label for="tunnelTargetId">Target ID <span class="required-marker">*</span></label>
                                    <input type="text" id="tunnelTargetId" placeholder="reports">
                                </div>
                                <div class="form-group field-half">
                                    <label for="tunnelLocalPort">Local TCP port <span class="required-marker">*</span></label>
                                    <input type="number" id="tunnelLocalPort" min="1" max="65535" value="15432">
                                </div>
                                <div class="form-group field-full" id="tunnelAuthGroup">
                                    <label for="tunnelAuth">Sign-in mode</label>
                                    <select id="tunnelAuth">
                                        <option value="bearer-token">Bearer token (you enter the database login)</option>
                                        <option value="service-login">Service login (the relay holds the database login)</option>
                                    </select>
                                    <div id="tunnelAuthHint" class="form-hint"></div>
                                </div>
                                <div class="form-group field-full">
                                    <label for="tunnelToken" id="tunnelTokenLabel">Bearer token</label>
                                    <input type="password" id="tunnelToken" placeholder="Token (blank keeps the saved token)">
                                    <div class="form-hint">Stored separately in VS Code SecretStorage; it is not the database password.</div>
                                    <label class="checkbox-label" for="tunnelClearToken">
                                        <input type="checkbox" id="tunnelClearToken">
                                        <span id="tunnelClearTokenLabel">Remove the saved bearer token</span>
                                    </label>
                                </div>
                            </div>
                            <div class="form-hint">The database driver connects to 127.0.0.1 and this local port. The relay chooses the remote host and port by Target ID.</div>
                        </div>
                    </details>

                    <div class="actions">
                        <button id="btnSave" onclick="save()">Save & Connect</button>
                        <button id="btnTest" class="secondary" onclick="testConnection()">Test Connection</button>
                        <button id="btnDelete" class="danger" onclick="del()" style="display: none;">Delete</button>
                    </div>
                </div>
            </div>

            <script>
                const vscode = acquireVsCodeApi();
                let connections = [];
                let activeName = null;
                let currentEditName = null;
                let passwordDirty = false;
                let tunnelEndpointSnapshot;
                const dialectIcons = ${dialectIconUris};
                const defaultIconSrc = ${JSON.stringify(String(defaultIconUri))};
                const accentOptions = ${accentOptions};
                const dialects = ${dialectsJson};
                const sqliteFilePlaceholder = ${sqliteFilePlaceholder};
                const duckdbFilePlaceholder = ${duckdbFilePlaceholder};
                const defaultDialectKind = ${JSON.stringify(this._defaultDialect.kind)};
                const accentOptionMap = new Map(accentOptions.map(option => [option.id, option]));
                const dialectMap = new Map(dialects.map(dialect => [dialect.kind, dialect]));
                const localFileDialectConfigs = {
                    sqlite: {
                        filePlaceholder: sqliteFilePlaceholder,
                        memoryTitle: 'SQLite in-memory database'
                    },
                    duckdb: {
                        filePlaceholder: duckdbFilePlaceholder,
                        memoryTitle: 'DuckDB in-memory database'
                    }
                };

                function escapeHtml(value) {
                    return String(value)
                        .replace(/&/g, '&amp;')
                        .replace(/</g, '&lt;')
                        .replace(/>/g, '&gt;')
                        .replace(/"/g, '&quot;')
                        .replace(/'/g, '&#39;');
                }

                function getDialect(kind) {
                    return dialectMap.get(kind) || dialectMap.get(defaultDialectKind) || dialects[0];
                }

                function getSelectedDialect() {
                    return getDialect(document.getElementById('dbType').value);
                }

                function getDialectDisplayName(kind) {
                    return getDialect(kind).displayName;
                }

                function getDialectIconSrc(kind) {
                    return dialectIcons[kind] || defaultIconSrc;
                }

                function getAccentOption(accentColor) {
                    if (!accentColor) {
                        return undefined;
                    }

                    return accentOptionMap.get(String(accentColor).toLowerCase());
                }

                function buildAccentSwatch(accentColor) {
                    const accentOption = getAccentOption(accentColor);
                    if (!accentOption) {
                        return '';
                    }

                    return '<span class="connection-accent" style="background-color: '
                        + accentOption.previewColor
                        + ';" title="Accent: '
                        + escapeHtml(accentOption.label)
                        + '"></span>';
                }

                function updateAccentPreview() {
                    const accentPreview = document.getElementById('accentPreview');
                    const selectedAccent = getAccentOption(document.getElementById('accentColor').value);

                    accentPreview.style.backgroundColor = selectedAccent ? selectedAccent.previewColor : 'transparent';
                    accentPreview.title = selectedAccent ? 'Accent: ' + selectedAccent.label : 'No accent';
                }

                function initializeAccentOptions() {
                    const accentSelect = document.getElementById('accentColor');
                    if (accentSelect.options.length === 0) {
                        accentSelect.innerHTML = '<option value="">None</option>';

                        accentOptions.forEach(option => {
                            const accentOption = document.createElement('option');
                            accentOption.value = option.id;
                            accentOption.textContent = option.label;
                            accentSelect.appendChild(accentOption);
                        });
                    }

                    if (accentSelect.dataset.initialized !== 'true') {
                        accentSelect.addEventListener('change', updateAccentPreview);
                        accentSelect.dataset.initialized = 'true';
                    }
                    updateAccentPreview();
                }

                function readFieldValue(field, element) {
                    if (!element) {
                        return undefined;
                    }

                    if (field.type === 'checkbox') {
                        return element.checked;
                    }

                    if (field.type === 'number') {
                        return element.value === '' ? undefined : Number(element.value);
                    }

                    return element.value;
                }

                function getConnectionFieldValue(connection, field) {
                    if (field.storage === 'options') {
                        return connection.options ? connection.options[field.key] : undefined;
                    }

                    return connection[field.key];
                }

                function renderFieldOptions(field, selectedValue) {
                    return (field.options || []).map(option => {
                        const isSelected = option.value === selectedValue ? ' selected' : '';
                        return '<option value="'
                            + escapeHtml(option.value)
                            + '"'
                            + isSelected
                            + '>'
                            + escapeHtml(option.label)
                            + '</option>';
                    }).join('');
                }

                function buildFieldMarkup(field, value) {
                    const layoutClass = field.layout === 'half' ? 'field-half' : 'field-full';
                    const requiredMarker = field.required ? ' <span class="required-marker">*</span>' : '';
                    const description = field.description
                        ? '<div class="form-hint">' + escapeHtml(field.description) + '</div>'
                        : '';

                    if (field.type === 'checkbox') {
                        const checked = value === true || String(value) === 'true' ? ' checked' : '';
                        return [
                            '<div class="form-group ' + layoutClass + ' checkbox-group">',
                            '    <label class="checkbox-label" for="' + escapeHtml(field.key) + '">',
                            '        <input type="checkbox" id="' + escapeHtml(field.key) + '"' + checked + '>',
                            '        <span>' + escapeHtml(field.label) + requiredMarker + '</span>',
                            '    </label>',
                            '    ' + description,
                            '</div>'
                        ].join('\\n');
                    }

                    const safeValue = value === undefined || value === null ? '' : String(value);
                    const placeholder = field.placeholder ? ' placeholder="' + escapeHtml(field.placeholder) + '"' : '';
                    const min = field.min !== undefined ? ' min="' + field.min + '"' : '';
                    const max = field.max !== undefined ? ' max="' + field.max + '"' : '';
                    const valueAttribute = safeValue.length > 0 ? ' value="' + escapeHtml(safeValue) + '"' : '';

                    let inputMarkup;
                    if (field.type === 'select') {
                        inputMarkup =
                            '<select id="' + escapeHtml(field.key) + '">' + renderFieldOptions(field, safeValue) + '</select>';
                    } else if (field.type === 'file') {
                        inputMarkup =
                            '<div class="file-field-row">'
                            + '<input type="text" id="'
                            + escapeHtml(field.key)
                            + '"'
                            + placeholder
                            + valueAttribute
                            + '>'
                            + '<button type="button" class="file-browse-btn" data-field-key="'
                            + escapeHtml(field.key)
                            + '" title="Browse for a file">Browse…</button>'
                            + '</div>';
                    } else {
                        const inputType = field.type === 'number' ? 'number' : field.type;
                        inputMarkup =
                            '<input type="'
                            + inputType
                            + '" id="'
                            + escapeHtml(field.key)
                            + '"'
                            + placeholder
                            + valueAttribute
                            + min
                            + max
                            + '>';
                    }

                    return [
                        '<div class="form-group ' + layoutClass + '">',
                        '    <label for="' + escapeHtml(field.key) + '">' + escapeHtml(field.label) + requiredMarker + '</label>',
                        '    ' + inputMarkup,
                        '    ' + description,
                        '</div>'
                    ].join('\\n');
                }

                function renderDialectFields(kind, values = {}) {
                    const dialect = getDialect(kind);
                    const container = document.getElementById('dialectFields');
                    container.innerHTML = dialect.connectionForm.fields.map(field => {
                        const hasExplicitValue = Object.prototype.hasOwnProperty.call(values, field.key);
                        const value = hasExplicitValue ? values[field.key] : field.defaultValue;
                        return buildFieldMarkup(field, value);
                    }).join('\\n');

                    const passwordElement = document.getElementById('password');
                    if (!passwordElement) {
                        passwordDirty = false;
                        return;
                    }

                    passwordDirty = false;
                    if (passwordElement.dataset.initializedPasswordTracking !== 'true') {
                        passwordElement.addEventListener('input', () => {
                            passwordDirty = true;
                        });
                        passwordElement.dataset.initializedPasswordTracking = 'true';
                    }
                }

                function collectCurrentFieldValues() {
                    const dialect = getSelectedDialect();
                    const values = {};

                    dialect.connectionForm.fields.forEach(field => {
                        const element = document.getElementById(field.key);
                        if (!element) {
                            return;
                        }
                        values[field.key] = readFieldValue(field, element);
                    });

                    return values;
                }

                function buildFieldValueMapFromConnection(connection) {
                    const dialect = getDialect(connection.dbType || defaultDialectKind);
                    const values = {};

                    dialect.connectionForm.fields.forEach(field => {
                        values[field.key] = getConnectionFieldValue(connection, field)
                            ?? (field.key === 'filePath' ? connection.database : undefined);
                    });

                    return values;
                }

                function updateFormHeading() {
                    const titleText = currentEditName ? 'Edit Connection' : 'New Connection';
                    const dialect = getSelectedDialect();
                    document.getElementById('formTitle').innerHTML =
                        '<img src="' + getDialectIconSrc(dialect.kind) + '" class="logo-header" /> '
                        + escapeHtml(titleText);
                    document.getElementById('formSubtitle').textContent = dialect.displayName + ' connection settings';
                    const dbTypeIcon = document.getElementById('dbTypeIcon');
                    if (dbTypeIcon) {
                        dbTypeIcon.src = getDialectIconSrc(dialect.kind);
                    }
                }

                function synchronizeDialectUiState(kind) {
                    const localConfig = localFileDialectConfigs[kind];
                    if (!localConfig) {
                        return;
                    }

                    const modeElement = document.getElementById('mode');
                    const databaseElement = document.getElementById('database');
                    if (!modeElement || !databaseElement) {
                        return;
                    }

                    const applyLocalMode = () => {
                        if (modeElement.value === 'memory') {
                            databaseElement.value = ':memory:';
                            databaseElement.placeholder = ':memory:';
                            databaseElement.readOnly = true;
                            databaseElement.title = localConfig.memoryTitle;
                            return;
                        }

                        if (databaseElement.value === ':memory:') {
                            databaseElement.value = '';
                        }
                        databaseElement.placeholder = localConfig.filePlaceholder;
                        databaseElement.readOnly = false;
                        databaseElement.title = '';
                    };

                    if (modeElement.dataset.initialized !== 'true') {
                        modeElement.addEventListener('change', applyLocalMode);
                        modeElement.dataset.initialized = 'true';
                    }

                    applyLocalMode();
                }

                function createTunnelId() {
                    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
                        return 'tunnel-' + crypto.randomUUID();
                    }
                    return 'tunnel-' + Date.now() + '-' + Math.random().toString(36).slice(2);
                }

                function normalizeTunnelServerUrlForComparison(value) {
                    return String(value || '').trim().replace(/[?#].*$/, '').replace(/\\/+$/, '');
                }

                function synchronizeDatabaseTunnelUiState(kind) {
                    const disclosure = document.getElementById('tunnelDisclosure');
                    const enabled = document.getElementById('tunnelEnabled');
                    const serverUrl = document.getElementById('tunnelServerUrl');
                    const targetId = document.getElementById('tunnelTargetId');
                    const localPort = document.getElementById('tunnelLocalPort');
                    const host = document.getElementById('host');
                    const port = document.getElementById('port');
                    const supported = Boolean(getDialect(kind).supportsRawTcpTunnel);

                    if (!disclosure || !enabled || !serverUrl || !targetId || !localPort) {
                        return;
                    }

                    disclosure.style.display = supported ? 'block' : 'none';
                    if (!supported) {
                        enabled.checked = false;
                        tunnelEndpointSnapshot = undefined;
                        if (host) host.readOnly = false;
                        if (port) port.readOnly = false;
                        synchronizeTunnelAuthUiState(kind);
                        return;
                    }
                    synchronizeTunnelAuthUiState(kind);

                    if (!targetId.value) targetId.value = 'reports';
                    if (!localPort.value) localPort.value = '15432';

                    if (enabled.checked) {
                        if (!tunnelEndpointSnapshot && host && port) {
                            tunnelEndpointSnapshot = { host: host.value, port: port.value };
                        }
                        if (host) {
                            host.value = '127.0.0.1';
                            host.readOnly = true;
                            host.title = 'TCP tunnel listener';
                        }
                        if (port) {
                            port.value = localPort.value;
                            port.readOnly = true;
                            port.title = 'TCP tunnel local port';
                        }
                    } else {
                        if (host) host.readOnly = false;
                        if (port) port.readOnly = false;
                        if (tunnelEndpointSnapshot && host && port) {
                            host.value = tunnelEndpointSnapshot.host;
                            port.value = tunnelEndpointSnapshot.port;
                        }
                        tunnelEndpointSnapshot = undefined;
                    }
                }

                function synchronizeTunnelAuthUiState(kind) {
                    const authGroup = document.getElementById('tunnelAuthGroup');
                    const auth = document.getElementById('tunnelAuth');
                    const hint = document.getElementById('tunnelAuthHint');
                    const tokenLabel = document.getElementById('tunnelTokenLabel');
                    const token = document.getElementById('tunnelToken');
                    const clearLabel = document.getElementById('tunnelClearTokenLabel');
                    const enabled = document.getElementById('tunnelEnabled');
                    if (!authGroup || !auth || !tokenLabel || !token || !clearLabel || !enabled) {
                        return;
                    }

                    const dialect = getDialect(kind);
                    const available = Boolean(dialect.supportsRawTcpTunnel && dialect.supportsTunnelServiceLogin);
                    authGroup.style.display = available ? 'block' : 'none';
                    if (!available) auth.value = 'bearer-token';

                    const serviceLogin = enabled.checked && auth.value === 'service-login';
                    tokenLabel.textContent = serviceLogin ? 'Service password' : 'Bearer token';
                    token.placeholder = serviceLogin
                        ? 'Password (blank keeps the saved password)'
                        : 'Token (blank keeps the saved token)';
                    clearLabel.textContent = serviceLogin
                        ? 'Remove the saved service password'
                        : 'Remove the saved bearer token';
                    if (hint) {
                        hint.textContent = serviceLogin
                            ? 'Sign in with your login to the service. You do not need the database login or password.'
                            : '';
                    }

                    // The database login fields do not apply in service login mode.
                    const userLabel = document.querySelector('label[for="user"]');
                    if (userLabel) {
                        if (!userLabel.dataset.directText) userLabel.dataset.directText = userLabel.innerHTML;
                        userLabel.innerHTML = serviceLogin
                            ? 'Service login <span class="required-marker">*</span>'
                            : userLabel.dataset.directText;
                    }
                    const password = document.getElementById('password');
                    const passwordGroup = password && password.closest('.form-group');
                    if (password && passwordGroup) {
                        passwordGroup.style.display = serviceLogin ? 'none' : '';
                        if (serviceLogin) {
                            password.value = '';
                            passwordDirty = false;
                        }
                    }
                }

                function loadDatabaseTunnelFields(tunnel) {
                    const disclosure = document.getElementById('tunnelDisclosure');
                    const enabled = document.getElementById('tunnelEnabled');
                    const serverUrl = document.getElementById('tunnelServerUrl');
                    const targetId = document.getElementById('tunnelTargetId');
                    const localPort = document.getElementById('tunnelLocalPort');
                    const token = document.getElementById('tunnelToken');
                    const clearToken = document.getElementById('tunnelClearToken');
                    if (!enabled || !serverUrl || !targetId || !localPort || !token) return;

                    if (disclosure) disclosure.open = false;
                    enabled.checked = Boolean(tunnel);
                    serverUrl.value = tunnel ? (tunnel.serverUrl || '') : '';
                    targetId.value = tunnel ? (tunnel.targetId || 'reports') : 'reports';
                    localPort.value = tunnel ? String(tunnel.localPort || 15432) : '15432';
                    token.value = '';
                    if (clearToken) clearToken.checked = false;
                    const auth = document.getElementById('tunnelAuth');
                    if (auth) auth.value = tunnel && tunnel.auth === 'service-login' ? 'service-login' : 'bearer-token';
                    tunnelEndpointSnapshot = undefined;
                }

                window.addEventListener('message', event => {
                    const message = event.data;
                    switch (message.command) {
                        case 'updateConnections':
                            connections = message.connections;
                            activeName = message.activeName;
                            renderList();
                            break;
                        case 'clearTunnelTokenField': {
                            const token = document.getElementById('tunnelToken');
                            const clearToken = document.getElementById('tunnelClearToken');
                            if (token) token.value = '';
                            if (clearToken) clearToken.checked = false;
                            break;
                        }
                        case 'browseFileResult': {
                            const input = document.getElementById(message.fieldKey);
                            if (input && typeof message.path === 'string') {
                                input.value = message.path;
                                input.dispatchEvent(new Event('input', { bubbles: true }));
                            }
                            break;
                        }
                    }
                });

                if (typeof document.addEventListener === 'function') {
                    document.addEventListener('click', event => {
                        const button = event.target && event.target.closest
                            ? event.target.closest('.file-browse-btn')
                            : null;
                        if (!button) {
                            return;
                        }
                        vscode.postMessage({
                            command: 'browseFile',
                            fieldKey: button.dataset.fieldKey,
                            dialectKind: getSelectedDialect().kind
                        });
                    });
                }

                vscode.postMessage({ command: 'loadConnections' });
                initializeAccentOptions();
                updateFormHeading();
                synchronizeDialectUiState(defaultDialectKind);
                synchronizeDatabaseTunnelUiState(defaultDialectKind);
                const initialPasswordField = document.getElementById('password');
                if (initialPasswordField && initialPasswordField.dataset.initializedPasswordTracking !== 'true') {
                    initialPasswordField.addEventListener('input', () => {
                        passwordDirty = true;
                    });
                    initialPasswordField.dataset.initializedPasswordTracking = 'true';
                }

                document.getElementById('btnNew').addEventListener('click', () => {
                    clearForm();
                });

                document.getElementById('dbType').addEventListener('change', () => {
                    const currentValues = collectCurrentFieldValues();
                    const preservePasswordDirty = passwordDirty;
                    renderDialectFields(document.getElementById('dbType').value, currentValues);
                    passwordDirty = preservePasswordDirty;
                    updateFormHeading();
                    synchronizeDialectUiState(document.getElementById('dbType').value);
                    
                    // Auto-set default port for the selected dialect
                    const dialect = getSelectedDialect();
                    if (dialect.defaultPort !== undefined) {
                        const portElement = document.getElementById('port');
                        if (portElement) {
                            portElement.value = dialect.defaultPort;
                        }
                    }
                    synchronizeDatabaseTunnelUiState(document.getElementById('dbType').value);
                });

                const tunnelEnabledElement = document.getElementById('tunnelEnabled');
                if (tunnelEnabledElement) {
                    tunnelEnabledElement.addEventListener('change', () => {
                        synchronizeDatabaseTunnelUiState(document.getElementById('dbType').value);
                    });
                }
                const tunnelAuthElement = document.getElementById('tunnelAuth');
                if (tunnelAuthElement) {
                    tunnelAuthElement.addEventListener('change', () => {
                        synchronizeDatabaseTunnelUiState(document.getElementById('dbType').value);
                    });
                }
                const tunnelLocalPortElement = document.getElementById('tunnelLocalPort');
                if (tunnelLocalPortElement) {
                    tunnelLocalPortElement.addEventListener('input', () => {
                        const enabledElement = document.getElementById('tunnelEnabled');
                        const portElement = document.getElementById('port');
                        if (enabledElement && portElement && enabledElement.checked) {
                            portElement.value = tunnelLocalPortElement.value;
                        }
                    });
                }
                const tunnelTokenElement = document.getElementById('tunnelToken');
                if (tunnelTokenElement) {
                    tunnelTokenElement.addEventListener('input', () => {
                        const clearTokenElement = document.getElementById('tunnelClearToken');
                        if (clearTokenElement && tunnelTokenElement.value) {
                            clearTokenElement.checked = false;
                        }
                    });
                }

                function renderList() {
                    const list = document.getElementById('connectionList');
                    list.innerHTML = '';

                    connections.forEach(conn => {
                        const div = document.createElement('div');
                        div.className = 'connection-item';
                        if (conn.name === currentEditName) {
                            div.classList.add('active');
                        }

                        const dialectBadge =
                            '<span class="dialect-badge">'
                            + escapeHtml(getDialectDisplayName(conn.dbType || defaultDialectKind))
                            + '</span>';
                        div.innerHTML =
                            '<span class="name">'
                            + buildAccentSwatch(conn.accentColor)
                            + '<img src="'
                            + getDialectIconSrc(conn.dbType || defaultDialectKind)
                            + '" class="icon-img"> '
                            + escapeHtml(conn.name)
                            + ' '
                            + dialectBadge
                            + '</span>';
                        if (conn.name === activeName) {
                            div.innerHTML += '<span class="status">●</span>';
                            div.title = 'Active Connection';
                        }

                        div.onclick = () => loadForm(conn);
                        list.appendChild(div);
                    });
                }

                function loadForm(conn) {
                    currentEditName = conn.name;
                    const kind = getDialect(conn.dbType || defaultDialectKind).kind;
                    document.getElementById('name').value = conn.name;
                    document.getElementById('dbType').value = kind;
                    renderDialectFields(kind, buildFieldValueMapFromConnection({ ...conn, dbType: kind }));
                    loadDatabaseTunnelFields(conn.tunnel);
                    document.getElementById('accentColor').value = conn.accentColor || '';
                    document.getElementById('btnDelete').style.display = 'block';
                    updateFormHeading();
                    synchronizeDialectUiState(kind);
                    synchronizeDatabaseTunnelUiState(kind);
                    updateAccentPreview();
                    renderList();
                }

                function clearForm() {
                    currentEditName = null;
                    document.getElementById('name').value = '';
                    document.getElementById('dbType').value = defaultDialectKind;
                    renderDialectFields(defaultDialectKind, {});
                    loadDatabaseTunnelFields(undefined);
                    document.getElementById('accentColor').value = '';
                    document.getElementById('btnDelete').style.display = 'none';
                    updateFormHeading();
                    synchronizeDialectUiState(defaultDialectKind);
                    synchronizeDatabaseTunnelUiState(defaultDialectKind);
                    updateAccentPreview();
                    renderList();
                }

                function buildConnectionData(includeNameFallback, preserveExistingTunnelIdentityForTest) {
                    const dialect = getSelectedDialect();
                    const data = {
                        name: document.getElementById('name').value,
                        dbType: dialect.kind,
                        accentColor: document.getElementById('accentColor').value || undefined
                    };
                    const options = {};

                    dialect.connectionForm.fields.forEach(field => {
                        const element = document.getElementById(field.key);
                        const value = readFieldValue(field, element);

                        if (field.storage === 'options') {
                            options[field.key] = value;
                        } else {
                            data[field.key] = value;
                        }
                    });

                    if (Object.keys(options).length > 0) {
                        data.options = options;
                    }

                    // A multi-file File SQL workspace is represented by the
                    // first file in the standard form plus a hidden,
                    // versioned workspace option. Preserve that option when
                    // the profile is edited in the generic connection panel.
                    const existingConnection = currentEditName
                        ? connections.find(connection => connection.name === currentEditName)
                        : undefined;
                    const workspaceOption = existingConnection
                        && dialect.kind === 'file'
                        && existingConnection.options
                        && existingConnection.options.fileWorkspace;
                    if (workspaceOption) {
                        data.options = { ...(data.options || {}), fileWorkspace: workspaceOption };
                    }

                    const tunnelEnabledElement = document.getElementById('tunnelEnabled');
                    const tunnelEnabled = Boolean(tunnelEnabledElement && tunnelEnabledElement.checked);
                    if (tunnelEnabled && dialect.supportsRawTcpTunnel) {
                        const existingTunnel = existingConnection && existingConnection.tunnel;
                        const tunnelServerUrl = document.getElementById('tunnelServerUrl');
                        const tunnelTargetId = document.getElementById('tunnelTargetId');
                        const tunnelLocalPort = document.getElementById('tunnelLocalPort');
                        const tunnelToken = document.getElementById('tunnelToken');
                        if (!tunnelServerUrl || !tunnelTargetId || !tunnelLocalPort || !tunnelToken) {
                            throw new Error('Tunnel form fields are not available.');
                        }
                        const editingSameProfile = Boolean(
                            currentEditName
                            && String(data.name || '').trim() === String(currentEditName).trim(),
                        );
                        data.tunnel = {
                            id: existingTunnel
                                && existingTunnel.id
                                && (editingSameProfile || preserveExistingTunnelIdentityForTest)
                                ? existingTunnel.id
                                : createTunnelId(),
                            serverUrl: tunnelServerUrl.value,
                            targetId: tunnelTargetId.value,
                            localPort: Number(tunnelLocalPort.value)
                        };
                        const tunnelAuth = document.getElementById('tunnelAuth');
                        if (dialect.supportsTunnelServiceLogin && tunnelAuth && tunnelAuth.value === 'service-login') {
                            data.tunnel.auth = 'service-login';
                            delete data.password;
                        }
                        const tokenValue = tunnelToken.value.trim();
                        data.tunnelToken = tokenValue || undefined;
                        const clearTunnelToken = document.getElementById('tunnelClearToken');
                        const relayChanged = Boolean(
                            existingTunnel
                            && (
                                normalizeTunnelServerUrlForComparison(existingTunnel.serverUrl)
                                    !== normalizeTunnelServerUrlForComparison(tunnelServerUrl.value)
                                || (existingTunnel.auth === 'service-login') !== (data.tunnel.auth === 'service-login')
                            )
                            && !tokenValue,
                        );
                        data.clearTunnelToken = Boolean(
                            (clearTunnelToken && clearTunnelToken.checked) || relayChanged,
                        );
                    }

                    if (includeNameFallback && !data.name) {
                        data.name = 'TestConnection';
                    }

                    return data;
                }

                function save() {
                    vscode.postMessage({
                        command: 'save',
                        data: buildConnectionData(false),
                        originalName: currentEditName,
                        passwordChanged: passwordDirty
                    });
                }

                function testConnection() {
                    vscode.postMessage({
                        command: 'test',
                        data: buildConnectionData(true, true),
                        originalName: currentEditName,
                        passwordChanged: passwordDirty
                    });
                }

                function del() {
                    if (currentEditName) {
                        vscode.postMessage({
                            command: 'delete',
                            name: currentEditName
                        });
                    }
                }
            </script>
        </body>
        </html>`;
    }
}
