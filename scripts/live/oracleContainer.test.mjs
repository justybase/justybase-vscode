import assert from 'node:assert/strict';
import test from 'node:test';
import {
    buildPlanTableSql,
    buildProvisionSql,
    dockerPrefix,
    resolveBindHost,
    resolveOracleContainerConfig,
    toDockerCpHostPath,
} from './oracleContainer.mjs';

test('resolveOracleContainerConfig defaults to the ephemeral 23-slim harness', () => {
    const config = resolveOracleContainerConfig({ ORACLE_LIVE_TEST_PASSWORD: 'pw' });
    assert.equal(config.image, 'gvenzl/oracle-free:23-slim');
    assert.equal(config.service, 'FREEPDB1');
    assert.equal(config.port, 1521);
    assert.equal(config.user, 'JBL_LIVE');
    assert.equal(config.privileged, false);
});

test('resolveOracleContainerConfig honours ORACLE_LIVE_TEST_* overrides', () => {
    const config = resolveOracleContainerConfig({
        ORACLE_LIVE_TEST_HOST: '127.0.0.1',
        ORACLE_LIVE_TEST_PORT: '1522',
        ORACLE_LIVE_TEST_DATABASE: 'FREEPDB1',
        ORACLE_LIVE_TEST_USER: 'jbl_test',
        ORACLE_LIVE_TEST_PASSWORD: 'pw',
        JUSTYBASE_ORACLE_PRIVILEGED: '1',
    });
    assert.equal(config.port, 1522);
    assert.equal(config.user, 'JBL_TEST');
    assert.equal(config.privileged, true);
});

test('buildProvisionSql is idempotent and escapes the password literal', () => {
    const config = resolveOracleContainerConfig({ ORACLE_LIVE_TEST_PASSWORD: 'a"b' });
    const sql = buildProvisionSql(config);
    assert.match(sql, /ALTER SESSION SET CONTAINER = FREEPDB1;/u);
    assert.match(sql, /CREATE USER JBL_LIVE IDENTIFIED BY "a""b"/u);
    assert.match(sql, /ALTER USER JBL_LIVE IDENTIFIED BY "a""b"/u);
    assert.match(sql, /CREATE MATERIALIZED VIEW/u);
    assert.doesNotMatch(sql, /SELECT_CATALOG_ROLE/u);
});

test('buildProvisionSql adds privileged grants only when explicitly requested', () => {
    const config = resolveOracleContainerConfig({
        ORACLE_LIVE_TEST_PASSWORD: 'pw',
        JUSTYBASE_ORACLE_PRIVILEGED: '1',
    });
    const sql = buildProvisionSql(config);
    assert.match(sql, /GRANT SELECT_CATALOG_ROLE TO JBL_LIVE/u);
    assert.match(sql, /GRANT ALTER SYSTEM TO JBL_LIVE/u);
});

test('toDockerCpHostPath maps Windows paths into the WSL mount namespace', () => {
    assert.equal(
        toDockerCpHostPath('C:\\Users\\dev\\AppData\\Local\\Temp\\x.sql', 'win32'),
        '/mnt/c/Users/dev/AppData/Local/Temp/x.sql',
    );
    assert.equal(toDockerCpHostPath('/tmp/x.sql', 'linux'), '/tmp/x.sql');
});

test('buildPlanTableSql connects as the test user and runs the shipped utlxplan script', () => {
    const config = resolveOracleContainerConfig({
        ORACLE_LIVE_TEST_USER: 'JBL_LIVE',
        ORACLE_LIVE_TEST_PASSWORD: 'pw',
        ORACLE_LIVE_TEST_DATABASE: 'FREEPDB1',
    });
    const sql = buildPlanTableSql(config, '/opt/oracle/product/26ai/dbhomeFree/');
    assert.match(sql, /CONNECT JBL_LIVE\/pw@\/\/localhost:1521\/FREEPDB1/u);
    assert.match(sql, /@\/opt\/oracle\/product\/26ai\/dbhomeFree\/rdbms\/admin\/utlxplan\.sql/u);
});

test('resolveBindHost keeps loopback and refuses LAN hosts for the ephemeral container', () => {
    assert.equal(resolveBindHost('127.0.0.1'), '127.0.0.1');
    assert.equal(resolveBindHost('localhost'), 'localhost');
    assert.equal(resolveBindHost('192.168.0.61'), '127.0.0.1');
    assert.equal(resolveBindHost(undefined), '127.0.0.1');
});

test('dockerPrefix routes through WSL2 on Windows only', () => {
    assert.deepEqual(dockerPrefix('win32', {}), ['wsl', '-d', 'Ubuntu', '--', 'docker']);
    assert.deepEqual(dockerPrefix('win32', { JUSTYBASE_WSL_DISTRO: 'Debian' }), ['wsl', '-d', 'Debian', '--', 'docker']);
    assert.deepEqual(dockerPrefix('linux', {}), ['docker']);
});
