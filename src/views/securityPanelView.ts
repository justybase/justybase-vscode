import * as vscode from 'vscode';
import {
    isWebviewCommandMessage,
    isWebviewMessageRecord,
    type PermissionPayload,
    type SecurityPanelInboundMessage,
    type SecurityPanelOutboundMessage,
    type SecurityPrincipal
} from '../contracts/webviews';
import { ConnectionManager } from '../core/connectionManager';
import { runQueryRaw, queryResultToRows } from '../core/queryRunner';

const OBJECT_PRIVILEGES = new Set([
    'ALL',
    'ALL PRIVILEGES',
    'ABORT',
    'ALTER',
    'DELETE',
    'DROP',
    'EXECUTE',
    'EXECUTE AS',
    'GENSTATS',
    'GROOM',
    'INSERT',
    'LABEL ACCESS',
    'LABEL RESTRICT',
    'LABEL EXPAND',
    'LIST',
    'SELECT',
    'TRUNCATE',
    'UNFENCE',
    'UPDATE'
]);

const ADMIN_PRIVILEGES = new Set([
    'ALL ADMIN',
    'BACKUP',
    'AGGREGATE',
    'CREATE AGGREGATE',
    'DATABASE',
    'CREATE DATABASE',
    'EXTERNAL TABLE',
    'CREATE EXTERNAL TABLE',
    'FUNCTION',
    'CREATE FUNCTION',
    'GROUP',
    'CREATE GROUP',
    'LIBRARY',
    'CREATE LIBRARY',
    'MATERIALIZED VIEW',
    'CREATE MATERIALIZED VIEW',
    'PROCEDURE',
    'CREATE PROCEDURE',
    'SCHEDULER RULE',
    'CREATE SCHEDULER RULE',
    'SEQUENCE',
    'CREATE SEQUENCE',
    'SYNONYM',
    'CREATE SYNONYM',
    'TABLE',
    'CREATE TABLE',
    'TEMP TABLE',
    'CREATE TEMP TABLE',
    'USER',
    'CREATE USER',
    'VIEW',
    'CREATE VIEW',
    'HARDWARE',
    'MANAGE HARDWARE',
    'SECURITY',
    'MANAGE SECURITY',
    'SYSTEM',
    'MANAGE SYSTEM',
    'RESTORE'
]);

const OBJECT_TYPES = new Set([
    'AGGREGATE',
    'DATABASE',
    'EXTERNAL TABLE',
    'FUNCTION',
    'GROUP',
    'MANAGEMENT TABLE',
    'MANAGEMENT VIEW',
    'PROCEDURE',
    'SCHEMA',
    'SEQUENCE',
    'SYNONYM',
    'SYSTEM TABLE',
    'SYSTEM VIEW',
    'TABLE',
    'USER',
    'VIEW'
]);

export class SecurityPanelView {
    public static readonly viewType = 'netezza.securityPanel';
    private static currentPanel: SecurityPanelView | undefined;

    private _panel: vscode.WebviewPanel;
    private readonly _extensionUri: vscode.Uri;
    private readonly _context: vscode.ExtensionContext;
    private readonly _connectionManager: ConnectionManager;
    private _disposables: vscode.Disposable[] = [];

    private constructor(
        panel: vscode.WebviewPanel,
        extensionUri: vscode.Uri,
        context: vscode.ExtensionContext,
        connectionManager: ConnectionManager
    ) {
        this._panel = panel;
        this._extensionUri = extensionUri;
        this._context = context;
        this._connectionManager = connectionManager;

        this._update();

        this._panel.onDidDispose(() => this.dispose(), null, this._disposables);

        this._panel.webview.onDidReceiveMessage(
            async (raw: unknown) => {
                if (!isWebviewCommandMessage<SecurityPanelInboundMessage>(raw)) {
                    return;
                }
                try {
                    const messageRecord = raw as unknown as Record<string, unknown>;
                    const payload = isWebviewMessageRecord(messageRecord.payload)
                        ? messageRecord.payload as PermissionPayload
                        : undefined;
                    switch (raw.command) {
                        case 'loadData':
                            await this._loadData();
                            return;
                        case 'previewSql':
                            await this._previewSql(payload);
                            return;
                        case 'executeSql':
                            await this._executeSql(payload);
                            return;
                    }
                } catch (err: unknown) {
                    const text = err instanceof Error ? err.message : String(err);
                    this._postMessage({ command: 'error', text: `Security panel error: ${text}` });
                }
            },
            null,
            this._disposables
        );

        this._loadData();
    }

