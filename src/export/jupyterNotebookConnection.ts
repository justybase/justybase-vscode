// Builds the Python half of a "Result -> Jupyter notebook" file: a connection
// cell that never contains a password, plus the read_sql cell. Pure — no
// vscode import — so the notebook text can be unit tested on its own.

import type { DatabaseKind } from '@justybase/contracts';
import type { ConnectionDetails } from '../types';

export interface JupyterConnectionCell {
    /** pip install line for the notebook's first markdown cell, if any. */
    readonly installHint?: string;
    /** Python source of the connection cell (imports included). */
    readonly code: string;
    /** True when the connection cell should be left to the user (markdown note). */
    readonly needsUserCell?: boolean;
}

function pyString(value: string): string {
    return JSON.stringify(value);
}

/** Env-var read expression that falls back to a literal default baked from the profile. */
function envOr(name: string, fallback: string): string {
    return `os.environ.get(${pyString(name)}, ${pyString(fallback)})`;
}

function envOrInt(name: string, fallback: number): string {
    return `int(os.environ.get(${pyString(name)}, ${pyString(String(fallback))}))`;
}

const DEFAULT_PORTS: Readonly<Partial<Record<string, number>>> = {
    netezza: 5480,
    oracle: 1521,
    postgresql: 5432,
    vertica: 5433,
    snowflake: 443,
    db2: 50000,
    mssql: 1433,
    mysql: 3306,
    clickhouse: 8123,
};

function isFileDialect(kind: string): boolean {
    return kind === 'sqlite' || kind === 'duckdb';
}

function filePath(details: ConnectionDetails): string {
    return details.database || ':memory:';
}

function buildNetezzaCell(details: ConnectionDetails): JupyterConnectionCell {
    const port = details.port ?? DEFAULT_PORTS.netezza ?? 5480;
    return {
        installHint: 'python -m pip install -U "nzpy-extended>=0.9" pandas',
        code: [
            'import os',
            'from getpass import getpass',
            '',
            'import nzpy_extended.sync as nzpy',
            '',
            `HOST     = ${envOr('NZ_HOST', details.host)}  # connection "${details.name ?? 'Netezza'}"`,
            `PORT     = ${envOrInt('NZ_PORT', port)}`,
            `DATABASE = ${envOr('NZ_DATABASE', details.database)}`,
            `USER     = ${envOr('NZ_USER', details.user)}`,
            'PASSWORD = os.environ.get("NZ_PASSWORD") or getpass(f"Netezza password for {USER}@{HOST}: ")',
            '',
            '# The password is prompted for (or read from NZ_PASSWORD); it is never',
            '# written into this notebook.',
            'conn = nzpy.connect(host=HOST, port=PORT, database=DATABASE, user=USER, password=PASSWORD)',
        ].join('\n'),
    };
}

function buildFileCell(details: ConnectionDetails): JupyterConnectionCell {
    const kind = details.dbType ?? 'sqlite';
    const module = kind === 'duckdb' ? 'duckdb' : 'sqlite3';
    const connect = kind === 'duckdb' ? 'duckdb.connect' : 'sqlite3.connect';
    return {
        installHint: kind === 'duckdb' ? 'python -m pip install duckdb pandas' : 'python -m pip install pandas',
        code: [
            'import os',
            '',
            `import ${module}`,
            '',
            `DATABASE = ${envOr('NZ_DATABASE', filePath(details))}  # connection "${details.name ?? kind}"`,
            `conn = ${connect}(DATABASE)`,
        ].join('\n'),
    };
}

