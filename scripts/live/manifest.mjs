/**
 * Live database suite manifest.
 *
 * Every `*.live.integration.test.ts` suite is declared here so the local live
 * runner can select it, check its environment, and report a status per suite.
 * A suite that is not listed fails `scripts/live/live.test.mjs`, which keeps
 * this file in sync with the files on disk.
 *
 * `mode`:
 *   - `read-only`  selectable by the default profile; the suite must not create
 *                  durable objects.
 *   - `fixtures`   creates/drops objects (or mutates session state); only runs
 *                  with the `all` profile and the documented opt-ins.
 *
 * `ungatedWrites` marks suites that create/drop objects without requiring
 * `NZ_DEV_ALLOW_FIXTURE_DDL`. The runner additionally requires the
 * cross-dialect `JUSTYBASE_LIVE_ALLOW_WRITES=1` opt-in for them, so
 * `--profile all` is never an implicit licence to run unguarded DDL.
 */

export const DIALECTS = {
    netezza: {
        label: 'Netezza',
        required: ['NZ_DEV_HOST', 'NZ_DEV_USER', 'NZ_DEV_PASSWORD', 'NZ_DEV_DATABASE'],
        optional: ['NZ_DEV_PORT', 'NZ_DEV_SCHEMA', 'NZ_DEV_SSL_CA'],
        hostKey: 'NZ_DEV_HOST',
        portKey: 'NZ_DEV_PORT',
        defaultPort: 5480,
    },
    postgresql: {
        label: 'PostgreSQL',
        required: [
            'POSTGRES_LIVE_TEST_HOST',
            'POSTGRES_LIVE_TEST_USER',
            'POSTGRES_LIVE_TEST_PASSWORD',
            'POSTGRES_LIVE_TEST_DATABASE',
        ],
        alternateRequired: [
            'PG_LIVE_TEST_HOST',
            'PG_LIVE_TEST_USER',
            'PG_LIVE_TEST_PASSWORD',
            'PG_LIVE_TEST_DATABASE',
        ],
        optional: ['POSTGRES_LIVE_TEST_PORT', 'PG_LIVE_TEST_PORT'],
        hostKey: 'POSTGRES_LIVE_TEST_HOST',
        portKey: 'POSTGRES_LIVE_TEST_PORT',
        defaultPort: 5432,
    },
    db2: {
        label: 'Db2',
        required: [
            'DB2_LIVE_TEST_HOST',
            'DB2_LIVE_TEST_USER',
            'DB2_LIVE_TEST_PASSWORD',
            'DB2_LIVE_TEST_DATABASE',
        ],
        optional: ['DB2_LIVE_TEST_PORT', 'DB2_LIVE_TEST_SCHEMA'],
        hostKey: 'DB2_LIVE_TEST_HOST',
        portKey: 'DB2_LIVE_TEST_PORT',
        defaultPort: 50000,
    },
    mssql: {
        label: 'MS SQL Server',
        required: [
            'MSSQL_LIVE_TEST_HOST',
            'MSSQL_LIVE_TEST_USER',
            'MSSQL_LIVE_TEST_PASSWORD',
            'MSSQL_LIVE_TEST_DATABASE',
        ],
        optional: [
            'MSSQL_LIVE_TEST_PORT',
            'MSSQL_LIVE_TEST_ENCRYPT',
            'MSSQL_LIVE_TEST_TRUST_SERVER_CERTIFICATE',
        ],
        hostKey: 'MSSQL_LIVE_TEST_HOST',
        portKey: 'MSSQL_LIVE_TEST_PORT',
        defaultPort: 1433,
    },
    mysql: {
        label: 'MySQL',
        required: [
            'MYSQL_LIVE_TEST_HOST',
            'MYSQL_LIVE_TEST_USER',
            'MYSQL_LIVE_TEST_PASSWORD',
            'MYSQL_LIVE_TEST_DATABASE',
        ],
        optional: ['MYSQL_LIVE_TEST_PORT'],
        hostKey: 'MYSQL_LIVE_TEST_HOST',
        portKey: 'MYSQL_LIVE_TEST_PORT',
        defaultPort: 3306,
    },
    oracle: {
        label: 'Oracle',
        required: [
            'ORACLE_LIVE_TEST_HOST',
            'ORACLE_LIVE_TEST_USER',
            'ORACLE_LIVE_TEST_PASSWORD',
            'ORACLE_LIVE_TEST_DATABASE',
        ],
        optional: ['ORACLE_LIVE_TEST_PORT'],
        hostKey: 'ORACLE_LIVE_TEST_HOST',
        portKey: 'ORACLE_LIVE_TEST_PORT',
        defaultPort: 1521,
    },
    vertica: {
        label: 'Vertica',
        required: [
            'VERTICA_LIVE_TEST_HOST',
            'VERTICA_LIVE_TEST_USER',
            'VERTICA_LIVE_TEST_DATABASE',
        ],
        optional: ['VERTICA_LIVE_TEST_PASSWORD', 'VERTICA_LIVE_TEST_PORT'],
        hostKey: 'VERTICA_LIVE_TEST_HOST',
        portKey: 'VERTICA_LIVE_TEST_PORT',
        defaultPort: 5433,
    },
    tunnel: {
        label: 'SSH tunnel / relay',
        manual: true,
        required: [],
        optional: ['DATABASE_TUNNEL_PYTHON', 'JUSTYBASE_RELAY_LIVE_TLS'],
    },
};

