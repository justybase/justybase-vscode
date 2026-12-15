#!/usr/bin/env node

/**
 * Install a packaged JustyBase VSIX into an isolated VS Code profile and run
 * the packaged-artifact smoke test against the installed extension.
 *
 * This is intentionally separate from the development Extension Host suites:
 * `--extensionDevelopmentPath` loads the working tree, while this script
 * installs the VSIX through the VS Code CLI and launches VS Code with an empty
 * profile containing only that installed extension.
 */
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
    resolveCliPathFromVSCodeExecutablePath,
    runTests,
} = require('@vscode/test-electron');
const {
    createSqliteFixture,
    SQLITE_TABLE_NAME,
} = require('../extensionHost/extensionHostFixture');
const {
    describeVSCodeTestFailure,
    resolveVSCodeExecutable,
    toVSCodeTestError,
} = require('../extensionHost/vscodeTestRuntime');

const REPOSITORY_ROOT = path.resolve(__dirname, '..', '..');
const CORE_EXTENSION_ID = 'krzysztof-d.justybaselite-netezza';
const CORE_PACKAGE_NAME = 'justybaselite-netezza';
const DEFAULT_VSCODE_TEST_VERSION = 'stable';
const SMOKE_TEST_PATH = path.join(__dirname, 'smokeTest.js');

function parseArguments(argv) {
    const options = {
        vsixPath: undefined,
        keepArtifacts: process.env.JUSTYBASE_VSIX_SMOKE_KEEP_ARTIFACTS === '1',
        reportPath: process.env.JUSTYBASE_VSIX_SMOKE_REPORT_PATH || undefined,
    };
    for (let index = 0; index < argv.length; index += 1) {
        const argument = argv[index];
        if (argument === '--vsix') {
            const value = argv[index + 1];
            if (!value || value.startsWith('--')) {
                throw new Error('Missing value for --vsix.');
            }
            options.vsixPath = path.resolve(value);
            index += 1;
        } else if (argument === '--report') {
            const value = argv[index + 1];
            if (!value || value.startsWith('--')) {
                throw new Error('Missing value for --report.');
            }
            options.reportPath = path.resolve(value);
            index += 1;
        } else if (argument === '--keep-artifacts') {
            options.keepArtifacts = true;
        } else if (argument === '--help' || argument === '-h') {
            options.help = true;
        } else {
            throw new Error(`Unknown argument: ${argument}`);
        }
    }
    return options;
}

function findCoreVsixFiles(directory) {
    if (!fs.existsSync(directory)) {
        return [];
    }
    return fs.readdirSync(directory, { withFileTypes: true })
        .filter(entry => entry.isFile()
            && entry.name.startsWith(`${CORE_PACKAGE_NAME}-`)
            && entry.name.toLowerCase().endsWith('.vsix'))
        .map(entry => path.join(directory, entry.name));
}

function resolveVsixPath({ explicitPath, repositoryRoot = REPOSITORY_ROOT } = {}) {
    if (explicitPath) {
        const candidate = path.resolve(explicitPath);
        if (!candidate.toLowerCase().endsWith('.vsix') || !fs.existsSync(candidate)) {
            throw new Error(`Packaged VSIX not found: ${candidate}`);
        }
        return candidate;
    }

    const candidates = [
        ...findCoreVsixFiles(path.join(repositoryRoot, 'artifacts')),
        ...findCoreVsixFiles(repositoryRoot),
    ];
    if (candidates.length === 0) {
        throw new Error(
            'No packaged core VSIX was found. Run "npm run build && npm run package" first '
            + 'or pass --vsix <path>.',
        );
    }
    candidates.sort((left, right) => fs.statSync(right).mtimeMs - fs.statSync(left).mtimeMs);
    return candidates[0];
}

function createProfileDirectories(temporaryRoot) {
    const extensions = path.join(temporaryRoot, 'extensions');
    const userData = path.join(temporaryRoot, 'user-data');
    const work = path.join(temporaryRoot, 'work');
    for (const directory of [extensions, userData, work]) {
        fs.mkdirSync(directory, { recursive: true });
    }
    return { extensions, userData, work };
}

function buildInstallArguments(vsixPath, directories) {
    return [
        `--extensions-dir=${directories.extensions}`,
        `--user-data-dir=${directories.userData}`,
        '--install-extension',
        vsixPath,
        '--force',
    ];
}

function findInstalledExtensionDirectory(extensionsDirectory) {
    if (!fs.existsSync(extensionsDirectory)) {
        return undefined;
    }
    const match = fs.readdirSync(extensionsDirectory, { withFileTypes: true })
        .filter(entry => entry.isDirectory() && entry.name.startsWith(`${CORE_EXTENSION_ID}-`))
        .map(entry => entry.name)
        .sort()
        .at(-1);
    return match ? path.join(extensionsDirectory, match) : undefined;
}