const SQLALCHEMY_DIALECTS: Readonly<Record<string, { driver: string; pip: string }>> = {
    oracle: { driver: 'oracle+oracledb', pip: 'python -m pip install oracledb sqlalchemy pandas' },
    postgresql: { driver: 'postgresql+psycopg2', pip: 'python -m pip install psycopg2-binary sqlalchemy pandas' },
    vertica: { driver: 'vertica+vertica_python', pip: 'python -m pip install vertica-python sqlalchemy pandas' },
    snowflake: { driver: 'snowflake', pip: 'python -m pip install snowflake-connector-python sqlalchemy pandas' },
    db2: { driver: 'db2+ibm_db', pip: 'python -m pip install ibm-db sqlalchemy pandas' },
    mssql: { driver: 'mssql+pyodbc', pip: 'python -m pip install pyodbc sqlalchemy pandas' },
    mysql: { driver: 'mysql+pymysql', pip: 'python -m pip install pymysql sqlalchemy pandas' },
    clickhouse: { driver: 'clickhouse', pip: 'python -m pip install clickhouse-connect sqlalchemy pandas' },
};

function buildSqlAlchemyCell(kind: string, details: ConnectionDetails): JupyterConnectionCell {
    const spec = SQLALCHEMY_DIALECTS[kind];
    const port = details.port ?? DEFAULT_PORTS[kind] ?? 0;
    const lines = [
        'import os',
        'from getpass import getpass',
        '',
        'from sqlalchemy import URL, create_engine',
        '',
        '# Adjust user/password/driver for your environment; the password is',
        '# prompted for and never written into this notebook.',
        `HOST     = ${envOr('NZ_HOST', details.host)}  # connection "${details.name ?? kind}"`,
        `PORT     = ${envOrInt('NZ_PORT', port)}`,
        `DATABASE = ${envOr('NZ_DATABASE', details.database)}`,
        `USER     = ${envOr('NZ_USER', details.user)}`,
        'PASSWORD = os.environ.get("NZ_PASSWORD") or getpass(f"Password for {USER}@{HOST}: ")',
        '',
        '# URL.create percent-encodes the password itself, so passwords with',
        '# @ : / # ? % characters still parse correctly.',
        `engine = create_engine(URL.create(${pyString(spec.driver)}, username=USER, password=PASSWORD, host=HOST, port=PORT, database=DATABASE))`,
        '',
        '# pandas can query most DB-API connections directly; SQLAlchemy covers',
        '# the dialects without a first-class Python driver here.',
        'conn = engine.connect()',
    ];
    return { installHint: spec.pip, code: lines.join('\n') };
}

/**
 * Connection cell for the result's database. Netezza (the primary dialect)
 * uses the maintained `nzpy_extended.sync` driver; file dialects connect
 * without a password; the SQLAlchemy dialects get a template the user edits.
 */
export function buildPythonConnectionCell(
    kind: DatabaseKind | undefined,
    details: Pick<ConnectionDetails, 'host' | 'port' | 'database' | 'user' | 'name' | 'dbType'>,
): JupyterConnectionCell {
    const resolved = kind ?? details.dbType ?? 'netezza';
    if (resolved === 'netezza') return buildNetezzaCell(details);
    if (isFileDialect(resolved)) {
        return buildFileCell({ ...details, dbType: resolved as DatabaseKind });
    }
    if (resolved === 'access') {
        return {
            code: [
                '# Microsoft Access has no maintained Python driver in this template.',
                '# Export the result from JustyBase (CSV/Excel) and load it here:',
                '#',
                '#     import pandas as pd',
                '#     df = pd.read_csv("result.csv")',
                'raise RuntimeError("TODO: point this notebook at an exported file")',
            ].join('\n'),
            needsUserCell: true,
        };
    }
    const spec = SQLALCHEMY_DIALECTS[resolved];
    if (spec) return buildSqlAlchemyCell(resolved, details);
    return {
        code: [
            `# No Python connection template for database kind "${resolved}" yet.`,
            '# Connect your driver of choice and assign it to `conn`, then run the SQL cell below.',
            'raise RuntimeError("TODO: assign your DB-API connection to `conn`")',
        ].join('\n'),
        needsUserCell: true,
    };
}

/** True when the connection cell can be executed as generated (no TODO stub). */
export function isRunnableConnectionCell(cell: JupyterConnectionCell): boolean {
    return cell.needsUserCell !== true;
}
