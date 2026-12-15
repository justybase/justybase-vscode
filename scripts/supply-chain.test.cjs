const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
    checkLicenses,
    evaluateLicenseExpression,
    manifestLicense,
    normalizeLicenseValue,
    packageNameFromLockKey,
} = require('./check-licenses');
const {
    generateSbom,
    normalizeSbom,
    validateSbom,
} = require('./generate-sbom');

function writeJson(filePath, value) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function createLicenseFixture({ rootLicense = 'Apache-2.0', lockEntries, extensionLockEntries } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'justybase-license-fixture-'));
    writeJson(path.join(root, 'package.json'), {
        name: 'fixture-root',
        version: '1.0.0',
        license: rootLicense,
        workspaces: ['packages/*'],
    });
    writeJson(path.join(root, 'packages', 'workspace-package', 'package.json'), {
        name: '@fixture/workspace-package',
        version: '1.0.0',
        license: 'Apache-2.0',
    });
    writeJson(path.join(root, 'package-lock.json'), {
        name: 'fixture-root',
        version: '1.0.0',
        lockfileVersion: 3,
        packages: {
            '': { name: 'fixture-root', version: '1.0.0', license: rootLicense },
            'node_modules/@fixture/workspace-package': {
                resolved: 'packages/workspace-package',
                link: true,
            },
            ...(lockEntries ?? {
                'node_modules/mit-dep': { version: '1.0.0', license: 'MIT' },
                'node_modules/dev-only': { version: '1.0.0', dev: true },
            }),
        },
    });
    writeJson(path.join(root, 'extensions', 'sample', 'package.json'), {
        name: 'fixture-extension',
        version: '1.0.0',
        license: 'Apache-2.0',
    });
    writeJson(path.join(root, 'extensions', 'sample', 'package-lock.json'), {
        name: 'fixture-extension',
        version: '1.0.0',
        lockfileVersion: 3,
        packages: {
            '': { name: 'fixture-extension', version: '1.0.0' },
            ...(extensionLockEntries ?? {
                'node_modules/isc-dep': { version: '1.0.0', license: 'ISC' },
            }),
        },
    });
    return root;
}

