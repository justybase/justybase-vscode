import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';

jest.unmock('chevrotain');

import { OracleConnection } from '../../../extensions/oracle/src/oracleConnection';
import { ORACLE_MATRIX_POSITIVE_CASES } from '../sqlParser/oracleMatrixCases';
import { oracleHarness, registerLiveIntegrationSuite } from './optionalDialectIntegrationHarness';

registerLiveIntegrationSuite(oracleHarness);

const config = oracleHarness.config;
if (process.env.ORACLE_LIVE_TEST_REQUIRED === 'true' && !config) {
	throw new Error(
		'ORACLE_LIVE_TEST_REQUIRED=true but ORACLE_LIVE_TEST_HOST, ORACLE_LIVE_TEST_DATABASE, '
			+ 'ORACLE_LIVE_TEST_USER and ORACLE_LIVE_TEST_PASSWORD are not fully configured.',
	);
}
const describeIfConfigured = config ? describe : describe.skip;

async function tryExecute(connection: OracleConnection, sql: string): Promise<void> {
	try {
		await connection.createCommand(sql).execute();
	} catch {
		// Best-effort cleanup for matrix objects.
	}
}

/**
 * Live counterpart of the parser matrix corpus: every construct the offline
 * parser accepts must also compile (and, for procedures, run) on a real
 * Oracle 23ai instance. Cases run sequentially in corpus order — the
 * package-body case depends on the package-spec case before it.
 */
describeIfConfigured('oracle PL/SQL matrix (live)', () => {
	let connection: OracleConnection;

	beforeAll(async () => {
		connection = oracleHarness.createConnection(config!) as OracleConnection;
		await connection.connect();
		await tryExecute(connection, 'DROP TABLE t');
		await connection.createCommand('CREATE TABLE t (id NUMBER PRIMARY KEY, name VARCHAR2(50))').execute();
		await connection.createCommand(`INSERT INTO t VALUES (1, 'one')`).execute();
	}, 120000);

	afterAll(async () => {
		await tryExecute(connection, 'DROP PACKAGE pkg_jbl_mx2');
		await tryExecute(connection, 'DROP PACKAGE pkg_jbl_mx');
		await tryExecute(connection, 'DROP TRIGGER trg_jbl_mx');
		await tryExecute(connection, 'DROP PROCEDURE p_jbl_mx');
		await tryExecute(connection, 'DROP TABLE t');
		await connection.close();
	});

	for (const testCase of ORACLE_MATRIX_POSITIVE_CASES) {
		it(`oracle accepts ${testCase.id}`, async () => {
			if (testCase.liveExpect === 'raises') {
				await expect(
					(async () => {
						try {
							await connection.createCommand(testCase.sql).execute();
						} catch (error) {
							// Roll the failed unit back so later cases start clean.
							await tryExecute(connection, 'ROLLBACK');
							throw error;
						}
					})(),
				).rejects.toThrow(/ORA-20001/u);
				return;
			}

			await connection.createCommand(testCase.sql).execute();
			if (testCase.call) {
				await connection.createCommand(testCase.call).execute();
			}
		}, 120000);
	}
});
