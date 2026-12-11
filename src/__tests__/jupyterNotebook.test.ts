import { buildJupyterNotebook, pythonTripleQuoted } from '../export/jupyterNotebook';
import { buildPythonConnectionCell } from '../export/jupyterNotebookConnection';

interface NbCell {
    cell_type: string;
    id?: string;
    source: string[];
    metadata?: Record<string, unknown>;
}

interface Notebook {
    nbformat: number;
    nbformat_minor: number;
    cells: NbCell[];
    metadata: Record<string, unknown>;
}

function parse(json: string): Notebook {
    return JSON.parse(json) as Notebook;
}

function cellText(cell: NbCell): string {
    return cell.source.join('');
}

const NETEZZA = {
    host: 'nz.example.local',
    port: 5480,
    database: 'DEV',
    user: 'ADMIN',
    name: 'DEV',
    dbType: 'netezza' as const,
};

describe('Jupyter notebook generation', () => {
    it('builds a valid nbformat 4.5 document with unique cell ids', () => {
        let n = 0;
        const notebook = parse(buildJupyterNotebook({
            sql: 'SELECT ID, AMOUNT FROM SALES.ORDERS',
            connection: NETEZZA,
            dialect: 'netezza',
            sourceName: 'file:///query.sql',
            rowCount: 42,
            generatedAt: new Date('2026-12-11T10:00:00Z'),
            idFactory: () => `cell-${++n}`,
        }));

        expect(notebook.nbformat).toBe(4);
        expect(notebook.nbformat_minor).toBe(5);
        expect(notebook.metadata.kernelspec).toMatchObject({ language: 'python' });
        const ids = notebook.cells.map(cell => cell.id);
        expect(new Set(ids).size).toBe(ids.length);
        expect(notebook.cells.map(cell => cell.cell_type)).toEqual([
            'markdown', 'code', 'code', 'code', 'code', 'code', 'code', 'markdown',
        ]);
    });

    it('defines df from the exact SQL and then explores it', () => {
        const notebook = parse(buildJupyterNotebook({
            sql: 'SELECT ID, AMOUNT FROM SALES.ORDERS  LIMIT 100',
            connection: NETEZZA,
            dialect: 'netezza',
        }));
        const texts = notebook.cells.map(cellText);

        expect(texts[2]).toContain('df = pd.read_sql_query(SQL, conn)');
        expect(texts[2]).toContain('SELECT ID, AMOUNT FROM SALES.ORDERS');
        expect(texts[3]).toBe('df.shape');
        expect(texts[4]).toBe('df.head()');
        expect(texts[5]).toBe('df.info()');
        expect(texts[6]).toBe('df.describe()');
        expect(texts[0]).toContain('pip install -U "nzpy-extended>=0.9" pandas');
    });

    it('connects with nzpy_extended.sync and never writes a password', () => {
        const connection = { ...NETEZZA, password: 's3cret' };
        const notebook = parse(buildJupyterNotebook({
            sql: 'SELECT 1',
            connection,
            dialect: 'netezza',
        }));
        const json = JSON.stringify(notebook);

        expect(json).not.toContain('s3cret');
        expect(json).not.toContain('password=pass');
        expect(json).toContain('import nzpy_extended.sync as nzpy');
        expect(json).toContain('NZ_PASSWORD');
        expect(json).toContain('getpass');
        expect(json).toContain('nzpy.connect(host=HOST, port=PORT, database=DATABASE, user=USER, password=PASSWORD)');
        expect(json).toContain('NZ_HOST');
        expect(json).toContain('nz.example.local');
    });

    it('keeps a distinct refresh SQL form without replacing the executed SQL', () => {
        const notebook = parse(buildJupyterNotebook({
            sql: 'SELECT * FROM T LIMIT 10',
            refreshSql: 'SELECT * FROM T',
            connection: NETEZZA,
            dialect: 'netezza',
        }));
        const read = cellText(notebook.cells[2]);

        expect(read).toContain('SQL = """SELECT * FROM T LIMIT 10\n"""');
        expect(read).toContain('REFRESH_SQL = """SELECT * FROM T\n"""');
        expect(read).toContain('df = pd.read_sql_query(SQL, conn)');
    });

    it('escapes triple quotes and backslashes in SQL literals', () => {
        expect(pythonTripleQuoted('SELECT "a"""b"')).toContain('\\"""');
        const notebook = parse(buildJupyterNotebook({
            sql: "SELECT 'x\\y', \"\"\" FROM T",
            connection: NETEZZA,
            dialect: 'netezza',
        }));
        const read = cellText(notebook.cells[2]);
        expect(read).toContain('\\\\');
    });

    it('separates a trailing double quote from the closing delimiter', () => {
        // `"""SELECT "COL""""` would be an unterminated string in Python; the
        // body must end with a newline before the closing triple quote.
        expect(pythonTripleQuoted('SELECT "COL"')).toBe('"""SELECT "COL"\n"""');
        expect(pythonTripleQuoted('SELECT "A""')).toBe('"""SELECT "A""\n"""');

        const notebook = parse(buildJupyterNotebook({
            sql: 'SELECT * FROM T ORDER BY "AMOUNT"',
            connection: NETEZZA,
            dialect: 'netezza',
        }));
        expect(cellText(notebook.cells[2])).toContain('ORDER BY "AMOUNT"\n"""');
    });

    it('uses file connections without a password prompt for SQLite and DuckDB', () => {
        const sqlite = buildPythonConnectionCell('sqlite', { ...NETEZZA, dbType: 'sqlite', database: '/tmp/app.db' });
        expect(sqlite.code).toContain('import sqlite3');
        expect(sqlite.code).toContain('sqlite3.connect');
        expect(sqlite.code).not.toContain('getpass');

        const duckdb = buildPythonConnectionCell('duckdb', { ...NETEZZA, dbType: 'duckdb', database: '/tmp/app.duckdb' });
        expect(duckdb.code).toContain('import duckdb');
        expect(duckdb.installHint).toContain('duckdb');
    });

    it('marks unsupported dialects as needing a user-written cell', () => {
        const access = buildPythonConnectionCell('access', { ...NETEZZA, dbType: 'access' });
        expect(access.needsUserCell).toBe(true);
        expect(access.code).toContain('pd.read_csv');

        const notebook = parse(buildJupyterNotebook({
            sql: 'SELECT 1',
            connection: NETEZZA,
            dialect: 'access',
        }));
        expect(notebook.cells[1].metadata).toMatchObject({ tags: ['raises-exception'] });
    });

    it('templates the SQLAlchemy dialects', () => {
        const oracle = buildPythonConnectionCell('oracle', { ...NETEZZA, dbType: 'oracle' });
        expect(oracle.code).toContain('oracle+oracledb');
        expect(oracle.code).toContain('create_engine');
        expect(oracle.code).not.toContain('s3cret');
        // URL built from the env-backed variables, never by interpolating the
        // password (or raw host/database) into a URL string.
        expect(oracle.code).toContain('URL.create("oracle+oracledb", username=USER, password=PASSWORD, host=HOST, port=PORT, database=DATABASE)');
        expect(oracle.code).not.toContain('://{USER}');
        expect(oracle.code).not.toContain('nz.example.local:');
    });
});