function withFixture(options, callback) {
    const root = createLicenseFixture(options);
    try {
        return callback(root);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
}

test('evaluateLicenseExpression handles permissive SPDX expressions', () => {
    for (const expression of [
        'MIT',
        'Apache-2.0',
        'ISC',
        '0BSD',
        'BlueOak-1.0.0',
        'Unlicense',
        '(Apache-2.0 OR UPL-1.0)',
        '(MIT AND BSD-3-Clause)',
        'EPL-2.0 OR GPL-3.0-or-later',
        'MIT AND (ISC OR GPL-3.0-only)',
        'Apache-2.0+',
    ]) {
        assert.equal(evaluateLicenseExpression(expression), true, expression);
    }
    for (const expression of [
        'GPL-3.0-only',
        'AGPL-3.0-or-later',
        'MIT AND GPL-3.0-only',
        'GPL-3.0-only OR AGPL-3.0-only',
        'MIT WITH Classpath-exception-2.0',
        'Proprietary',
    ]) {
        assert.equal(evaluateLicenseExpression(expression), false, expression);
    }
    assert.equal(evaluateLicenseExpression(''), false);
    assert.throws(() => evaluateLicenseExpression('MIT OR'), /license expression/u);
    assert.throws(() => evaluateLicenseExpression('MIT AND (ISC'), /license expression/u);
    assert.throws(() => evaluateLicenseExpression('MIT ISC'), /license expression/u);
    assert.throws(() => evaluateLicenseExpression('MIT WITH'), /license expression/u);
    assert.equal(
        evaluateLicenseExpression('MIT WITH Classpath-exception-2.0', {
            allowedExceptions: new Set(['Classpath-exception-2.0']),
        }),
        true,
    );
});

test('license metadata helpers normalize lockfile and legacy manifest shapes', () => {
    assert.equal(normalizeLicenseValue(' MIT '), 'MIT');
    assert.equal(normalizeLicenseValue({ type: 'ISC' }), 'ISC');
    assert.equal(normalizeLicenseValue({ license: { id: 'Apache-2.0' } }), 'Apache-2.0');
    assert.equal(normalizeLicenseValue([{ type: 'MIT' }, { type: 'Apache-2.0' }]), 'MIT OR Apache-2.0');
    assert.equal(normalizeLicenseValue(undefined), '');
    assert.equal(manifestLicense({ licenses: [{ type: 'MIT' }] }), 'MIT');
    assert.equal(packageNameFromLockKey('node_modules/@scope/name'), '@scope/name');
    assert.equal(packageNameFromLockKey('node_modules/a/node_modules/@scope/b'), '@scope/b');
    assert.equal(packageNameFromLockKey('node_modules/plain'), 'plain');
});

test('checkLicenses accepts permissive production dependencies and skips dev entries', () => {
    withFixture({}, root => {
        const result = checkLicenses({ rootDir: root });
        assert.deepEqual(result.errors, []);
        assert.equal(result.manifestsChecked, 3);
        assert.equal(result.checkedEntries, 3); // workspace link + root prod dep + extension dep
        assert.equal(result.skippedDevelopmentEntries, 1);
    });
});

test('checkLicenses applies documented metadata overrides and resolves links', () => {
    withFixture({
        extensionLockEntries: {
            'node_modules/browser-request': { version: '0.3.3' },
            'node_modules/simple-lru-cache': { version: '0.0.2' },
        },
    }, root => {
        const result = checkLicenses({ rootDir: root });
        assert.deepEqual(result.errors, []);
        assert.equal(result.overridesUsed.length, 2);
        assert.match(result.overridesUsed.join('\n'), /browser-request@0\.3\.3 -> Apache-2\.0/u);
    });
});

test('checkLicenses fails on disallowed, missing, and malformed licenses', () => {
    withFixture({
        rootLicense: 'GPL-3.0-only',
        lockEntries: {
            'node_modules/copyleft-dep': { version: '1.0.0', license: 'GPL-3.0-only' },
            'node_modules/missing-dep': { version: '2.0.0' },
            'node_modules/broken-dep': { version: '3.0.0', license: 'MIT AND (' },
        },
        extensionLockEntries: {
            'node_modules/extension-missing': { version: '4.0.0' },
        },
    }, root => {
        const result = checkLicenses({ rootDir: root });
        const joined = result.errors.join('\n');
        assert.match(joined, /package\.json: root package uses disallowed license 'GPL-3\.0-only'/u);
        assert.match(joined, /copyleft-dep@1\.0\.0 uses disallowed license 'GPL-3\.0-only'/u);
        assert.match(joined, /missing-dep@2\.0\.0 .* has no license metadata/u);
        assert.match(joined, /broken-dep@3\.0\.0 has invalid license 'MIT AND \('/u);
        assert.match(joined, /extensions\/sample\/package-lock\.json: extension-missing@4\.0\.0 .* has no license metadata/u);
    });
});

test('checkLicenses fails when a workspace link target is missing', () => {
    withFixture({
        lockEntries: {
            'node_modules/@fixture/missing-link': {
                resolved: 'packages/missing-link',
                link: true,
            },
        },
    }, root => {
        const result = checkLicenses({ rootDir: root });
        assert.match(result.errors.join('\n'), /links to missing package 'packages\/missing-link'/u);
    });
});

function rawSbomFixture() {
    return {
        bomFormat: 'CycloneDX',
        specVersion: '1.5',
        serialNumber: 'urn:uuid:00000000-0000-4000-8000-000000000000',
        version: 1,
        metadata: {
            timestamp: '2026-01-01T00:00:00.000Z',
            component: {
                'bom-ref': 'fixture-root@1.2.3',
                type: 'library',
                name: 'wrong-name',
                version: '1.2.3',
                licenses: [],
            },
        },
        components: [
            { type: 'library', name: 'dep-a', version: '1.0.0', licenses: [{ license: { id: 'MIT' } }] },
            { type: 'library', name: '@scope/dep-b', version: '2.0.0', licenses: [{ license: { id: 'ISC' } }] },
        ],
        dependencies: [{ ref: 'fixture-root@1.2.3', dependsOn: ['dep-a@1.0.0', '@scope/dep-b@2.0.0'] }],
    };
}

const sbomManifest = { name: 'fixture-root', version: '1.2.3', license: 'Apache-2.0' };

test('normalizeSbom and validateSbom produce a valid root identity', () => {
    const sbom = normalizeSbom(rawSbomFixture(), sbomManifest);
    assert.equal(sbom.metadata.component.name, 'fixture-root');
    assert.equal(sbom.metadata.component.version, '1.2.3');
    assert.deepEqual(sbom.metadata.component.licenses, [{ license: { id: 'Apache-2.0' } }]);
    assert.equal(validateSbom(sbom, sbomManifest), sbom);
});

test('validateSbom rejects malformed or mismatched SBOM data', () => {
    const valid = normalizeSbom(rawSbomFixture(), sbomManifest);
    const cases = [
        [{ ...valid, bomFormat: 'SPDX' }, /bomFormat must be CycloneDX/u],
        [{ ...valid, specVersion: '' }, /specVersion is missing/u],
        [{ ...valid, components: [] }, /at least one component/u],
        [{ ...valid, metadata: {} }, /metadata\.component is missing/u],
        [{ ...valid, metadata: { component: { ...valid.metadata.component, name: 'other' } } }, /does not match/u, false],
        [{
            ...valid,
            components: [
                { name: 'dup', version: '1.0.0' },
                { name: 'dup', version: '1.0.0' },
            ],
        }, /duplicate component/u],
        [{ ...valid, components: [{ name: 'missing-version' }] }, /missing name\/version/u],
        [{ ...valid, components: [null] }, /non-object component/u],
    ];
    for (const [sbom, pattern, alsoWithoutManifest = true] of cases) {
        assert.throws(() => validateSbom(sbom, sbomManifest), pattern);
        if (alsoWithoutManifest) {
            assert.throws(() => validateSbom(sbom), pattern, 'validation without manifest still catches structural errors');
        }
    }
});

test('generateSbom writes a validated SBOM to the requested path', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'justybase-sbom-fixture-'));
    try {
        writeJson(path.join(root, 'package.json'), { ...sbomManifest, description: 'fixture' });
        const outputPath = path.join(root, 'artifacts', 'sbom.cdx.json');
        const result = generateSbom({
            rootDir: root,
            outputPath,
            runNpm: () => JSON.stringify(rawSbomFixture()),
        });
        assert.equal(result.outputPath, outputPath);
        const written = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
        assert.equal(written.bomFormat, 'CycloneDX');
        assert.equal(written.metadata.component.name, 'fixture-root');
        assert.equal(written.components.length, 2);

        assert.throws(
            () => generateSbom({
                rootDir: root,
                outputPath,
                runNpm: () => '{"bomFormat":"SPDX"}',
            }),
            /Unexpected SBOM format|components are missing/u,
        );
        assert.throws(
            () => generateSbom({
                rootDir: root,
                outputPath,
                runNpm: () => 'not-json',
            }),
            /JSON/u,
        );
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});