    public static createOrShow(
        extensionUri: vscode.Uri,
        context: vscode.ExtensionContext,
        connectionManager: ConnectionManager
    ) {
        const column = vscode.window.activeTextEditor ? vscode.ViewColumn.Beside : undefined;

        if (SecurityPanelView.currentPanel) {
            SecurityPanelView.currentPanel._panel.reveal(column);
            SecurityPanelView.currentPanel._loadData();
            return;
        }

        const panel = vscode.window.createWebviewPanel(
            SecurityPanelView.viewType,
            'Security Panel',
            column || vscode.ViewColumn.One,
            {
                enableScripts: true,
                localResourceRoots: [
                    vscode.Uri.joinPath(extensionUri, 'media'),
                    vscode.Uri.joinPath(extensionUri, 'dist')
                ],
                retainContextWhenHidden: true
            }
        );

        SecurityPanelView.currentPanel = new SecurityPanelView(panel, extensionUri, context, connectionManager);
    }

    public dispose() {
        SecurityPanelView.currentPanel = undefined;
        this._panel.dispose();

        while (this._disposables.length) {
            const x = this._disposables.pop();
            if (x) {
                x.dispose();
            }
        }
    }

    private async _loadData(): Promise<void> {
        this._postMessage({ command: 'setLoading', loading: true });
        try {
            const principals = await this._fetchPrincipals();
            this._postMessage({ command: 'setData', data: { principals } });
        } catch (err: unknown) {
            const message = err instanceof Error ? err.message : String(err);
            this._postMessage({ command: 'error', text: `Failed to load security metadata: ${message}` });
        } finally {
            this._postMessage({ command: 'setLoading', loading: false });
        }
    }

    private async _previewSql(payload: PermissionPayload | undefined): Promise<void> {
        const sql = this._buildPermissionSql(payload);
        if (!sql) {
            this._postMessage({
                command: 'error',
                text: 'Invalid permission request. Use valid Netezza identifiers and fields.'
            });
            return;
        }

        this._postMessage({ command: 'previewSql', sql });
    }

    private async _executeSql(payload: PermissionPayload | undefined): Promise<void> {
        const sql = this._buildPermissionSql(payload);
        if (!sql) {
            this._postMessage({
                command: 'error',
                text: 'Invalid permission request. Cannot execute SQL.'
            });
            return;
        }

        try {
            await runQueryRaw(this._context, sql, true, this._connectionManager, undefined);
            vscode.window.showInformationMessage('Security command executed successfully.');
            this._postMessage({ command: 'executed', sql });
        } catch (err: unknown) {
            const message = err instanceof Error ? err.message : String(err);
            vscode.window.showErrorMessage(`Failed to execute security command: ${message}`);
            this._postMessage({ command: 'error', text: `Execution failed: ${message}` });
        }
    }

    private _postMessage(message: SecurityPanelOutboundMessage) {
        void this._panel.webview.postMessage(message);
    }

    private async _fetchPrincipals(): Promise<SecurityPrincipal[]> {
        const sql = `
            SELECT USERNAME AS NAME, 'USER' AS TYPE
            FROM _V_USER
            UNION ALL
            SELECT GROUPNAME AS NAME, 'GROUP' AS TYPE
            FROM _V_GROUP
            ORDER BY TYPE, NAME
            LIMIT 2000
        `;
        try {
            const result = await runQueryRaw(this._context, sql, true, this._connectionManager, undefined, undefined, undefined, undefined, 2000, false);
            if (!result || !result.data) {
                return [];
            }
            return queryResultToRows<SecurityPrincipal>(result);
        } catch {
            const fallbackSql = `
                SELECT USERNAME AS NAME, 'USER' AS TYPE
                FROM _V_USER
                ORDER BY NAME
                LIMIT 2000
            `;
            try {
                const fallbackResult = await runQueryRaw(
                    this._context,
                    fallbackSql,
                    true,
                    this._connectionManager,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    2000,
                    false
                );
                if (!fallbackResult || !fallbackResult.data) {
                    return [];
                }
                return queryResultToRows<SecurityPrincipal>(fallbackResult);
            } catch {
                return [];
            }
        }
    }

    private _buildPermissionSql(payload: PermissionPayload | undefined): string | undefined {
        const normalizedAction = this._field(payload, 'action').trim().toUpperCase();
        const grantVariant = (this._field(payload, 'grantVariant') || 'object').trim().toLowerCase();

        if (normalizedAction !== 'GRANT' && normalizedAction !== 'REVOKE') {
            return undefined;
        }
        const action: 'GRANT' | 'REVOKE' = normalizedAction;

        if (grantVariant === 'raw') {
            return this._buildRawPermissionSql(this._field(payload, 'customSql'), action);
        }

        if (grantVariant === 'admin') {
            return this._buildAdminPermissionSql(payload, action);
        }

        return this._buildObjectPermissionSql(payload, action);
    }

