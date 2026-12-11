// Generates a Jupyter notebook (.ipynb, nbformat 4.5) that re-runs the SQL
// behind a Result Panel result set into a pandas DataFrame called `df`, then
// shows the usual shape/head/info/describe exploration. Pure: callers pass
// the SQL and the owning connection; no vscode, no credentials beyond
// host/port/database/user (the password is prompted for in the notebook).

import { randomUUID } from 'node:crypto';
import type { DatabaseKind } from '@justybase/contracts';
import type { ConnectionDetails } from '../types';
import { buildPythonConnectionCell, isRunnableConnectionCell } from './jupyterNotebookConnection';

export interface JupyterNotebookInput {
    /** SQL that produced the result (the exact select, trailing LIMIT included). */
    readonly sql: string;
    /** SQL used to refresh the result when it differs (e.g. LIMIT stripped). */
    readonly refreshSql?: string;
    readonly connection: Pick<ConnectionDetails, 'host' | 'port' | 'database' | 'user' | 'name' | 'dbType'>;
    readonly dialect?: DatabaseKind;
    /** Human title for the first markdown cell. */
    readonly title?: string;
    /** Source document (SQL file) the result came from. */
    readonly sourceName?: string;
    /** Total rows the grid reported for the result, when known. */
    readonly rowCount?: number;
    readonly generatedAt?: Date;
    /** Deterministic ids for tests; defaults to random UUIDs. */
    readonly idFactory?: () => string;
}

type Cell = Record<string, unknown>;

function cellId(factory: () => string): string {
    return factory();
}

function toSource(text: string): string[] {
    return text.split('\n').map((line, index, lines) => (index < lines.length - 1 ? `${line}\n` : line));
}

function markdownCell(idFactory: () => string, source: string): Cell {
    return { cell_type: 'markdown', id: cellId(idFactory), metadata: {}, source: toSource(source) };
}

function codeCell(idFactory: () => string, source: string, runnable = true): Cell {
    const cell: Cell = {
        cell_type: 'code',
        id: cellId(idFactory),
        metadata: {},
        execution_count: null,
        outputs: [],
        source: toSource(source),
    };
    if (!runnable) cell.metadata = { tags: ['raises-exception'] };
    return cell;
}

/**
 * Python triple-quoted literal; escapes the terminator if the SQL contains one
 * and always ends the body with a newline, so a trailing `"` (e.g. a quoted
 * identifier as the last token) can never merge with the closing delimiter
 * (`"""SELECT "COL""""` would be an unterminated string).
 */
export function pythonTripleQuoted(value: string): string {
    const safe = value
        .replace(/\\/g, '\\\\')
        .replace(/"""/g, '\\"""');
    const body = safe.endsWith('\n') ? safe : `${safe}\n`;
    return `"""${body}"""`;
}

function buildTitleCell(input: JupyterNotebookInput, installHint: string | undefined): string {
    const lines: string[] = [];
    lines.push(`# ${input.title ?? 'Result from JustyBase'}`);
    lines.push('');
    if (input.sourceName) lines.push(`Source: \`${input.sourceName}\``);
    const when = (input.generatedAt ?? new Date()).toISOString();
    lines.push(`Generated: ${when}`);
    const connection = input.connection;
    lines.push(`Connection: \`${connection.user}@${connection.host}:${connection.port ?? ''}/${connection.database}\``);
    if (input.rowCount !== undefined) {
        lines.push(`Result rows: ${input.rowCount.toLocaleString('en-US')}`);
    }
    lines.push('');
    lines.push('This notebook re-runs the SQL below and loads the outcome into a pandas');
    lines.push('DataFrame named `df`. The data may be newer than what the grid showed,');
    lines.push('because the query is executed again when you run the cells.');
    if (input.refreshSql && input.refreshSql.trim() !== input.sql.trim()) {
        lines.push('');
        lines.push('> The grid shows a bounded view of this query. `SQL` below is the exact');
        lines.push('> statement that produced the result; `REFRESH_SQL` is the form JustyBase');
        lines.push('> uses to re-run it.');
    }
    if (installHint) {
        lines.push('');
        lines.push('```bash');
        lines.push(installHint);
        lines.push('```');
    }
    lines.push('');
    lines.push('The password is never written into this notebook — it is read from the');
    lines.push('`NZ_PASSWORD` environment variable or prompted for with `getpass`.');
    return lines.join('\n');
}

function buildExploreCells(): string[] {
    return [
        'df.shape',
        'df.head()',
        'df.info()',
        'df.describe()',
    ];
}

/**
 * Builds the complete .ipynb document as JSON text.
 *
 * Cells: title (markdown) -> connection (code) -> SQL + `df` (code) ->
 * df.shape / df.head() / df.info() / df.describe() (code) -> closing note.
 */
export function buildJupyterNotebook(input: JupyterNotebookInput): string {
    const idFactory = input.idFactory ?? (() => randomUUID());
    const connection = buildPythonConnectionCell(input.dialect, input.connection);
    const runnable = isRunnableConnectionCell(connection);
    const sql = input.sql.trim();

    const cells: Cell[] = [];
    cells.push(markdownCell(idFactory, buildTitleCell(input, connection.installHint)));
    cells.push(codeCell(idFactory, connection.code, runnable));

    const readLines: string[] = ['import pandas as pd', ''];
    readLines.push(`SQL = ${pythonTripleQuoted(sql)}`);
    if (input.refreshSql && input.refreshSql.trim() !== sql) {
        readLines.push(`REFRESH_SQL = ${pythonTripleQuoted(input.refreshSql.trim())}`);
        readLines.push('');
        readLines.push('# The statement that produced the result above is `SQL`.');
        readLines.push('# JustyBase re-runs REFRESH_SQL when refreshing the grid; switch to it');
        readLines.push('# if you want the unbounded form of the query.');
    }
    readLines.push('');
    readLines.push('df = pd.read_sql_query(SQL, conn)');
    readLines.push('');
    readLines.push('df');
    cells.push(codeCell(idFactory, readLines.join('\n'), runnable));

    for (const source of buildExploreCells()) {
        cells.push(codeCell(idFactory, source, runnable));
    }

    cells.push(markdownCell(idFactory, [
        '## Next steps',
        '',
        '- Filter here, not in SQL: `df[df.AMOUNT > 0]`.',
        '- Close the connection when you are done: `conn.close()`.',
        '- The grid-level filters from JustyBase are *not* applied to `df` — the',
        '  statement above is the full result the query returns.',
    ].join('\n')));

    const notebook: Record<string, unknown> = {
        cells,
        metadata: {
            kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' },
            language_info: { name: 'python' },
            justybase: {
                source: 'justybase',
                generatedAt: (input.generatedAt ?? new Date()).toISOString(),
                ...(input.sourceName === undefined ? {} : { sourceFile: input.sourceName }),
                ...(input.rowCount === undefined ? {} : { rowCount: input.rowCount }),
            },
        },
        nbformat: 4,
        nbformat_minor: 5,
    };
    return `${JSON.stringify(notebook, null, 2)}\n`;
}
