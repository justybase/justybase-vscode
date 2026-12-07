import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { ALL_DIALECTS, DEFAULT_DIALECTS, DIALECTS, LIVE_SUITES } from './manifest.mjs';
import {
    checkDialectEnvironment,
    classifyJestResults,
    parseDialectSelection,
    summarizeResults,
    unsupportedRequirement,
} from './lib.mjs';
import { resolveSuites, selectDialects } from './run.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const integrationRoot = path.join(repoRoot, 'src', '__tests__', 'integration');

function liveSuiteFiles() {
    const files = [];
    const walk = directory => {
        for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
            const full = path.join(directory, entry.name);
            if (entry.isDirectory()) {
                walk(full);
            } else if (entry.name.endsWith('.live.integration.test.ts')) {
                files.push(path.relative(repoRoot, full).replace(/\\/gu, '/'));
            }
        }
    };
    walk(integrationRoot);
    return files.sort();
}

test('manifest lists every live suite exactly once', () => {
    const files = liveSuiteFiles();
    const manifestFiles = LIVE_SUITES.map(suite => suite.file);

    assert.equal(manifestFiles.length, new Set(manifestFiles).size, 'duplicate suite entry');
    assert.deepEqual(
        [...manifestFiles].sort(),
        files,
        'manifest and files on disk diverged; add or remove the suite in scripts/live/manifest.mjs',
    );
    assert.equal(LIVE_SUITES.length, new Set(LIVE_SUITES.map(suite => suite.id)).size, 'duplicate suite id');
});

test('manifest entries reference known dialects and existing files', () => {
    for (const suite of LIVE_SUITES) {
        assert.ok(suite.dialects.length > 0, `${suite.id} has no dialects`);
        for (const dialect of suite.dialects) {
            assert.ok(DIALECTS[dialect], `${suite.id} uses unknown dialect ${dialect}`);
        }
        assert.ok(fs.existsSync(path.join(repoRoot, suite.file)), `${suite.id} file is missing`);
        assert.ok(['read-only', 'fixtures'].includes(suite.mode), `${suite.id} has an invalid mode`);
    }
    assert.deepEqual(Object.keys(DIALECTS).sort(), [...ALL_DIALECTS].sort());
});

test('dialect environment reports names only and honours alternate prefixes', () => {
    const empty = checkDialectEnvironment('netezza', {});
    assert.equal(empty.complete, false);
    assert.ok(empty.missing.includes('NZ_DEV_PASSWORD'));

    const complete = checkDialectEnvironment('netezza', {
        NZ_DEV_HOST: '127.0.0.1',
        NZ_DEV_USER: 'admin',
        NZ_DEV_PASSWORD: 'secret',
        NZ_DEV_DATABASE: 'JUST_DATA',
    });
    assert.equal(complete.complete, true);
    assert.deepEqual(complete.missing, []);
    assert.equal(Object.values(complete).includes('secret'), false);

    const viaAlternate = checkDialectEnvironment('postgresql', {
        PG_LIVE_TEST_HOST: '127.0.0.1',
        PG_LIVE_TEST_USER: 'postgres',
        PG_LIVE_TEST_PASSWORD: 'secret',
        PG_LIVE_TEST_DATABASE: 'postgres',
    });
    assert.equal(viaAlternate.complete, true);
    assert.equal(viaAlternate.alternateUsed, true);

    const mysqlGated = checkDialectEnvironment('mysql', {
        MYSQL_LIVE_TEST_HOST: '127.0.0.1',
        MYSQL_LIVE_TEST_USER: 'root',
        MYSQL_LIVE_TEST_PASSWORD: 'secret',
        MYSQL_LIVE_TEST_DATABASE: 'test',
    });
    assert.equal(mysqlGated.complete, false);
    assert.ok(mysqlGated.missing.includes('RUN_MYSQL_INTEGRATION'));
});

test('dialect selection accepts all, csv, and rejects unknown names', () => {
    assert.deepEqual(parseDialectSelection('all'), DEFAULT_DIALECTS);
    assert.deepEqual(parseDialectSelection('netezza,postgresql'), ['netezza', 'postgresql']);
    assert.deepEqual(parseDialectSelection('tunnel'), ['tunnel']);
    assert.throws(() => parseDialectSelection('netezza,nope'), /Unknown dialect/u);
    // Manual setups are opt-in: `all` must not drag the tunnel suite into a
    // default run that has no relay configured.
    assert.equal(DEFAULT_DIALECTS.includes('tunnel'), false);
    assert.ok(ALL_DIALECTS.includes('tunnel'));
});

test('boolean opt-ins must be truthy, not merely present', () => {
    const fixtureSuite = {
        id: 'fixture',
        dialects: ['netezza'],
        mode: 'fixtures',
        requires: ['NZ_DEV_ALLOW_FIXTURE_DDL'],
    };
    assert.deepEqual(unsupportedRequirement(fixtureSuite, {}), ['NZ_DEV_ALLOW_FIXTURE_DDL']);
    assert.deepEqual(
        unsupportedRequirement(fixtureSuite, { NZ_DEV_ALLOW_FIXTURE_DDL: '0' }),
        ['NZ_DEV_ALLOW_FIXTURE_DDL'],
    );
    assert.deepEqual(
        unsupportedRequirement(fixtureSuite, { NZ_DEV_ALLOW_FIXTURE_DDL: 'false' }),
        ['NZ_DEV_ALLOW_FIXTURE_DDL'],
    );
    assert.deepEqual(unsupportedRequirement(fixtureSuite, { NZ_DEV_ALLOW_FIXTURE_DDL: '1' }), []);
    assert.deepEqual(unsupportedRequirement(fixtureSuite, { NZ_DEV_ALLOW_FIXTURE_DDL: 'yes' }), []);

    const valueRequirement = {
        id: 'ssl',
        dialects: ['netezza'],
        mode: 'read-only',
        requires: ['NZ_DEV_SSL_CA'],
    };
    assert.deepEqual(unsupportedRequirement(valueRequirement, { NZ_DEV_SSL_CA: '0' }), []);
});

