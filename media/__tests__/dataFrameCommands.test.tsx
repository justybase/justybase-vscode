import { DATAFRAME_PALETTE, filterDataFramePalette } from '../resultPanel/dataframe/catalog.js';
import { dataFrameDistinctNote, dataFrameScopeNote, scanDataFrame } from '../resultPanel/dataframe/compute.js';
import { dtypeFromDeclaredType, inferDtype } from '../resultPanel/dataframe/dtypes.js';
import { formatNunique } from '../resultPanel/dataframe/format.js';
import { isDataFrameCompletion, parseDataFrameCommand } from '../resultPanel/dataframe/parseCommand.js';
import { runDataFrameCommand } from '../resultPanel/dataframe/run.js';
import type { DataFrameOutput, DataFrameSource, DataFrameTableOutput, DataFrameTextOutput } from '../resultPanel/dataframe/types.js';

function sourceOf(
    columns: DataFrameSource['columns'],
    rows: readonly (readonly unknown[])[],
    overrides: Partial<DataFrameSource> = {},
): DataFrameSource {
    return {
        columns,
        rows,
        rowIndices: rows.map((_, index) => index),
        loadedRows: rows.length,
        totalRows: rows.length,
        diskBacked: false,
        ...overrides,
    };
}

function run(text: string, source: DataFrameSource): DataFrameOutput {
    const parsed = parseDataFrameCommand(text);
    if (parsed.kind !== 'run') throw new Error(`Expected a runnable command: ${parsed.message}`);
    return runDataFrameCommand(source, parsed);
}

function lines(output: DataFrameOutput): readonly string[] {
    return output.kind === 'text'
        ? output.lines
        : output.rows.map(row => [row.label, ...row.cells].join(' | '));
}

function table(output: DataFrameOutput): DataFrameTableOutput {
    if (output.kind !== 'table') throw new Error('Expected a table output');
    return output;
}

function text(output: DataFrameOutput): DataFrameTextOutput {
    if (output.kind !== 'text') throw new Error('Expected a text output');
    return output;
}

const PEOPLE = sourceOf(
    [{ name: 'ID', type: 'INTEGER' }, { name: 'NAME', type: 'VARCHAR' }],
    [[1, 'Ann'], [2, 'Bob'], [3, null]],
);

