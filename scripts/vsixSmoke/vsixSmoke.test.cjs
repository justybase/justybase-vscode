const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
    CORE_EXTENSION_ID,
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
} = require('./vsixSmoke');

function withTemporaryDirectory(prefix, callback) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    try {
        return callback(directory);
    } finally {
        fs.rmSync(directory, { recursive: true, force: true });
    }
}

test('parseArguments accepts explicit VSIX, report, and artifact retention', () => {
    const options = parseArguments([
        '--vsix',
        'artifacts/justybaselite-netezza-3.24.0.vsix',
        '--report',
        'artifacts/vsix-smoke/report.json',
        '--keep-artifacts',
    ]);
    assert.equal(options.vsixPath, path.resolve('artifacts/justybaselite-netezza-3.24.0.vsix'));
    assert.equal(options.reportPath, path.resolve('artifacts/vsix-smoke/report.json'));
    assert.equal(options.keepArtifacts, true);
    assert.throws(() => parseArguments(['--vsix']), /Missing value for --vsix/u);
    assert.throws(() => parseArguments(['--unknown']), /Unknown argument/u);
});

test('resolveVsixPath finds only packaged core artifacts and can select explicitly', () => {
    withTemporaryDirectory('justybase-vsix-resolve-', repositoryRoot => {
        const artifacts = path.join(repositoryRoot, 'artifacts');
        fs.mkdirSync(artifacts, { recursive: true });
        const rootVsix = path.join(repositoryRoot, 'justybaselite-netezza-3.24.0.vsix');
        const artifactVsix = path.join(artifacts, 'justybaselite-netezza-3.25.0.vsix');
        const optionalVsix = path.join(repositoryRoot, 'justybaselite-db2-3.24.0.vsix');
        fs.writeFileSync(rootVsix, 'root');
        fs.writeFileSync(artifactVsix, 'artifact');
        fs.writeFileSync(optionalVsix, 'optional');

        assert.deepEqual(findCoreVsixFiles(repositoryRoot), [rootVsix]);
        assert.equal(resolveVsixPath({ repositoryRoot }), artifactVsix);
        assert.equal(resolveVsixPath({ explicitPath: rootVsix, repositoryRoot }), rootVsix);
        assert.throws(() => resolveVsixPath({ repositoryRoot: path.join(repositoryRoot, 'empty') }), /No packaged core VSIX/u);
        assert.throws(
            () => resolveVsixPath({ explicitPath: optionalVsix.replace('db2', 'missing'), repositoryRoot }),
            /Packaged VSIX not found/u,
        );
        assert.throws(
            () => resolveVsixPath({ explicitPath: path.join(repositoryRoot, 'package.json'), repositoryRoot }),
            /Packaged VSIX not found/u,
        );
    });
});

test('install arguments target an isolated extensions and user-data profile', () => {
    const directories = {
        extensions: path.join('tmp', 'extensions'),
        userData: path.join('tmp', 'user-data'),
        work: path.join('tmp', 'work'),
    };
    const argumentsList = buildInstallArguments('C:\\artifacts\\core.vsix', directories);
    assert.ok(argumentsList.includes(`--extensions-dir=${directories.extensions}`));
    assert.ok(argumentsList.includes(`--user-data-dir=${directories.userData}`));
    assert.ok(argumentsList.includes('--install-extension'));
    assert.ok(argumentsList.includes('C:\\artifacts\\core.vsix'));
    assert.ok(argumentsList.includes('--force'));

    const launchArguments = buildLaunchArguments(directories);
    assert.ok(launchArguments.includes(`--extensions-dir=${directories.extensions}`));
    assert.ok(launchArguments.includes(`--user-data-dir=${directories.userData}`));
    assert.ok(launchArguments.includes('--disable-workspace-trust'));
    if (process.platform === 'linux') {
        assert.ok(launchArguments.includes('--no-sandbox'));
    }
});

test('createProfileDirectories creates all isolated directories', () => {
    withTemporaryDirectory('justybase-vsix-profile-', root => {
        const directories = createProfileDirectories(root);
        for (const directory of Object.values(directories)) {
            assert.equal(fs.statSync(directory).isDirectory(), true);
        }
    });
});

