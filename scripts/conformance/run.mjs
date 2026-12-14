#!/usr/bin/env node
/**
 * Local full-corpus SQL conformance gate.
 *
 * Bundles the shared TypeScript adapter from the `JustyBase.SqlConformance`
 * checkout against THIS repository (the adapter imports the production engine
 * directly), runs the entire corpus, and compares the result with the committed
 * baseline in `quality/sqlConformanceBaseline.json`.
 *
 * The corpus is a sibling checkout, so this gate is local-only by design:
 * GitHub Actions has no corpus and no database.
 *
 *   node scripts/conformance/run.mjs
 *   node scripts/conformance/run.mjs --dialect netezza
 *   node scripts/conformance/run.mjs --update-baseline
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PRIORITIES = ['P0', 'P1', 'P2'];
const STATUSES = ['pass', 'fail', 'not-applicable', 'needs-verification'];

function usage() {
    console.log(`Usage: node scripts/conformance/run.mjs [options]

Options:
  --corpus <path>       JustyBase.SqlConformance checkout
                        (default: JUSTYBASE_SQL_CONFORMANCE_PATH or ../JustyBase.SqlConformance)
  --dialect <name>      Forward a dialect filter to the adapter
  --filter <text>       Forward an id substring filter to the adapter
  --baseline <path>     Baseline file (default: quality/sqlConformanceBaseline.json)
  --out <dir>           Artifact directory (default: artifacts/sql-conformance/<timestamp>)
  --update-baseline     Rewrite the baseline from this run (refuses regressions
                        unless --force; not allowed with --dialect/--filter)
  --force               Allow --update-baseline to write a run with failures
  --max-seconds <n>     Kill the adapter after n seconds (default: 900)
  --json                Print the machine-readable summary to stdout
`);
}

export function parseArgs(argv) {
    const options = {
        corpus: undefined,
        dialect: undefined,
        filter: undefined,
        baseline: path.join(repoRoot, 'quality', 'sqlConformanceBaseline.json'),
        out: undefined,
        updateBaseline: false,
        force: false,
        maxSeconds: 900,
        json: false,
        help: false,
    };
    for (let index = 0; index < argv.length; index += 1) {
        const arg = argv[index];
        const next = () => {
            index += 1;
            if (index >= argv.length) {
                throw new Error(`Missing value for ${arg}`);
            }
            return argv[index];
        };
        switch (arg) {
            case '--corpus':
                options.corpus = next();
                break;
            case '--dialect':
                options.dialect = next();
                break;
            case '--filter':
                options.filter = next();
                break;
            case '--baseline':
                options.baseline = path.resolve(next());
                break;
            case '--out':
                options.out = path.resolve(next());
                break;
            case '--update-baseline':
                options.updateBaseline = true;
                break;
            case '--force':
                options.force = true;
                break;
            case '--max-seconds':
                options.maxSeconds = Number(next());
                break;
            case '--json':
                options.json = true;
                break;
            case '--help':
            case '-h':
                options.help = true;
                break;
            default:
                throw new Error(`Unknown option: ${arg}`);
        }
    }
    if (!Number.isFinite(options.maxSeconds) || options.maxSeconds <= 0) {
        throw new Error('--max-seconds must be a positive number');
    }
    if (options.updateBaseline && (options.dialect || options.filter)) {
        // Writing a filtered run would erase every other dialect from the
        // baseline, silently disabling those regression checks.
        throw new Error(
            '--update-baseline cannot be combined with --dialect or --filter; '
            + 'run the full corpus so the committed baseline stays complete',
        );
    }
    return options;
}

function resolveCorpus(options) {
    const candidates = [
        options.corpus,
        process.env.JUSTYBASE_SQL_CONFORMANCE_PATH,
        path.join(repoRoot, '..', 'JustyBase.SqlConformance'),
    ].filter(Boolean);
    for (const candidate of candidates) {
        const resolved = path.resolve(candidate);
        if (fs.existsSync(path.join(resolved, 'adapters', 'typescript', 'build.mjs'))) {
            return resolved;
        }
    }
    throw new Error(
        'JustyBase.SqlConformance checkout not found. Set JUSTYBASE_SQL_CONFORMANCE_PATH '
        + 'or pass --corpus <path>.',
    );
}

function runAdapter(options, corpusRoot, artifactDirectory) {
    const bundlePath = path.join(os.tmpdir(), `justybase-ts-conformance-${process.pid}.cjs`);
    const buildScript = path.join(corpusRoot, 'adapters', 'typescript', 'build.mjs');
    const env = {
        ...process.env,
        JUSTYBASE_VSCODE_PATH: repoRoot,
        NODE_ENV: 'test',
    };

    try {
        execFileSync(process.execPath, [buildScript, bundlePath], {
            cwd: corpusRoot,
            env,
            stdio: ['ignore', 'pipe', 'pipe'],
            timeout: options.maxSeconds * 1000,
            maxBuffer: 32 * 1024 * 1024,
            encoding: 'utf8',
        });

        const args = [bundlePath, '--corpus-root', corpusRoot];
        if (options.dialect) {
            args.push('--dialect', options.dialect);
        }
        if (options.filter) {
            args.push('--filter', options.filter);
        }

        let stdout = '';
        let exitCode = 0;
        try {
            stdout = execFileSync(process.execPath, args, {
                cwd: repoRoot,
                env,
                stdio: ['ignore', 'pipe', 'pipe'],
                timeout: options.maxSeconds * 1000,
                maxBuffer: 128 * 1024 * 1024,
                encoding: 'utf8',
            });
        } catch (error) {
            exitCode = typeof error.status === 'number' ? error.status : 1;
            stdout = String(error.stdout ?? '');
            fs.writeFileSync(
                path.join(artifactDirectory, 'adapter.stderr.log'),
                String(error.stderr ?? ''),
                'utf8',
            );
        }
        return { stdout, exitCode };
    } finally {
        fs.rmSync(bundlePath, { force: true });
    }
}

function parseMarker(stdout, marker) {
    const prefix = `${marker}=`;
    const line = stdout.split(/\r?\n/u).find(candidate => candidate.startsWith(prefix));
    return line ? JSON.parse(line.slice(prefix.length)) : undefined;
}

export function normalizeReports(reports) {
    if (Array.isArray(reports)) {
        return reports;
    }
    if (reports && Array.isArray(reports.reports)) {
        return reports.reports;
    }
    return [];
}

export function countResults(reports) {
    const totals = Object.fromEntries(PRIORITIES.map(priority => [
        priority,
        Object.fromEntries(STATUSES.map(status => [status, 0])),
    ]));
    const dialects = {};
    const failures = [];
    const invalid = [];
    let cases = 0;

    for (const report of reports) {
        const dialect = report.dialect ?? report.executionDialect ?? 'unknown';
        dialects[dialect] ??= Object.fromEntries(PRIORITIES.map(priority => [
            priority,
            Object.fromEntries(STATUSES.map(status => [status, 0])),
        ]));
        for (const result of report.results ?? []) {
            if (!PRIORITIES.includes(result.priority)) {
                invalid.push({
                    dialect,
                    id: result.id,
                    field: 'priority',
                    value: String(result.priority),
                });
            }
            if (!STATUSES.includes(result.status)) {
                invalid.push({
                    dialect,
                    id: result.id,
                    field: 'status',
                    value: String(result.status),
                });
            }
            // Fail closed: an unrecognised priority is treated as P0 and an
            // unrecognised status as a failure, so a typo can never soften the
            // gate. The `invalid` entries additionally fail the run.
            const priority = PRIORITIES.includes(result.priority) ? result.priority : 'P0';
            const status = STATUSES.includes(result.status) ? result.status : 'fail';
            totals[priority][status] += 1;
            dialects[dialect][priority][status] += 1;
            cases += 1;
            if (status === 'fail') {
                failures.push({
                    dialect,
                    id: result.id,
                    priority,
                    message: String(result.message ?? '').slice(0, 300),
                });
            }
        }
    }
    return { totals, dialects, failures, invalid, cases };
}

/** Human-readable gate messages for malformed adapter output. */
export function invalidResultMessages(invalid) {
    return invalid.map(item => (
        `${item.dialect} ${item.id}: unrecognised result ${item.field} "${item.value}"`
    ));
}

