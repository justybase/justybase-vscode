/** Pure helpers for the local live database runner. */

import path from 'node:path';
import { ALL_DIALECTS, DEFAULT_DIALECTS, DIALECTS } from './manifest.mjs';

/**
 * Opt-ins that must be truthy. A value of `0`/`false` disables the capability,
 * so presence alone must never satisfy the requirement.
 */
const BOOLEAN_REQUIREMENTS = new Set([
    'JUSTYBASE_LIVE_ALLOW_WRITES',
    'NZ_DEV_ALLOW_FIXTURE_DDL',
    'NZ_DEV_ALLOW_SESSION_KILL',
    'NZ_DEV_RUN_TIMEOUT_TESTS',
    'RUN_MYSQL_INTEGRATION',
]);

export function normalizePath(value) {
    return String(value).replace(/\\/gu, '/').replace(/^\.\//u, '');
}

export function relativeTo(root, absolutePath) {
    return normalizePath(path.relative(root, absolutePath));
}

export function isTruthyFlag(value) {
    return ['1', 'true', 'yes', 'on'].includes(String(value ?? '').trim().toLowerCase());
}

function present(env, key) {
    const value = env[key];
    return value !== undefined && String(value).trim().length > 0;
}

/**
 * Environment readiness for one dialect. Reports variable NAMES only; values
 * are never read into the report.
 */
export function checkDialectEnvironment(dialectName, env = process.env) {
    const dialect = DIALECTS[dialectName];
    if (!dialect) {
        throw new Error(`Unknown live dialect: ${dialectName}`);
    }
    if (dialect.manual) {
        return {
            dialect: dialectName,
            label: dialect.label,
            manual: true,
            complete: true,
            present: dialect.optional.filter(key => present(env, key)),
            missing: [],
        };
    }

    const primaryMissing = dialect.required.filter(key => !present(env, key));
    const alternateMissing = (dialect.alternateRequired ?? []).filter(key => !present(env, key));

    const primaryComplete = primaryMissing.length === 0;
    const alternateComplete = (dialect.alternateRequired?.length ?? 0) > 0
        && alternateMissing.length === 0;
    const complete = primaryComplete || alternateComplete;

    // MySQL suites additionally require the explicit integration switch.
    const gated = dialectName === 'mysql'
        ? isTruthyFlag(env.RUN_MYSQL_INTEGRATION)
        : true;

    const missing = [...primaryMissing];
    if (dialectName === 'mysql' && !gated) {
        missing.push('RUN_MYSQL_INTEGRATION');
    }

    return {
        dialect: dialectName,
        label: dialect.label,
        manual: false,
        complete: complete && gated,
        present: dialect.required.filter(key => present(env, key)),
        missing: complete && gated ? [] : missing,
        alternateUsed: !primaryComplete && alternateComplete,
        host: present(env, dialect.hostKey) ? env[dialect.hostKey] : undefined,
        port: present(env, dialect.portKey)
            ? Number(env[dialect.portKey])
            : dialect.defaultPort,
    };
}

export function parseDialectSelection(rawValue) {
    const raw = String(rawValue ?? '').trim();
    if (raw.length === 0 || raw.toLowerCase() === 'all') {
        // Manual dialects (SSH tunnel/relay) need checkout-specific setup, so
        // `all` means "all dialects that can be configured through variables".
        // Select them explicitly with `--dialect tunnel`.
        return [...DEFAULT_DIALECTS];
    }
    const requested = raw.split(',').map(part => part.trim()).filter(Boolean);
    for (const dialect of requested) {
        if (!DIALECTS[dialect]) {
            throw new Error(
                `Unknown dialect "${dialect}". Known: ${ALL_DIALECTS.join(', ')}`,
            );
        }
    }
    return requested;
}

/**
 * Explicit opt-ins that are absent, empty, or set to `0`/`false`.
 * `ungatedWrites` suites additionally require a single cross-dialect switch so
 * `--profile all` never becomes an implicit licence to run unguarded DDL.
 */
export function unsupportedRequirement(suite, env = process.env) {
    const requirements = [...(suite.requires ?? [])];
    if (suite.ungatedWrites && !requirements.includes('JUSTYBASE_LIVE_ALLOW_WRITES')) {
        requirements.push('JUSTYBASE_LIVE_ALLOW_WRITES');
    }
    return requirements.filter(key => (
        BOOLEAN_REQUIREMENTS.has(key) ? !isTruthyFlag(env[key]) : !present(env, key)
    ));
}

function assertionCounts(assertionResults = []) {
    const counts = { passed: 0, failed: 0, pending: 0, todo: 0 };
    for (const assertion of assertionResults) {
        if (assertion.status === 'passed') {
            counts.passed += 1;
        } else if (assertion.status === 'failed') {
            counts.failed += 1;
        } else if (assertion.status === 'pending') {
            counts.pending += 1;
        } else if (assertion.status === 'todo' || assertion.status === 'disabled') {
            counts.todo += 1;
        }
    }
    return counts;
}

function failureTitles(assertionResults = []) {
    return assertionResults
        .filter(assertion => assertion.status === 'failed')
        .map(assertion => String(assertion.fullName ?? assertion.title ?? '').slice(0, 240));
}

/**
 * Maps Jest `--json` output onto manifest suites. A suite counts as executed
 * only when it produced at least one passing assertion; `describe.skip` and an
 * environment guard therefore surface as `not-executed` instead of green.
 */
export function classifyJestResults(jestJson, suites, repoRoot) {
    const resultsByFile = new Map();
    for (const testResult of jestJson?.testResults ?? []) {
        resultsByFile.set(relativeTo(repoRoot, testResult.name), testResult);
    }

    return suites.map(suite => {
        const testResult = resultsByFile.get(normalizePath(suite.file));
        if (!testResult) {
            return {
                id: suite.id,
                file: suite.file,
                dialects: suite.dialects,
                mode: suite.mode,
                status: 'missing',
                reason: 'Jest produced no result for this suite',
                passed: 0,
                failed: 0,
                pending: 0,
                durationMs: 0,
                failures: [],
            };
        }

        const counts = assertionCounts(testResult.assertionResults);
        const durationMs = Math.max(
            0,
            Number(testResult.endTime ?? 0) - Number(testResult.startTime ?? 0),
        );
        const timedOut = testResult.testExecError?.message?.includes('timeout') === true;

        let status;
        let reason;
        if (testResult.testExecError || testResult.status === 'failed' || counts.failed > 0) {
            status = 'fail';
            reason = testResult.testExecError?.message
                ?? (counts.failed > 0 ? `${counts.failed} failing assertion(s)` : 'suite failed');
        } else if (counts.passed > 0) {
            status = 'pass';
            reason = '';
        } else {
            status = 'not-executed';
            reason = timedOut
                ? 'suite timed out before executing tests'
                : counts.pending > 0
                    ? 'every test was skipped (environment or gate not satisfied)'
                    : 'no tests executed';
        }

        return {
            id: suite.id,
            file: suite.file,
            dialects: suite.dialects,
            mode: suite.mode,
            status,
            reason,
            passed: counts.passed,
            failed: counts.failed,
            pending: counts.pending + counts.todo,
            durationMs,
            failures: failureTitles(testResult.assertionResults),
        };
    });
}

export function summarizeResults(results, { strict = true } = {}) {
    const counts = { pass: 0, fail: 0, 'not-executed': 0, missing: 0 };
    for (const result of results) {
        counts[result.status] = (counts[result.status] ?? 0) + 1;
    }
    const bad = results.filter(result => result.status !== 'pass');
    const notExecuted = results.filter(result => result.status === 'not-executed');
    const fail = results.filter(result => result.status === 'fail' || result.status === 'missing');
    return {
        // An explicitly selected suite must pass in every mode. `strict` only
        // controls whether unconfigured dialects were excluded up front.
        ok: bad.length === 0,
        counts,
        total: results.length,
        strict,
        fail,
        notExecuted,
    };
}

export function formatDuration(durationMs) {
    if (!Number.isFinite(durationMs) || durationMs <= 0) {
        return '-';
    }
    const seconds = Math.round(durationMs / 100) / 10;
    return seconds >= 60 ? `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s` : `${seconds}s`;
}
