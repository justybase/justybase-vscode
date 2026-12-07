#!/usr/bin/env node
/**
 * Protocol-level end-to-end check of the built language server.
 *
 * Spawns `dist/server/main.js` over JSON-RPC on stdio and drives every
 * capability the server advertises: completion, diagnostics, hover, inlay
 * hints, signature help, document symbols, and the custom join/metadata
 * requests. The client answers `netezza/getMetadata` from a small catalog.
 *
 * The existing `scripts/lspColumnAuthoringE2E.mjs` remains the focused column
 * authoring suite; this script is the broad wiring gate. Run `npm run build`
 * first (the npm script does it).
 *
 * Exit code 0 means every check passed; failures are reported as JSON on
 * stderr with the list of checks that did pass.
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMessageConnection, StreamMessageReader, StreamMessageWriter } from 'vscode-jsonrpc/node';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverPath = path.join(root, 'dist', 'server', 'main.js');

const SALES_SCHEMA = 'SALES';
const CATALOG = {
    CUSTOMERS: [
        ['CUSTOMER_ID', 'INTEGER'],
        ['CUSTOMER_NAME', 'VARCHAR(120)'],
        ['EMAIL', 'VARCHAR(255)'],
    ],
    USERS: [
        ['ID', 'INT8'],
        ['NAME', 'VARCHAR(100)'],
    ],
};

const columnsFor = table => (CATALOG[String(table).toUpperCase()] ?? [])
    .map(([name, type]) => ({ name, type }));

const child = spawn(process.execPath, [serverPath, '--stdio'], {
    stdio: ['pipe', 'pipe', 'inherit'],
});
const connection = createMessageConnection(
    new StreamMessageReader(child.stdout),
    new StreamMessageWriter(child.stdin),
);

connection.onRequest('netezza/getMetadata', params => {
    switch (params.kind) {
        case 'context':
            return {
                connectionName: 'e2e',
                effectiveDatabase: 'JUST_DATA',
                effectiveSchema: SALES_SCHEMA,
                databaseKind: 'netezza',
            };
        case 'tableInfo':
        case 'cachedTableInfo': {
            const columns = columnsFor(params.table);
            return columns.length > 0
                ? {
                    exists: true,
                    table: String(params.table).toUpperCase(),
                    database: 'JUST_DATA',
                    schema: SALES_SCHEMA,
                    columns,
                    columnsComplete: true,
                }
                : { exists: false, table: params.table, columns: [] };
        }
        case 'columns':
            return columnsFor(params.table);
        case 'tables':
        case 'views':
        case 'sourceObjects':
            return Object.keys(CATALOG).map(name => ({ name, schema: SALES_SCHEMA, database: 'JUST_DATA' }));
        case 'schemas':
            return [{ name: SALES_SCHEMA, database: 'JUST_DATA' }];
        case 'databases':
            return [{ name: 'JUST_DATA' }];
        case 'procedures':
        case 'cachedJoinTargets':
        case 'warmDatabaseColumns':
            return [];
        case 'netezzaDefaultSchema':
            return SALES_SCHEMA;
        case 'qualifyTable':
            return null;
        default:
            return [];
    }
});
connection.onNotification(() => undefined);
connection.onRequest('client/registerCapability', () => null);
connection.onRequest('workspace/configuration', params => params.items.map(() => null));
connection.listen();

const diagnosticsWaiters = new Map();
connection.onNotification('textDocument/publishDiagnostics', params => {
    const waiters = diagnosticsWaiters.get(params.uri) ?? [];
    diagnosticsWaiters.delete(params.uri);
    for (const resolve of waiters) {
        resolve(params.diagnostics ?? []);
    }
});

/** Waits for the next publish, so a previous version can never satisfy the check. */
function nextDiagnostics(uri, timeoutMs = 8000) {
    return new Promise((resolve, reject) => {
        const waiters = diagnosticsWaiters.get(uri) ?? [];
        const timer = setTimeout(() => {
            reject(new Error(`timed out waiting for diagnostics for ${uri}`));
        }, timeoutMs);
        waiters.push(diagnostics => {
            clearTimeout(timer);
            resolve(diagnostics);
        });
        diagnosticsWaiters.set(uri, waiters);
    });
}

const positionOf = (text, needle, occurrence = 0, shift = 1) => {
    let offset = -1;
    for (let index = 0; index <= occurrence; index += 1) {
        offset = text.indexOf(needle, offset + 1);
    }
    assert.ok(offset >= 0, `missing ${needle}`);
    const before = text.slice(0, offset + shift);
    const lines = before.split('\n');
    return { line: lines.length - 1, character: lines[lines.length - 1].length };
};