export function compareWithBaseline(current, baseline, { dialectFilter } = {}) {
    const failures = [];
    if (!baseline) {
        return { failures: ['baseline file is missing; run with --update-baseline after reviewing the report'] };
    }

    for (const [dialect, priorities] of Object.entries(current.dialects)) {
        if (dialectFilter && dialect !== dialectFilter) {
            continue;
        }
        for (const priority of PRIORITIES) {
            const now = priorities[priority];
            if (!now) {
                continue;
            }
            if (now.fail > 0) {
                failures.push(`${dialect} ${priority}: ${now.fail} failing case(s)`);
            }
            if (priority === 'P0' && now['needs-verification'] > 0) {
                failures.push(`${dialect} P0: ${now['needs-verification']} unresolved needs-verification case(s)`);
            }
            const before = baseline.dialects?.[dialect]?.[priority];
            if (before && now.pass < before.pass) {
                failures.push(
                    `${dialect} ${priority}: pass count regressed ${before.pass} -> ${now.pass}`,
                );
            }
        }
    }

    for (const [dialect, priorities] of Object.entries(baseline.dialects ?? {})) {
        if (dialectFilter && dialect !== dialectFilter) {
            continue;
        }
        if (!current.dialects[dialect]) {
            failures.push(`${dialect}: baseline has results but this run produced none`);
            continue;
        }
        for (const priority of PRIORITIES) {
            const before = priorities[priority];
            const now = current.dialects[dialect]?.[priority];
            if (before && before.pass > 0 && !now) {
                failures.push(`${dialect} ${priority}: missing from this run (baseline ${before.pass} pass)`);
            }
        }
    }

    return { failures };
}

