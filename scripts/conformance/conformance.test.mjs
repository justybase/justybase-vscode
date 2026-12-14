import assert from 'node:assert/strict';
import test from 'node:test';
import {
    compareWithBaseline,
    countResults,
    invalidResultMessages,
    normalizeReports,
    parseArgs,
    promotionGateFailures,
} from './run.mjs';

const result = (priority, status, id = 'case') => ({ id, priority, status, message: status === 'fail' ? 'boom' : '' });

test('normalizes array and wrapped report payloads', () => {
    assert.deepEqual(normalizeReports([{ dialect: 'netezza', results: [] }]), [{ dialect: 'netezza', results: [] }]);
    assert.deepEqual(normalizeReports({ reports: [{ dialect: 'netezza', results: [] }] }), [{ dialect: 'netezza', results: [] }]);
    assert.deepEqual(normalizeReports({}), []);
});

test('counts results per dialect and priority and keeps failure details', () => {
    const current = countResults([
        {
            dialect: 'netezza',
            results: [
                result('P0', 'pass', 'a'),
                result('P0', 'fail', 'b'),
                result('P1', 'needs-verification', 'c'),
            ],
        },
        {
            dialect: 'postgresql',
            results: [result('P2', 'not-applicable', 'd')],
        },
    ]);

    assert.equal(current.cases, 4);
    assert.deepEqual(current.totals.P0, { pass: 1, fail: 1, 'not-applicable': 0, 'needs-verification': 0 });
    assert.deepEqual(current.dialects.netezza.P1, { pass: 0, fail: 0, 'not-applicable': 0, 'needs-verification': 1 });
    assert.deepEqual(current.dialects.postgresql.P2, { pass: 0, fail: 0, 'not-applicable': 1, 'needs-verification': 0 });
    assert.deepEqual(current.failures, [{ dialect: 'netezza', id: 'b', priority: 'P0', message: 'boom' }]);
});

test('gate rejects a pass-count regression, a new failure, and unresolved P0 cases', () => {
    const baseline = {
        dialects: {
            netezza: {
                P0: { pass: 10, fail: 0, 'not-applicable': 0, 'needs-verification': 0 },
                P1: { pass: 20, fail: 0, 'not-applicable': 0, 'needs-verification': 0 },
            },
        },
    };
    const regressed = countResults([{
        dialect: 'netezza',
        results: [
            ...Array.from({ length: 9 }, (_value, index) => result('P0', 'pass', `p${index}`)),
            result('P0', 'fail', 'broken'),
            result('P0', 'needs-verification', 'pending'),
        ],
    }]);

    const failures = compareWithBaseline(regressed, baseline).failures;
    assert.ok(failures.some(failure => failure.includes('pass count regressed 10 -> 9')));
    assert.ok(failures.some(failure => failure.includes('1 failing case(s)')));
    assert.ok(failures.some(failure => failure.includes('P0: 1 unresolved needs-verification')));
});

test('gate accepts an unchanged or improved run', () => {
    const baseline = {
        dialects: {
            netezza: {
                P0: { pass: 2, fail: 0, 'not-applicable': 0, 'needs-verification': 0 },
            },
        },
    };
    const improved = countResults([{
        dialect: 'netezza',
        results: [result('P0', 'pass', 'a'), result('P0', 'pass', 'b'), result('P0', 'pass', 'c')],
    }]);
    assert.deepEqual(compareWithBaseline(improved, baseline).failures, []);
});

test('gate treats a dialect that disappeared from the run as a regression', () => {
    const baseline = {
        dialects: {
            netezza: {
                P0: { pass: 2, fail: 0, 'not-applicable': 0, 'needs-verification': 0 },
            },
        },
    };
    const empty = countResults([]);
    const failures = compareWithBaseline(empty, baseline).failures;
    assert.ok(failures.some(failure => failure.includes('netezza: baseline has results but this run produced none')));
});

