const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');

const CORE_EXTENSION_ID = 'krzysztof-d.justybaselite-netezza';
const FIXTURE_TABLE_NAME = 'jbl_extension_host_fixture';
const FIXTURE_ROW_COUNT = 12;
const REQUIRED_COMMANDS = [
    'netezza.openLogin',
    'netezza.runQuery',
    'netezza.runQueryBatch',
    'netezza.refreshSchema',
    'netezza.showQueryHistory',
    'netezza.openSecurityPanel',
    'netezza.showSqlQueue',
];
// These are registered only when NODE_ENV=test. They must not exist in the
// packaged artifact smoke run.
const TEST_ONLY_COMMANDS = [
    'justybase.test.extensionHostScenario',
    'justybase.test.tableDesignerScenario',
    'justybase.test.semanticTokens',
];

function writeReport(report) {
    const reportPath = process.env.JUSTYBASE_VSIX_SMOKE_REPORT_PATH;
    if (!reportPath) {
        return;
    }
    fs.mkdirSync(path.dirname(reportPath), { recursive: true });
    fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
}

async function run() {
    const startedAt = Date.now();
    const extensionsDirectory = process.env.JUSTYBASE_VSIX_SMOKE_EXTENSIONS_DIR;
    const databasePath = process.env.JUSTYBASE_VSIX_SMOKE_DATABASE_PATH;
    const repositoryRoot = process.env.JUSTYBASE_VSIX_SMOKE_REPOSITORY_ROOT;
    assert.ok(extensionsDirectory, 'Packaged VSIX smoke requires an isolated extensions directory.');
    assert.ok(databasePath, 'Packaged VSIX smoke requires a fixture database path.');
    assert.ok(repositoryRoot, 'Packaged VSIX smoke requires the repository root for isolation checks.');

    const extension = vscode.extensions.getExtension(CORE_EXTENSION_ID);
    assert.ok(extension, `Core extension '${CORE_EXTENSION_ID}' is not available in the isolated profile.`);

    const extensionPath = path.resolve(extension.extensionPath);
    const installedRoot = path.resolve(extensionsDirectory) + path.sep;
    assert.ok(
        extensionPath.startsWith(installedRoot),
        `Extension was not loaded from the isolated installed profile: ${extensionPath}`,
    );
    assert.notEqual(extensionPath, path.resolve(repositoryRoot));
    assert.ok(
        !fs.existsSync(path.join(extensionPath, 'scripts'))
            && !fs.existsSync(path.join(extensionPath, 'src')),
        'Packaged VSIX unexpectedly contains repository sources.',
    );
    assert.ok(fs.existsSync(path.join(extensionPath, 'dist', 'extension.js')), 'Packaged extension bundle is missing.');
    assert.ok(
        fs.existsSync(path.join(extensionPath, 'THIRD_PARTY_NOTICES.md')),
        'Packaged extension is missing THIRD_PARTY_NOTICES.md.',
    );

    const api = await extension.activate();
    assert.ok(api && typeof api === 'object', 'Packaged extension did not return its public API.');
    assert.equal(api.version, 1);
    for (const method of [
        'listRegisteredDatabaseDialects',
        'openFileSqlSession',
        'executeConnectionSqlQuery',
        'listSavedConnections',
    ]) {
        assert.equal(typeof api[method], 'function', `Packaged API is missing ${method}().`);
    }

    const dialects = api.listRegisteredDatabaseDialects().map(dialect => dialect?.kind);
    assert.ok(dialects.includes('netezza'), 'Packaged extension did not register the Netezza dialect.');
    assert.ok(dialects.includes('sqlite'), 'Packaged extension did not register the SQLite dialect.');

    const registeredCommands = await vscode.commands.getCommands(true);
    const registeredSet = new Set(registeredCommands);
    for (const command of REQUIRED_COMMANDS) {
        assert.ok(registeredSet.has(command), `Packaged extension did not register command '${command}'.`);
    }
    for (const command of TEST_ONLY_COMMANDS) {
        assert.equal(registeredSet.has(command), false, `Test-only command '${command}' leaked into production activation.`);
    }

    // Exercise the bundled SQLite runtime and the public query API, proving the
    // packaged artifact can open a local session and return real rows.
    const connectionName = `vsix-smoke-${process.pid}`;
    await api.openFileSqlSession(
        {
            name: connectionName,
            host: 'local',
            port: 0,
            user: 'file',
            database: databasePath,
            dbType: 'sqlite',
        },
        {
            connectionName,
            content: '-- Packaged VSIX smoke fixture\n',
        },
    );
    const countResult = await api.executeConnectionSqlQuery(
        `SELECT COUNT(*) AS total FROM ${FIXTURE_TABLE_NAME}`,
        connectionName,
    );
    assert.equal(Number(countResult.rows[0][0]), FIXTURE_ROW_COUNT);
    const rowResult = await api.executeConnectionSqlQuery(
        `SELECT id, group_a, status FROM ${FIXTURE_TABLE_NAME} WHERE id = 1`,
        connectionName,
    );
    assert.equal(rowResult.rows.length, 1);
    assert.equal(Number(rowResult.rows[0][0]), 1);
    assert.equal(rowResult.rows[0][1], 'Alpha');
    assert.equal(rowResult.rows[0][2], 'open');

    const savedConnections = await api.listSavedConnections();
    assert.ok(
        Array.isArray(savedConnections) && savedConnections.some(connection => connection.name === connectionName),
        'Packaged extension did not expose the File SQL session through listSavedConnections().',
    );

    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    const report = {
        status: 'passed',
        extensionId: CORE_EXTENSION_ID,
        extensionVersion: extension.packageJSON?.version,
        installedProfile: path.basename(path.dirname(extensionPath)),
        activated: true,
        registeredCommandCount: registeredCommands.filter(command => command.startsWith('netezza.')).length,
        dialectKinds: dialects.filter(kind => typeof kind === 'string').sort(),
        testOnlyCommandsAbsent: true,
        sqliteFixtureRows: Number(countResult.rows[0][0]),
        durationMs: Date.now() - startedAt,
    };
    writeReport(report);
    console.log(JSON.stringify({
        type: 'vsix-smoke-extension-host',
        status: report.status,
        extensionVersion: report.extensionVersion,
        dialectKinds: report.dialectKinds,
        registeredCommandCount: report.registeredCommandCount,
        sqliteFixtureRows: report.sqliteFixtureRows,
    }));
}

module.exports = { run };