function installVsix(vscodeExecutablePath, vsixPath, directories, { spawn = spawnSync } = {}) {
    const cliPath = resolveCliPathFromVSCodeExecutablePath(vscodeExecutablePath);
    const argumentsList = buildInstallArguments(vsixPath, directories);
    const result = spawn(
        process.platform === 'win32' ? `"${cliPath}"` : cliPath,
        argumentsList,
        {
            encoding: 'utf8',
            shell: process.platform === 'win32',
            windowsHide: true,
            stdio: 'pipe',
            timeout: 180_000,
        },
    );
    if (result.error) {
        throw new Error(`VS Code CLI installation failed: ${result.error.message}`);
    }
    if (result.status !== 0) {
        const output = [result.stderr, result.stdout]
            .filter(value => typeof value === 'string' && value.trim().length > 0)
            .join('\n')
            .trim();
        throw new Error(
            `VS Code CLI could not install ${path.basename(vsixPath)} (exit ${result.status ?? 'unknown'})`
            + `${output ? `: ${output.slice(-2000)}` : '.'}`,
        );
    }
    const installedDirectory = findInstalledExtensionDirectory(directories.extensions);
    if (!installedDirectory) {
        throw new Error(
            `VS Code CLI reported success but ${CORE_EXTENSION_ID} was not found under ${directories.extensions}.`,
        );
    }
    return installedDirectory;
}

function buildSmokeEnvironment({
    baseEnvironment = process.env,
    extensionsDirectory,
    databasePath,
    repositoryRoot = REPOSITORY_ROOT,
    reportPath,
}) {
    const environment = { ...baseEnvironment };
    for (const key of Object.keys(environment)) {
        if (key.startsWith('JUSTYBASE_VSIX_SMOKE_')) {
            delete environment[key];
        }
    }
    // Run the packaged extension with production semantics so test-only
    // commands from the development Extension Host harness are absent.
    environment.NODE_ENV = 'production';
    environment.JUSTYBASE_VSIX_SMOKE = '1';
    environment.JUSTYBASE_VSIX_SMOKE_EXTENSIONS_DIR = extensionsDirectory;
    environment.JUSTYBASE_VSIX_SMOKE_DATABASE_PATH = databasePath;
    environment.JUSTYBASE_VSIX_SMOKE_REPOSITORY_ROOT = repositoryRoot;
    if (reportPath) {
        environment.JUSTYBASE_VSIX_SMOKE_REPORT_PATH = reportPath;
    }
    if (process.platform === 'linux') {
        environment.ELECTRON_DISABLE_SANDBOX = '1';
    }
    return environment;
}

/**
 * VS Code only enables its extension-test runner when an extension
 * development path is supplied. A tiny identity-less harness extension keeps
 * test mode enabled without loading the product from the repository; the
 * packaged extension itself is loaded from the isolated installed profile.
 */
function createSmokeHarnessExtension(workDirectory) {
    const harnessDirectory = path.join(workDirectory, 'test-harness-extension');
    fs.mkdirSync(harnessDirectory, { recursive: true });
    fs.writeFileSync(
        path.join(harnessDirectory, 'package.json'),
        `${JSON.stringify({
            name: 'justybase-vsix-smoke-harness',
            publisher: 'justybase-internal',
            version: '1.0.0',
            engines: { vscode: '^1.109.0' },
            main: './extension.js',
        }, null, 2)}\n`,
        'utf8',
    );
    fs.writeFileSync(
        path.join(harnessDirectory, 'extension.js'),
        "'use strict';\nexports.activate = () => undefined;\nexports.deactivate = () => undefined;\n",
        'utf8',
    );
    return harnessDirectory;
}

function buildLaunchArguments(directories) {
    return [
        `--user-data-dir=${directories.userData}`,
        `--extensions-dir=${directories.extensions}`,
        '--disable-workspace-trust',
        '--disable-gpu',
        '--skip-welcome',
        '--skip-release-notes',
        ...(process.platform === 'linux'
            ? ['--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu-sandbox']
            : []),
    ];
}