    private _field(payload: PermissionPayload | undefined, key: keyof PermissionPayload): string {
        const value = payload?.[key];
        return typeof value === 'string' ? value : '';
    }

    private _buildObjectPermissionSql(payload: PermissionPayload | undefined, action: 'GRANT' | 'REVOKE'): string | undefined {
        const privilegeInput = this._field(payload, 'objectPrivileges') || this._field(payload, 'privilege');
        const privileges = this._normalizePrivilegeList(privilegeInput, OBJECT_PRIVILEGES);
        const objectTarget = this._normalizeClause(this._field(payload, 'objectTarget') || this._legacyObjectTarget(payload));
        const typeClause = this._normalizeObjectTypeClause(this._field(payload, 'objectTypeClause'));
        const targetPrincipal = this._buildTargetPrincipal(payload);

        if (!privileges || !objectTarget || !targetPrincipal) {
            return undefined;
        }

        const principalKeyword = action === 'GRANT' ? 'TO' : 'FROM';
        const withGrantOption = action === 'GRANT' && payload?.withGrantOption ? ' WITH GRANT OPTION' : '';
        const optionalTypeClause = typeClause ? ` TYPE ${typeClause}` : '';

        return `${action} ${privileges} ON ${objectTarget}${optionalTypeClause} ${principalKeyword} ${targetPrincipal}${withGrantOption};`;
    }

    private _buildAdminPermissionSql(payload: PermissionPayload | undefined, action: 'GRANT' | 'REVOKE'): string | undefined {
        const privilegeInput = this._field(payload, 'adminPrivileges');
        const privileges = this._normalizePrivilegeList(privilegeInput, ADMIN_PRIVILEGES);
        const scope = this._normalizeClause(this._field(payload, 'adminScope'));
        const targetPrincipal = this._buildTargetPrincipal(payload);

        if (!privileges || !targetPrincipal) {
            return undefined;
        }

        const principalKeyword = action === 'GRANT' ? 'TO' : 'FROM';
        const withGrantOption = action === 'GRANT' && payload?.withGrantOption ? ' WITH GRANT OPTION' : '';
        const scopeClause = scope ? ` IN ${scope}` : '';

        return `${action} ${privileges}${scopeClause} ${principalKeyword} ${targetPrincipal}${withGrantOption};`;
    }

    private _buildRawPermissionSql(rawSql: string | undefined, action: 'GRANT' | 'REVOKE'): string | undefined {
        const normalized = (rawSql || '').trim();
        if (!normalized || normalized.length > 10_000) {
            return undefined;
        }

        const trimmedWithoutTerminator = normalized.endsWith(';')
            ? normalized.substring(0, normalized.length - 1).trim()
            : normalized;
        if (!trimmedWithoutTerminator) {
            return undefined;
        }

        if (
            trimmedWithoutTerminator.includes(';') ||
            trimmedWithoutTerminator.includes('--') ||
            trimmedWithoutTerminator.includes('/*') ||
            trimmedWithoutTerminator.includes('*/') ||
            trimmedWithoutTerminator.includes('\u0000')
        ) {
            return undefined;
        }

        const startsWithAction = new RegExp(`^${action}\\s+`, 'i').test(trimmedWithoutTerminator);
        return startsWithAction ? `${trimmedWithoutTerminator};` : undefined;
    }

    private _legacyObjectTarget(payload: PermissionPayload | undefined): string {
        const legacyObjectType = this._field(payload, 'objectType').trim().toUpperCase();
        const legacyObjectName = this._field(payload, 'objectName').trim();
        if (!legacyObjectType || !legacyObjectName) {
            return '';
        }
        return `${legacyObjectType} ${legacyObjectName}`;
    }

    private _normalizePrivilegeList(value: string, allowedPrivileges: Set<string>): string | undefined {
        const parts = value
            .split(',')
            .map(part => this._normalizeKeyword(part))
            .filter((part): part is string => Boolean(part));

        if (parts.length === 0) {
            return undefined;
        }

        return parts.every(part => allowedPrivileges.has(part)) ? parts.join(', ') : undefined;
    }

    private _buildTargetPrincipal(payload: PermissionPayload | undefined): string | undefined {
        const principalType = this._normalizeKeyword(this._field(payload, 'principalType') || 'USER');
        if (principalType === 'PUBLIC') {
            return 'PUBLIC';
        }

        const principalName = this._normalizePrincipal(this._field(payload, 'principal'));
        if (!principalName) {
            return undefined;
        }

        return principalType === 'GROUP' ? `GROUP ${principalName}` : principalName;
    }

