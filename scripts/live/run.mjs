#!/usr/bin/env node
/**
 * Local live database runner.
 *
 * GitHub Actions has no real database, so live evidence is produced here, on a
 * developer machine, with explicit selection and a fail-loud contract:
 *
 *   node scripts/live/run.mjs doctor [--dialect netezza,postgresql]
 *   node scripts/live/run.mjs plan   [--dialect ...] [--profile read-only|all]
 *   node scripts/live/run.mjs run    [--dialect ...] [--profile ...] [--suite id]
 *                                    [--allow-missing] [--allow-destructive]
 *                                    [--max-seconds 2700]
 *
 * `run` exits 2 when an explicitly selected dialect is not configured, so a
 * missing environment can never look like a green run. With `--allow-missing`
 * unconfigured dialects are excluded and listed in the report instead.
 * Destructive suites (session kills) require `--allow-destructive`.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { LIVE_SUITES, suitesForDialects } from './manifest.mjs';
import {
    checkDialectEnvironment,
    classifyJestResults,
    formatDuration,
    parseDialectSelection,
    summarizeResults,
    unsupportedRequirement,
} from './lib.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const jestBin = path.join(repoRoot, 'node_modules', 'jest', 'bin', 'jest.js');

function usage() {
    console.log(`Usage: node scripts/live/run.mjs <doctor|plan|run> [options]

Options:
  --dialect <a,b|all>   Dialects to select (default: all, excluding manual
                        tunnel/relay dialects; name "tunnel" explicitly)
  --profile <name>      read-only (default) or all
  --suite <id>          Run one manifest suite (repeatable, comma separated);
                        the dialect preflight is narrowed to its dialects
  --allow-missing       Exclude unconfigured dialects instead of failing
  --allow-destructive   Allow suites that kill sessions or other live work
  --max-seconds <n>     Kill the Jest run after n seconds (default: 2700)
  --json                Print the machine-readable summary to stdout
  --help                Show this message

Examples:
  npm run live:doctor
  npm run live:run -- --dialect netezza
  npm run live:run -- --dialect netezza --profile all
  npm run live:run -- --dialect postgresql --suite postgresql/conformance
  npm run live:run -- --dialect netezza --allow-destructive
`);
}

function parseArgs(argv) {
    const options = {
        command: argv[0] && !argv[0].startsWith('-') ? argv[0] : 'doctor',
        dialects: 'all',
        profile: 'read-only',
        suites: [],
        allowMissing: false,
        allowDestructive: false,
        maxSeconds: 2700,
        json: false,
        help: false,
    };
    const args = argv[0] && !argv[0].startsWith('-') ? argv.slice(1) : argv;

    for (let index = 0; index < args.length; index += 1) {
        const arg = args[index];
        const next = () => {
            index += 1;
            if (index >= args.length) {
                throw new Error(`Missing value for ${arg}`);
            }
            return args[index];
        };
        switch (arg) {
            case '--dialect':
                options.dialects = next();
                break;
            case '--profile':
                options.profile = next();
                break;
            case '--suite':
                options.suites.push(...next().split(',').map(value => value.trim()).filter(Boolean));
                break;
            case '--allow-missing':
                options.allowMissing = true;
                break;
            case '--allow-destructive':
                options.allowDestructive = true;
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

    if (!['doctor', 'plan', 'run'].includes(options.command)) {
        throw new Error(`Unknown command: ${options.command}`);
    }
    if (!['read-only', 'all'].includes(options.profile)) {
        throw new Error(`Unknown profile: ${options.profile}`);
    }
    if (!Number.isFinite(options.maxSeconds) || options.maxSeconds <= 0) {
        throw new Error('--max-seconds must be a positive number');
    }
    return options;
}

function timestamp() {
    return new Date().toISOString().replace(/[:.]/gu, '-');
}

function makeArtifactDirectory() {
    const directory = path.join(repoRoot, 'artifacts', 'live', timestamp());
    fs.mkdirSync(directory, { recursive: true });
    return directory;
}

function probeTcp(host, port, timeoutMs = 2000) {
    if (!host || !Number.isFinite(port) || port <= 0) {
        return Promise.resolve('not-configured');
    }
    return new Promise(resolve => {
        const socket = net.connect({ host, port });
        let settled = false;
        const finish = value => {
            if (settled) {
                return;
            }
            settled = true;
            socket.destroy();
            resolve(value);
        };
        socket.setTimeout(timeoutMs);
        socket.once('connect', () => finish('reachable'));
        socket.once('timeout', () => finish('timeout'));
        socket.once('error', error => finish(error.code === 'ECONNREFUSED' ? 'refused' : 'unreachable'));
    });
}

function environmentFor(dialects, env = process.env) {
    return Object.fromEntries(
        dialects.map(dialect => [dialect, checkDialectEnvironment(dialect, env)]),
    );
}

function printEnvironmentTable(environments) {
    console.log('\nDialect environment (names only, values are never printed):');
    for (const environment of Object.values(environments)) {
        const state = environment.manual
            ? 'manual'
            : environment.complete
                ? 'complete'
                : 'MISSING';
        const missing = environment.missing.length > 0
            ? ` missing: ${environment.missing.join(', ')}`
            : '';
        console.log(`  ${String(environment.label).padEnd(16)} ${state.padEnd(9)}${missing}`);
    }
}

function printSuiteTable(suites, label) {
    console.log(`\n${label}:`);
    if (suites.length === 0) {
        console.log('  (none)');
        return;
    }
    for (const suite of suites) {
        const flags = [
            suite.mode,
            suite.destructive ? 'destructive' : '',
            suite.ungatedWrites ? 'ungated-writes' : '',
            suite.requires?.length ? `requires ${suite.requires.join('+')}` : '',
        ].filter(Boolean).join(' ');
        console.log(`  ${suite.id.padEnd(44)} ${suite.dialects.join(',').padEnd(28)} ${flags}`);
    }
}

async function doctor(options) {
    assertKnownSuites(options);
    const dialects = selectDialects(options);
    const environments = environmentFor(dialects);

    console.log('Live database doctor');
    printEnvironmentTable(environments);

    console.log('\nTCP reachability:');
    for (const environment of Object.values(environments)) {
        if (environment.manual) {
            console.log(`  ${environment.label.padEnd(16)} manual setup`);
            continue;
        }
        if (!environment.complete) {
            console.log(`  ${environment.label.padEnd(16)} skipped (environment incomplete)`);
            continue;
        }
        const result = await probeTcp(environment.host, environment.port);
        const target = `${environment.host ?? '?'}:${environment.port ?? '?'}`;
        console.log(`  ${environment.label.padEnd(16)} ${result.padEnd(15)} ${target}`);
    }

    const profileSuites = suitesForDialects(dialects, options.profile);
    const suites = options.suites.length === 0
        ? profileSuites
        : profileSuites.filter(suite => options.suites.includes(suite.id));
    printSuiteTable(suites, `Suites for profile "${options.profile}"`);

    const json = {
        formatVersion: 1,
        command: 'doctor',
        requestedDialects: dialects,
        profile: options.profile,
        environment: Object.values(environments).map(environment => ({
            dialect: environment.dialect,
            complete: environment.complete,
            missing: environment.missing,
            manual: environment.manual === true,
        })),
        suites: suites.map(suite => ({
            id: suite.id,
            dialects: suite.dialects,
            mode: suite.mode,
        })),
    };
    if (options.json) {
        console.log(`\n${JSON.stringify(json, null, 2)}`);
    }
    return 0;
}

/**
 * Explicitly selected suites narrow the dialect preflight: `--suite
 * netezza/cte-to-temp-table` must not demand PostgreSQL credentials just
 * because the default dialect selection is `all`.
 */