describe('DataFrame command parsing', () => {
    it('keeps properties and methods apart', () => {
        const shape = parseDataFrameCommand('df.shape');
        expect(shape).toMatchObject({ kind: 'run', id: 'shape' });

        const head = parseDataFrameCommand('df.head()');
        expect(head).toMatchObject({ kind: 'run', id: 'head', count: 5 });

        expect(parseDataFrameCommand('df.head(10)')).toMatchObject({ id: 'head', count: 10 });
        expect(parseDataFrameCommand('df.head(n=3)')).toMatchObject({ id: 'head', count: 3 });
        expect(parseDataFrameCommand("df.describe(include='all')")).toMatchObject({ id: 'describe', includeAll: true });
        expect(parseDataFrameCommand('df.isna().sum()')).toMatchObject({ id: 'isnaSum' });
        expect(parseDataFrameCommand('df.memory_usage()')).toMatchObject({ id: 'memoryUsage' });
        expect(parseDataFrameCommand('df.shape;')).toMatchObject({ id: 'shape' });
    });

    it('explains the method/property mistake instead of a generic syntax error', () => {
        expect(parseDataFrameCommand('df.head')).toMatchObject({
            kind: 'error',
            reason: 'missing-call',
            message: 'df.head is a method — call it with parentheses.',
        });
        expect(parseDataFrameCommand('df.shape()')).toMatchObject({
            kind: 'error',
            reason: 'unexpected-call',
            message: "TypeError: 'tuple' object is not callable",
        });
        const error = parseDataFrameCommand('df.columns()');
        expect(error).toMatchObject({ kind: 'error', reason: 'unexpected-call' });
        if (error.kind === 'error') expect(error.hint).toContain('remove the parentheses');
    });

    it('reports unknown attributes with a suggestion', () => {
        const error = parseDataFrameCommand('df.shaper');
        expect(error).toMatchObject({ kind: 'error', reason: 'unknown' });
        if (error.kind === 'error') {
            expect(error.message).toBe("AttributeError: 'DataFrame' object has no attribute 'shaper'");
            expect(error.hint).toBe('Type df. to list every command.');
        }
    });

    it('rejects unsupported arguments', () => {
        expect(parseDataFrameCommand('df.head(1000)')).toMatchObject({ kind: 'error', reason: 'bad-arguments' });
        expect(parseDataFrameCommand('df.head(first)')).toMatchObject({ kind: 'error', reason: 'bad-arguments' });
        expect(parseDataFrameCommand("df.describe(include='number')")).toMatchObject({ kind: 'error', reason: 'bad-arguments' });
        expect(parseDataFrameCommand('df.info(verbose=True)')).toMatchObject({ kind: 'error', reason: 'bad-arguments' });
        expect(parseDataFrameCommand('df')).toMatchObject({ kind: 'error', reason: 'bad-syntax' });
        expect(parseDataFrameCommand('select 1')).toMatchObject({ kind: 'error', reason: 'bad-syntax' });
    });

    it('accepts a highlighted completion only for a typed prefix', () => {
        const prefix = parseDataFrameCommand('df.sha');
        expect(prefix.kind).toBe('error');
        if (prefix.kind === 'error') {
            expect(isDataFrameCompletion(prefix, 'df.shape')).toBe(true);
            expect(isDataFrameCompletion(prefix, 'df.head()')).toBe(false);
        }
        const missingCall = parseDataFrameCommand('df.head');
        if (missingCall.kind === 'error') {
            // A missing call must show the teaching message, not silently run.
            expect(isDataFrameCompletion(missingCall, 'df.head()')).toBe(false);
        }
    });

    it('groups the palette into properties and methods', () => {
        const properties = DATAFRAME_PALETTE.filter(entry => entry.group === 'property').map(entry => entry.label);
        const methods = DATAFRAME_PALETTE.filter(entry => entry.group === 'method').map(entry => entry.label);
        expect(properties).toEqual(['df.shape', 'df.columns', 'df.dtypes', 'df.size', 'df.empty', 'df.index']);
        expect(methods).toContain('df.head(n=5)');
        expect(methods).toContain('df.info()');
        expect(methods).toContain("df.describe(include='all')");
        expect(filterDataFramePalette('df.de').map(entry => entry.key)).toEqual(['describe', 'describe-all']);
        expect(filterDataFramePalette('').length).toBe(DATAFRAME_PALETTE.length);
    });
});

describe('DataFrame dtypes', () => {
    it('maps declared SQL types onto pandas dtypes', () => {
        expect(dtypeFromDeclaredType('INTEGER')).toBe('int64');
        expect(dtypeFromDeclaredType('BIGINT')).toBe('int64');
        expect(dtypeFromDeclaredType('NUMERIC(18,0)')).toBe('int64');
        expect(dtypeFromDeclaredType('NUMERIC(18,2)')).toBe('float64');
        expect(dtypeFromDeclaredType('VARCHAR(20)')).toBe('object');
        expect(dtypeFromDeclaredType('DATE')).toBe('datetime64[ns]');
        expect(dtypeFromDeclaredType('TIMESTAMP')).toBe('datetime64[ns]');
        expect(dtypeFromDeclaredType('TIME')).toBe('object');
        expect(dtypeFromDeclaredType('BOOLEAN')).toBe('bool');
        expect(dtypeFromDeclaredType(undefined)).toBeUndefined();
        expect(dtypeFromDeclaredType('SOMETHING_ELSE')).toBeUndefined();
    });

    it('falls back to the values when the type is unknown', () => {
        expect(inferDtype([1, 2, 3])).toBe('int64');
        expect(inferDtype(['1', '2'])).toBe('int64');
        expect(inferDtype([1, 2.5])).toBe('float64');
        expect(inferDtype(['2024-01-01', '2024-02-03'])).toBe('datetime64[ns]');
        expect(inferDtype([true, false])).toBe('bool');
        expect(inferDtype(['a', 1])).toBe('object');
        expect(inferDtype([])).toBe('object');
    });
});

