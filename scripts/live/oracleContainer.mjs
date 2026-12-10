#!/usr/bin/env node
/**
 * Ephemeral Oracle container harness for local live suites.
 *
 * Starts a throwaway `gvenzl/oracle-free:23-slim` container (Docker inside
 * WSL2 on Windows, plain Docker elsewhere), waits until Oracle accepts
 * connections, provisions a dedicated unprivileged test user, and prints the
 * `ORACLE_LIVE_TEST_*` environment block for the Jest live suites. The
 * container is removed with the `down` command; it holds no durable data
 * and must never be pointed at production credentials or data.
 *
 * Usage:
 *   $env:ORACLE_LIVE_TEST_PASSWORD = '<throwaway password>'
 *   npm run live:oracle:up
 *   npm run test:oracle:integration
 *   npm run live:oracle:down
 *
 * Configuration (all optional except the password on first `up`):
 *   ORACLE_LIVE_TEST_HOST       (default 127.0.0.1)
 *   ORACLE_LIVE_TEST_PORT       (default 1521)
 *   ORACLE_LIVE_TEST_DATABASE   service name (default FREEPDB1)
 *   ORACLE_LIVE_TEST_USER       test schema (default JBL_LIVE)
 *   JUSTYBASE_ORACLE_IMAGE      (default gvenzl/oracle-free:23-slim)
 *   JUSTYBASE_ORACLE_MEMORY     docker --memory (default 5g)
 *   JUSTYBASE_ORACLE_PRIVILEGED=1  also grant V$SESSION/V$SQL read + ALTER SYSTEM
 *                                  KILL/CANCEL SESSION (session-monitor verification)
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

export const ORACLE_CONTAINER_DEFAULTS = {
    containerName: 'justybase-oracle-live',
    image: 'gvenzl/oracle-free:23-slim',
    host: '127.0.0.1',
    port: 1521,
    service: 'FREEPDB1',
    sid: 'FREE',
    user: 'JBL_LIVE',
    memory: '5g',
    readyTimeoutMs: 900_000,
    pollIntervalMs: 10_000,
};

export function resolveOracleContainerConfig(env = process.env) {
    const password = env.ORACLE_LIVE_TEST_PASSWORD ?? '';
    const user = (env.ORACLE_LIVE_TEST_USER ?? ORACLE_CONTAINER_DEFAULTS.user).toUpperCase();
    return {
        containerName: env.JUSTYBASE_ORACLE_CONTAINER ?? ORACLE_CONTAINER_DEFAULTS.containerName,
        image: env.JUSTYBASE_ORACLE_IMAGE ?? ORACLE_CONTAINER_DEFAULTS.image,
        host: env.ORACLE_LIVE_TEST_HOST ?? ORACLE_CONTAINER_DEFAULTS.host,
        port: Number(env.ORACLE_LIVE_TEST_PORT ?? ORACLE_CONTAINER_DEFAULTS.port),
        service: env.ORACLE_LIVE_TEST_DATABASE ?? ORACLE_CONTAINER_DEFAULTS.service,
        sid: ORACLE_CONTAINER_DEFAULTS.sid,
        user,
        password,
        memory: env.JUSTYBASE_ORACLE_MEMORY ?? ORACLE_CONTAINER_DEFAULTS.memory,
        privileged: env.JUSTYBASE_ORACLE_PRIVILEGED === '1',
        readyTimeoutMs: ORACLE_CONTAINER_DEFAULTS.readyTimeoutMs,
        pollIntervalMs: ORACLE_CONTAINER_DEFAULTS.pollIntervalMs,
    };
}

function quoteForSqlLiteral(value) {
    // Oracle 23ai rejects single-quoted password literals (ORA-00988);
    // passwords are delimited identifiers and need double quotes.
    return `"${String(value).replace(/"/gu, '""')}"`;
}

/**
 * Host the container publishes on. The container is a local throwaway, so it
 * always binds loopback even when ORACLE_LIVE_TEST_HOST points at a LAN
 * database for other suites.
 */
export function resolveBindHost(host) {
    return ['127.0.0.1', 'localhost', '::1'].includes(String(host ?? '').trim()) ? host : '127.0.0.1';
}