export function selectDialects(options) {
    const selected = parseDialectSelection(options.dialects);
    if (options.suites.length === 0) {
        return selected;
    }
    const wanted = new Set();
    for (const id of options.suites) {
        const suite = LIVE_SUITES.find(candidate => candidate.id === id);
        for (const dialect of suite?.dialects ?? []) {
            if (selected.includes(dialect)) {
                wanted.add(dialect);
            }
        }
    }
    return [...wanted];
}

function assertKnownSuites(options) {
    const unknown = options.suites.filter(id => !LIVE_SUITES.some(suite => suite.id === id));
    if (unknown.length > 0) {
        throw new Error(
            `Unknown suite id(s): ${unknown.join(', ')}. See npm run live:plan.`,
        );
    }
}

export function resolveSuites(options, environments, env = process.env) {
    assertKnownSuites(options);
    const dialects = selectDialects(options);
    const selected = suitesForDialects(dialects, options.profile);
    const filtered = options.suites.length === 0
        ? selected
        : selected.filter(suite => options.suites.includes(suite.id));

    const environmentByDialect = Object.fromEntries(dialects.map(dialect => [
        dialect,
        environments[dialect],
    ]));

    const runnable = [];
    const excluded = [];
    for (const requestedId of options.suites) {
        const suite = LIVE_SUITES.find(candidate => candidate.id === requestedId);
        if (suite && !selected.includes(suite)) {
            const dialectSelected = suite.dialects.some(dialect => dialects.includes(dialect));
            excluded.push({
                id: requestedId,
                reason: !dialectSelected
                    ? `suite dialect(s) not selected: ${suite.dialects.join(', ')} (add --dialect ...)`
                    : 'fixture suite; rerun with --profile all',
            });
        }
    }
    for (const suite of filtered) {
        if (suite.destructive && !options.allowDestructive) {
            excluded.push({
                id: suite.id,
                reason: 'destructive suite; pass --allow-destructive',
            });
            continue;
        }
        const blocked = suite.dialects.filter(dialect => {
            const environment = environmentByDialect[dialect];
            return !environment || environment.complete !== true;
        });
        if (blocked.length > 0) {
            excluded.push({
                id: suite.id,
                reason: `unconfigured dialect(s): ${blocked.join(', ')}`,
            });
            continue;
        }
        const missingRequirements = unsupportedRequirement(suite, env);
        if (missingRequirements.length > 0) {
            if (options.profile === 'all' && suite.mode === 'fixtures') {
                throw new Error(
                    `${suite.id}: suite requires ${missingRequirements.join(', ')}. `
                    + 'Set the opt-in explicitly; the runner never sets it for you.',
                );
            }
            excluded.push({
                id: suite.id,
                reason: `capability not set: ${missingRequirements.join(', ')}`,
            });
            continue;
        }
        runnable.push(suite);
    }

    return { dialects, selected, filtered, runnable, excluded };
}