/**
 * Promotion gate failures for `supported` dialects against this run's
 * counts. Pure over plain data so the contracts import stays in main().
 */
export function promotionGateFailures(current, contracts, perf, { dialectFilter } = {}) {
    const failures = [];
    const { DIALECT_PROMOTION_PROFILES, assessDialectPromotion } = contracts;
    for (const [dialect, profile] of Object.entries(DIALECT_PROMOTION_PROFILES)) {
        if (profile.tier !== 'supported') {
            continue;
        }
        if (dialectFilter && dialect !== dialectFilter) {
            continue;
        }
        const counts = current.dialects[dialect];
        const conformance = {};
        if (counts) {
            for (const priority of ['P0', 'P1']) {
                if (counts[priority]) {
                    conformance[priority] = {
                        pass: counts[priority].pass,
                        fail: counts[priority].fail,
                        needsVerification: counts[priority]['needs-verification'],
                    };
                }
            }
        }
        const parserMs = perf?.dialects?.[dialect];
        const assessment = assessDialectPromotion(profile, {
            conformance,
            live: { failed: 0, notExecuted: 0 },
            parserConstructionMs: typeof parserMs === 'number' ? parserMs : Number.MAX_SAFE_INTEGER,
            verifiedVersions: profile.verifiedVersions,
        });
        if (!assessment.meetsPromotionGates) {
            failures.push(`${dialect}: promotion gate unmet (${assessment.blockers.join(', ')})`);
        }
    }
    return failures;
}