    private _normalizeObjectTypeClause(value: string): string | undefined {
        const normalized = this._normalizeKeyword(value);
        if (!normalized) {
            return undefined;
        }
        return OBJECT_TYPES.has(normalized) ? normalized : undefined;
    }

    private _normalizePrincipal(value: string): string | undefined {
        const normalized = value.trim();
        if (!normalized) {
            return undefined;
        }
        if (/^"[A-Za-z0-9_.$\s]+"$/.test(normalized)) {
            return normalized;
        }
        const normalizedKeyword = this._normalizeKeyword(normalized);
        return /^[A-Z_][A-Z0-9_$]*$/.test(normalizedKeyword) ? normalizedKeyword : undefined;
    }

    private _normalizeClause(value: string): string | undefined {
        const normalized = value.trim().replace(/\s+/g, ' ');
        if (
            !normalized ||
            normalized.includes(';') ||
            normalized.includes('--') ||
            normalized.includes('/*') ||
            normalized.includes('*/') ||
            normalized.includes('\u0000')
        ) {
            return undefined;
        }
        return normalized;
    }

    private _normalizeKeyword(value: string): string {
        return value.trim().replace(/\s+/g, ' ').toUpperCase();
    }

    private _update() {
        const webview = this._panel.webview;
        this._panel.title = 'Security Panel';
        this._panel.webview.html = this._getHtmlForWebview(webview);
    }

    private _getHtmlForWebview(webview: vscode.Webview): string {
        const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(this._extensionUri, 'dist', 'media', 'securityPanel.js'));
        const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(this._extensionUri, 'media', 'securityPanel.css'));
        const nonce = getNonce();

        return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src ${webview.cspSource} 'nonce-${nonce}';">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <link href="${styleUri}" rel="stylesheet">
    <title>Security Panel</title>