const rangeOf = (text, startNeedle, endNeedle) => {
    const start = positionOf(text, startNeedle, 0, 0);
    const end = positionOf(text, endNeedle, 0, endNeedle.length);
    return { start, end };
};

let version = 0;
function open(uri, text) {
    connection.sendNotification('textDocument/didOpen', {
        textDocument: { uri, languageId: 'sql', version: (version += 1), text },
    });
    return text;
}

function change(uri, text) {
    connection.sendNotification('textDocument/didChange', {
        textDocument: { uri, version: (version += 1) },
        contentChanges: [{ text }],
    });
    return text;
}

const checks = [];
const failures = [];
async function check(name, run) {
    try {
        await run();
        checks.push(name);
    } catch (error) {
        failures.push({ name, message: error instanceof Error ? error.message : String(error) });
    }
}

const uri = 'file:///e2e/protocol.sql';
let sql = '';

try {
    const initializeResult = await connection.sendRequest('initialize', {
        processId: process.pid,
        rootUri: null,
        capabilities: {},
        initializationOptions: {},
    });
    connection.sendNotification('initialized', {});

    await check('initialize-capabilities', async () => {
        const capabilities = initializeResult?.capabilities ?? {};
        assert.equal(capabilities.textDocumentSync, 2, 'incremental text sync');
        assert.ok(capabilities.completionProvider?.triggerCharacters?.includes('.'));
        assert.equal(capabilities.hoverProvider, true);
        assert.equal(capabilities.definitionProvider, true);
        assert.equal(capabilities.referencesProvider, true);
        assert.equal(capabilities.renameProvider?.prepareProvider, true);
        assert.equal(capabilities.inlayHintProvider, true);
        assert.ok(capabilities.signatureHelpProvider?.triggerCharacters?.includes('('));
        assert.equal(capabilities.codeActionProvider, true);
    });

    sql = 'SELECT C.CUSTOMER_ID, C.EMAIL FROM JUST_DATA.SALES.CUSTOMERS C WHERE C.CUSTOMER_ID = \'7\'';

    await check('diagnostics-on-open', async () => {
        const pending = nextDiagnostics(uri);
        open(uri, sql);
        const diagnostics = await pending;
        assert.ok(
            diagnostics.some(diagnostic => diagnostic.code === 'SQL025'),
            `expected SQL025, got ${diagnostics.map(diagnostic => diagnostic.code).join(',') || 'none'}`,
        );
        assert.ok(diagnostics.every(diagnostic => diagnostic.range && diagnostic.message));
    });

    await check('diagnostics-on-change', async () => {
        const pending = nextDiagnostics(uri);
        change(uri, 'SELECT C.CUSTOMER_ID FROM JUST_DATA.SALES.CUSTOMERS C WHERE C.CUSTOMER_ID = \'8\'');
        const diagnostics = await pending;
        assert.ok(diagnostics.some(diagnostic => diagnostic.code === 'SQL025'));
        // Restore the text the later checks address their positions in.
        change(uri, sql);
    });

    await check('completion-keywords', async () => {
        const items = await connection.sendRequest('textDocument/completion', {
            textDocument: { uri },
            position: positionOf(sql, 'SELECT', 0, 0),
            context: { triggerKind: 1 },
        });
        const labels = (items?.items ?? items ?? []).map(item => item.label);
        assert.ok(labels.includes('SELECT'), 'keyword completion includes SELECT');
    });

    await check('completion-columns', async () => {
        const columnSql = 'SELECT C. FROM JUST_DATA.SALES.CUSTOMERS C';
        const columnUri = 'file:///e2e/columns.sql';
        open(columnUri, columnSql);
        const items = await connection.sendRequest('textDocument/completion', {
            textDocument: { uri: columnUri },
            position: positionOf(columnSql, 'C.', 0, 2),
            context: { triggerKind: 2, triggerCharacter: '.' },
        });
        const labels = (items?.items ?? items ?? []).map(item => item.label);
        assert.ok(labels.includes('CUSTOMER_ID'), `expected CUSTOMER_ID, got ${labels.slice(0, 8).join(',')}`);
        assert.ok(labels.includes('EMAIL'));
    });

    await check('hover', async () => {
        const hover = await connection.sendRequest('textDocument/hover', {
            textDocument: { uri },
            position: positionOf(sql, 'C.EMAIL', 0, 3),
        });
        assert.match(hover?.contents?.value ?? '', /type: `VARCHAR\(255\)`/);
    });

    await check('inlay-hints', async () => {
        const hintSql = 'SELECT U.ID, U.NAME FROM JUST_DATA..USERS U WHERE U.ID > 0';
        const hintUri = 'file:///e2e/hints.sql';
        open(hintUri, hintSql);
        const hints = await connection.sendRequest('textDocument/inlayHint', {
            textDocument: { uri: hintUri },
            range: rangeOf(hintSql, 'SELECT', '0'),
        });
        assert.ok(Array.isArray(hints), 'inlay hints are an array');
        const labels = hints.map(hint => String(hint.label));
        assert.ok(labels.some(label => label.includes('INT8')), `expected INT8 hint, got ${labels.join('|')}`);
        assert.ok(labels.some(label => label.includes('VARCHAR(100)')));
    });

    await check('signature-help', async () => {
        const signatureSql = 'SELECT COALESCE(';
        const signatureUri = 'file:///e2e/signature.sql';
        open(signatureUri, signatureSql);
        const help = await connection.sendRequest('textDocument/signatureHelp', {
            textDocument: { uri: signatureUri },
            position: positionOf(signatureSql, '(', 0, 1),
        });
        assert.ok(help === null || Array.isArray(help.signatures), 'signature help shape');
        if (help) {
            assert.ok(help.signatures.every(signature => typeof signature.label === 'string'));
        }
    });

    await check('definition-references-rename', async () => {
        const definition = await connection.sendRequest('textDocument/definition', {
            textDocument: { uri },
            position: positionOf(sql, 'C.EMAIL', 0, 3),
        });
        assert.ok(definition === null || Array.isArray(definition) || definition.uri, 'definition shape');
        const references = await connection.sendRequest('textDocument/references', {
            textDocument: { uri },
            position: positionOf(sql, 'C.EMAIL', 0, 3),
            context: { includeDeclaration: false },
        });
        assert.ok(Array.isArray(references) && references.length >= 1, 'references include the current use');
        const prepared = await connection.sendRequest('textDocument/prepareRename', {
            textDocument: { uri },
            position: positionOf(sql, 'C.EMAIL', 0, 3),
        });
        assert.equal(prepared, null, 'physical columns are not renameable');
    });

    await check('join-knowledge-suggestions', async () => {
        const response = await connection.sendRequest('netezza/getJoinKnowledgeSuggestions', {
            documentUri: uri,
            position: positionOf(sql, 'C.CUSTOMER_ID', 1, 2),
        });
        assert.ok(response && Array.isArray(response.items), 'join knowledge returns { items }');
    });

    await check('join-ghost-suggestion', async () => {
        const response = await connection.sendRequest('netezza/joinGhostSuggestion', {
            documentUri: uri,
            position: positionOf(sql, 'C.EMAIL', 0, 3),
            mode: 'join',
        });
        assert.ok(response === null || typeof response === 'object', 'join ghost shape');
    });

    await check('metadata-cache-invalidated', async () => {
        connection.sendNotification('netezza/metadataCacheInvalidated', {});
        // After invalidation the server re-requests context and keeps serving.
        const hover = await connection.sendRequest('textDocument/hover', {
            textDocument: { uri },
            position: positionOf(sql, 'C.EMAIL', 0, 3),
        });
        assert.match(hover?.contents?.value ?? '', /type: `VARCHAR\(255\)`/);
    });

    await check('unknown-document', async () => {
        const hover = await connection.sendRequest('textDocument/hover', {
            textDocument: { uri: 'file:///e2e/missing.sql' },
            position: { line: 0, character: 0 },
        });
        assert.equal(hover, null);
        const completion = await connection.sendRequest('textDocument/completion', {
            textDocument: { uri: 'file:///e2e/missing.sql' },
            position: { line: 0, character: 0 },
        });
        const labels = completion?.items ?? completion ?? [];
        assert.deepEqual(labels, []);
    });

    console.log(JSON.stringify({
        type: 'lsp-protocol-e2e',
        status: failures.length === 0 ? 'passed' : 'failed',
        checks,
        failures,
    }));
    if (failures.length > 0) {
        process.exitCode = 1;
    }
} catch (error) {
    console.error(JSON.stringify({ type: 'lsp-protocol-e2e', status: 'failed', checks }));
    console.error(error);
    process.exitCode = 1;
} finally {
    try {
        await connection.sendRequest('shutdown');
        connection.sendNotification('exit');
    } catch {
        // The server may already be gone.
    }
    connection.dispose();
    child.kill();
}