function buildBaseline(current, corpusRoot) {
    return {
        schemaVersion: 1,
        generatedAt: new Date().toISOString(),
        corpus: {
            path: path.relative(repoRoot, corpusRoot).replace(/\\/gu, '/'),
            caseCount: current.cases,
        },
        revision: process.env.JUSTYBASE_REVISION ?? 'working-tree',
        totals: current.totals,
        dialects: current.dialects,
    };
}

function timestamp() {
    return new Date().toISOString().replace(/[:.]/gu, '-');
}

function writeArtifacts(directory, reports, applicability, summary) {
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(
        path.join(directory, 'typescript.json'),
        `${JSON.stringify(reports, null, 2)}\n`,
        'utf8',
    );
    if (applicability) {
        fs.writeFileSync(
            path.join(directory, 'applicability.json'),
            `${JSON.stringify(applicability, null, 2)}\n`,
            'utf8',
        );
    }
    fs.writeFileSync(
        path.join(directory, 'summary.json'),
        `${JSON.stringify(summary, null, 2)}\n`,
        'utf8',
    );

    const lines = [
        '# SQL conformance (full corpus, local)',
        '',
        `- generated: ${summary.generatedAt}`,
        `- corpus: ${summary.corpusPath}`,
        `- cases: ${summary.cases}`,
        `- result: ${summary.ok ? 'PASS' : 'FAIL'}`,
        ...(summary.baselineSkipped ? [`- baseline: ${summary.baselineSkipped}`] : []),
        '',
        '| Dialect | Priority | Pass | Fail | Needs verification | Not applicable |',
        '|---|---|---:|---:|---:|---:|',
    ];
    for (const [dialect, priorities] of Object.entries(summary.dialects)) {
        for (const priority of PRIORITIES) {
            const row = priorities[priority];
            if (!row || Object.values(row).every(value => value === 0)) {
                continue;
            }
            lines.push(
                `| ${dialect} | ${priority} | ${row.pass} | ${row.fail} | ${row['needs-verification']} | ${row['not-applicable']} |`,
            );
        }
    }
    if (summary.failures.length > 0) {
        lines.push('', '## Failures', '');
        for (const failure of summary.failures.slice(0, 50)) {
            lines.push(`- ${failure.dialect} ${failure.priority} ${failure.id}: ${failure.message}`);
        }
    }
    if (summary.gateFailures.length > 0) {
        lines.push('', '## Gate', '');
        for (const failure of summary.gateFailures) {
            lines.push(`- ${failure}`);
        }
    }
    fs.writeFileSync(path.join(directory, 'summary.md'), `${lines.join('\n')}\n`, 'utf8');
}

