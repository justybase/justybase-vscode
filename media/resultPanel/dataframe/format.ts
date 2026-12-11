// pandas-style representations. Everything is pre-formatted into lines or
// table cells so the panel stays a dumb renderer and the formats are testable
// without a DOM.

import { dataFrameDistinctNote, dataFrameScopeNote } from './compute.js';
import type { DataFrameColumnProfile, DataFrameProfile } from './compute.js';
import type { DataFrameDtype, DataFrameOutput, DataFrameSource, DataFrameTableOutput, DataFrameTextOutput } from './types.js';
import { tableOutput, textOutput } from './types.js';

const NAN = 'NaN';
const INDEX_PREVIEW = 20;
const CELL_PREVIEW = 120;

function quote(value: string): string {
    return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

function fixed(value: number | undefined): string {
    return value === undefined || !Number.isFinite(value) ? NAN : value.toFixed(6);
}

function integer(value: number | undefined): string {
    return value === undefined || !Number.isFinite(value) ? NAN : String(value);
}

function truncate(text: string): string {
    return text.length > CELL_PREVIEW ? `${text.slice(0, CELL_PREVIEW)}…` : text;
}

/** Cell text matching pandas: NULL prints as NaN, text keeps its value. */
export function formatCell(value: unknown): string {
    if (value === null || value === undefined) return NAN;
    if (typeof value === 'boolean') return value ? 'True' : 'False';
    if (typeof value === 'number') return Number.isFinite(value) ? String(value) : NAN;
    if (typeof value === 'bigint') return value.toString();
    if (value instanceof Date) return value.toISOString().replace('T', ' ').replace('Z', '');
    if (typeof value === 'object') {
        try {
            return truncate(JSON.stringify(value) ?? String(value));
        } catch {
            return String(value);
        }
    }
    return truncate(String(value));
}

export function formatShape(rows: number, columns: number): DataFrameTextOutput {
    return textOutput([`(${rows}, ${columns})`]);
}

export function formatSize(rows: number, columns: number): DataFrameTextOutput {
    return textOutput([String(rows * columns)]);
}

export function formatEmpty(rows: number): DataFrameTextOutput {
    return textOutput([rows === 0 ? 'True' : 'False']);
}

export function formatColumns(columns: readonly { readonly name: string }[]): DataFrameTextOutput {
    if (columns.length === 0) return textOutput(["Index([], dtype='object')"]);
    const names = columns.map(column => quote(column.name));
    const single = `Index([${names.join(', ')}], dtype='object')`;
    if (single.length <= 88) return textOutput([single]);

    // pandas wraps the list and keeps the dtype on its own line.
    const chunks: string[] = [];
    let current = '';
    for (const name of names) {
        const candidate = current === '' ? name : `${current}, ${name}`;
        if (current !== '' && candidate.length > 62) {
            chunks.push(current);
            current = name;
        } else {
            current = candidate;
        }
    }
    if (current !== '') chunks.push(current);

    const lines = chunks.map((chunk, index) => {
        const head = index === 0 ? 'Index([' : '       ';
        const tail = index === chunks.length - 1 ? ']' : ',';
        return `${head}${chunk}${tail}`;
    });
    lines.push("      dtype='object')");
    return textOutput(lines);
}

export function formatDtypes(columns: readonly { readonly name: string }[], dtypes: readonly DataFrameDtype[]): DataFrameTextOutput {
    if (columns.length === 0) return textOutput(['Series([], dtype: object)']);
    const width = Math.max(...columns.map(column => column.name.length));
    const lines = columns.map((column, index) => `${column.name.padEnd(width)}  ${dtypes[index]}`);
    lines.push('dtype: object');
    return textOutput(lines);
}

function contiguousIndices(source: DataFrameSource): boolean {
    return source.rowIndices.every((label, index) => label === index);
}

function indexDescription(source: DataFrameSource): string {
    const labels = source.rowIndices;
    if (labels.length === 0) return 'RangeIndex: 0 entries';
    if (contiguousIndices(source)) return `RangeIndex: ${labels.length} entries, 0 to ${labels.length - 1}`;
    return `Int64Index: ${labels.length} entries, ${labels[0]} to ${labels[labels.length - 1]}`;
}

export function formatIndex(source: DataFrameSource): DataFrameTextOutput {
    const labels = source.rowIndices;
    if (labels.length === 0) return textOutput(['RangeIndex(start=0, stop=0, step=1)']);
    if (contiguousIndices(source)) return textOutput([`RangeIndex(start=0, stop=${labels.length}, step=1)`]);
    const shown = labels.slice(0, INDEX_PREVIEW).map(String);
    const truncated = labels.length > INDEX_PREVIEW;
    const list = `[${shown.join(', ')}${truncated ? ', ...' : ''}]`;
    const length = truncated ? `, length=${labels.length}` : '';
    return textOutput([`Int64Index(${list}, dtype='int64'${length})`]);
}

function dtypeSummary(columns: readonly DataFrameColumnProfile[]): string {
    const counts = new Map<string, number>();
    for (const column of columns) counts.set(column.dtype, (counts.get(column.dtype) ?? 0) + 1);
    return [...counts.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([dtype, count]) => `${dtype}(${count})`)
        .join(', ');
}

function humanBytes(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0.0 bytes';
    if (bytes < 1024) return `${bytes}.0 bytes`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

export function formatInfo(profile: DataFrameProfile, source: DataFrameSource): DataFrameTextOutput {
    const columns = profile.columns;
    const lines = [
        "<class 'pandas.core.frame.DataFrame'>",
        indexDescription(source),
        `Data columns (total ${columns.length} column${columns.length === 1 ? '' : 's'}):`,
    ];
    if (columns.length > 0) {
        const indexWidth = Math.max(1, String(columns.length - 1).length);
        const nameWidth = Math.max(6, ...columns.map(column => column.name.length));
        const countWidth = Math.max(14, ...columns.map(column => `${column.count} non-null`.length));
        lines.push(` ${'#'.padStart(indexWidth)}   ${'Column'.padEnd(nameWidth)}  ${'Non-Null Count'.padEnd(countWidth)}  Dtype`);
        lines.push(`${'-'.repeat(indexWidth + 2)}  ${'-'.repeat(nameWidth)}  ${'-'.repeat(countWidth)}  -----`);
        for (const column of columns) {
            lines.push(` ${String(column.index).padStart(indexWidth)}   ${column.name.padEnd(nameWidth)}  ${`${column.count} non-null`.padEnd(countWidth)}  ${column.dtype}`);
        }
        lines.push(`dtypes: ${dtypeSummary(columns)}`);
    }
    const totalBytes = source.rows.length * 8 + columns.reduce((total, column) => total + column.memoryBytes, 0);
    lines.push(`memory usage: ${humanBytes(totalBytes)} (estimated)`);
    return textOutput(lines, dataFrameScopeNote(profile));
}

function distinctLabel(column: DataFrameColumnProfile): string {
    const value = column.distinctCount;
    if (value === undefined) return NAN;
    return column.distinctTruncated ? `≥${value.toLocaleString('en-US')}` : value.toLocaleString('en-US');
}

export function formatDescribe(profile: DataFrameProfile, includeAll: boolean): DataFrameTableOutput {
    const numericColumns = profile.columns.filter(column => column.numeric !== undefined);
    // pandas falls back to the object summary when the frame has no numeric column.
    const wantsText = includeAll || numericColumns.length === 0;
    const selected = profile.columns.filter(column => column.numeric !== undefined || wantsText);
    if (selected.length === 0) {
        return tableOutput([''], [], 'right', 'The result has no columns to describe.');
    }
    const hasNumeric = selected.some(column => column.numeric !== undefined);
    const hasText = selected.some(column => column.numeric === undefined);

    const rows: { label: string; cells: string[] }[] = [];
    const push = (label: string, cell: (column: DataFrameColumnProfile) => string): void => {
        rows.push({ label, cells: selected.map(cell) });
    };
    push('count', column => (column.numeric ? fixed(column.numeric.count) : integer(column.count)));
    if (hasText) {
        push('unique', column => (column.numeric ? NAN : distinctLabel(column)));
        push('top', column => (column.numeric ? NAN : column.top?.value === undefined ? NAN : truncate(column.top.value)));
        push('freq', column => (column.numeric ? NAN : integer(column.top?.count)));
    }
    if (hasNumeric) {
        const numeric = (column: DataFrameColumnProfile, pick: (summary: NonNullable<DataFrameColumnProfile['numeric']>) => number | undefined): string =>
            column.numeric === undefined ? NAN : fixed(pick(column.numeric));
        push('mean', column => numeric(column, summary => summary.mean));
        push('std', column => numeric(column, summary => summary.std));
        push('min', column => numeric(column, summary => summary.min));
        push('25%', column => numeric(column, summary => summary.q25));
        push('50%', column => numeric(column, summary => summary.q50));
        push('75%', column => numeric(column, summary => summary.q75));
        push('max', column => numeric(column, summary => summary.max));
    }

    const note = includeAll
        ? dataFrameDistinctNote(profile)
        : dataFrameScopeNote(profile);
    return tableOutput(['', ...selected.map(column => column.name)], rows, 'right', note);
}

function seriesLines(entries: readonly (readonly [string, string])[], dtype: string): string[] {
    if (entries.length === 0) return [`Series([], dtype: ${dtype})`];
    const keyWidth = Math.max(...entries.map(([key]) => key.length));
    const valueWidth = Math.max(...entries.map(([, value]) => value.length));
    return [
        ...entries.map(([key, value]) => `${key.padEnd(keyWidth)}  ${value.padStart(valueWidth)}`),
        `dtype: ${dtype}`,
    ];
}

export function formatNullCounts(profile: DataFrameProfile): DataFrameTextOutput {
    const entries = profile.columns.map(column => [column.name, String(column.nullCount)] as const);
    return textOutput(seriesLines(entries, 'int64'), dataFrameScopeNote(profile));
}

export function formatNunique(profile: DataFrameProfile): DataFrameTextOutput {
    const entries = profile.columns.map(column => [column.name, distinctLabel(column)] as const);
    return textOutput(seriesLines(entries, 'int64'), dataFrameDistinctNote(profile));
}

export function formatMemoryUsage(profile: DataFrameProfile, source: DataFrameSource): DataFrameTextOutput {
    const entries: (readonly [string, string])[] = [
        ['Index', String(source.rows.length * 8)],
        ...profile.columns.map(column => [column.name, String(column.memoryBytes)] as const),
    ];
    return textOutput(seriesLines(entries, 'int64'), dataFrameScopeNote(profile));
}

export function formatPreview(source: DataFrameSource, mode: 'head' | 'tail', count: number): DataFrameTableOutput {
    if (source.columns.length === 0) {
        return tableOutput([''], [], 'left', 'The result has no columns.');
    }
    const start = mode === 'head' ? 0 : Math.max(0, source.rows.length - count);
    const end = mode === 'head' ? Math.min(source.rows.length, count) : source.rows.length;
    const rows = source.rows.slice(start, end).map((row, offset) => ({
        label: String(source.rowIndices[start + offset] ?? start + offset),
        cells: source.columns.map((_, column) => formatCell(row[column])),
    }));
    const note = rows.length === 0
        ? 'The result has no rows.'
        : source.rows.length < count
            ? `Only ${source.rows.length} row${source.rows.length === 1 ? '' : 's'} available.`
            : undefined;
    return tableOutput(['', ...source.columns.map(column => column.name)], rows, 'left', note);
}

/** Plain text copy for a representation, used by the panel's Copy button. */
export function formatOutputText(output: DataFrameOutput): string {
    if (output.kind === 'text') return output.lines.join('\n');
    const header = output.columns.join('\t');
    const body = output.rows.map(row => [row.label, ...row.cells].join('\t'));
    return [header, ...body].join('\n');
}