</head>
<body>
    <div class="container">
        <div class="header">
            <div class="header-title">
                <h2>Security Panel</h2>
                <span class="header-subtitle">GRANT / REVOKE</span>
            </div>
            <div class="header-actions">
                <div class="refresh-indicator" id="refreshIndicator" aria-hidden="true" title="Refreshing…">
                    <svg class="refresh-spinner" viewBox="0 0 50 50" aria-hidden="true">
                        <circle class="refresh-spinner-circle" cx="25" cy="25" r="20" fill="none" stroke-width="5"/>
                        <path class="refresh-spinner-path" d="M25 5 A20 20 0 0 1 45 25" fill="none" stroke-width="5"/>
                    </svg>
                </div>
                <button id="refreshBtn" class="btn">↻ Refresh</button>
            </div>
        </div>

        <div class="overview-strip">
            <div class="overview-card">
                <span class="overview-label">Users</span>
                <span class="overview-value" id="overviewUsers">0</span>
            </div>
            <div class="overview-card">
                <span class="overview-label">Groups</span>
                <span class="overview-value" id="overviewGroups">0</span>
            </div>
            <div class="overview-card">
                <span class="overview-label">Principals</span>
                <span class="overview-value" id="overviewPrincipals">0</span>
            </div>
            <div class="overview-card">
                <span class="overview-label">Command</span>
                <span class="overview-value small" id="overviewCommand">GRANT · OBJECT</span>
            </div>
        </div>

        <main class="security-content">
            <section class="panel-card command-panel">
                <div class="section-header">
                    <h3>Permission command</h3>
                    <span class="spacer"></span>
                    <span class="count" id="commandMode">GRANT · OBJECT</span>
                </div>

                <p class="hint">Build a Netezza permission statement and review it before execution.</p>

                <div class="form-grid">
                    <label><span class="field-label">Action</span>
                        <select id="action">
                            <option value="GRANT">GRANT</option>
                            <option value="REVOKE">REVOKE</option>
                        </select>
                    </label>

                    <label><span class="field-label">Variant</span>
                        <select id="grantVariant">
                            <option value="object">Object privileges (ON ...)</option>
                            <option value="admin">Administration privileges (IN ...)</option>
                            <option value="raw">Raw SQL (full IBM syntax)</option>
                        </select>
                    </label>

                    <label><span class="field-label">Principal type</span>
                        <select id="principalType">
                            <option value="USER">USER</option>
                            <option value="GROUP">GROUP</option>
                            <option value="PUBLIC">PUBLIC</option>
                        </select>
                    </label>

                    <label id="principalLabel"><span class="field-label">Principal</span>
                        <input id="principal" type="text" placeholder="e.g. ANALYST_ROLE">
                    </label>

                    <label id="principalPickerLabel"><span class="field-label">Detected principal</span>
                        <select id="principalPicker">
                            <option value="">Select user/group...</option>
                        </select>
                    </label>

                    <label class="variant-section object-variant"><span class="field-label">Object privileges</span>
                        <input
                            id="objectPrivileges"
                            type="text"
                            value="SELECT"
                            placeholder="e.g. SELECT, INSERT, EXECUTE AS, LABEL ACCESS"
                        >
                    </label>

                    <label class="variant-section object-variant"><span class="field-label">ON target</span>
                        <input
                            id="objectTarget"
                            type="text"
                            placeholder="e.g. TABLE SALES, ALL TABLES IN SCHEMA REPORTING, PROCEDURE PROC1(INT)"
                        >
                    </label>

                    <label class="variant-section object-variant"><span class="field-label">Optional TYPE clause</span>
                        <select id="objectTypeClause">
                            <option value="">(none)</option>
                            <option value="AGGREGATE">AGGREGATE</option>
                            <option value="DATABASE">DATABASE</option>
                            <option value="EXTERNAL TABLE">EXTERNAL TABLE</option>
                            <option value="FUNCTION">FUNCTION</option>
                            <option value="GROUP">GROUP</option>
                            <option value="MANAGEMENT TABLE">MANAGEMENT TABLE</option>
                            <option value="MANAGEMENT VIEW">MANAGEMENT VIEW</option>
                            <option value="PROCEDURE">PROCEDURE</option>
                            <option value="SCHEMA">SCHEMA</option>
                            <option value="SEQUENCE">SEQUENCE</option>
                            <option value="SYNONYM">SYNONYM</option>
                            <option value="SYSTEM TABLE">SYSTEM TABLE</option>
                            <option value="SYSTEM VIEW">SYSTEM VIEW</option>
                            <option value="TABLE">TABLE</option>
                            <option value="USER">USER</option>
                            <option value="VIEW">VIEW</option>
                        </select>
                    </label>

                    <label class="variant-section admin-variant hidden"><span class="field-label">Administration privileges</span>
                        <input
                            id="adminPrivileges"
                            type="text"
                            value="CREATE TABLE"
                            placeholder="e.g. CREATE TABLE, MANAGE SECURITY, ALL ADMIN"
                        >
                    </label>

                    <label class="variant-section admin-variant hidden"><span class="field-label">Optional IN scope</span>
                        <input id="adminScope" type="text" placeholder="e.g. MYDB.ALL or ALL.ALL">
                    </label>

                    <label class="variant-section raw-variant full-width hidden"><span class="field-label">Raw SQL (full IBM GRANT/REVOKE syntax)</span>
                        <textarea id="customSql" rows="4" placeholder="GRANT CREATE TABLE IN MYDB.MYSCHEMA TO GROUP ANALYSTS;"></textarea>
                    </label>

                    <label class="checkbox-label" id="grantOptionRow">
                        <span class="field-label">Grant option</span>
                        <span class="checkbox-wrapper">
                            <input id="withGrantOption" type="checkbox">
                            <span>WITH GRANT OPTION</span>
                        </span>
                    </label>
                </div>

                <div class="actions">
                    <button id="previewBtn" class="btn btn-primary">Preview SQL</button>
                    <button id="executeBtn" class="btn btn-danger">Execute</button>
                </div>

                <div class="preview-section">
                    <div class="preview-heading">
                        <h3>SQL Preview</h3>
                        <span class="preview-hint">Generated statement</span>
                    </div>
                    <textarea id="sqlPreview" readonly placeholder="Preview will appear here…"></textarea>
                    <div id="statusMessage" class="status-message" aria-live="polite"></div>
                </div>
            </section>

            <section class="panel-card principals-panel">
                <div class="section-header">
                    <h3>Detected users / groups</h3>
                    <span class="spacer"></span>
                    <span class="count" id="principalCount">0</span>
                </div>
                <div class="table-container">
                    <table id="principalTable">
                        <thead>
                            <tr>
                                <th>Name</th>
                                <th>Type</th>
                            </tr>
                        </thead>
                        <tbody id="principalTableBody">
                            <tr><td colspan="2" class="empty-state">No principal data loaded</td></tr>
                        </tbody>
                    </table>
                </div>
            </section>
        </main>
    </div>

    <script nonce="${nonce}" type="module" src="${scriptUri}"></script>
</body>
</html>`;
    }
}

function getNonce(): string {
    let text = '';
    const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    for (let i = 0; i < 32; i++) {
        text += possible.charAt(Math.floor(Math.random() * possible.length));
    }
    return text;
}