const db = ['db2', 'mssql', 'oracle', 'postgresql', 'vertica'];
const dbMysql = [...db, 'mysql'];

export const LIVE_SUITES = [
    {
        id: 'netezza/all-rows-timeout',
        file: 'src/__tests__/integration/allRowsTimeoutSession.live.integration.test.ts',
        dialects: ['netezza'],
        mode: 'read-only',
        requires: ['NZ_DEV_RUN_TIMEOUT_TESTS'],
    },
    {
        id: 'netezza/cte-to-temp-table',
        file: 'src/__tests__/integration/cteToTempTable.live.integration.test.ts',
        dialects: ['netezza'],
        mode: 'read-only',
    },
    {
        id: 'netezza/completion-keyword-legality',
        file: 'src/__tests__/integration/netezzaCompletionKeywordLegality.live.integration.test.ts',
        dialects: ['netezza'],
        mode: 'read-only',
    },
    {
        id: 'netezza/double-dot-completion',
        file: 'src/__tests__/integration/netezzaDoubleDotCompletion.live.integration.test.ts',
        dialects: ['netezza'],
        mode: 'read-only',
        // Needs a second database (and table) because the suite proves
        // `DB..TABLE` resolves through the target database's default schema.
        requires: ['NZ_DEV_DOUBLE_DOT_DB', 'NZ_DEV_DOUBLE_DOT_TABLE'],
    },
    {
        id: 'netezza/metadata-restart-completion',
        file: 'src/__tests__/integration/netezzaMetadataRestartCompletion.live.integration.test.ts',
        dialects: ['netezza'],
        mode: 'read-only',
    },
    {
        id: 'netezza/prefetch-split',
        file: 'src/__tests__/integration/netezzaPrefetchSplit.live.integration.test.ts',
        dialects: ['netezza'],
        mode: 'read-only',
    },
    {
        id: 'netezza/schema-refresh',
        file: 'src/__tests__/integration/netezzaSchemaRefresh.live.integration.test.ts',
        dialects: ['netezza'],
        mode: 'read-only',
    },
    {
        id: 'netezza/ssl',
        file: 'src/__tests__/integration/netezzaSsl.live.integration.test.ts',
        dialects: ['netezza'],
        mode: 'read-only',
        requires: ['NZ_DEV_SSL_CA'],
    },
    {
        id: 'netezza/streaming-boundary',
        file: 'src/__tests__/integration/netezzaStreamingBoundary.live.integration.test.ts',
        dialects: ['netezza'],
        mode: 'read-only',
    },
    {
        id: 'netezza/macro-preprocessor',
        file: 'src/__tests__/integration/macroPreprocessor.live.integration.test.ts',
        dialects: ['netezza'],
        mode: 'read-only',
    },
    {
        id: 'netezza/star-replay',
        file: 'src/__tests__/integration/liveStarReplay.live.integration.test.ts',
        dialects: ['netezza'],
        mode: 'read-only',
    },
    {
        id: 'netezza/drop-session',
        file: 'src/__tests__/integration/netezzaDropSession.live.integration.test.ts',
        dialects: ['netezza'],
        mode: 'read-only',
        destructive: true,
        requires: ['NZ_DEV_ALLOW_SESSION_KILL'],
    },
    {
        id: 'netezza/timestamp-filter-formats',
        file: 'src/__tests__/integration/netezzaTimestampFilterFormats.live.integration.test.ts',
        dialects: ['netezza'],
        mode: 'fixtures',
        requires: ['NZ_DEV_ALLOW_FIXTURE_DDL'],
    },
    {
        id: 'netezza/advanced-features',
        file: 'src/__tests__/integration/netezzaAdvancedFeatures.live.integration.test.ts',
        dialects: ['netezza'],
        mode: 'fixtures',
        requires: ['NZ_DEV_ALLOW_FIXTURE_DDL'],
    },
    {
        id: 'netezza/cross-schema-completion',
        file: 'src/__tests__/integration/netezzaCrossSchemaCompletion.live.integration.test.ts',
        dialects: ['netezza'],
        mode: 'fixtures',
        requires: ['NZ_DEV_ALLOW_FIXTURE_DDL'],
    },
    {
        id: 'netezza/import',
        file: 'src/__tests__/integration/netezzaImport.live.integration.test.ts',
        dialects: ['netezza'],
        mode: 'fixtures',
        ungatedWrites: true,
    },
    {
        id: 'netezza/import-formats',
        file: 'src/__tests__/integration/netezzaImportFormats.live.integration.test.ts',
        dialects: ['netezza'],
        mode: 'fixtures',
        requires: ['NZ_DEV_ALLOW_FIXTURE_DDL'],
    },
    {
        id: 'netezza/database-analysis',
        file: 'src/__tests__/integration/databaseAnalysis.live.integration.test.ts',
        dialects: ['netezza'],
        mode: 'fixtures',
        requires: ['NZ_DEV_ALLOW_FIXTURE_DDL'],
    },
    {
        id: 'netezza/nzplsql-artifacts',
        file: 'src/__tests__/integration/nzplsqlArtifacts.live.integration.test.ts',
        dialects: ['netezza'],
        mode: 'fixtures',
        requires: ['NZ_DEV_ALLOW_FIXTURE_DDL'],
    },
    {
        id: 'netezza/nzplsql-procedure-matrix',
        file: 'src/__tests__/integration/nzplsqlProcedureMatrix.live.integration.test.ts',
        dialects: ['netezza'],
        mode: 'fixtures',
        requires: ['NZ_DEV_ALLOW_FIXTURE_DDL'],
    },
    {
        id: 'multidialect/catalog-dependencies',
        file: 'src/__tests__/integration/catalogDependencies.live.integration.test.ts',
        dialects: dbMysql,
        mode: 'fixtures',
        ungatedWrites: true,
    },
    {
        id: 'multidialect/db2-runstats',
        file: 'src/__tests__/integration/db2Runstats.live.integration.test.ts',
        dialects: ['db2'],
        mode: 'fixtures',
        ungatedWrites: true,
    },
    {
        id: 'multidialect/ddl-conformance',
        file: 'src/__tests__/integration/dialectDdlConformance.live.integration.test.ts',
        dialects: dbMysql,
        mode: 'fixtures',
        ungatedWrites: true,
    },
    {
        id: 'multidialect/materialized-view-refresh',
        file: 'src/__tests__/integration/materializedViewRefresh.live.integration.test.ts',
        dialects: ['netezza', 'db2', 'oracle', 'postgresql'],
        mode: 'fixtures',
        ungatedWrites: true,
    },
    {
        id: 'multidialect/migration',
        file: 'src/__tests__/integration/migration.live.integration.test.ts',
        dialects: ['netezza', 'db2', 'mssql', 'oracle', 'vertica'],
        mode: 'fixtures',
        ungatedWrites: true,
    },
    {
        id: 'multidialect/optional-dialects',
        file: 'src/__tests__/integration/optionalDialects.live.integration.test.ts',
        dialects: db,
        mode: 'fixtures',
        ungatedWrites: true,
    },
    {
        id: 'multidialect/schema-reports',
        file: 'src/__tests__/integration/schemaReports.live.integration.test.ts',
        dialects: dbMysql,
        mode: 'fixtures',
        ungatedWrites: true,
    },
    {
        id: 'multidialect/schema-tree-table-folders',
        file: 'src/__tests__/integration/schemaTreeTableFolders.live.integration.test.ts',
        dialects: ['db2', 'mssql', 'mysql', 'oracle', 'postgresql'],
        mode: 'fixtures',
        ungatedWrites: true,
    },
    {
        id: 'multidialect/session-monitor-cancel',
        file: 'src/__tests__/integration/sessionMonitorCancel.live.integration.test.ts',
        dialects: ['db2', 'mssql', 'oracle', 'postgresql'],
        mode: 'read-only',
        destructive: true,
    },
    {
        id: 'oracle/plpgsql-matrix',
        file: 'src/__tests__/integration/oraclePlsqlMatrix.live.integration.test.ts',
        dialects: ['oracle'],
        mode: 'fixtures',
        ungatedWrites: true,
    },
    {
        id: 'postgresql/conformance',
        file: 'src/__tests__/integration/postgresqlConformance.live.integration.test.ts',
        dialects: ['postgresql'],
        mode: 'fixtures',
        ungatedWrites: true,
    },
    {
        id: 'postgresql/error-fields',
        file: 'src/__tests__/integration/postgresqlErrorFields.live.integration.test.ts',
        dialects: ['postgresql'],
        mode: 'fixtures',
        ungatedWrites: true,
    },
    {
        id: 'postgresql/plpgsql-matrix',
        file: 'src/__tests__/integration/postgresqlPlpgsqlMatrix.live.integration.test.ts',
        dialects: ['postgresql'],
        mode: 'fixtures',
        ungatedWrites: true,
    },
    {
        id: 'tunnel/port-forward',
        file: 'src/__tests__/integration/databaseTunnel.live.integration.test.ts',
        dialects: ['tunnel'],
        mode: 'read-only',
    },
    {
        id: 'tunnel/service-login',
        file: 'src/__tests__/integration/databaseTunnelServiceLogin.live.integration.test.ts',
        dialects: ['tunnel'],
        mode: 'fixtures',
    },
];

export const ALL_DIALECTS = Object.keys(DIALECTS);

/**
 * Dialects selected by `--dialect all` (and by omission). Manual dialects such
 * as the SSH tunnel/relay need explicitly configured local infrastructure, so
 * they are opt-in only and must be named on the command line.
 */
export const DEFAULT_DIALECTS = ALL_DIALECTS.filter(dialect => DIALECTS[dialect].manual !== true);

export function suitesForDialects(dialects, profile = 'read-only') {
    const wanted = new Set(dialects);
    return LIVE_SUITES.filter(suite => {
        if (!suite.dialects.some(dialect => wanted.has(dialect))) {
            return false;
        }
        if (profile === 'all') {
            return true;
        }
        return suite.mode === 'read-only';
    });
}