test('findInstalledExtensionDirectory locates the installed versioned extension', () => {
    withTemporaryDirectory('justybase-vsix-installed-', root => {
        assert.equal(findInstalledExtensionDirectory(root), undefined);
        assert.equal(findInstalledExtensionDirectory(path.join(root, 'missing')), undefined);
        const other = path.join(root, 'krzysztof-d.justybaselite-db2-3.24.0');
        const installed = path.join(root, `${CORE_EXTENSION_ID}-3.24.0`);
        const older = path.join(root, `${CORE_EXTENSION_ID}-3.23.0`);
        fs.mkdirSync(other);
        fs.mkdirSync(installed);
        fs.mkdirSync(older);
        assert.equal(findInstalledExtensionDirectory(root), installed);
    });
});

test('installVsix invokes the VS Code CLI with the isolated profile arguments', () => {
    withTemporaryDirectory('justybase-vsix-cli-', root => {
        const directories = createProfileDirectories(root);
        fs.mkdirSync(path.join(directories.extensions, `${CORE_EXTENSION_ID}-3.24.0`));
        const calls = [];
        const fakeSpawn = (command, args, options) => {
            calls.push({ command, args, options });
            return { status: 0, stdout: 'Extension installed.', stderr: '' };
        };
        const executable = process.platform === 'win32'
            ? path.join(root, 'Code.exe')
            : path.join(root, 'bin', 'code');
        const installed = installVsix(executable, path.join(root, 'core.vsix'), directories, {
            spawn: fakeSpawn,
        });
        assert.equal(installed, path.join(directories.extensions, `${CORE_EXTENSION_ID}-3.24.0`));
        assert.equal(calls.length, 1);
        assert.ok(calls[0].args.includes(`--extensions-dir=${directories.extensions}`));
        assert.ok(calls[0].args.includes('--install-extension'));
        assert.equal(calls[0].options.shell, process.platform === 'win32');
    });
});

test('installVsix reports CLI failures and missing installed directories', () => {
    withTemporaryDirectory('justybase-vsix-cli-fail-', root => {
        const directories = createProfileDirectories(root);
        const executable = process.platform === 'win32'
            ? path.join(root, 'Code.exe')
            : path.join(root, 'bin', 'code');
        assert.throws(
            () => installVsix(executable, path.join(root, 'core.vsix'), directories, {
                spawn: () => ({ status: 1, stdout: '', stderr: 'bad VSIX' }),
            }),
            /could not install core\.vsix.*bad VSIX/su,
        );
        assert.throws(
            () => installVsix(executable, path.join(root, 'core.vsix'), directories, {
                spawn: () => ({ status: 0, stdout: '', stderr: '' }),
            }),
            /was not found under/u,
        );
        assert.throws(
            () => installVsix(executable, path.join(root, 'core.vsix'), directories, {
                spawn: () => ({ error: new Error('spawn failed'), status: null }),
            }),
            /installation failed: spawn failed/u,
        );
    });
});

test('buildSmokeEnvironment forces production semantics and clears stale smoke settings', () => {
    const environment = buildSmokeEnvironment({
        baseEnvironment: {
            PATH: '/usr/bin',
            NODE_ENV: 'test',
            JUSTYBASE_VSIX_SMOKE_REPORT_PATH: '/stale/report.json',
            JUSTYBASE_VSIX_SMOKE_EXTENSIONS_DIR: '/stale/extensions',
        },
        extensionsDirectory: '/tmp/profile/extensions',
        databasePath: '/tmp/profile/work/fixture.sqlite',
        repositoryRoot: '/repo',
        reportPath: '/tmp/report.json',
    });
    assert.equal(environment.NODE_ENV, 'production');
    assert.equal(environment.PATH, '/usr/bin');
    assert.equal(environment.JUSTYBASE_VSIX_SMOKE_REPORT_PATH, '/tmp/report.json');
    assert.equal(environment.JUSTYBASE_VSIX_SMOKE_EXTENSIONS_DIR, '/tmp/profile/extensions');
    assert.equal(environment.JUSTYBASE_VSIX_SMOKE_DATABASE_PATH, '/tmp/profile/work/fixture.sqlite');
    assert.equal(environment.JUSTYBASE_VSIX_SMOKE_REPOSITORY_ROOT, '/repo');
    if (process.platform === 'linux') {
        assert.equal(environment.ELECTRON_DISABLE_SANDBOX, '1');
    }
});