function writeReport(directory, report) {
    fs.writeFileSync(
        path.join(directory, 'summary.json'),
        `${JSON.stringify(report, null, 2)}\n`,
        'utf8',
    );

    const lines = [
        '# Local live database run',
        '',
        `- started: ${report.startedAt}`,
        `- profile: ${report.profile}`,
        `- strict: ${report.strict}`,
        `- dialects: ${report.requestedDialects.join(', ')}`,
        `- result: ${report.ok ? 'PASS' : 'FAIL'}`,
        '',
        '| Suite | Status | Tests (pass/fail/skip) | Duration | Reason |',
        '|---|---|---|---|---|',
    ];
    for (const result of report.results) {
        lines.push(
            `| ${result.id} | ${result.status} | ${result.passed}/${result.failed}/${result.pending} | `
            + `${formatDuration(result.durationMs)} | ${result.reason || ''} |`,
        );
    }
    if (report.excluded.length > 0) {
        lines.push('', '## Excluded (not selected)', '');
        for (const item of report.excluded) {
            lines.push(`- ${item.id}: ${item.reason}`);
        }
    }
    lines.push('', 'Raw Jest output stays in the same directory and is local-only.');
    fs.writeFileSync(path.join(directory, 'summary.md'), `${lines.join('\n')}\n`, 'utf8');
}