describe('DataFrame representations', () => {
    it('prints shape, size and empty like pandas', () => {
        expect(lines(run('df.shape', PEOPLE))).toEqual(['(3, 2)']);
        expect(lines(run('df.size', PEOPLE))).toEqual(['6']);
        expect(lines(run('df.empty', PEOPLE))).toEqual(['False']);
        expect(lines(run('df.empty', sourceOf([{ name: 'ID' }], [])))).toEqual(['True']);
    });

    it('prints the column index and the dtype series', () => {
        expect(lines(run('df.columns', PEOPLE))).toEqual(["Index(['ID', 'NAME'], dtype='object')"]);
        const dtypes = lines(run('df.dtypes', PEOPLE));
        expect(dtypes[0]).toMatch(/^ID\s+int64$/);
        expect(dtypes[1]).toMatch(/^NAME\s+object$/);
        expect(dtypes[2]).toBe('dtype: object');
    });

    it('uses the grid ordinals as the index', () => {
        const filtered = sourceOf(PEOPLE.columns, [PEOPLE.rows[0], PEOPLE.rows[2]], { rowIndices: [0, 2] });
        expect(lines(run('df.index', filtered))).toEqual(['Int64Index([0, 2], dtype=\'int64\')']);
        expect(lines(run('df.index', PEOPLE))).toEqual(['RangeIndex(start=0, stop=3, step=1)']);
    });

    it('prints the pandas info block', () => {
        const info = lines(run('df.info()', PEOPLE));
        expect(info[0]).toBe("<class 'pandas.core.frame.DataFrame'>");
        expect(info[1]).toBe('RangeIndex: 3 entries, 0 to 2');
        expect(info[2]).toBe('Data columns (total 2 columns):');
        expect(info.some(line => /^ 0\s+ID\s+3 non-null\s+int64$/.test(line))).toBe(true);
        expect(info.some(line => /^ 1\s+NAME\s+2 non-null\s+object$/.test(line))).toBe(true);
        expect(info).toContain('dtypes: int64(1), object(1)');
        expect(info.at(-1)).toMatch(/^memory usage: .+\(estimated\)$/);
    });

    it('describes numeric columns with sample std and pandas quartiles', () => {
        const rows = [[1, 'a'], [2, 'b'], [null, null], [4, 'd']];
        const source = sourceOf([{ name: 'ID', type: 'INTEGER' }, { name: 'TAG', type: 'VARCHAR' }], rows);
        const describe = table(run('df.describe()', source));

        expect(describe.columns).toEqual(['', 'ID']);
        const byLabel = new Map(describe.rows.map(row => [row.label, row.cells[0]]));
        expect(byLabel.get('count')).toBe('3.000000');
        expect(byLabel.get('mean')).toBe('2.333333');
        expect(byLabel.get('std')).toBe('1.527525');
        expect(byLabel.get('min')).toBe('1.000000');
        expect(byLabel.get('25%')).toBe('1.500000');
        expect(byLabel.get('50%')).toBe('2.000000');
        expect(byLabel.get('75%')).toBe('3.000000');
        expect(byLabel.get('max')).toBe('4.000000');
    });

    it('describes text columns only when asked, or when nothing is numeric', () => {
        const all = table(run("df.describe(include='all')", PEOPLE));
        expect(all.columns).toEqual(['', 'ID', 'NAME']);
        const top = all.rows.find(row => row.label === 'top');
        expect(top?.cells).toEqual(['NaN', 'Ann']);
        const unique = all.rows.find(row => row.label === 'unique');
        expect(unique?.cells).toEqual(['NaN', '2']);

        const textOnly = table(run('df.describe()', sourceOf([{ name: 'NAME', type: 'VARCHAR' }], [['a'], ['b'], ['a']])));
        expect(textOnly.columns).toEqual(['', 'NAME']);
        expect(textOnly.rows.map(row => row.label)).toEqual(['count', 'unique', 'top', 'freq']);
        expect(textOnly.rows.find(row => row.label === 'unique')?.cells[0]).toBe('2');
        expect(textOnly.rows.find(row => row.label === 'freq')?.cells[0]).toBe('2');
    });

    it('counts nulls, distinct values and memory per column', () => {
        const nulls = lines(run('df.isna().sum()', PEOPLE));
        expect(nulls[0]).toMatch(/^ID\s+0$/);
        expect(nulls[1]).toMatch(/^NAME\s+1$/);
        expect(nulls[2]).toBe('dtype: int64');

        const distinct = lines(run('df.nunique()', sourceOf([{ name: 'TAG', type: 'VARCHAR' }], [['a'], ['a'], ['b'], [null]])));
        expect(distinct[0]).toMatch(/^TAG\s+2$/);

        const memory = lines(run('df.memory_usage()', PEOPLE));
        expect(memory[0]).toMatch(/^Index\s+24$/);
        expect(memory.at(-1)).toBe('dtype: int64');
    });

    it('previews the first and last rows with NULL as NaN', () => {
        const head = table(run('df.head(2)', PEOPLE));
        expect(head.columns).toEqual(['', 'ID', 'NAME']);
        expect(head.rows.map(row => row.label)).toEqual(['0', '1']);
        expect(head.rows[0].cells).toEqual(['1', 'Ann']);

        const tail = table(run('df.tail(1)', PEOPLE));
        expect(tail.rows.map(row => row.label)).toEqual(['2']);
        expect(tail.rows[0].cells).toEqual(['3', 'NaN']);

        const short = table(run('df.head(5)', sourceOf([{ name: 'ID' }], [[1]])));
        expect(short.note).toBe('Only 1 row available.');
    });

    it('marks sampled and capped distinct counts instead of hiding them', () => {
        const rows = [['a'], ['b'], ['c'], ['d']];
        const profile = scanDataFrame(sourceOf([{ name: 'TAG', type: 'VARCHAR' }], rows), {
            collectDistinct: true,
            distinctRowLimit: 3,
            distinctValueCap: 2,
        });
        expect(profile.distinctSampled).toBe(true);
        expect(profile.columns[0].distinctTruncated).toBe(true);
        expect(profile.columns[0].distinctCount).toBe(2);
        const note = dataFrameDistinctNote(profile);
        expect(note).toContain('Distinct values cover the first 3 rows');
        expect(note).toContain('stop at 2 values');
        expect(formatNunique(profile).lines[0]).toMatch(/^TAG\s+≥2$/);
    });

    it('keeps the loaded page as the frame and says so', () => {
        const paged = sourceOf(PEOPLE.columns, PEOPLE.rows, {
            loadedRows: 3,
            totalRows: 250_000,
            diskBacked: true,
        });
        expect(lines(run('df.shape', paged))).toEqual(['(3, 2)']);
        expect(text(run('df.info()', paged)).note).toBeUndefined();
    });
});

describe('DataFrame scan budget', () => {
    it('narrows the scan instead of holding every value in memory', () => {
        const rows = Array.from({ length: 50 }, (_, index) => [index, `row-${index}`]);
        const source = sourceOf([{ name: 'ID', type: 'INTEGER' }, { name: 'TAG', type: 'VARCHAR' }], rows);
        const profile = scanDataFrame(source, { collectNumeric: true, valueBudget: 20 });
        expect(profile.rows).toBe(20);
        expect(profile.sampled).toBe(true);
        expect(dataFrameScopeNote(profile)).toBe('Computed over the first 20 of 50 rows.');
    });
});