async function runVsixSmoke(options = {}) {
    const repositoryRoot = options.repositoryRoot ?? REPOSITORY_ROOT;
    const vsixPath = resolveVsixPath({ explicitPath: options.vsixPath, repositoryRoot });
    // The fixture is created by the parent Node process; the Extension Host
    // receives only the absolute path.
    const temporaryRoot = options.temporaryRoot
        ? path.resolve(options.temporaryRoot)
        : fs.mkdtempSync(path.join(os.tmpdir(), 'justybase-vsix-smoke-'));
    const directories = createProfileDirectories(temporaryRoot);
    const databasePath = path.join(directories.work, 'vsix-smoke.sqlite');
    (options.createFixture ?? createSqliteFixture)(databasePath);
    const reportPath = options.reportPath
        ? path.resolve(options.reportPath)
        : path.join(temporaryRoot, 'vsix-smoke-report.json');
    const requestedVersion = (process.env.JUSTYBASE_VSIX_SMOKE_VSCODE_VERSION
        || DEFAULT_VSCODE_TEST_VERSION).trim();

    let passed = false;
    try {
        console.log(`=== Packaged VSIX smoke (${requestedVersion}, ${process.platform}) ===`);
        console.log(`VSIX: ${path.relative(repositoryRoot, vsixPath) || vsixPath}`);
        const vscodeExecutablePath = await (options.resolveExecutable ?? resolveVSCodeExecutable)({
            version: requestedVersion,
        });

        const installedDirectory = (options.install
            ?? ((executablePath, packagePath, directoriesValue) => installVsix(executablePath, packagePath, directoriesValue)))(
            vscodeExecutablePath,
            vsixPath,
            directories,
        );
        console.log(`Installed extension profile: ${path.basename(installedDirectory)}`);

        const harnessDirectory = createSmokeHarnessExtension(directories.work);
        const runTestsImpl = options.runTests ?? runTests;
        const launchOptions = {
            vscodeExecutablePath,
            // The development path is only a tiny test-mode harness; the
            // product under test comes from the isolated installed profile.
            extensionDevelopmentPath: harnessDirectory,
            extensionTestsPath: options.extensionTestsPath ?? SMOKE_TEST_PATH,
            extensionTestsEnv: buildSmokeEnvironment({
                extensionsDirectory: directories.extensions,
                databasePath,
                repositoryRoot,
                reportPath,
            }),
            launchArgs: buildLaunchArguments(directories),
        };
        if (requestedVersion && requestedVersion !== 'stable') {
            launchOptions.version = requestedVersion;
        }

        try {
            const exitCode = await runTestsImpl(launchOptions);
            if (exitCode !== 0) {
                throw new Error(`VS Code Extension Host exited with code ${exitCode}.`);
            }
        } catch (error) {
            throw toVSCodeTestError(error);
        }

        if (!fs.existsSync(reportPath)) {
            throw new Error(`Packaged VSIX smoke did not write its report: ${reportPath}`);
        }
        const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
        if (report.status !== 'passed') {
            throw new Error(`Packaged VSIX smoke report is not passed: ${report.status ?? 'missing'}`);
        }
        passed = true;
        console.log(`Packaged VSIX smoke passed; report: ${reportPath}`);
        console.log(JSON.stringify({
            type: 'vsix-smoke',
            status: report.status,
            extensionVersion: report.extensionVersion,
            commandCount: report.registeredCommandCount,
            fixtureRows: report.sqliteFixtureRows,
            dialectKinds: report.dialectKinds,
        }));
        return report;
    } catch (error) {
        const failure = error instanceof Error ? error : new Error(describeVSCodeTestFailure(error));
        throw new Error(`Packaged VSIX smoke failed: ${failure.message}`);
    } finally {
        const preserve = options.keepArtifacts || !passed;
        if (!preserve) {
            fs.rmSync(temporaryRoot, {
                recursive: true,
                force: true,
                maxRetries: 20,
                retryDelay: 250,
            });
        } else {
            console.log(`Packaged VSIX smoke artifacts retained at ${temporaryRoot}`);
        }
    }
}

async function main(argv = process.argv.slice(2)) {
    const options = parseArguments(argv);
    if (options.help) {
        process.stdout.write(
            'Usage: node scripts/vsixSmoke/vsixSmoke.js [--vsix <path>] [--report <path>] [--keep-artifacts]\n',
        );
        return;
    }
    await runVsixSmoke(options);
}

if (require.main === module) {
    main().catch(error => {
        console.error(error instanceof Error ? error.message : error);
        process.exit(1);
    });
}

module.exports = {
    CORE_EXTENSION_ID,
    CORE_PACKAGE_NAME,
    DEFAULT_VSCODE_TEST_VERSION,
    SMOKE_TEST_PATH,
    SQLITE_TABLE_NAME,
    buildInstallArguments,
    buildLaunchArguments,
    buildSmokeEnvironment,
    createProfileDirectories,
    findCoreVsixFiles,
    findInstalledExtensionDirectory,
    installVsix,
    parseArguments,
    resolveVsixPath,
    runVsixSmoke,
};