test('gate honours a dialect filter and reports a missing baseline', () => {
    const current = countResults([{ dialect: 'netezza', results: [result('P0', 'pass', 'a')] }]);
    assert.deepEqual(compareWithBaseline(current, undefined).failures[0], 'baseline file is missing; run with --update-baseline after reviewing the report');
    assert.deepEqual(
        compareWithBaseline(current, { dialects: {} }, { dialectFilter: 'postgresql' }).failures,
        [],
    );
});

test('a filtered baseline update is refused', () => {
    assert.throws(
        () => parseArgs(['--dialect', 'netezza', '--update-baseline']),
        /cannot be combined with --dialect or --filter/u,
    );
    assert.throws(
        () => parseArgs(['--filter', 'select', '--update-baseline']),
        /cannot be combined with --dialect or --filter/u,
    );
    const full = parseArgs(['--update-baseline']);
    assert.equal(full.updateBaseline, true);
    assert.equal(full.dialect, undefined);
});

test('promotion gate flags supported dialects that miss targets or the parser budget', () => {
    const contracts = {
        DIALECT_PROMOTION_PROFILES: {
            postgresql: {
                kind: 'postgresql',
                tier: 'supported',
                versionScope: ['16'],
                verifiedVersions: ['16'],
                conformanceTargets: { p0PassMin: 2, p1PassMin: 2 },
            },
            oracle: {
                kind: 'oracle',
                tier: 'supported',
                versionScope: ['23ai'],
                verifiedVersions: ['23ai'],
                conformanceTargets: { p0PassMin: 1, p1PassMin: 1 },
            },
            db2: {
                kind: 'db2',
                tier: 'preview',
                versionScope: [],
                verifiedVersions: [],
                conformanceTargets: { p0PassMin: 50, p1PassMin: 100 },
            },
        },
        assessDialectPromotion: (profile, evidence) => {
            const blockers = [];
            if ((evidence.conformance.P0?.pass ?? 0) < profile.conformanceTargets.p0PassMin) blockers.push('conformance-p0-below-target');
            if ((evidence.conformance.P1?.pass ?? 0) < profile.conformanceTargets.p1PassMin) blockers.push('conformance-p1-below-target');
            if (evidence.parserConstructionMs >= 2000) blockers.push('parser-construction-over-budget');
            for (const v of profile.versionScope) {
                if (!evidence.verifiedVersions.includes(v)) blockers.push(`version-unverified:${v}`);
            }
            return { kind: profile.kind, tier: profile.tier, meetsPromotionGates: blockers.length === 0, blockers };
        },
    };
    const current = countResults([
        { dialect: 'postgresql', results: [result('P0', 'pass', 'a'), result('P1', 'pass', 'b')] },
        { dialect: 'oracle', results: [result('P0', 'pass', 'c'), result('P1', 'pass', 'd'), result('P1', 'pass', 'e')] },
    ]);
    const failures = promotionGateFailures(current, contracts, { dialects: { postgresql: 2500, oracle: 900 } });
    assert.equal(failures.length, 1);
    assert.ok(failures[0].startsWith('postgresql: promotion gate unmet'));
    assert.ok(failures[0].includes('parser-construction-over-budget'));
    assert.ok(failures[0].includes('conformance-p0-below-target'));
});

test('unrecognised priorities and statuses fail closed and are reported', () => {
    const current = countResults([{
        dialect: 'netezza',
        results: [
            { id: 'typo-priority', priority: 'p0', status: 'pass', message: '' },
            { id: 'typo-status', priority: 'P1', status: 'unknown', message: 'boom' },
        ],
    }]);

    // Fail closed: the typo is counted as P0 and the unknown status as a failure.
    assert.equal(current.dialects.netezza.P0.pass, 1);
    assert.equal(current.dialects.netezza.P1.fail, 1);
    assert.equal(current.failures.length, 1);
    assert.deepEqual(
        invalidResultMessages(current.invalid),
        [
            'netezza typo-priority: unrecognised result priority "p0"',
            'netezza typo-status: unrecognised result status "unknown"',
        ],
    );
});