async function main() {
    let options;
    try {
        options = parseArgs(process.argv.slice(2));
    } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        usage();
        return 2;
    }
    if (options.help) {
        usage();
        return 0;
    }

    let corpusRoot;
    try {
        corpusRoot = resolveCorpus(options);
    } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        return 2;
    }

    const directory = options.out ?? path.join(repoRoot, 'artifacts', 'sql-conformance', timestamp());
    fs.mkdirSync(directory, { recursive: true });

    console.log(`Corpus: ${corpusRoot}`);
    console.log(`Artifacts: ${path.relative(repoRoot, directory)}`);
    let adapterResult;
    try {
        adapterResult = runAdapter(options, corpusRoot, directory);
    } catch (error) {
        console.error(`Adapter run failed: ${error instanceof Error ? error.message : String(error)}`);
        return 2;
    }
    const { stdout, exitCode } = adapterResult;
    const reports = normalizeReports(parseMarker(stdout, 'CONFORMANCE_REPORTS_JSON'));
    const applicability = parseMarker(stdout, 'CONFORMANCE_APPLICABILITY_JSON');
    if (reports.length === 0) {
        console.error('The adapter produced no reports. Check the corpus checkout and adapter build.');
        return 2;
    }

    const current = countResults(reports);
    let baseline;
    if (fs.existsSync(options.baseline)) {
        try {
            baseline = JSON.parse(fs.readFileSync(options.baseline, 'utf8'));
        } catch (error) {
            console.error(
                `Baseline is not valid JSON: ${options.baseline} (${error instanceof Error ? error.message : String(error)})`,
            );
            return 2;
        }
    }

    const summary = {
        formatVersion: 1,
        generatedAt: new Date().toISOString(),
        corpusPath: corpusRoot,
        dialectFilter: options.dialect,
        cases: current.cases,
        totals: current.totals,
        dialects: current.dialects,
        failures: current.failures,
        invalid: current.invalid,
        gateFailures: [],
        ok: true,
    };

    summary.gateFailures.push(...invalidResultMessages(current.invalid));

    if (options.updateBaseline) {
        const blocking = current.failures.length > 0
            || Object.values(current.dialects)
                .some(priorities => (priorities.P0?.['needs-verification'] ?? 0) > 0);
        if (blocking && !options.force) {
            summary.gateFailures.push(
                'refusing to update the baseline from a run with failures or unresolved P0 cases; pass --force to override',
            );
        } else {
            fs.writeFileSync(
                options.baseline,
                `${JSON.stringify(buildBaseline(current, corpusRoot), null, 2)}\n`,
                'utf8',
            );
            console.log(`Baseline updated: ${path.relative(repoRoot, options.baseline)}`);
        }
    } else if (options.filter) {
        // A filtered run covers a subset of cases, so pass counts are not
        // comparable with the full-corpus baseline. It still fails on any
        // failing case or unresolved P0 case below.
        summary.baselineSkipped = 'filtered run: baseline pass-count comparison skipped';
        console.log(summary.baselineSkipped);
    } else {
        const comparison = compareWithBaseline(current, baseline, { dialectFilter: options.dialect });
        summary.gateFailures.push(...comparison.failures);
    }

    // Promotion registry gate (FQ04): a `supported` dialect must keep
    // meeting its conformance targets in THIS run. Skipped on filtered runs
    // (subset counts are not comparable); contracts dist must be built.
    if (!options.filter) {
        try {
            const contracts = await import('@justybase/contracts');
            const perf = JSON.parse(fs.readFileSync(path.join(repoRoot, 'quality', 'dialectParserPerf.json'), 'utf8'));
            for (const failure of promotionGateFailures(current, contracts, perf, { dialectFilter: options.dialect })) {
                summary.gateFailures.push(failure);
            }
        } catch {
            summary.promotionSkipped = 'contracts dist not built; promotion gate skipped (run promotion:check)';
        }
    }

    if (exitCode !== 0 && current.failures.length === 0) {
        summary.gateFailures.push(`adapter exited with code ${exitCode}`);
    }
    summary.ok = summary.gateFailures.length === 0;

    writeArtifacts(directory, reports, applicability, summary);

    for (const priority of PRIORITIES) {
        const row = summary.totals[priority];
        console.log(
            `${priority}: ${row.pass} pass, ${row.fail} fail, `
            + `${row['needs-verification']} needs-verification, ${row['not-applicable']} not-applicable`,
        );
    }
    if (summary.failures.length > 0) {
        console.log(`\nFailures (${summary.failures.length}):`);
        for (const failure of summary.failures.slice(0, 20)) {
            console.log(`  ${failure.dialect} ${failure.priority} ${failure.id}: ${failure.message}`);
        }
    }
    if (summary.gateFailures.length > 0) {
        console.log('\nGate:');
        for (const failure of summary.gateFailures) {
            console.log(`  ${failure}`);
        }
    }
    console.log(`\n${summary.ok ? 'PASS' : 'FAIL'}: ${summary.cases} cases`);
    console.log(`Report: ${path.relative(repoRoot, path.join(directory, 'summary.md'))}`);

    if (options.json) {
        console.log(`\n${JSON.stringify(summary, null, 2)}`);
    }
    return summary.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    process.exitCode = await main();
}