/** Idempotent provisioning SQL executed as SYS inside the container. */
export function buildProvisionSql(config) {
    const user = config.user;
    const passwordLiteral = quoteForSqlLiteral(config.password);
    const lines = [
        'WHENEVER SQLERROR CONTINUE;',
        // The sqlplus session starts in the CDB; the test schema lives in the PDB.
        `ALTER SESSION SET CONTAINER = ${config.service};`,
        // WHENEVER SQLERROR CONTINUE (above) makes re-runs idempotent: the
        // CREATE may fail with ORA-01920 when the user exists, and the ALTER
        // below always re-asserts the password.
        `CREATE USER ${user} IDENTIFIED BY ${passwordLiteral} DEFAULT TABLESPACE USERS QUOTA UNLIMITED ON USERS;`,
        `ALTER USER ${user} IDENTIFIED BY ${passwordLiteral};`,
        `GRANT CREATE SESSION, CREATE TABLE, CREATE VIEW, CREATE PROCEDURE, CREATE SEQUENCE,`
            + ' CREATE SYNONYM, CREATE TRIGGER, CREATE TYPE, CREATE MATERIALIZED VIEW, QUERY REWRITE'
            + ` TO ${user};`,
    ];
    if (config.privileged) {
        // Session-monitor verification only: read V$ views and kill/cancel
        // sessions owned by the test account from the ephemeral instance.
        lines.push(`GRANT SELECT_CATALOG_ROLE TO ${user};`);
        lines.push(`GRANT ALTER SYSTEM TO ${user};`);
    }
    lines.push('EXIT;');
    return `${lines.join('\n')}\n`;
}

/**
 * Docker CLI prefix: on Windows the daemon lives in the WSL2 Ubuntu distro,
 * elsewhere (incl. inside WSL itself) `docker` is invoked directly.
 */
export function dockerPrefix(platform = process.platform, env = process.env) {
    if (platform === 'win32') {
        const distro = env.JUSTYBASE_WSL_DISTRO ?? 'Ubuntu';
        return ['wsl', '-d', distro, '--', 'docker'];
    }
    return ['docker'];
}

const DEBUG = process.env.JUSTYBASE_ORACLE_DEBUG === '1';

function runDocker(config, args, { quiet = false, timeoutMs = 60_000 } = {}) {
    const [command, ...prefixArgs] = dockerPrefix();
    const started = Date.now();
    if (DEBUG) {
        console.log(`[oracle-container:debug] ${command} ${[...prefixArgs, ...args].join(' ')}`);
    }
    const result = spawnSync(command, [...prefixArgs, ...args], {
        encoding: 'utf8',
        timeout: timeoutMs,
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
    });
    if (DEBUG) {
        console.log(
            `[oracle-container:debug] -> status=${result.status} signal=${result.signal ?? 'none'}`
            + ` error=${result.error?.message ?? 'none'} ms=${Date.now() - started}`
            + ` stdout=${JSON.stringify((result.stdout ?? '').slice(0, 200))}`
            + ` stderr=${JSON.stringify((result.stderr ?? '').slice(0, 200))}`,
        );
    }
    if (!quiet && result.stdout) {
        process.stdout.write(result.stdout);
    }
    if (!quiet && result.stderr) {
        process.stderr.write(result.stderr);
    }
    return result;
}

/** Host path as seen by the Docker daemon (WSL2 sees Windows drives under /mnt). */
export function toDockerCpHostPath(file, platform = process.platform) {
    if (platform !== 'win32') {
        return file;
    }
    const normalized = file.replace(/\\/gu, '/');
    const match = /^([a-zA-Z]):\/(.*)$/u.exec(normalized);
    if (!match) {
        return normalized;
    }
    return `/mnt/${match[1].toLowerCase()}/${match[2]}`;
}

/**
 * Runs a SQL script inside the container as SYSDBA (bequeath). The script is
 * copied in with `docker cp` instead of piped on stdin: forwarding stdin
 * through wsl.exe does not reliably deliver EOF, which leaves sqlplus
 * waiting for input forever.
 */