test('ungated writes require the explicit cross-dialect opt-in', () => {
    const suite = {
        id: 'writes',
        dialects: ['netezza'],
        mode: 'fixtures',
        ungatedWrites: true,
    };
    assert.deepEqual(unsupportedRequirement(suite, {}), ['JUSTYBASE_LIVE_ALLOW_WRITES']);
    assert.deepEqual(
        unsupportedRequirement(suite, { JUSTYBASE_LIVE_ALLOW_WRITES: '0' }),
        ['JUSTYBASE_LIVE_ALLOW_WRITES'],
    );
    assert.deepEqual(unsupportedRequirement(suite, { JUSTYBASE_LIVE_ALLOW_WRITES: '1' }), []);
});

test('explicit suites narrow the dialect selection', () => {
    const options = {
        dialects: 'all',
        suites: ['netezza/cte-to-temp-table'],
        profile: 'read-only',
        allowDestructive: false,
    };
    assert.deepEqual(selectDialects(options), ['netezza']);
});

test('resolveSuites gates destructive suites behind --allow-destructive', () => {
    const environments = { postgresql: { complete: true } };
    const options = {
        dialects: 'postgresql',
        suites: ['multidialect/session-monitor-cancel'],
        profile: 'read-only',
        allowDestructive: false,
    };
    const blocked = resolveSuites(options, environments, {});
    assert.deepEqual(blocked.runnable, []);
    assert.match(blocked.excluded[0].reason, /--allow-destructive/u);
});

test('resolveSuites enforces fixture and write opt-ins under --profile all', () => {
    const environments = { netezza: { complete: true } };
    const writes = {
        dialects: 'netezza',
        suites: ['netezza/import'],
        profile: 'all',
        allowDestructive: false,
    };
    assert.throws(
        () => resolveSuites(writes, environments, {}),
        /JUSTYBASE_LIVE_ALLOW_WRITES/u,
    );
    assert.deepEqual(
        resolveSuites(writes, environments, { JUSTYBASE_LIVE_ALLOW_WRITES: '1' })
            .runnable.map(suite => suite.id),
        ['netezza/import'],
    );

    const fixtures = {
        dialects: 'netezza',
        suites: ['netezza/timestamp-filter-formats'],
        profile: 'all',
        allowDestructive: false,
    };
    assert.throws(
        () => resolveSuites(fixtures, environments, { NZ_DEV_ALLOW_FIXTURE_DDL: '0' }),
        /NZ_DEV_ALLOW_FIXTURE_DDL/u,
    );
});

test('resolveSuites rejects unknown suite ids without a stack trace contract', () => {
    assert.throws(
        () => resolveSuites(
            { dialects: 'netezza', suites: ['nope'], profile: 'read-only', allowDestructive: false },
            { netezza: { complete: true } },
            {},
        ),
        /Unknown suite id/u,
    );
});

function jestResult(name, assertions, extra = {}) {
    return {
        name,
        status: assertions.some(assertion => assertion.status === 'failed') ? 'failed' : 'passed',
        startTime: 1000,
        endTime: 2500,
        assertionResults: assertions.map(assertion => ({
            fullName: assertion.title,
            title: assertion.title,
            status: assertion.status,
        })),
        ...extra,
    };
}

test('classification treats a fully skipped suite as not executed', () => {
    const suites = [{ id: 's1', file: 'src/a.live.integration.test.ts', dialects: ['netezza'], mode: 'read-only' }];
    const results = classifyJestResults({
        testResults: [jestResult('/repo/src/a.live.integration.test.ts', [
            { title: 'one', status: 'pending' },
            { title: 'two', status: 'pending' },
        ])],
    }, suites, '/repo');

    assert.equal(results[0].status, 'not-executed');
    assert.equal(results[0].pending, 2);
    assert.equal(summarizeResults(results, { strict: true }).ok, false);
    // Even with --allow-missing a suite that was selected but silently skipped
    // is a failure; missing dialects are excluded before Jest runs.
    assert.equal(summarizeResults(results, { strict: false }).ok, false);
});

test('classification separates pass, fail, and missing suites', () => {
    const suites = [
        { id: 'pass', file: 'src/pass.live.integration.test.ts', dialects: ['netezza'], mode: 'read-only' },
        { id: 'fail', file: 'src/fail.live.integration.test.ts', dialects: ['netezza'], mode: 'read-only' },
        { id: 'missing', file: 'src/missing.live.integration.test.ts', dialects: ['netezza'], mode: 'read-only' },
    ];
    const results = classifyJestResults({
        testResults: [
            jestResult('/repo/src/pass.live.integration.test.ts', [{ title: 'ok', status: 'passed' }]),
            jestResult('/repo/src/fail.live.integration.test.ts', [
                { title: 'ok', status: 'passed' },
                { title: 'broken test', status: 'failed' },
            ]),
        ],
    }, suites, '/repo');

    assert.deepEqual(results.map(result => result.status), ['pass', 'fail', 'missing']);
    assert.deepEqual(results[1].failures, ['broken test']);
    assert.equal(summarizeResults(results, { strict: true }).ok, false);
});