test('runVsixSmoke installs the artifact and runs the packaged extension tests only', async () => {
    await withTemporaryDirectoryAsync('justybase-vsix-run-', async root => {
        const vsixPath = path.join(root, 'justybaselite-netezza-3.24.0.vsix');
        fs.writeFileSync(vsixPath, 'fake vsix');
        const temporaryRoot = path.join(root, 'profile');
        const reportPath = path.join(root, 'report.json');
        const calls = [];
        let harnessManifest = '';
        const report = await runVsixSmoke({
            vsixPath,
            reportPath,
            temporaryRoot,
            resolveExecutable: async () => path.join(root, 'Code.exe'),
            createFixture: databasePath => fs.writeFileSync(databasePath, ''),
            install: (executable, packagePath, directories) => {
                calls.push({ step: 'install', executable, packagePath, directories });
                return path.join(directories.extensions, `${CORE_EXTENSION_ID}-3.24.0`);
            },
            runTests: async options => {
                calls.push({ step: 'run', options });
                harnessManifest = fs.readFileSync(
                    path.join(options.extensionDevelopmentPath, 'package.json'),
                    'utf8',
                );
                fs.writeFileSync(
                    options.extensionTestsEnv.JUSTYBASE_VSIX_SMOKE_REPORT_PATH,
                    JSON.stringify({
                        status: 'passed',
                        extensionVersion: '3.24.0',
                        registeredCommandCount: 42,
                        sqliteFixtureRows: 12,
                        dialectKinds: ['netezza', 'sqlite'],
                    }),
                );
                return 0;
            },
        });
        assert.equal(report.status, 'passed');
        assert.equal(report.extensionVersion, '3.24.0');
        assert.deepEqual(calls.map(call => call.step), ['install', 'run']);
        const run = calls[1].options;
        assert.equal(
            run.extensionDevelopmentPath,
            path.join(calls[0].directories.work, 'test-harness-extension'),
        );
        assert.ok(harnessManifest.includes('vsix-smoke-harness'));
        assert.equal(run.extensionTestsPath, path.resolve(__dirname, 'smokeTest.js'));
        assert.equal(run.extensionTestsEnv.NODE_ENV, 'production');
        assert.equal(run.extensionTestsEnv.JUSTYBASE_VSIX_SMOKE_EXTENSIONS_DIR, calls[0].directories.extensions);
        assert.ok(run.launchArgs.includes(`--extensions-dir=${calls[0].directories.extensions}`));
        assert.equal(fs.existsSync(temporaryRoot), false, 'Passing smoke should clean up its profile.');
    });
});

test('runVsixSmoke fails when the test runner or report fails', async () => {
    await withTemporaryDirectoryAsync('justybase-vsix-run-fail-', async root => {
        const vsixPath = path.join(root, 'justybaselite-netezza-3.24.0.vsix');
        fs.writeFileSync(vsixPath, 'fake vsix');
        const temporaryRoot = path.join(root, 'profile');
        await assert.rejects(
            runVsixSmoke({
                vsixPath,
                temporaryRoot,
                keepArtifacts: true,
                resolveExecutable: async () => path.join(root, 'Code.exe'),
                createFixture: databasePath => fs.writeFileSync(databasePath, ''),
                install: (_executable, _packagePath, directories) => path.join(
                    directories.extensions,
                    `${CORE_EXTENSION_ID}-3.24.0`,
                ),
                runTests: async () => 7,
            }),
            /Packaged VSIX smoke failed: VS Code Extension Host exited with code 7/u,
        );
        fs.rmSync(temporaryRoot, { recursive: true, force: true });

        await assert.rejects(
            runVsixSmoke({
                vsixPath,
                temporaryRoot,
                keepArtifacts: true,
                resolveExecutable: async () => path.join(root, 'Code.exe'),
                createFixture: databasePath => fs.writeFileSync(databasePath, ''),
                install: (_executable, _packagePath, directories) => path.join(
                    directories.extensions,
                    `${CORE_EXTENSION_ID}-3.24.0`,
                ),
                runTests: async options => {
                    fs.writeFileSync(
                        options.extensionTestsEnv.JUSTYBASE_VSIX_SMOKE_REPORT_PATH,
                        JSON.stringify({ status: 'failed' }),
                    );
                    return 0;
                },
            }),
            /Packaged VSIX smoke report is not passed/u,
        );
        fs.rmSync(temporaryRoot, { recursive: true, force: true });
    });
});

async function withTemporaryDirectoryAsync(prefix, callback) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    try {
        return await callback(directory);
    } finally {
        fs.rmSync(directory, { recursive: true, force: true });
    }
}