let remoteScriptCounter = 0;

function runSqlInContainer(config, sql, { quiet = false, timeoutMs = 120_000 } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'justybase-oracle-'));
    const localFile = path.join(dir, 'script.sql');
    remoteScriptCounter += 1;
    const remoteFile = `/tmp/justybase-oracle-${process.pid}-${remoteScriptCounter}.sql`;
    try {
        fs.writeFileSync(localFile, sql, 'utf8');
        const copied = runDocker(config, [
            'cp', toDockerCpHostPath(localFile), `${config.containerName}:${remoteFile}`,
        ], { quiet: true, timeoutMs: 30_000 });
        if (copied.status !== 0) {
            return { status: copied.status ?? 1, stdout: copied.stdout ?? '', stderr: copied.stderr ?? 'docker cp failed' };
        }
        const executed = runDocker(config, [
            'exec', config.containerName, 'sqlplus', '-s', '/', 'as', 'sysdba', `@${remoteFile}`,
        ], { quiet, timeoutMs });
        return {
            status: executed.status ?? 1,
            stdout: executed.stdout ?? '',
            stderr: executed.stderr ?? '',
        };
    } finally {
        // Best effort: files copied as root may not be removable by the exec
        // user (sticky /tmp), and the container is ephemeral anyway.
        runDocker(config, ['exec', '-u', 'oracle', config.containerName, 'rm', '-f', remoteFile], { quiet: true, timeoutMs: 15_000 });
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

function containerState(config) {
    const result = runDocker(config, [
        'inspect', '--format', '{{.State.Status}} {{.State.Running}}', config.containerName,
    ], { quiet: true });
    if (result.status !== 0) {
        return 'absent';
    }
    return (result.stdout ?? '').trim().startsWith('running true') ? 'running' : 'stopped';
}

function sleep(ms) {
    return new Promise((resolve) => { setTimeout(resolve, ms); });
}

async function probeTcp(host, port, timeoutMs = 3000) {
    return new Promise((resolve) => {
        const socket = net.connect({ host, port });
        const timer = setTimeout(() => { socket.destroy(); resolve(false); }, timeoutMs);
        socket.once('connect', () => { clearTimeout(timer); socket.destroy(); resolve(true); });
        socket.once('error', () => { clearTimeout(timer); resolve(false); });
    });
}

/**
 * Discovers the PDB the image actually created. The configured service name
 * comes from ORACLE_LIVE_TEST_DATABASE, which on some machines points at a
 * different Oracle instance (e.g. TESTDB on a LAN host) than this container.
 */
function discoverPdbName(config) {
    const probe = runSqlInContainer(config,
        'SET PAGESIZE 0 FEEDBACK OFF HEADING OFF TRIMSPOOL ON\n'
        + "SELECT NAME FROM V$PDBS WHERE NAME <> 'PDB$SEED' ORDER BY CON_ID;\nEXIT;\n",
        { quiet: true, timeoutMs: 30_000 });
    if (probe.status !== 0) {
        return null;
    }
    const lines = (probe.stdout ?? '').split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
    return lines.find((line) => /^[A-Z][A-Z0-9_#$]*$/iu.test(line)) ?? null;
}

function containerReady(config) {
    // Bequeath connection (no listener/service-name dependency): ready only
    // once the PDB is actually open READ WRITE, which is later than the
    // image's own "DATABASE IS READY" banner.
    const probe = runSqlInContainer(config,
        `ALTER SESSION SET CONTAINER = ${config.service};\n`
        + `SELECT OPEN_MODE FROM V$PDBS WHERE NAME = '${config.service.toUpperCase()}';\nEXIT;\n`,
        { quiet: true, timeoutMs: 30_000 });
    return probe.status === 0 && /READ WRITE/u.test(probe.stdout ?? '');
}

async function waitReady(config) {
    const deadline = Date.now() + config.readyTimeoutMs;
    let lastState = '';
    while (Date.now() < deadline) {
        const state = containerState(config);
        if (state !== lastState) {
            console.log(`[oracle-container] state: ${state}`);
            lastState = state;
        }
        if (state === 'absent') {
            runDocker(config, ['logs', '--tail', '80', config.containerName]);
            throw new Error('Oracle container disappeared during startup; see logs above.');
        }
        if (state === 'running') {
            if (!config.pdbDiscovered) {
                const discovered = discoverPdbName(config);
                if (discovered) {
                    if (discovered.toUpperCase() !== config.service.toUpperCase()) {
                        console.log(
                            `[oracle-container] PDB discovered in container: ${discovered}`
                            + ` (configured service "${config.service}" belongs to another instance; using the container PDB)`,
                        );
                    }
                    config.service = discovered;
                    config.pdbDiscovered = true;
                }
            }
            if (config.pdbDiscovered && containerReady(config)) {
                return;
            }
        }
        await sleep(config.pollIntervalMs);
    }
    runDocker(config, ['logs', '--tail', '80', config.containerName]);
    throw new Error(`Oracle container did not become ready within ${config.readyTimeoutMs / 1000}s; see logs above.`);
}

/** Script that installs PLAN_TABLE into the test schema (EXPLAIN PLAN prerequisite). */
export function buildPlanTableSql(config, oracleHome) {
    const home = String(oracleHome ?? '').trim().replace(/\/$/u, '');
    return [
        `CONNECT ${config.user}/${config.password}@//localhost:1521/${config.service}`,
        `@${home}/rdbms/admin/utlxplan.sql`,
        'EXIT;',
    ].join('\n');
}

function ensurePlanTable(config) {
    const homeResult = runDocker(config, ['exec', config.containerName, 'printenv', 'ORACLE_HOME'], { quiet: true });
    const oracleHome = (homeResult.stdout ?? '').trim();
    if (homeResult.status !== 0 || !oracleHome) {
        throw new Error('Could not read ORACLE_HOME inside the container to install PLAN_TABLE.');
    }
    runSqlInContainer(config, buildPlanTableSql(config, oracleHome), { quiet: true, timeoutMs: 120_000 });
    const verify = runSqlInContainer(config,
        `CONNECT ${config.user}/${config.password}@//localhost:1521/${config.service}\n`
        + 'SELECT COUNT(*) AS CNT FROM PLAN_TABLE;\nEXIT;\n',
        { quiet: true, timeoutMs: 60_000 });
    if (verify.status !== 0 || !/\n\s*\d+\s*(?:\n|$)/u.test(verify.stdout ?? '')) {
        throw new Error('PLAN_TABLE is not available in the test schema after running utlxplan.sql.');
    }
    console.log('[oracle-container] PLAN_TABLE installed in test schema.');
}

function provision(config) {
    const sql = buildProvisionSql(config);
    const result = runSqlInContainer(config, sql);
    if (result.status !== 0) {
        throw new Error('Provisioning SQL failed (see sqlplus output above).');
    }
    // sqlplus exits 0 despite SQL errors under WHENEVER SQLERROR CONTINUE,
    // so verify the user landed in the PDB instead of trusting the exit code.
    const verify = runSqlInContainer(config,
        `ALTER SESSION SET CONTAINER = ${config.service};\n`
        + `SELECT USERNAME FROM DBA_USERS WHERE USERNAME = '${config.user}';\nEXIT;\n`,
        { quiet: true, timeoutMs: 30_000 });
    if (verify.status !== 0 || !(verify.stdout ?? '').includes(config.user)) {
        throw new Error(`Provisioning did not create user ${config.user} in PDB ${config.service}.`);
    }
    ensurePlanTable(config);
}

function ensureContainer(config) {
    const state = containerState(config);
    if (state === 'running') {
        console.log(`[oracle-container] reusing running container "${config.containerName}"`);
        return;
    }
    if (state === 'stopped') {
        console.log(`[oracle-container] starting existing container "${config.containerName}"`);
        const started = runDocker(config, ['start', config.containerName]);
        if (started.status !== 0) {
            throw new Error('Failed to start the existing Oracle container.');
        }
        return;
    }
    if (!config.password) {
        throw new Error(
            'ORACLE_LIVE_TEST_PASSWORD is not set. Choose a throwaway password for the '
            + 'ephemeral container and the provisioned test user, e.g. (PowerShell):\n'
            + "  $env:ORACLE_LIVE_TEST_PASSWORD = '<throwaway>'",
        );
    }
    console.log(`[oracle-container] creating "${config.containerName}" from ${config.image}`);
    const created = runDocker(config, [
        'run', '-d', '--name', config.containerName,
        '--memory', config.memory,
        '--shm-size=1g',
        '-p', `127.0.0.1:${config.port}:1521`,
        '-e', `ORACLE_PASSWORD=${config.password}`,
        '-e', `ORACLE_SID=${config.sid}`,
        config.image,
    ]);
    if (created.status !== 0) {
        throw new Error('Failed to create the Oracle container (is port 1521 free and the image available?).');
    }
}

function printEnvironmentBlock(config) {
    const bindHost = resolveBindHost(config.host);
    console.log('\n[oracle-container] live-suite environment (PowerShell):');
    console.log(`  $env:ORACLE_LIVE_TEST_HOST = '${bindHost}'`);
    console.log(`  $env:ORACLE_LIVE_TEST_PORT = '${config.port}'`);
    console.log(`  $env:ORACLE_LIVE_TEST_DATABASE = '${config.service}'`);
    console.log(`  $env:ORACLE_LIVE_TEST_USER = '${config.user}'`);
    if (config.password) {
        console.log("  $env:ORACLE_LIVE_TEST_PASSWORD = '<same value used for the container>'");
    }
    console.log("  $env:ORACLE_LIVE_TEST_REQUIRED = 'true'");
    console.log('\n  Then run: npm run test:oracle:integration');
    if (bindHost !== config.host) {
        console.log(`\n[oracle-container] note: ORACLE_LIVE_TEST_HOST=${config.host} was not used; the ephemeral container binds ${bindHost} only.`);
    }
}

async function up(config) {
    ensureContainer(config);
    await waitReady(config);
    if (!config.password) {
        throw new Error('ORACLE_LIVE_TEST_PASSWORD is required to provision the test user.');
    }
    console.log('[oracle-container] provisioning test user...');
    provision(config);
    const bindHost = resolveBindHost(config.host);
    const tcpOk = await probeTcp(bindHost, config.port);
    console.log(`[oracle-container] TCP ${bindHost}:${config.port} reachable from this process: ${tcpOk ? 'yes' : 'NO (check WSL localhost forwarding)'}`);
    if (!tcpOk) {
        throw new Error('Oracle is ready inside the container but not reachable at the configured host/port from here.');
    }
    printEnvironmentBlock(config);
}

async function status(config) {
    const state = containerState(config);
    console.log(`[oracle-container] "${config.containerName}" (${config.image}): ${state}`);
    if (state === 'running') {
        const bindHost = resolveBindHost(config.host);
        const tcpOk = await probeTcp(bindHost, config.port);
        console.log(`[oracle-container] TCP ${bindHost}:${config.port}: ${tcpOk ? 'reachable' : 'not reachable'}`);
    }
}

function down(config) {
    const state = containerState(config);
    if (state === 'absent') {
        console.log(`[oracle-container] "${config.containerName}" does not exist; nothing to remove.`);
        return;
    }
    const removed = runDocker(config, ['rm', '-f', config.containerName]);
    if (removed.status !== 0) {
        throw new Error('Failed to remove the Oracle container.');
    }
    console.log(`[oracle-container] removed "${config.containerName}" (all data discarded).`);
}

async function main(argv = process.argv.slice(2)) {
    const command = argv[0] ?? 'status';
    const config = resolveOracleContainerConfig();
    if (command === 'up') {
        await up(config);
    } else if (command === 'down') {
        down(config);
    } else if (command === 'status') {
        await status(config);
    } else {
        console.error('Usage: node scripts/live/oracleContainer.mjs <up|down|status>');
        process.exitCode = 2;
    }
}

const isMain = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1].replace(/\\/gu, '/')}`).href;
if (isMain) {
    main().catch((error) => {
        console.error(`[oracle-container] ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
    });
}