async function run(options) {
    const dialects = selectDialects(options);
    const environments = environmentFor(dialects);
    const strict = !options.allowMissing;

    console.log('Live database run');
    printEnvironmentTable(environments);

    const incomplete = dialects.filter(dialect => environments[dialect].complete !== true);
    if (strict && incomplete.length > 0) {
        console.error(
            `\nMissing configuration for: ${incomplete.join(', ')}. `
            + 'Complete the environment or pass --allow-missing to exclude those dialects.',
        );
        return 2;
    }

    const { runnable, excluded } = resolveSuites(options, environments);
    if (excluded.length > 0) {
        console.log('\nExcluded:');
        for (const item of excluded) {
            console.log(`  ${item.id}: ${item.reason}`);
        }
    }
    if (runnable.length === 0) {
        console.error('\nNo runnable suites for the requested selection.');
        return 2;
    }

    printSuiteTable(runnable, 'Selected suites');

    const directory = makeArtifactDirectory();
    const jestJsonPath = path.join(directory, 'jest.json');
    const startedAt = new Date().toISOString();
    const args = [
        jestBin,
        '--config', 'jest.live.config.js',
        '--runInBand',
        '--silent',
        '--coverage=false',
        '--json',
        `--outputFile=${jestJsonPath}`,
        '--runTestsByPath',
        ...runnable.map(suite => suite.file),
    ];

    console.log(`\nRunning ${runnable.length} suite(s); report: ${path.relative(repoRoot, directory)}`);
    let jestError;
    try {
        execFileSync(process.execPath, args, {
            cwd: repoRoot,
            env: {
                ...process.env,
                NODE_ENV: 'test',
                JUSTYBASE_LIVE_SELECTED: '1',
                JUSTYBASE_LIVE_STRICT: strict ? '1' : '0',
            },
            stdio: ['ignore', 'pipe', 'pipe'],
            timeout: options.maxSeconds * 1000,
            maxBuffer: 32 * 1024 * 1024,
            encoding: 'utf8',
        });
    } catch (error) {
        jestError = error;
    }

    let jestJson;
    try {
        jestJson = JSON.parse(fs.readFileSync(jestJsonPath, 'utf8'));
    } catch (error) {
        console.error(`\nJest did not produce a JSON report: ${error instanceof Error ? error.message : String(error)}`);
        if (jestError?.stderr) {
            console.error(String(jestError.stderr).slice(-4000));
        }
        return 1;
    }

    const results = classifyJestResults(jestJson, runnable, repoRoot);
    const summary = summarizeResults(results, { strict });
    const report = {
        formatVersion: 1,
        command: 'run',
        startedAt,
        finishedAt: new Date().toISOString(),
        profile: options.profile,
        strict,
        requestedDialects: dialects,
        environment: Object.values(environments).map(environment => ({
            dialect: environment.dialect,
            complete: environment.complete,
            missing: environment.missing,
        })),
        results,
        excluded,
        counts: summary.counts,
        ok: summary.ok,
    };
    writeReport(directory, report);

    console.log('\nResults:');
    for (const result of results) {
        console.log(
            `  ${result.id.padEnd(44)} ${result.status.padEnd(13)} `
            + `${result.passed}/${result.failed}/${result.pending}`.padEnd(12)
            + ` ${formatDuration(result.durationMs).padEnd(7)} ${result.reason || ''}`,
        );
    }
    console.log(
        `\n${summary.ok ? 'PASS' : 'FAIL'}: ${summary.counts.pass ?? 0} passed, `
        + `${summary.counts.fail ?? 0} failed, ${summary.counts['not-executed'] ?? 0} not executed, `
        + `${summary.counts.missing ?? 0} missing.`,
    );
    console.log(`Report: ${path.relative(repoRoot, path.join(directory, 'summary.md'))}`);

    if (options.json) {
        console.log(`\n${JSON.stringify(report, null, 2)}`);
    }
    return summary.ok ? 0 : 1;
}

function plan(options) {
    assertKnownSuites(options);
    const dialects = selectDialects(options);
    const environments = environmentFor(dialects);
    printEnvironmentTable(environments);
    const selected = suitesForDialects(dialects, options.profile);
    const suites = options.suites.length === 0
        ? selected
        : selected.filter(suite => options.suites.includes(suite.id));
    printSuiteTable(suites, `Planned suites (profile "${options.profile}")`);

    const environment = Object.values(environments).map(item => ({
        dialect: item.dialect,
        complete: item.complete,
        missing: item.missing,
    }));
    if (options.json) {
        console.log(`\n${JSON.stringify({
            formatVersion: 1,
            command: 'plan',
            requestedDialects: dialects,
            profile: options.profile,
            environment,
            suites: suites.map(suite => ({
                id: suite.id,
                dialects: suite.dialects,
                mode: suite.mode,
                requires: suite.requires ?? [],
            })),
        }, null, 2)}`);
    }
    return 0;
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

    try {
        switch (options.command) {
            case 'doctor':
                return await doctor(options);
            case 'plan':
                return plan(options);
            case 'run':
                return await run(options);
            default:
                usage();
                return 2;
        }
    } catch (error) {
        // Configuration and selection errors are expected (unknown suite id,
        // missing fixture opt-in, unknown dialect). Report them without a
        // stack trace; unexpected bugs still surface through Jest.
        console.error(`\n${error instanceof Error ? error.message : String(error)}`);
        return 2;
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    process.exitCode = await main();
}
